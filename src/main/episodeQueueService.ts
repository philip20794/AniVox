import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  EnqueueEpisodeRequest,
  EnqueueEpisodeResult,
  EpisodeQueueEntry,
  EpisodeQueueItem,
  EpisodeQueueUpdate,
  EpisodePipeline,
  EpisodePipelineStatus,
  EpisodePipelineStatuses,
  EpisodePipelineUpdate,
  EpisodeSubtitleTrackSummary
} from '../shared/models/episodeQueue';
import type { BrowserBridgeSubtitlePayload, BrowserBridgeSubtitleTrack } from '../shared/models/browserBridge';
import { EPISODE_ANALYSIS_SCHEMA_VERSION } from '../shared/models/episodePreparation';
import type { EpisodeSpeakerAnalysis } from '../shared/models/episodePreparation';
import { normalizeSubtitleLanguage } from '../shared/subtitles/language';
import { hasExplicitAssSpeakerName } from '../shared/subtitles/assParser';

interface QueueFile {
  schemaVersion: 1;
  items: EpisodeQueueItem[];
}

export class EpisodeQueueService {
  private readonly root: string;
  private readonly indexPath: string;
  private operation: Promise<unknown> = Promise.resolve();

  constructor(userDataPath: string) {
    this.root = path.join(userDataPath, 'data', 'episode-queue');
    this.indexPath = path.join(this.root, 'queue.json');
  }

  async initialize(): Promise<EpisodeQueueItem[]> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      let changed = repairDuplicateEpisodeMetadata(queue.items);
      for (const item of queue.items) {
        const wasProcessing = item.status === 'processing';
        const interrupted = recoverInterruptedPipelines(item) || wasProcessing;
        const staleWaitingRuntime = item.status === 'waiting' && Boolean(
          item.preparationStatus &&
          ['analyzing', 'preparing-voices', 'rendering'].includes(item.preparationStatus.state)
        );
        const incompatibleAnalysis = item.analysis !== null
          ? item.analysis.schemaVersion !== EPISODE_ANALYSIS_SCHEMA_VERSION
          : item.status === 'ready';
        if (interrupted || staleWaitingRuntime || incompatibleAnalysis) {
          item.error = null;
          if (incompatibleAnalysis) {
            item.processedSubtitles = 0;
            item.progress = 0;
            item.analysisHash = null;
            item.analysisResponseJson = null;
            item.analysis = null;
            item.preparationStatus = null;
            item.pipelines = createPipelineStatuses(item.updatedAt);
          } else if (item.preparationStatus) {
            item.preparationStatus = {
              ...item.preparationStatus,
              state: 'queued',
              qwenPreload: item.preparationStatus.qwenPreload.state === 'running'
                ? { ...item.preparationStatus.qwenPreload, state: 'cancelled', error: null }
                : item.preparationStatus.qwenPreload,
              supertonicPreload: item.preparationStatus.supertonicPreload.state === 'running'
                ? { ...item.preparationStatus.supertonicPreload, state: 'cancelled', error: null }
                : item.preparationStatus.supertonicPreload,
              message: 'Vorbereitung wurde unterbrochen und wartet auf einen freien Worker.'
            };
          }
          item.status = deriveQueueStatus(item);
          item.updatedAt = new Date().toISOString();
          changed = true;
        }
      }
      if (changed) await this.writeQueue(queue);
      return structuredClone(queue.items);
    });
  }

  async list(): Promise<EpisodeQueueItem[]> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      if (repairDuplicateEpisodeMetadata(queue.items)) await this.writeQueue(queue);
      return structuredClone(queue.items);
    });
  }

  async syncCharacterAnalyses<T = void>(
    readAnalysis: (seriesId: string, episodeId: string, hash: string) => Promise<EpisodeSpeakerAnalysis | null>,
    seriesId: string | null,
    edit: () => Promise<T>
  ): Promise<T> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      const result = await edit();
      let changed = false;
      for (const item of queue.items) {
        if ((seriesId && item.seriesId !== seriesId) || !item.analysis || !item.analysisHash) continue;
        const analysis = await readAnalysis(item.seriesId, item.episodeId, item.analysisHash);
        if (!analysis || JSON.stringify(analysis) === JSON.stringify(item.analysis)) continue;
        const now = new Date().toISOString();
        if (analysis.identityAudioRevision !== item.analysis.identityAudioRevision) {
          for (const engine of ['qwen', 'supertonic'] as const) {
            if (item.pipelines[engine].state !== 'disabled') item.pipelines[engine] = createPipelineStatus(now);
          }
          item.preparationStatus = null;
          item.status = deriveQueueStatus(item);
          item.error = null;
        }
        item.analysis = analysis;
        item.updatedAt = now;
        changed = true;
      }
      if (changed) await this.writeQueue(queue);
      return result;
    });
  }

  async reanalyzeIdentity(id: string): Promise<void> {
    await this.exclusive(async () => {
      const queue = await this.readQueue();
      const item = queue.items.find((candidate) => candidate.id === id);
      if (!item || !item.analysisHash) throw new Error('Die gespeicherte Analyse fehlt.');
      if (!item.analysis && item.pipelines.analysis.state !== 'failed') return;
      const now = new Date().toISOString();
      item.analysis = null;
      item.analysisResponseJson = null;
      item.pipelines = createPipelineStatuses(now);
      item.preparationStatus = null;
      item.status = 'waiting';
      item.error = null;
      item.progress = 0;
      item.processedSubtitles = 0;
      item.updatedAt = now;
      await this.writeQueue(queue);
    });
  }

  async recoverInProgressPipelines(): Promise<EpisodeQueueItem[]> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      let changed = false;
      for (const item of queue.items) {
        if (recoverInterruptedPipelines(item)) changed = true;
        item.status = deriveQueueStatus(item);
      }
      if (changed) await this.writeQueue(queue);
      return structuredClone(queue.items);
    });
  }

  async enqueue(request: EnqueueEpisodeRequest): Promise<EnqueueEpisodeResult> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      const id = queueId(request.seriesId, request.episodeId);
      const assText = request.payload.assText ?? serializeCues(request.payload);
      const assHash = createHash('sha256').update(assText, 'utf8').digest('hex');
      const subtitleHash = createHash('sha256').update(serializeCues(request.payload), 'utf8').digest('hex');
      const subtitleSetHash = createHash('sha256').update(serializeSubtitleSet(request.payload), 'utf8').digest('hex');
      const subtitleTracks = summarizeSubtitleTracks(request.payload);
      const now = new Date().toISOString();
      const existingIndex = queue.items.findIndex((item) => item.id === id);
      const existing = existingIndex >= 0 ? queue.items[existingIndex] : undefined;
      const payloadEpisodeId = request.payload.playbackInfo.episodeId ?? request.payload.playbackInfo.assetId;
      if (payloadEpisodeId && payloadEpisodeId !== request.episodeId) {
        throw new Error(`Episoden-ID-Konflikt: Queue ${request.episodeId}, Untertitel ${payloadEpisodeId}.`);
      }
      // A browser refresh may change ASS headers or whitespace while all
      // parsed subtitle cues remain identical. Such a refresh must not throw
      // away a completed Luna analysis or interrupt local preloading.
      let existingSubtitleHash = existing?.subtitleHash ?? null;
      let existingSubtitleSetHash = existing?.subtitleSetHash ?? null;
      let existingPayload: BrowserBridgeSubtitlePayload | null = null;
      if (existing && (
        !existingSubtitleHash ||
        !existingSubtitleSetHash ||
        existing.subtitleLanguage == null ||
        existing.subtitleFormat == null
      )) {
        existingPayload = await this.readPayload(existing.id).catch(() => null);
        if (existingPayload) {
          existingSubtitleHash = createHash('sha256').update(serializeCues(existingPayload), 'utf8').digest('hex');
          existingSubtitleSetHash = createHash('sha256').update(serializeSubtitleSet(existingPayload), 'utf8').digest('hex');
        }
      }
      const existingLanguage = normalizeSubtitleLanguage(
        existing?.subtitleLanguage ?? existingPayload?.playbackInfo.subtitleLanguage
      );
      const incomingLanguage = normalizeSubtitleLanguage(request.payload.playbackInfo.subtitleLanguage);
      const existingFormat = (existing?.subtitleFormat ?? existingPayload?.playbackInfo.subtitleFormat)?.trim().toLowerCase();
      const incomingFormat = request.payload.playbackInfo.subtitleFormat.trim().toLowerCase();
      const sourceTrackChanged = Boolean(existing && (
        (existingLanguage && existingLanguage !== incomingLanguage) ||
        (existingFormat && existingFormat !== incomingFormat)
      ));
      const contentChanged = !existing || sourceTrackChanged || (
        existingSubtitleHash ? existingSubtitleHash !== subtitleHash : existing.assHash !== assHash
      ) || Boolean(existingSubtitleSetHash && existingSubtitleSetHash !== subtitleSetHash)
        || (!existingSubtitleSetHash && subtitleTracks.length > 1);
      // A running job owns an immutable episode snapshot. Once all workers have
      // yielded, however, a genuinely different cue set must invalidate the old
      // result. Treating every analysed episode as permanently locked made a
      // corrected subtitle response look like a cache hit forever.
      const preserveExistingWork = Boolean(existing && (
        Object.values(existing.pipelines).some((pipeline) => pipeline.state === 'in_progress')
      ));
      const changed = !existing || (contentChanged && !preserveExistingWork);
      if (
        existing &&
        changed &&
        existing.episodeNumber &&
        request.payload.playbackInfo.episodeNumber &&
        existing.episodeNumber !== request.payload.playbackInfo.episodeNumber
      ) {
        throw new Error(
          `Episoden-ID-Konflikt für ${request.episodeId}: Folge ${existing.episodeNumber} darf nicht mit Folge ${request.payload.playbackInfo.episodeNumber} überschrieben werden.`
        );
      }
      // Once a route identity has metadata, later SPA/network events may only
      // fill gaps. They must never rename an existing episode entry.
      const episodeNumber = existing?.episodeNumber ?? request.payload.playbackInfo.episodeNumber ?? null;
      const episodeTitle = existing?.episodeTitle ?? request.payload.playbackInfo.episodeTitle ?? null;
      const animeName = existing?.animeName ?? request.animeName;
      const item: EpisodeQueueItem = changed
        ? {
            id,
            seriesId: request.seriesId,
            episodeId: request.episodeId,
            animeName,
            episodeNumber,
            episodeTitle,
            assFileName: request.assFileName,
            assHash,
            subtitleLanguage: request.payload.playbackInfo.subtitleLanguage,
            subtitleFormat: request.payload.playbackInfo.subtitleFormat,
            subtitleHash,
            subtitleSetHash,
            subtitleTracks,
            status: 'waiting',
            processedSubtitles: 0,
            totalSubtitles: request.payload.cues.length,
            progress: 0,
            analysisHash: null,
            analysisResponseJson: null,
            analysis: null,
            preparationStatus: null,
            pipelines: createPipelineStatuses(now),
            error: null,
            createdAt: existing?.createdAt ?? now,
            updatedAt: now,
            lastProcessedAt: null
          }
        : {
            ...existing,
            animeName,
            episodeNumber,
            episodeTitle,
            assFileName: preserveExistingWork ? existing.assFileName : request.assFileName || existing.assFileName,
            assHash: preserveExistingWork ? existing.assHash : assHash,
            subtitleLanguage: preserveExistingWork
              ? existing.subtitleLanguage ?? existingLanguage ?? null
              : request.payload.playbackInfo.subtitleLanguage,
            subtitleFormat: preserveExistingWork
              ? existing.subtitleFormat ?? existingFormat ?? null
              : request.payload.playbackInfo.subtitleFormat,
            subtitleHash: preserveExistingWork ? existing.subtitleHash ?? existingSubtitleHash : subtitleHash,
            subtitleSetHash: preserveExistingWork ? existing.subtitleSetHash ?? existingSubtitleSetHash : subtitleSetHash,
            subtitleTracks: preserveExistingWork ? existing.subtitleTracks ?? subtitleTracks : subtitleTracks,
            totalSubtitles: existing.totalSubtitles || request.payload.cues.length,
            updatedAt: now
          };

      if (existingIndex >= 0) queue.items[existingIndex] = item;
      else queue.items.push(item);
      if (!preserveExistingWork) {
        await this.writeEpisodeFiles(id, request.payload, assText);
      }
      await this.writeQueue(queue);
      return {
        item: structuredClone(item),
        changed,
        previousAnalysisHash: changed ? existing?.analysisHash ?? null : null
      };
    });
  }

  async claimNext(seriesId?: string, episodeId?: string): Promise<EpisodeQueueEntry | null> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      // The currently open episode wins even over older waiting episodes of
      // the same anime. This is important when the user explicitly interrupts
      // background work to start playback of a newly opened episode.
      const item = queue.items.find((candidate) =>
        candidate.status === 'waiting' && candidate.seriesId === seriesId && candidate.episodeId === episodeId
      )
        ?? queue.items.find((candidate) => candidate.status === 'waiting' && candidate.seriesId === seriesId)
        ?? queue.items.find((candidate) => candidate.status === 'waiting');
      if (!item) return null;
      let payload: BrowserBridgeSubtitlePayload;
      try {
        payload = await this.readPayload(item.id);
      } catch (error) {
        item.status = 'error';
        item.error = `Gespeicherte ASS-Daten fehlen: ${error instanceof Error ? error.message : String(error)}`;
        item.updatedAt = new Date().toISOString();
        await this.writeQueue(queue);
        return null;
      }
      item.status = 'processing';
      item.error = null;
      item.updatedAt = new Date().toISOString();
      item.lastProcessedAt = item.updatedAt;
      await this.writeQueue(queue);
      return { item: structuredClone(item), payload };
    });
  }

  async claimNextPipeline(
    pipeline: EpisodePipeline,
    jobId: string,
    seriesId?: string,
    episodeId?: string
  ): Promise<EpisodeQueueEntry | null> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      const candidates = queue.items.filter((item) => pipelineEligible(item, pipeline));
      const currentEpisode = queue.items.find((candidate) =>
        candidate.seriesId === seriesId && candidate.episodeId === episodeId
      );
      const item = candidates.find((candidate) => candidate.seriesId === seriesId && candidate.episodeId === episodeId)
        ?? candidates
          .filter((candidate) => candidate.seriesId === seriesId)
          .sort((left, right) => compareEpisodesFromCurrent(left, right, currentEpisode))[0]
        ?? candidates.sort(compareEpisodes)[0];
      if (!item) return null;
      let payload: BrowserBridgeSubtitlePayload;
      try {
        payload = await this.readPayload(item.id);
      } catch (error) {
        const current = item.pipelines[pipeline];
        item.pipelines[pipeline] = {
          ...current,
          state: 'failed',
          error: `Gespeicherte ASS-Daten fehlen: ${error instanceof Error ? error.message : String(error)}`,
          jobId: null,
          updatedAt: new Date().toISOString()
        };
        item.status = deriveQueueStatus(item);
        item.error = item.pipelines[pipeline].error;
        item.updatedAt = item.pipelines[pipeline].updatedAt;
        await this.writeQueue(queue);
        return null;
      }
      const now = new Date().toISOString();
      const current = item.pipelines[pipeline];
      item.pipelines[pipeline] = {
        ...current,
        state: 'in_progress',
        error: null,
        jobId,
        startedAt: now,
        elapsedMs: elapsedMsAt(current, now),
        updatedAt: now
      };
      item.status = deriveQueueStatus(item);
      item.error = null;
      item.updatedAt = now;
      item.lastProcessedAt = now;
      await this.writeQueue(queue);
      return { item: structuredClone(item), payload };
    });
  }

  async updatePipeline(
    id: string,
    pipeline: EpisodePipeline,
    jobId: string,
    patch: EpisodePipelineUpdate
  ): Promise<EpisodeQueueItem | null> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      const item = queue.items.find((candidate) => candidate.id === id);
      if (!item || item.pipelines[pipeline].jobId !== jobId) return null;
      const current = item.pipelines[pipeline];
      const totalUnits = Math.max(0, patch.totalUnits ?? current.totalUnits);
      const completedUnits = Math.min(totalUnits, Math.max(0, patch.completedUnits ?? current.completedUnits));
      const requestedState = patch.state ?? current.state;
      const state = requestedState === 'completed' && completedUnits < totalUnits
        ? (completedUnits > 0 ? 'partial' : 'not_started')
        : requestedState;
      const now = new Date().toISOString();
      const staysActive = state === 'in_progress';
      item.pipelines[pipeline] = {
        ...current,
        ...patch,
        state,
        completedUnits,
        totalUnits,
        jobId: state === 'in_progress' ? jobId : null,
        startedAt: staysActive ? current.startedAt ?? now : null,
        elapsedMs: staysActive ? current.elapsedMs : elapsedMsAt(current, now),
        updatedAt: now
      };
      item.status = deriveQueueStatus(item);
      item.error = item.pipelines.analysis.error ?? item.pipelines.qwen.error ?? item.pipelines.supertonic.error;
      item.updatedAt = now;
      item.lastProcessedAt = now;
      await this.writeQueue(queue);
      return structuredClone(item);
    });
  }

  async commitPipelineResult<T>(
    id: string,
    pipeline: EpisodePipeline,
    jobId: string,
    commit: () => Promise<T>
  ): Promise<T | null> {
    return this.exclusive(async () => {
      const item = (await this.readQueue()).items.find((candidate) => candidate.id === id);
      if (!item || item.pipelines[pipeline].jobId !== jobId || item.pipelines[pipeline].state !== 'in_progress') {
        return null;
      }
      // Keep queue ownership locked until the artifact is durable. A reset or
      // episode switch can therefore never race between the ownership check
      // and the manifest write and resurrect stale audio.
      return commit();
    });
  }

  async resetPipelines(
    id: string,
    pipelines: EpisodePipeline[],
    preserveProgress = false
  ): Promise<EpisodeQueueItem | null> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      const item = queue.items.find((candidate) => candidate.id === id);
      if (!item) return null;
      const now = new Date().toISOString();
      for (const pipeline of pipelines) {
        const current = item.pipelines[pipeline];
        item.pipelines[pipeline] = preserveProgress
          ? {
              ...current,
              state: current.completedUnits > 0 ? 'partial' : 'not_started',
              error: null,
              jobId: null,
              startedAt: null,
              elapsedMs: elapsedMsAt(current, now),
              updatedAt: now
            }
          : createPipelineStatus(now);
      }
      item.status = deriveQueueStatus(item);
      item.error = null;
      item.updatedAt = now;
      await this.writeQueue(queue);
      return structuredClone(item);
    });
  }

  async recoverPipelineJobs(): Promise<EpisodeQueueItem[]> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      let changed = false;
      for (const item of queue.items) {
        if (recoverInterruptedPipelines(item)) changed = true;
        item.status = deriveQueueStatus(item);
      }
      if (changed) await this.writeQueue(queue);
      return structuredClone(queue.items);
    });
  }

  async get(id: string): Promise<EpisodeQueueEntry | null> {
    return this.exclusive(async () => {
      const item = (await this.readQueue()).items.find((candidate) => candidate.id === id);
      return item ? { item: structuredClone(item), payload: await this.readPayload(item.id) } : null;
    });
  }

  async update(id: string, patch: EpisodeQueueUpdate): Promise<EpisodeQueueItem | null> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      const index = queue.items.findIndex((candidate) => candidate.id === id);
      if (index < 0) return null;
      const current = queue.items[index]!;
      const totalSubtitles = Math.max(0, patch.totalSubtitles ?? current.totalSubtitles);
      const processedSubtitles = Math.min(totalSubtitles, Math.max(0, patch.processedSubtitles ?? current.processedSubtitles));
      const next: EpisodeQueueItem = {
        ...current,
        ...patch,
        // Episode metadata becomes immutable once known. Late analysis or DOM
        // events may fill gaps, but must never rename an existing queue entry.
        episodeNumber: current.episodeNumber ?? patch.episodeNumber ?? null,
        episodeTitle: current.episodeTitle ?? patch.episodeTitle ?? null,
        totalSubtitles,
        processedSubtitles,
        progress: Math.min(100, Math.max(0, patch.progress ?? current.progress)),
        updatedAt: new Date().toISOString()
      };
      queue.items[index] = next;
      await this.writeQueue(queue);
      return structuredClone(next);
    });
  }

  async delete(id: string): Promise<EpisodeQueueItem | null> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      const index = queue.items.findIndex((candidate) => candidate.id === id);
      if (index < 0) return null;
      const [item] = queue.items.splice(index, 1);
      await this.writeQueue(queue);
      if (item && /^[a-f0-9]{24}$/.test(item.id)) {
        await rm(this.episodeDir(item.id), { recursive: true, force: true });
      }
      return item ? structuredClone(item) : null;
    });
  }

  async deleteSeries(seriesId: string): Promise<EpisodeQueueItem[]> {
    return this.exclusive(async () => {
      const queue = await this.readQueue();
      const deleted = queue.items.filter((item) => item.seriesId === seriesId);
      if (deleted.length === 0) return [];
      queue.items = queue.items.filter((item) => item.seriesId !== seriesId);
      await this.writeQueue(queue);
      await Promise.all(deleted.map((item) =>
        /^[a-f0-9]{24}$/.test(item.id)
          ? rm(this.episodeDir(item.id), { recursive: true, force: true })
          : Promise.resolve()
      ));
      return structuredClone(deleted);
    });
  }

  private async readQueue(): Promise<QueueFile> {
    try {
      return await readQueueFile(this.indexPath);
    } catch (primaryError) {
      try {
        const backup = await readQueueFile(this.indexPath + '.bak');
        await atomicWriteJson(this.indexPath, backup);
        return backup;
      } catch {
        if (isMissingFileError(primaryError)) return { schemaVersion: 1, items: [] };
        throw new Error(
          `Die persistente Episoden-Queue ist beschädigt und konnte nicht aus der Sicherung wiederhergestellt werden: ${
            primaryError instanceof Error ? primaryError.message : String(primaryError)
          }`
        );
      }
    }
  }

  private async writeQueue(queue: QueueFile): Promise<void> {
    try {
      await readQueueFile(this.indexPath);
      await copyFile(this.indexPath, this.indexPath + '.bak');
    } catch (error) {
      if (!isMissingFileError(error)) {
        // Never replace the last known-good backup with a malformed primary.
      }
    }
    await atomicWriteJson(this.indexPath, queue);
  }

  private async writeEpisodeFiles(id: string, payload: BrowserBridgeSubtitlePayload, assText: string): Promise<void> {
    const directory = this.episodeDir(id);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, 'subtitles.ass'), assText, 'utf8');
    const tracks = subtitleTracksFromPayload(payload);
    const trackDirectory = path.join(directory, 'subtitles');
    await mkdir(trackDirectory, { recursive: true });
    await Promise.all(tracks.map((track, index) =>
      writeFile(path.join(trackDirectory, subtitleTrackFileName(track, index)), track.assText ?? serializeTrackAsAss(track), 'utf8')
    ));
    const persistedPayload = {
      ...payload,
      assText: undefined,
      subtitleTracks: tracks.map((track) => ({ ...track, assText: undefined }))
    };
    await atomicWriteJson(path.join(directory, 'payload.json'), persistedPayload);
  }

  private async readPayload(id: string): Promise<BrowserBridgeSubtitlePayload> {
    if (!/^[a-f0-9]{24}$/.test(id)) throw new Error('Ungültige Queue-ID.');
    const directory = this.episodeDir(id);
    const payload = JSON.parse(await readFile(path.join(directory, 'payload.json'), 'utf8')) as BrowserBridgeSubtitlePayload;
    payload.assText = await readFile(path.join(directory, 'subtitles.ass'), 'utf8');
    if (payload.subtitleTracks?.length) {
      payload.subtitleTracks = await Promise.all(payload.subtitleTracks.map(async (track, index) => ({
        ...track,
        assText: await readFile(path.join(directory, 'subtitles', subtitleTrackFileName(track, index)), 'utf8')
          .catch(() => track.url === payload.playbackInfo.subtitleUrl ? payload.assText : undefined)
      })));
    }
    return payload;
  }

  private episodeDir(id: string): string {
    return path.join(this.root, 'episodes', id);
  }

  private async exclusive<T>(task: () => Promise<T>): Promise<T> {
    const running = this.operation.then(task, task);
    this.operation = running.then(() => undefined, () => undefined);
    return running;
  }
}

function queueId(seriesId: string, episodeId: string): string {
  return createHash('sha256').update(`${seriesId}\n${episodeId}`, 'utf8').digest('hex').slice(0, 24);
}

function serializeCues(payload: BrowserBridgeSubtitlePayload): string {
  return payload.cues.map((cue) => `${cue.startMs}\t${cue.endMs}\t${cue.style}\t${cue.name ?? ''}\t${cue.text}`).join('\n');
}

function subtitleTracksFromPayload(payload: BrowserBridgeSubtitlePayload): BrowserBridgeSubtitleTrack[] {
  if (payload.subtitleTracks?.length) return payload.subtitleTracks;
  return [{
    language: payload.playbackInfo.subtitleLanguage,
    format: payload.playbackInfo.subtitleFormat,
    url: payload.playbackInfo.subtitleUrl,
    cues: payload.cues,
    namedCueCount: payload.cues.filter(hasExplicitAssSpeakerName).length,
    ...(payload.assText ? { assText: payload.assText } : {})
  }];
}

function serializeSubtitleSet(payload: BrowserBridgeSubtitlePayload): string {
  return subtitleTracksFromPayload(payload)
    .map((track) => `${normalizeSubtitleLanguage(track.language)}\t${track.format.trim().toLowerCase()}\n${
      track.cues.map((cue) => `${cue.startMs}\t${cue.endMs}\t${cue.style}\t${cue.name ?? ''}\t${cue.text}`).join('\n')
    }`)
    .sort()
    .join('\n---track---\n');
}

function summarizeSubtitleTracks(payload: BrowserBridgeSubtitlePayload): EpisodeSubtitleTrackSummary[] {
  return subtitleTracksFromPayload(payload).map((track) => ({
    language: normalizeSubtitleLanguage(track.language) || track.language,
    format: track.format.toLowerCase(),
    cueCount: track.cues.length,
    namedCueCount: track.namedCueCount,
    primary: track.url === payload.playbackInfo.subtitleUrl
  }));
}

function subtitleTrackFileName(track: BrowserBridgeSubtitleTrack, index: number): string {
  const language = (normalizeSubtitleLanguage(track.language) ?? track.language)
    .replace(/[^a-z0-9-]+/gi, '-')
    .replace(/^-+|-+$/g, '') || 'unknown';
  return `${String(index + 1).padStart(2, '0')}-${language}.ass`;
}

function serializeTrackAsAss(track: BrowserBridgeSubtitleTrack): string {
  const timecode = (milliseconds: number): string => {
    const centiseconds = Math.max(0, Math.round(milliseconds / 10));
    const hours = Math.floor(centiseconds / 360_000);
    const minutes = Math.floor(centiseconds / 6_000) % 60;
    const seconds = Math.floor(centiseconds / 100) % 60;
    const fraction = centiseconds % 100;
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(fraction).padStart(2, '0')}`;
  };
  return [
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...track.cues.map((cue) => `Dialogue: 0,${timecode(cue.startMs)},${timecode(cue.endMs)},${cue.style},${cue.name ?? ''},0,0,0,,${cue.text}`)
  ].join('\n');
}

function createPipelineStatus(now: string): EpisodePipelineStatus {
  return {
    state: 'not_started', completedUnits: 0, totalUnits: 0, error: null, jobId: null,
    startedAt: null, elapsedMs: 0, updatedAt: now
  };
}

function elapsedMsAt(status: EpisodePipelineStatus, endedAt: string): number {
  const base = Math.max(0, Number(status.elapsedMs) || 0);
  if (!status.startedAt) return base;
  const startedMs = Date.parse(status.startedAt);
  const endedMs = Date.parse(endedAt);
  if (!Number.isFinite(startedMs) || !Number.isFinite(endedMs)) return base;
  return base + Math.max(0, endedMs - startedMs);
}

function normalizeQueueItem(item: EpisodeQueueItem): EpisodeQueueItem {
  const hadPipelines = Boolean((item as EpisodeQueueItem & { pipelines?: EpisodePipelineStatuses }).pipelines);
  const normalized: EpisodeQueueItem = {
    ...item,
    subtitleHash: item.subtitleHash ?? null,
    subtitleSetHash: item.subtitleSetHash ?? null,
    subtitleTracks: item.subtitleTracks ?? (item.subtitleLanguage
      ? [{
          language: normalizeSubtitleLanguage(item.subtitleLanguage) ?? item.subtitleLanguage,
          format: item.subtitleFormat ?? 'ass',
          cueCount: item.totalSubtitles,
          namedCueCount: 0,
          primary: true
        }]
      : []),
    subtitleLanguage: item.subtitleLanguage ?? null,
    subtitleFormat: item.subtitleFormat ?? null,
    preparationStatus: item.preparationStatus ?? null,
    pipelines: normalizePipelineStatuses(item)
  };
  if (!hadPipelines) normalized.status = deriveQueueStatus(normalized);
  return normalized;
}

function createPipelineStatuses(now: string): EpisodePipelineStatuses {
  return {
    analysis: createPipelineStatus(now),
    qwen: createPipelineStatus(now),
    supertonic: createPipelineStatus(now)
  };
}

function normalizePipelineStatuses(item: EpisodeQueueItem): EpisodePipelineStatuses {
  const stored = (item as EpisodeQueueItem & { pipelines?: Partial<EpisodePipelineStatuses> }).pipelines;
  const fromPreload = (engine: 'qwen' | 'supertonic'): EpisodePipelineStatus => {
    const preload = engine === 'qwen' ? item.preparationStatus?.qwenPreload : item.preparationStatus?.supertonicPreload;
    const fallback = createPipelineStatus(item.updatedAt);
    if (!preload) return fallback;
    const state: EpisodePipelineStatus['state'] = preload.state === 'disabled'
      ? 'disabled'
      : preload.state === 'complete' && preload.completedLines >= preload.totalLines
        ? 'completed'
        : preload.state === 'error'
          ? 'failed'
          : preload.completedLines > 0 ? 'partial' : 'not_started';
    return {
      state,
      completedUnits: Math.max(0, preload.completedLines),
      totalUnits: Math.max(0, preload.totalLines),
      error: preload.error,
      jobId: null,
      startedAt: null,
      elapsedMs: 0,
      updatedAt: item.updatedAt
    };
  };
  const analysisFallback: EpisodePipelineStatus = item.analysis
    ? {
        state: 'completed', completedUnits: 2, totalUnits: 2, error: null, jobId: null,
        startedAt: null, elapsedMs: 0, updatedAt: item.lastProcessedAt ?? item.updatedAt
      }
    : createPipelineStatus(item.updatedAt);
  const normalize = (value: EpisodePipelineStatus | undefined, fallback: EpisodePipelineStatus): EpisodePipelineStatus => {
    if (!value) return fallback;
    const totalUnits = Math.max(0, value.totalUnits);
    const completedUnits = Math.min(totalUnits, Math.max(0, value.completedUnits));
    const state = value.state === 'completed' && completedUnits < totalUnits
      ? (completedUnits > 0 ? 'partial' : 'not_started')
      : value.state === 'partial' && completedUnits === 0
        ? 'not_started'
        : value.state;
    return {
      state,
      completedUnits,
      totalUnits,
      error: value.error ?? null,
      jobId: state === 'in_progress' ? value.jobId ?? null : null,
      startedAt: state === 'in_progress' ? value.startedAt ?? value.updatedAt : null,
      elapsedMs: Math.max(0, Number(value.elapsedMs) || 0),
      updatedAt: value.updatedAt || item.updatedAt
    };
  };
  return {
    analysis: normalize(stored?.analysis, analysisFallback),
    qwen: normalize(stored?.qwen, fromPreload('qwen')),
    supertonic: normalize(stored?.supertonic, fromPreload('supertonic'))
  };
}

function recoverInterruptedPipelines(item: EpisodeQueueItem): boolean {
  item.pipelines = normalizePipelineStatuses(item);
  let changed = false;
  for (const pipeline of ['analysis', 'qwen', 'supertonic'] as const) {
    const current = item.pipelines[pipeline];
    if (current.state !== 'in_progress') continue;
    const now = new Date().toISOString();
    item.pipelines[pipeline] = {
      ...current,
      state: current.completedUnits > 0 ? 'partial' : 'not_started',
      jobId: null,
      error: null,
      startedAt: null,
      elapsedMs: elapsedMsAt(current, now),
      updatedAt: now
    };
    changed = true;
  }
  const hasCompleteAnalysis = Boolean(
    item.analysis &&
    item.analysis.schemaVersion === EPISODE_ANALYSIS_SCHEMA_VERSION &&
    item.analysisHash &&
    /^[a-f0-9]{64}$/.test(item.analysisHash)
  );
  const analysis = item.pipelines.analysis;
  if (hasCompleteAnalysis && analysis.state !== 'completed') {
    item.pipelines.analysis = {
      ...analysis,
      state: 'completed',
      completedUnits: 2,
      totalUnits: 2,
      error: null,
      jobId: null,
      updatedAt: new Date().toISOString()
    };
    changed = true;
  } else if (!hasCompleteAnalysis && analysis.state === 'completed') {
    item.pipelines.analysis = {
      ...analysis,
      state: analysis.completedUnits > 0 ? 'partial' : 'not_started',
      jobId: null,
      updatedAt: new Date().toISOString()
    };
    changed = true;
  }
  return changed;
}

function pipelineEligible(item: EpisodeQueueItem, pipeline: EpisodePipeline): boolean {
  const status = item.pipelines[pipeline];
  if (status.state !== 'not_started' && status.state !== 'partial') return false;
  const hasCompleteAnalysis = Boolean(
    item.analysis &&
    item.analysis.schemaVersion === EPISODE_ANALYSIS_SCHEMA_VERSION &&
    item.analysisHash &&
    /^[a-f0-9]{64}$/.test(item.analysisHash)
  );
  return pipeline === 'analysis' ? !hasCompleteAnalysis : hasCompleteAnalysis;
}

function deriveQueueStatus(item: EpisodeQueueItem): EpisodeQueueItem['status'] {
  const pipelines = item.pipelines;
  if (Object.values(pipelines).some((pipeline) => pipeline.state === 'in_progress')) return 'processing';
  if (Object.values(pipelines).some((pipeline) => pipeline.state === 'failed')) return 'error';
  if (pipelines.analysis.state !== 'completed') return 'waiting';
  const terminal = (pipeline: EpisodePipelineStatus): boolean => pipeline.state === 'completed' || pipeline.state === 'disabled';
  return terminal(pipelines.qwen) && terminal(pipelines.supertonic) ? 'ready' : 'waiting';
}

function compareEpisodes(left: EpisodeQueueItem, right: EpisodeQueueItem): number {
  if (left.seriesId !== right.seriesId) return left.createdAt.localeCompare(right.createdAt);
  const leftNumber = parseEpisodeNumber(left.episodeNumber);
  const rightNumber = parseEpisodeNumber(right.episodeNumber);
  if (leftNumber !== null && rightNumber !== null && leftNumber !== rightNumber) return leftNumber - rightNumber;
  return left.createdAt.localeCompare(right.createdAt);
}

function compareEpisodesFromCurrent(
  left: EpisodeQueueItem,
  right: EpisodeQueueItem,
  current: EpisodeQueueItem | undefined
): number {
  const currentNumber = parseEpisodeNumber(current?.episodeNumber);
  const leftNumber = parseEpisodeNumber(left.episodeNumber);
  const rightNumber = parseEpisodeNumber(right.episodeNumber);
  if (currentNumber !== null && leftNumber !== null && rightNumber !== null) {
    const rank = (episodeNumber: number): [number, number] => episodeNumber > currentNumber
      ? [0, episodeNumber - currentNumber]
      : [1, currentNumber - episodeNumber];
    const leftRank = rank(leftNumber);
    const rightRank = rank(rightNumber);
    return leftRank[0] - rightRank[0] || leftRank[1] - rightRank[1] || compareEpisodes(left, right);
  }
  return compareEpisodes(left, right);
}

function parseEpisodeNumber(value: string | null | undefined): number | null {
  const numericPart = (value ?? '').replace(',', '.').match(/\d+(?:\.\d+)?/)?.[0];
  const parsed = numericPart === undefined ? Number.NaN : Number.parseFloat(numericPart);
  return Number.isFinite(parsed) ? parsed : null;
}

function repairDuplicateEpisodeMetadata(items: EpisodeQueueItem[]): boolean {
  let changed = false;
  const groups = new Map<string, EpisodeQueueItem[]>();
  for (const item of items) {
    if (!item.episodeNumber) continue;
    const key = `${item.seriesId}\n${item.episodeNumber}`;
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  for (const duplicates of groups.values()) {
    if (duplicates.length < 2) continue;
    const occupied = new Set(items.filter((item) => item.seriesId === duplicates[0]?.seriesId).map((item) => item.episodeNumber));
    for (const item of duplicates) {
      const analysisNumber = item.analysis?.episodeInfo.episodeNumber?.trim();
      const statusLabel = item.preparationStatus?.episodeLabel?.trim();
      const recoveredNumber = [analysisNumber, statusLabel]
        .find((candidate) => candidate && /^\d+(?:[.,]\d+)?$/.test(candidate) && candidate !== item.episodeNumber && !occupied.has(candidate));
      if (!recoveredNumber) continue;
      occupied.add(recoveredNumber);
      item.episodeNumber = recoveredNumber;
      if (analysisNumber === recoveredNumber && item.analysis?.episodeInfo.episodeTitle) {
        item.episodeTitle = item.analysis.episodeInfo.episodeTitle;
      } else {
        // A title copied from the other SPA route is less useful than an empty
        // title; the stable episode number and ASS data remain untouched.
        item.episodeTitle = null;
      }
      item.updatedAt = new Date().toISOString();
      changed = true;
    }
  }
  return changed;
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(value, null, 2), 'utf8');
  await rename(temporaryPath, filePath);
}

async function readQueueFile(filePath: string): Promise<QueueFile> {
  const parsed = JSON.parse(await readFile(filePath, 'utf8')) as QueueFile;
  if (parsed?.schemaVersion !== 1 || !Array.isArray(parsed.items)) {
    throw new Error('Ungültiges Queue-Dateiformat.');
  }
  return { schemaVersion: 1, items: parsed.items.map(normalizeQueueItem) };
}

function isMissingFileError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}
