import { app, BrowserWindow } from 'electron';
import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import https from 'node:https';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import type { RuntimeStatus } from '../shared/ipc/channels';
import type { QwenSettings } from '../shared/models/episodePreparation';

interface SidecarReadyLine {
  port: number;
  modelRoot: string;
}

const QWEN_PYTHON_VERSION = '3.11.9';
const QWEN_PYTHON_ARCHIVE_URL = `https://www.python.org/ftp/python/${QWEN_PYTHON_VERSION}/python-${QWEN_PYTHON_VERSION}-embed-amd64.zip`;
const PIP_BOOTSTRAP_URL = 'https://bootstrap.pypa.io/get-pip.py';
const PYTORCH_CUDA_INDEX_URL = 'https://download.pytorch.org/whl/cu126';

interface TorchRuntimeStatus {
  version: string;
  cudaVersion: string | null;
  cudaAvailable: boolean;
  deviceName: string | null;
}

export class SidecarManager {
  private child: ChildProcessByStdio<null, Readable, Readable> | undefined;
  private starting: Promise<RuntimeStatus> | undefined;
  private status: RuntimeStatus = {
    active: false,
    paused: false,
    ocrReady: false,
    audioReady: false,
    ttsReady: false
  };
  private restartAttempts = 0;

  async installQwen(device: QwenSettings['device']): Promise<{ installed: boolean; message: string; restarted: boolean }> {
    if (this.child) {
      this.stop();
    }
    try {
      const python = await this.ensureQwenPython();
      const requirements = this.resolveSidecarRequirements();
      await promisify(execFile)(python.executable, [...python.args, '-m', 'pip', 'install', '--upgrade', '-r', requirements], {
        windowsHide: true,
        timeout: 20 * 60 * 1000,
        maxBuffer: 2 * 1024 * 1024
      });
      const installCuda = device === 'cuda' || (device === 'auto' && await this.hasNvidiaGpu());
      if (installCuda) {
        await promisify(execFile)(python.executable, [
          ...python.args,
          '-m', 'pip', 'install', '--upgrade', '--force-reinstall',
          'torch>=2.6', 'torchaudio', '--index-url', PYTORCH_CUDA_INDEX_URL
        ], {
          windowsHide: true,
          timeout: 20 * 60 * 1000,
          maxBuffer: 4 * 1024 * 1024
        });
      }
      await promisify(execFile)(python.executable, [...python.args, '-m', 'pip', 'install', '--upgrade', 'qwen-tts==0.1.1', 'hf-xet>=1.1.0'], {
        windowsHide: true,
        timeout: 20 * 60 * 1000,
        maxBuffer: 2 * 1024 * 1024
      });
      const torch = await this.inspectTorchRuntime(python);
      if (device === 'cuda' && !torch.cudaAvailable) {
        throw new Error(
          `CUDA-PyTorch wurde installiert, erkennt die GPU aber nicht `
          + `(Torch ${torch.version}, CUDA ${torch.cudaVersion ?? 'nicht enthalten'}).`
        );
      }
      const restarted = (await this.ensureStarted()).active;
      const runtime = torch.cudaAvailable
        ? `GPU aktiv: ${torch.deviceName ?? 'NVIDIA GPU'} (CUDA ${torch.cudaVersion ?? 'verfügbar'})`
        : `CPU aktiv (Torch ${torch.version})`;
      return {
        installed: true,
        restarted,
        message: restarted
          ? `Qwen3-TTS wurde installiert und AniVox neu gestartet. ${runtime}.`
          : `Qwen3-TTS wurde installiert. ${runtime}. Der Sidecar konnte noch nicht neu gestartet werden.`
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const restarted = (await this.ensureStarted()).active;
      return { installed: false, restarted, message: `Installation von Qwen3-TTS fehlgeschlagen: ${message}` };
    }
  }

  constructor(private readonly getMainWindow: () => BrowserWindow | undefined) {}

  getStatus(): RuntimeStatus {
    return { ...this.status };
  }

  async ensureStarted(): Promise<RuntimeStatus> {
    if (this.child && this.status.sidecarPort) {
      return this.getStatus();
    }

    if (this.starting) {
      return this.starting;
    }

    this.starting = this.startProcess();
    return this.starting;
  }

  private startProcess(): Promise<RuntimeStatus> {
    return new Promise((resolve) => {
      const command = this.resolveSidecarCommand();
      const userData = app.getPath('userData');
      const dataRoot = path.join(userData, 'data');

      const child = spawn(command.executable, [...command.args, '--host', '127.0.0.1', '--port', '0', '--data-root', dataRoot], {
        cwd: process.cwd(),
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1'
        }
      });
      this.child = child;

      const stdout = readline.createInterface({ input: child.stdout });
      const stderr = readline.createInterface({ input: child.stderr });
      let resolved = false;

      stdout.on('line', (line) => {
        const marker = 'ANIVOX_SIDECAR_READY ';
        if (!line.startsWith(marker)) {
          return;
        }

        let payload: SidecarReadyLine;
        try {
          payload = JSON.parse(line.slice(marker.length)) as SidecarReadyLine;
        } catch (error) {
          this.status = {
            ...this.status,
            active: false,
            lastError: error instanceof Error ? error.message : String(error)
          };
          this.emit();
          if (!resolved) {
            child.kill();
            resolved = true;
            this.starting = undefined;
            resolve(this.getStatus());
          }
          return;
        }

        this.status = {
          ...this.status,
          active: true,
          sidecarPort: payload.port,
          audioReady: false,
          ttsReady: false,
          ocrReady: true,
          lastError: undefined
        };
        this.restartAttempts = 0;
        this.emit();
        resolved = true;
        this.starting = undefined;
        resolve(this.getStatus());
      });

      stderr.on('line', (line) => {
        if (isSidecarProgressLine(line)) return;
        this.status = {
          ...this.status,
          lastError: line
        };
        this.emit();
      });

      child.on('error', (error) => {
        this.child = undefined;
        this.status = {
          ...this.status,
          active: false,
          audioReady: false,
          ttsReady: false,
          sidecarPort: undefined,
          lastError: `Python-Sidecar konnte nicht gestartet werden: ${error.message}`
        };
        this.emit();
        if (!resolved) {
          resolved = true;
          this.starting = undefined;
          resolve(this.getStatus());
        }
      });

      child.on('exit', (code) => {
        this.child = undefined;
        this.status = {
          ...this.status,
          active: false,
          audioReady: false,
          ttsReady: false,
          sidecarPort: undefined,
          lastError: code && code !== 0 ? `Python-Sidecar beendet mit Code ${code}.` : undefined
        };
        this.emit();

        if (!resolved) {
          resolved = true;
          this.starting = undefined;
          resolve(this.getStatus());
        }

        if (code && code !== 0 && this.restartAttempts < 2) {
          this.restartAttempts += 1;
          setTimeout(() => {
            void this.ensureStarted();
          }, 1500);
        }
      });

      setTimeout(() => {
        if (!resolved) {
          child.kill();
          this.status = {
            ...this.status,
            active: false,
            lastError: 'Python-Sidecar hat nicht rechtzeitig geantwortet.'
          };
          this.emit();
          resolved = true;
          this.starting = undefined;
          resolve(this.getStatus());
        }
      }, 12_000);
    });
  }

  stop(): RuntimeStatus {
    if (this.child && !this.child.killed) {
      this.child.kill();
    }

    this.child = undefined;
    this.starting = undefined;
    this.status = {
      ...this.status,
      active: false,
      sidecarPort: undefined
    };
    this.emit();
    return this.getStatus();
  }

  private resolveSidecarCommand(): { executable: string; args: string[] } {
    const python = this.resolvePythonCommand();
    if (python) {
      const entrypoint = app.isPackaged
        ? path.join(process.resourcesPath, 'app.asar.unpacked', 'sidecar', 'entrypoint.py')
        : path.join(process.cwd(), 'sidecar', 'entrypoint.py');
      if (existsSync(entrypoint)) return { executable: python.executable, args: [entrypoint] };
    }

    const embedded = path.join(process.resourcesPath, 'sidecar', 'anivox-sidecar.exe');
    if (existsSync(embedded)) return { executable: embedded, args: [] };
    return { executable: 'python', args: ['-m', 'sidecar.app.main'] };
  }

  private resolvePythonCommand(): { executable: string; args: string[] } | undefined {
    const configuredPython = process.env.ANIVOX_QWEN_PYTHON?.trim();
    if (configuredPython && existsSync(configuredPython)) {
      return { executable: configuredPython, args: [] };
    }
    const managedPython = this.managedPythonPath();
    if (existsSync(managedPython)) {
      return { executable: managedPython, args: [] };
    }
    const venvPython = path.join(process.cwd(), 'sidecar', '.venv', 'Scripts', 'python.exe');
    if (existsSync(venvPython)) {
      return { executable: venvPython, args: [] };
    }
    return undefined;
  }

  private async hasNvidiaGpu(): Promise<boolean> {
    try {
      const { stdout } = await promisify(execFile)('nvidia-smi', ['-L'], {
        windowsHide: true,
        timeout: 10_000,
        maxBuffer: 256 * 1024
      });
      return stdout.trim().length > 0;
    } catch {
      return false;
    }
  }

  private async inspectTorchRuntime(
    python: { executable: string; args: string[] }
  ): Promise<TorchRuntimeStatus> {
    const script = [
      'import json, torch',
      'available = bool(torch.cuda.is_available())',
      'print(json.dumps({',
      '  "version": str(torch.__version__),',
      '  "cudaVersion": torch.version.cuda,',
      '  "cudaAvailable": available,',
      '  "deviceName": torch.cuda.get_device_name(0) if available else None',
      '}))'
    ].join('\n');
    const { stdout } = await promisify(execFile)(python.executable, [...python.args, '-c', script], {
      windowsHide: true,
      timeout: 60_000,
      maxBuffer: 256 * 1024
    });
    return JSON.parse(stdout.trim()) as TorchRuntimeStatus;
  }

  private managedPythonPath(): string {
    return path.join(app.getPath('userData'), 'qwen-runtime', 'python', 'python.exe');
  }

  private resolveSidecarRequirements(): string {
    const requirements = app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'sidecar', 'requirements.txt')
      : path.join(process.cwd(), 'sidecar', 'requirements.txt');
    if (!existsSync(requirements)) {
      throw new Error('Die lokalen Sidecar-Abhängigkeiten fehlen im Installationspaket. Installiere eine aktuelle AniVox-Version.');
    }
    return requirements;
  }

  private async ensureQwenPython(): Promise<{ executable: string; args: string[] }> {
    const available = this.resolvePythonCommand();
    if (available) return available;

    const runtimeRoot = path.dirname(path.dirname(this.managedPythonPath()));
    const pythonRoot = path.join(runtimeRoot, 'python');
    const archivePath = path.join(runtimeRoot, `python-${QWEN_PYTHON_VERSION}-embed-amd64.zip`);
    const bootstrapPath = path.join(runtimeRoot, 'get-pip.py');
    await mkdir(pythonRoot, { recursive: true });

    await this.downloadFile(QWEN_PYTHON_ARCHIVE_URL, archivePath);
    await promisify(execFile)('tar.exe', ['-xf', archivePath, '-C', pythonRoot], {
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 1024 * 1024
    });
    const python = this.managedPythonPath();
    if (!existsSync(python)) {
      throw new Error('Die heruntergeladene Python-Laufzeit konnte nicht eingerichtet werden.');
    }
    await this.enableEmbeddedPythonSitePackages(pythonRoot);
    await this.downloadFile(PIP_BOOTSTRAP_URL, bootstrapPath);
    await promisify(execFile)(python, [bootstrapPath], {
      windowsHide: true,
      timeout: 5 * 60 * 1000,
      maxBuffer: 2 * 1024 * 1024
    });
    return { executable: python, args: [] };
  }

  private async enableEmbeddedPythonSitePackages(pythonRoot: string): Promise<void> {
    const pthPath = path.join(pythonRoot, 'python311._pth');
    const existing = await readFile(pthPath, 'utf8');
    const lines = existing
      .split(/\r?\n/)
      .filter((line) => line.trim() && line.trim() !== '#import site' && line.trim() !== 'import site');
    if (!lines.includes('Lib\\site-packages')) lines.push('Lib\\site-packages');
    lines.push('import site');
    await writeFile(pthPath, `${lines.join('\r\n')}\r\n`, 'utf8');
  }

  private async downloadFile(url: string, target: string, redirects = 0): Promise<void> {
    const body = await this.downloadBuffer(url, redirects);
    await writeFile(target, body);
  }

  private async downloadBuffer(url: string, redirects = 0): Promise<Buffer> {
    if (redirects > 4) throw new Error(`Zu viele Weiterleitungen beim Download: ${url}`);
    return new Promise<Buffer>((resolve, reject) => {
      https.get(url, { headers: { 'User-Agent': 'AniVox' } }, (response) => {
        const location = response.headers.location;
        if (response.statusCode && response.statusCode >= 300 && response.statusCode < 400 && location) {
          response.resume();
          const nextUrl = new URL(location, url).toString();
          void this.downloadBuffer(nextUrl, redirects + 1).then(resolve, reject);
          return;
        }
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`Download fehlgeschlagen (${response.statusCode ?? 'unbekannt'}): ${url}`));
          return;
        }
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => resolve(Buffer.concat(chunks)));
        response.on('error', reject);
      }).on('error', reject);
    });
  }

  private emit(): void {
    const window = this.getMainWindow();
    if (
      !window ||
      (typeof window.isDestroyed === 'function' && window.isDestroyed()) ||
      (typeof window.webContents.isDestroyed === 'function' && window.webContents.isDestroyed())
    ) {
      return;
    }
    window.webContents.send('runtime:status', this.getStatus());
  }
}

function isSidecarProgressLine(line: string): boolean {
  return /^Fetching\s+\d+\s+files:\s+\d+%\|/i.test(line.trim());
}
