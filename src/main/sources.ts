import { desktopCapturer, screen } from 'electron';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AudioSource, DisplayInfo, VideoSource } from '../shared/models/profile';

const execFileAsync = promisify(execFile);

export function listDisplays(): DisplayInfo[] {
  return screen.getAllDisplays().map((display, index) => ({
    id: String(display.id),
    label: `Bildschirm ${index + 1}`,
    bounds: display.bounds,
    workArea: display.workArea,
    scaleFactor: display.scaleFactor
  }));
}

export async function listVideoSources(): Promise<VideoSource[]> {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: {
      width: 320,
      height: 180
    },
    fetchWindowIcons: false
  });

  return sources.map((source) => ({
    id: source.id,
    name: source.name,
    displayId: source.display_id,
    type: source.id.startsWith('screen:') ? 'screen' : 'window',
    thumbnailDataUrl: source.thumbnail.isEmpty() ? undefined : source.thumbnail.toDataURL()
  }));
}

interface ProcessInfo {
  id: number;
  processName: string;
  mainWindowTitle: string;
  path?: string;
}

interface RawProcessInfo {
  Id?: number;
  id?: number;
  ProcessName?: string;
  processName?: string;
  MainWindowTitle?: string;
  mainWindowTitle?: string;
  Path?: string;
  path?: string;
}

export async function listAudioSources(): Promise<AudioSource[]> {
  const processSources = await listLikelyAudioProcesses();
  const windowsLoopbackAvailable = process.platform === 'win32';
  const sources: AudioSource[] = [
    {
      id: 'system-loopback',
      name: 'System Loopback',
      type: 'system-loopback',
      fallback: false,
      available: windowsLoopbackAvailable,
      reason: windowsLoopbackAvailable ? undefined : 'System Loopback ist nur unter Windows verfuegbar.'
    }
  ];

  sources.push(
    ...processSources.map((processInfo) => ({
      id: `process:${processInfo.id}`,
      name: `Experimentell: ${processInfo.processName}.exe PID ${processInfo.id}${processInfo.mainWindowTitle ? ` - ${processInfo.mainWindowTitle}` : ''}`,
      type: 'process-loopback' as const,
      executable: processInfo.path ?? `${processInfo.processName}.exe`,
      pid: processInfo.id,
      fallback: false,
      available: windowsLoopbackAvailable,
      reason: windowsLoopbackAvailable ? undefined : 'Process-Loopback ist nur unter Windows verfuegbar.'
    }))
  );

  return sources;
}

async function listLikelyAudioProcesses(): Promise<ProcessInfo[]> {
  if (process.platform !== 'win32') {
    return [];
  }

  const command = [
    '$ErrorActionPreference="SilentlyContinue";',
    'Get-Process |',
    'Where-Object { $_.MainWindowTitle -or $_.ProcessName -match "chrome|firefox|msedge|vlc|mpv|potplayer|netflix|crunchyroll" } |',
    'Select-Object Id,ProcessName,MainWindowTitle,Path |',
    'ConvertTo-Json -Compress'
  ].join(' ');

  try {
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', command], {
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 1024 * 1024
    });

    if (!stdout.trim()) {
      return [];
    }

    const parsed = JSON.parse(stdout) as RawProcessInfo | RawProcessInfo[];
    return (Array.isArray(parsed) ? parsed : [parsed])
      .map(normalizeProcessInfo)
      .filter((item): item is ProcessInfo => item !== undefined)
      .sort((left, right) => left.processName.localeCompare(right.processName, 'de-DE'));
  } catch {
    return [];
  }
}

function normalizeProcessInfo(raw: RawProcessInfo): ProcessInfo | undefined {
  const id = raw.id ?? raw.Id;
  const processName = raw.processName ?? raw.ProcessName;

  if (typeof id !== 'number' || !Number.isFinite(id) || !processName) {
    return undefined;
  }

  const executablePath = raw.path ?? raw.Path;
  const processInfo: ProcessInfo = {
    id,
    processName,
    mainWindowTitle: raw.mainWindowTitle ?? raw.MainWindowTitle ?? ''
  };

  if (executablePath) {
    processInfo.path = executablePath;
  }

  return processInfo;
}
