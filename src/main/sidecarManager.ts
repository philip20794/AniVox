import { app, BrowserWindow } from 'electron';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import type { Readable } from 'node:stream';
import type { RuntimeStatus } from '../shared/ipc/channels';

interface SidecarReadyLine {
  port: number;
  modelRoot: string;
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
    const embedded = path.join(process.resourcesPath, 'sidecar', 'anivox-sidecar.exe');
    if (existsSync(embedded)) {
      return { executable: embedded, args: [] };
    }

    const venvPython = path.join(process.cwd(), 'sidecar', '.venv', 'Scripts', 'python.exe');
    if (existsSync(venvPython)) {
      return { executable: venvPython, args: ['-m', 'sidecar.app.main'] };
    }

    return { executable: 'python', args: ['-m', 'sidecar.app.main'] };
  }

  private emit(): void {
    this.getMainWindow()?.webContents.send('runtime:status', this.getStatus());
  }
}
