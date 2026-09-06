import { app } from 'electron';
import { AudioCaptureManager } from './audioCaptureManager';
import { registerHotkeys } from './hotkeys';
import { registerIpcHandlers } from './ipcHandlers';
import { SettingsStore } from './settingsStore';
import { SidecarManager } from './sidecarManager';
import { WindowManager } from './windows';

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let windowManager: WindowManager | undefined;
let sidecarManager: SidecarManager | undefined;
let audioCaptureManager: AudioCaptureManager | undefined;

async function bootstrap(): Promise<void> {
  const settingsStore = new SettingsStore();
  const settings = await settingsStore.load();
  const activeProfile = settings.profiles.find((profile) => profile.id === settings.activeProfileId) ?? settings.profiles[0];

  if (!activeProfile) {
    throw new Error('Kein Profil verfügbar.');
  }

  windowManager = new WindowManager(activeProfile.captureRegion, settings.overlay);
  const mainWindow = windowManager.createMainWindow();
  windowManager.createOverlayWindow();

  sidecarManager = new SidecarManager(() => windowManager?.getMainWindow());
  audioCaptureManager = new AudioCaptureManager(() => windowManager?.getMainWindow());

  registerIpcHandlers(settingsStore, windowManager, sidecarManager, audioCaptureManager);
  registerHotkeys(settings, mainWindow);

  app.on('second-instance', () => {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.focus();
  });

  mainWindow.on('closed', () => {
    windowManager?.getOverlayWindow()?.close();
  });
}

app.whenReady().then(() => {
  void bootstrap();
});

app.on('before-quit', () => {
  audioCaptureManager?.stop();
  sidecarManager?.stop();
});

app.on('window-all-closed', () => {
  app.quit();
});
