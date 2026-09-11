import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';

const projectRoot = path.resolve(import.meta.dirname, '..');
const candidates = [
  process.env.ANIVOX_QWEN_PYTHON,
  path.join(projectRoot, 'sidecar', '.venv', 'Scripts', 'python.exe'),
  process.env.APPDATA ? path.join(process.env.APPDATA, 'anivox', 'qwen-runtime', 'python', 'python.exe') : undefined,
  'python'
].filter(Boolean);

const python = candidates.find((candidate) => {
  if (path.isAbsolute(candidate) && !existsSync(candidate)) return false;
  return spawnSync(candidate, ['-c', 'import PyInstaller, supertonic, pycaw'], { windowsHide: true }).status === 0;
});

if (!python) {
  throw new Error('Keine funktionierende Python-Laufzeit mit PyInstaller und Supertonic gefunden.');
}

console.log(`Sidecar-Build verwendet: ${python}`);

const result = spawnSync(python, [
  '-m', 'PyInstaller', '--clean', '--onefile', '--name', 'anivox-sidecar',
  '--distpath', path.join(projectRoot, 'sidecar', 'dist'),
  '--workpath', path.join(projectRoot, 'sidecar', 'build'),
  '--collect-data', 'piper', '--collect-data', 'supertonic',
  '--collect-all', 'pycaw',
  // Qwen remains an optional managed-runtime component. Bundling its local
  // Torch installation would inflate the fallback sidecar by several GB.
  '--exclude-module', 'qwen_tts', '--exclude-module', 'torch', '--exclude-module', 'torchaudio',
  '--hidden-import', 'scipy.signal._signaltools',
  '--hidden-import', 'scipy.special.cython_special',
  path.join(projectRoot, 'sidecar', 'entrypoint.py')
], {
  cwd: projectRoot,
  stdio: 'inherit',
  windowsHide: true
});

process.exit(result.status ?? 1);
