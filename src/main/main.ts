import { app } from 'electron';
import { AudioCaptureManager } from './audioCaptureManager';
import { BrowserBridgeServer } from './browserBridgeServer';
import { registerHotkeys } from './hotkeys';
import { registerIpcHandlers } from './ipcHandlers';
import { SettingsStore } from './settingsStore';
import { SidecarManager } from './sidecarManager';
import { WindowManager } from './windows';
import { EpisodeAnalysisService } from './episodeAnalysisService';
import { EpisodeQueueService } from './episodeQueueService';
import { animeSeriesId } from '../shared/utils/animeProfile';

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
}

let windowManager: WindowManager | undefined;
let sidecarManager: SidecarManager | undefined;
let audioCaptureManager: AudioCaptureManager | undefined;
let browserBridgeServer: BrowserBridgeServer | undefined;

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
  const episodeAnalysisService = new EpisodeAnalysisService(app.getPath('userData'));
  const episodeQueueService = new EpisodeQueueService(app.getPath('userData'));
  await episodeQueueService.initialize();
  await episodeQueueService.syncCharacterAnalyses(episodeAnalysisService.getStoredAnalysis.bind(episodeAnalysisService), null, async () => {});
  browserBridgeServer = new BrowserBridgeServer(
    () => windowManager?.getMainWindow(),
    undefined,
    async (payload) => {
      const currentSettings = await settingsStore.load();
      const currentProfile = currentSettings.profiles.find((profile) => profile.id === currentSettings.activeProfileId)
        ?? currentSettings.profiles[0];
      const seriesName = payload.playbackInfo.seriesName?.trim()
        || currentProfile?.seriesName?.trim()
        || currentProfile?.name.trim()
        || 'Unbekannte Serie';
      const seriesId = animeSeriesId(seriesName);
      await settingsStore.ensureAnimeProfile(seriesName, seriesId);
      const episodeId = payload.playbackInfo.episodeId
        ?? payload.playbackInfo.assetId
        ?? animeSeriesId(payload.playbackInfo.subtitleUrl);
      let assFileName = 'crunchyroll.ass';
      try {
        assFileName = new URL(payload.playbackInfo.subtitleUrl).pathname.split('/').pop() || assFileName;
      } catch {
        // Nur Anzeige-Metadatum.
      }
      const result = await episodeQueueService.enqueue({
        seriesId,
        episodeId,
        animeName: seriesName,
        assFileName,
        payload
      });
      if (result.changed && result.previousAnalysisHash) {
        await episodeAnalysisService.deleteEpisodeData(seriesId, episodeId);
      }
    }
  );
  await browserBridgeServer.start();

  registerIpcHandlers(settingsStore, windowManager, sidecarManager, audioCaptureManager, browserBridgeServer, episodeAnalysisService, episodeQueueService);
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

if (hasSingleInstanceLock) {
  app.whenReady().then(() => {
    void bootstrap();
  });

  app.on('before-quit', () => {
    audioCaptureManager?.stop();
    browserBridgeServer?.stop();
    sidecarManager?.stop();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
