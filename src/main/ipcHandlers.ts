import { ipcMain } from 'electron';
import type { AudioCaptureManager } from './audioCaptureManager';
import type { BrowserBridgeServer } from './browserBridgeServer';
import type { SettingsStore } from './settingsStore';
import type { SidecarManager } from './sidecarManager';
import type { WindowManager } from './windows';
import type { EpisodeAnalysisService } from './episodeAnalysisService';
import type { EpisodeQueueService } from './episodeQueueService';
import { listAudioSources, listDisplays, listVideoSources } from './sources';
import type { IpcInvokeChannel, IpcInvokeMap } from '../shared/ipc/channels';
import { animeSeriesId } from '../shared/utils/animeProfile';

type Handler<T extends IpcInvokeChannel> = (
  ...args: IpcInvokeMap[T]['args']
) => Promise<IpcInvokeMap[T]['result']> | IpcInvokeMap[T]['result'];

function handle<T extends IpcInvokeChannel>(channel: T, handler: Handler<T>): void {
  ipcMain.handle(channel, (_event, ...args: IpcInvokeMap[T]['args']) => handler(...args));
}

export function registerIpcHandlers(
  settingsStore: SettingsStore,
  windowManager: WindowManager,
  sidecarManager: SidecarManager,
  audioCaptureManager: AudioCaptureManager,
  browserBridgeServer: BrowserBridgeServer,
  episodeAnalysisService: EpisodeAnalysisService,
  episodeQueueService: EpisodeQueueService
): void {
  const enforceDetectedAnime = async (settings: IpcInvokeMap['settings:load']['result']) => {
    const snapshot = browserBridgeServer.getSnapshot();
    const seriesName = snapshot.status.connected ? snapshot.subtitles?.playbackInfo.seriesName?.trim() : undefined;
    return seriesName
      ? settingsStore.ensureAnimeProfile(seriesName, animeSeriesId(seriesName))
      : settings;
  };
  handle('settings:load', () => settingsStore.load());
  handle('settings:save', async (settings) => enforceDetectedAnime(await settingsStore.save(settings)));
  handle('anime-profile:ensure', (seriesName, seriesId) => settingsStore.ensureAnimeProfile(seriesName, seriesId));
  handle('anime-profile:reconcile', (anime) => settingsStore.reconcileAnimeProfiles(anime));
  handle('anime-profile:select', async (profileId) => {
    const snapshot = browserBridgeServer.getSnapshot();
    const seriesName = snapshot.status.connected ? snapshot.subtitles?.playbackInfo.seriesName?.trim() : undefined;
    return seriesName
      ? settingsStore.ensureAnimeProfile(seriesName, animeSeriesId(seriesName))
      : settingsStore.selectAnimeProfile(profileId);
  });
  handle('anime-profile:delete', async (profileId) => {
    const settings = await settingsStore.load();
    const profile = settings.profiles.find((candidate) => candidate.id === profileId);
    if (!profile) return settings;
    if (profile.seriesId && !settings.profiles.some((candidate) => candidate.id !== profileId && candidate.seriesId === profile.seriesId)) {
      await episodeQueueService.deleteSeries(profile.seriesId);
      await episodeAnalysisService.deleteSeriesData(profile.seriesId);
    }
    // Do not immediately recreate the just-deleted profile from the current
    // browser snapshot. A subsequent real route/subtitle update may create a
    // matching profile again, but the delete operation itself must return the
    // actually persisted state so the renderer can visibly update.
    return settingsStore.deleteAnimeProfile(profileId);
  });
  handle('sources:list-video', () => listVideoSources());
  handle('sources:list-audio', () => listAudioSources());
  handle('display:list', () => listDisplays());
  handle('overlay:show', () => windowManager.showOverlay());
  handle('overlay:hide', () => windowManager.hideOverlay());
  handle('overlay:set-edit-mode', (editMode) => windowManager.setEditMode(editMode));
  handle('overlay:set-frame-visible', (visible) => windowManager.setFrameVisible(visible));
  handle('overlay:get-state', () => windowManager.getOverlayState());
  handle('overlay:update-region', (region) => windowManager.updateRegion(region));
  handle('sidecar:ensure', () => sidecarManager.ensureStarted());
  handle('sidecar:stop', () => sidecarManager.stop());
  handle('qwen:install', (request) => sidecarManager.installQwen(request.device));
  handle('audio-capture:start', (request) => audioCaptureManager.start(request));
  handle('audio-capture:stop', () => audioCaptureManager.stop());
  handle('browser-bridge:get-snapshot', () => browserBridgeServer.getSnapshot());
  ipcMain.handle('episode:analyze', (event, request: IpcInvokeMap['episode:analyze']['args'][0]) =>
    episodeAnalysisService.analyze(request, (progress) => event.sender.send('episode:analysis-progress', progress))
  );
  handle('episode:cancel-analysis', (seriesId, episodeId) => episodeAnalysisService.cancelEpisode(seriesId, episodeId));
  handle('episode:get-token-usage', (policy) => episodeAnalysisService.getTokenUsage(policy));
  handle('episode:read-audio', (cacheKey) => episodeAnalysisService.readAudio(cacheKey));
  const syncCharacterAnalyses = <T>(seriesId: string, edit: () => Promise<T>) =>
    episodeQueueService.syncCharacterAnalyses(episodeAnalysisService.getStoredAnalysis.bind(episodeAnalysisService), seriesId, edit);
  handle('episode:update-character', (seriesId, character) =>
    syncCharacterAnalyses(seriesId, () => episodeAnalysisService.updateCharacter(seriesId, character)));
  handle('episode:edit-character-identity', (seriesId, edit) =>
    syncCharacterAnalyses(seriesId, () => episodeAnalysisService.editCharacterIdentity(seriesId, edit)));
  handle('episode:get-characters', (seriesId) => episodeAnalysisService.getCharacterRegistry(seriesId));
  handle('episode:update-line-speaker', (seriesId, episodeId, analysisHash, lineId, speakerId) =>
    syncCharacterAnalyses(seriesId, () => episodeAnalysisService.updateLineSpeaker(seriesId, episodeId, analysisHash, lineId, speakerId)));
  handle('episode-queue:reanalyze-identity', async (id) => {
    const entry = await episodeQueueService.get(id);
    if (!entry) throw new Error('Die Folge wurde nicht gefunden.');
    const registry = await episodeAnalysisService.getCharacterRegistry(entry.item.seriesId);
    if (!registry?.legacyReview?.episodeIds.includes(entry.item.episodeId)) {
      throw new Error('Die Folge ist nicht zur erneuten Charakteranalyse markiert.');
    }
    await episodeQueueService.reanalyzeIdentity(id);
  });
  handle('episode:load-audio-manifest', (seriesId, episodeId, analysisHash) =>
    episodeAnalysisService.loadAudioManifest(seriesId, episodeId, analysisHash)
  );
  handle('episode:save-audio-manifest', (manifest) => episodeAnalysisService.saveAudioManifest(manifest));
  handle('episode:update-audio-manifest-line', (seriesId, episodeId, analysisHash, lineId, engine, audio, queueItemId, jobId) => {
    const commit = () => episodeAnalysisService.updateAudioManifestLine(
      seriesId, episodeId, analysisHash, lineId, engine, audio
    );
    return queueItemId && jobId
      ? episodeQueueService.commitPipelineResult(queueItemId, engine, jobId, commit)
      : commit();
  });
  handle('episode:clear-audio-engine', (seriesId, episodeId, analysisHash, engine) =>
    episodeAnalysisService.clearAudioManifestEngine(seriesId, episodeId, analysisHash, engine)
  );
  handle('episode:delete-audio', (seriesId, episodeId, analysisHash) =>
    episodeAnalysisService.deleteEpisodeAudioData(seriesId, episodeId, analysisHash)
  );
  handle('episode:delete-data', (seriesId, episodeId) =>
    episodeAnalysisService.deleteEpisodeData(seriesId, episodeId)
  );
  handle('episode-queue:list', () => episodeQueueService.list());
  handle('episode-queue:recover', () => episodeQueueService.recoverInProgressPipelines());
  handle('episode-queue:enqueue', async (request) => {
    const result = await episodeQueueService.enqueue(request);
    if (result.changed && result.previousAnalysisHash) {
      await episodeAnalysisService.deleteEpisodeData(request.seriesId, request.episodeId);
    }
    return result;
  });
  handle('episode-queue:claim-next', (seriesId, episodeId) => episodeQueueService.claimNext(seriesId, episodeId));
  handle('episode-queue:claim-pipeline', (pipeline, jobId, seriesId, episodeId) =>
    episodeQueueService.claimNextPipeline(pipeline, jobId, seriesId, episodeId)
  );
  handle('episode-queue:update-pipeline', (id, pipeline, jobId, patch) =>
    episodeQueueService.updatePipeline(id, pipeline, jobId, patch)
  );
  handle('episode-queue:reset-pipelines', (id, pipelines, preserveProgress) =>
    episodeQueueService.resetPipelines(id, pipelines, preserveProgress)
  );
  handle('episode-queue:get', (id) => episodeQueueService.get(id));
  handle('episode-queue:update', (id, patch) => episodeQueueService.update(id, patch));
  handle('episode-queue:delete', async (id) => {
    const item = await episodeQueueService.delete(id);
    if (!item) return false;
    await episodeAnalysisService.deleteEpisodeData(item.seriesId, item.episodeId);
    return true;
  });
}
