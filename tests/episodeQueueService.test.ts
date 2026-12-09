import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EpisodeQueueService } from '../src/main/episodeQueueService';
import type { EnqueueEpisodeRequest } from '../src/shared/models/episodeQueue';
import type { EpisodePreparationStatus } from '../src/shared/models/episodePreparation';
import { EPISODE_ANALYSIS_SCHEMA_VERSION } from '../src/shared/models/episodePreparation';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function request(episodeId: string, assText = '[Events]\nDialogue: Folge'): EnqueueEpisodeRequest {
  return {
    seriesId: 'one-piece',
    episodeId,
    animeName: 'One Piece',
    assFileName: `${episodeId}.ass`,
    payload: {
      provider: 'Crunchyroll',
      playbackInfo: {
        episodeId,
        seriesName: 'One Piece',
        episodeNumber: episodeId,
        subtitleLanguage: 'de-DE',
        subtitleFormat: 'ass',
        subtitleUrl: `https://static.crunchyrollcdn.com/${episodeId}.ass`
      },
      cues: [{ startMs: 1000, endMs: 2000, style: 'Default', text: 'Hallo' }],
      loadedAtMs: Date.now(),
      assText
    }
  };
}

function seriesRequest(seriesId: string, episodeId: string): EnqueueEpisodeRequest {
  const value = request(episodeId);
  return {
    ...value,
    seriesId,
    animeName: seriesId,
    payload: {
      ...value.payload,
      playbackInfo: { ...value.payload.playbackInfo, seriesName: seriesId }
    }
  };
}

function runningPreparation(): EpisodePreparationStatus {
  return {
    state: 'rendering',
    subtitleLines: 10,
    charactersTotal: 2,
    voicesPrepared: 1,
    renderedLines: 4,
    supertonicRenderedLines: 6,
    qwenPreload: { state: 'running', completedLines: 4, totalLines: 10, error: null },
    supertonicPreload: { state: 'running', completedLines: 6, totalLines: 10, error: null },
    renderableLines: 10,
    preparedThroughMs: 8_000,
    totalDurationMs: 20_000,
    progress: 40,
    analysisFromCache: false,
    model: 'gpt-5.6-luna',
    usage: null,
    phaseUsage: { characterIdentification: null, speakerAssignment: null, total: null },
    phaseCache: { characterIdentification: false, speakerAssignment: false },
    tokenUsage: null,
    quotaConfirmationRequired: false,
    animeTitle: 'One Piece',
    episodeLabel: '123',
    message: 'Preloading läuft.'
  };
}

describe('EpisodeQueueService', () => {
  it('updates corrected analysis snapshots and rejects stale audio jobs before targeted reanalysis', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-identity-queue-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const { item } = await service.enqueue(request('identity'));
    const analysisHash = 'a'.repeat(64);
    const analysis = {
      schemaVersion: EPISODE_ANALYSIS_SCHEMA_VERSION, seriesId: item.seriesId, episodeId: item.episodeId,
      episodeInfo: { animeTitle: item.animeName, episodeNumber: item.episodeNumber, episodeTitle: item.episodeTitle },
      characters: [], lines: []
    };
    await service.update(item.id, { analysis, analysisHash });
    await service.initialize();
    expect(await service.claimNextPipeline('qwen', 'old-job')).not.toBeNull();
    await service.syncCharacterAnalyses(async () => ({ ...analysis, identityAudioRevision: 'manual-edit' }), item.seriesId, async () => {});
    const staleWrite = vi.fn(async () => true);
    expect(await service.commitPipelineResult(item.id, 'qwen', 'old-job', staleWrite)).toBeNull();
    expect(staleWrite).not.toHaveBeenCalled();
    expect((await service.get(item.id))?.item).toMatchObject({
      analysis: { identityAudioRevision: 'manual-edit' }, pipelines: { qwen: { state: 'not_started' } }
    });
    await service.reanalyzeIdentity(item.id);
    expect((await service.claimNextPipeline('analysis', 'new-job'))?.item).toMatchObject({ analysis: null, analysisHash });
  });

  it('persists every ASS language and exposes compact name metadata', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-multilingual-queue-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const multilingual = request('multi', '[Events]\nGerman raw ASS');
    multilingual.payload.playbackInfo.subtitleTracks = [
      { language: 'de-DE', format: 'ass', url: multilingual.payload.playbackInfo.subtitleUrl },
      { language: 'en-US', format: 'ass', url: 'https://static.crunchyrollcdn.com/multi-en.ass' }
    ];
    multilingual.payload.subtitleTracks = [
      {
        language: 'de-DE', format: 'ass', url: multilingual.payload.playbackInfo.subtitleUrl,
        cues: multilingual.payload.cues, namedCueCount: 0, assText: '[Events]\nGerman raw ASS'
      },
      {
        language: 'en-US', format: 'ass', url: 'https://static.crunchyrollcdn.com/multi-en.ass',
        cues: [{ startMs: 1000, endMs: 2000, style: 'Default', name: 'Luffy', text: 'Hello' }],
        namedCueCount: 1, assText: '[Events]\nEnglish raw ASS with Luffy'
      }
    ];

    const stored = await service.enqueue(multilingual);
    expect(stored.item.subtitleTracks).toEqual([
      { language: 'de-de', format: 'ass', cueCount: 1, namedCueCount: 0, primary: true },
      { language: 'en-us', format: 'ass', cueCount: 1, namedCueCount: 1, primary: false }
    ]);
    const episodeDirectory = path.join(root, 'data', 'episode-queue', 'episodes', stored.item.id);
    expect(await readFile(path.join(episodeDirectory, 'subtitles', '01-de-de.ass'), 'utf8')).toContain('German raw ASS');
    expect(await readFile(path.join(episodeDirectory, 'subtitles', '02-en-us.ass'), 'utf8')).toContain('Luffy');
    const restored = await service.get(stored.item.id);
    expect(restored?.payload.subtitleTracks?.[1]?.assText).toContain('English raw ASS');
  });

  it('invalidates an existing analysis when only multilingual speaker evidence changes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-multilingual-change-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const multilingual = request('multi-change');
    const englishUrl = 'https://static.crunchyrollcdn.com/multi-change-en.ass';
    multilingual.payload.playbackInfo.subtitleTracks = [
      { language: 'de-DE', format: 'ass', url: multilingual.payload.playbackInfo.subtitleUrl },
      { language: 'en-US', format: 'ass', url: englishUrl }
    ];
    multilingual.payload.subtitleTracks = [
      { language: 'de-DE', format: 'ass', url: multilingual.payload.playbackInfo.subtitleUrl, cues: multilingual.payload.cues, namedCueCount: 0 },
      { language: 'en-US', format: 'ass', url: englishUrl, cues: [{ startMs: 1000, endMs: 2000, style: 'Default', text: 'Hello' }], namedCueCount: 0 }
    ];
    const initial = await service.enqueue(multilingual);
    await service.update(initial.item.id, { analysisHash: 'a'.repeat(64) });
    const corrected = structuredClone(multilingual);
    corrected.payload.subtitleTracks![1]!.cues[0]!.name = 'Luffy';
    corrected.payload.subtitleTracks![1]!.namedCueCount = 1;

    const changed = await service.enqueue(corrected);

    expect(changed.changed).toBe(true);
    expect(changed.previousAnalysisHash).toBe('a'.repeat(64));
    expect(changed.item.analysisHash).toBeNull();
  });

  it('prioritizes the active anime and deletes all queue files for a series', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-profile-queue-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const onePiece = await service.enqueue(seriesRequest('one-piece', '1'));
    const frieren = await service.enqueue(seriesRequest('frieren', '1'));

    const claimed = await service.claimNext('frieren');
    expect(claimed?.item.id).toBe(frieren.item.id);
    expect((await service.list()).find((item) => item.id === onePiece.item.id)?.status).toBe('waiting');

    const deleted = await service.deleteSeries('frieren');
    expect(deleted.map((item) => item.id)).toEqual([frieren.item.id]);
    expect((await service.list()).map((item) => item.id)).toEqual([onePiece.item.id]);
    await expect(readFile(path.join(root, 'data', 'episode-queue', 'episodes', frieren.item.id, 'subtitles.ass'))).rejects.toThrow();
  });

  it('continues queued work from another anime when the preferred profile has no waiting episode', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-background-queue-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const onePiece = await service.enqueue(seriesRequest('one-piece', '1'));
    await service.enqueue(seriesRequest('frieren', '1'));
    const frieren = await service.claimNext('frieren');
    expect(frieren?.item.seriesId).toBe('frieren');
    await service.update(frieren!.item.id, { status: 'ready' });

    const background = await service.claimNext('frieren');
    expect(background?.item.id).toBe(onePiece.item.id);
    expect(background?.item.seriesId).toBe('one-piece');
  });

  it('prioritizes the currently open episode within the active anime', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-current-episode-priority-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const older = await service.enqueue(request('100'));
    const current = await service.enqueue(request('101'));

    const claimed = await service.claimNext('one-piece', '101');
    expect(claimed?.item.id).toBe(current.item.id);
    expect((await service.list()).find((item) => item.id === older.item.id)?.status).toBe('waiting');
  });

  it('continues with the next future episode after the current episode is complete', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-future-episode-order-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    await Promise.all(['8', '9', '10', '11', '12'].map((episodeId) => service.enqueue(request(episodeId))));
    const current = await service.claimNextPipeline('analysis', 'current-job', 'one-piece', '10');
    expect(current?.item.episodeId).toBe('10');
    await service.update(current!.item.id, {
      analysisHash: 'f'.repeat(64),
      analysis: {
        schemaVersion: 5,
        seriesId: 'one-piece',
        episodeId: '10',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: '10', episodeTitle: null },
        characters: [],
        lines: []
      }
    });
    await service.updatePipeline(current!.item.id, 'analysis', 'current-job', {
      state: 'completed', completedUnits: 2, totalUnits: 2
    });

    const next = await service.claimNextPipeline('analysis', 'next-job', 'one-piece', '10');

    expect(next?.item.episodeId).toBe('11');
  });

  it('orders prefixed episode labels numerically instead of by insertion time', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-prefixed-episode-order-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const currentRequest = request('episode-962');
    currentRequest.payload.playbackInfo.episodeNumber = 'Folge 962';
    const episode964 = request('episode-964');
    episode964.payload.playbackInfo.episodeNumber = 'Folge 964';
    const episode963 = request('episode-963');
    episode963.payload.playbackInfo.episodeNumber = 'Folge 963';

    const current = await service.enqueue(currentRequest);
    await service.enqueue(episode964);
    await service.enqueue(episode963);
    await service.claimNextPipeline('analysis', 'current-job', 'one-piece', 'episode-962');
    await service.update(current.item.id, {
      analysisHash: 'f'.repeat(64),
      analysis: {
        schemaVersion: 5,
        seriesId: 'one-piece',
        episodeId: 'episode-962',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: 'Folge 962', episodeTitle: null },
        characters: [],
        lines: []
      }
    });
    await service.updatePipeline(current.item.id, 'analysis', 'current-job', {
      state: 'completed', completedUnits: 2, totalUnits: 2
    });

    const next = await service.claimNextPipeline('analysis', 'next-job', 'one-piece', 'episode-962');

    expect(next?.item.episodeId).toBe('episode-963');
  });

  it('persists ASS files, queue order and partial progress across restarts', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-queue-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    await service.initialize();

    const first = await service.enqueue(request('123'));
    const second = await service.enqueue(request('124'));
    expect(first.changed).toBe(true);
    expect(second.changed).toBe(true);

    const claimed = await service.claimNext();
    expect(claimed?.item.episodeId).toBe('123');
    expect(claimed?.payload.assText).toContain('Dialogue: Folge');
    await service.update(first.item.id, { processedSubtitles: 1, totalSubtitles: 4, progress: 25 });

    const restarted = new EpisodeQueueService(root);
    const items = await restarted.initialize();
    expect(items.map((item) => item.episodeId)).toEqual(['123', '124']);
    expect(items[0]).toMatchObject({ status: 'waiting', processedSubtitles: 1, totalSubtitles: 4, progress: 25 });

    const storedAss = await readFile(path.join(root, 'data', 'episode-queue', 'episodes', first.item.id, 'subtitles.ass'), 'utf8');
    expect(storedAss).toContain('Dialogue: Folge');
  });

  it('recovers a corrupt queue index from its last known-good backup', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-queue-backup-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const first = await service.enqueue(request('backup-1'));
    await service.enqueue(request('backup-2'));
    await service.update(first.item.id, { progress: 25 });
    const queuePath = path.join(root, 'data', 'episode-queue', 'queue.json');
    await writeFile(queuePath, '{broken', 'utf8');

    const recovered = await new EpisodeQueueService(root).list();

    expect(recovered.map((item) => item.episodeId)).toEqual(['backup-1', 'backup-2']);
    expect(JSON.parse(await readFile(queuePath, 'utf8')).items).toHaveLength(2);
  });

  it('persists per-episode preload state and marks an interrupted worker as resumable', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-preload-state-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const queued = await service.enqueue(request('127'));
    await service.claimNext('one-piece');
    await service.update(queued.item.id, { preparationStatus: runningPreparation() });

    const [restored] = await new EpisodeQueueService(root).initialize();
    expect(restored).toMatchObject({
      seriesId: 'one-piece',
      episodeId: '127',
      status: 'waiting',
      preparationStatus: {
        state: 'queued',
        renderedLines: 4,
        supertonicRenderedLines: 6,
        qwenPreload: { state: 'cancelled', completedLines: 4 },
        supertonicPreload: { state: 'cancelled', completedLines: 6 }
      }
    });
  });

  it('accumulates active pipeline duration across an interrupted preload', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-09-11T10:00:00.000Z'));
      const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-pipeline-duration-'));
      temporaryPaths.push(root);
      const service = new EpisodeQueueService(root);
      const queued = await service.enqueue(request('duration'));
      await service.update(queued.item.id, {
        analysisHash: 'd'.repeat(64),
        analysis: {
          schemaVersion: 5,
          seriesId: 'one-piece',
          episodeId: 'duration',
          episodeInfo: { animeTitle: 'One Piece', episodeNumber: 'duration', episodeTitle: null },
          characters: [],
          lines: []
        }
      });

      const firstRun = await service.claimNextPipeline('qwen', 'qwen-first');
      expect(firstRun?.item.pipelines.qwen.startedAt).toBe('2026-09-11T10:00:00.000Z');
      vi.setSystemTime(new Date('2026-09-11T10:02:00.000Z'));
      await service.updatePipeline(queued.item.id, 'qwen', 'qwen-first', {
        state: 'partial', completedUnits: 4, totalUnits: 10
      });

      const paused = await service.get(queued.item.id);
      expect(paused?.item.pipelines.qwen).toMatchObject({ elapsedMs: 120_000, startedAt: null });

      vi.setSystemTime(new Date('2026-09-11T10:05:00.000Z'));
      await service.claimNextPipeline('qwen', 'qwen-second');
      vi.setSystemTime(new Date('2026-09-11T10:06:30.000Z'));
      await service.updatePipeline(queued.item.id, 'qwen', 'qwen-second', {
        state: 'completed', completedUnits: 10, totalUnits: 10
      });

      const completed = await service.get(queued.item.id);
      expect(completed?.item.pipelines.qwen).toMatchObject({ elapsedMs: 210_000, startedAt: null, state: 'completed' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps episode metadata and payloads isolated during rapid episode switches', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-rapid-switch-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const firstRequest = request('episode-a', '[Events]\nDialogue: Erste Folge');
    firstRequest.payload.playbackInfo.episodeNumber = '101';
    firstRequest.payload.playbackInfo.episodeTitle = 'Erste Folge';
    const secondRequest = request('episode-b', '[Events]\nDialogue: Zweite Folge');
    secondRequest.payload.playbackInfo.episodeNumber = '102';
    secondRequest.payload.playbackInfo.episodeTitle = 'Zweite Folge';

    const [first, second] = await Promise.all([
      service.enqueue(firstRequest),
      service.enqueue(secondRequest)
    ]);
    const claimed = await service.claimNext('one-piece');
    expect(claimed?.item.id).toBe(first.item.id);
    await service.update(first.item.id, { status: 'processing', progress: 35, preparationStatus: runningPreparation() });

    const firstEntry = await service.get(first.item.id);
    const secondEntry = await service.get(second.item.id);
    expect(firstEntry?.item).toMatchObject({ episodeNumber: '101', episodeTitle: 'Erste Folge', progress: 35 });
    expect(firstEntry?.payload.assText).toContain('Erste Folge');
    expect(secondEntry?.item).toMatchObject({ episodeNumber: '102', episodeTitle: 'Zweite Folge', status: 'waiting', progress: 0 });
    expect(secondEntry?.payload.assText).toContain('Zweite Folge');
  });

  it('does not overwrite established metadata with a late conflicting update', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-late-metadata-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const original = request('episode-stable');
    original.payload.playbackInfo.episodeNumber = '200';
    original.payload.playbackInfo.episodeTitle = 'Der richtige Titel';
    const queued = await service.enqueue(original);

    const updated = await service.update(queued.item.id, {
      episodeNumber: '201',
      episodeTitle: 'Titel einer anderen Folge'
    });
    expect(updated).toMatchObject({ episodeNumber: '200', episodeTitle: 'Der richtige Titel' });

    const conflicting = request('episode-stable', '[Events]\nDialogue: Andere Folge');
    conflicting.payload.playbackInfo.episodeNumber = '201';
    conflicting.payload.cues = [{ startMs: 1000, endMs: 2000, style: 'Default', text: 'Andere Folge' }];
    await expect(service.enqueue(conflicting)).rejects.toThrow('Episoden-ID-Konflikt');
    expect((await service.get(queued.item.id))?.payload.assText).toContain('Dialogue: Folge');
  });

  it('does not rename an existing episode when unchanged ASS is detected with late conflicting metadata', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-metadata-repair-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const stale = request('episode-route');
    stale.payload.playbackInfo.episodeNumber = '962';
    stale.payload.playbackInfo.episodeTitle = 'Titel der vorherigen Folge';
    await service.enqueue(stale);

    const corrected = request('episode-route');
    corrected.payload.playbackInfo.episodeNumber = '963';
    corrected.payload.playbackInfo.episodeTitle = 'Der korrekte Titel';
    const refreshed = await service.enqueue(corrected);

    expect(refreshed.changed).toBe(false);
    expect(refreshed.item).toMatchObject({ episodeNumber: '962', episodeTitle: 'Titel der vorherigen Folge' });
  });

  it('repairs a duplicated episode number from the preserved per-episode status', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-duplicate-number-repair-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const firstRequest = request('episode-961');
    firstRequest.payload.playbackInfo.episodeNumber = '962';
    firstRequest.payload.playbackInfo.episodeTitle = 'Falsch kopierter Titel';
    const first = await service.enqueue(firstRequest);
    await service.update(first.item.id, {
      preparationStatus: {
        ...runningPreparation(),
        episodeLabel: '961'
      }
    });
    const secondRequest = request('episode-962');
    secondRequest.payload.playbackInfo.episodeNumber = '962';
    secondRequest.payload.playbackInfo.episodeTitle = 'Die echte Folge 962';
    await service.enqueue(secondRequest);

    const repaired = await service.list();
    expect(repaired.find((item) => item.episodeId === 'episode-961')).toMatchObject({
      episodeNumber: '961',
      episodeTitle: null
    });
    expect(repaired.find((item) => item.episodeId === 'episode-962')).toMatchObject({
      episodeNumber: '962',
      episodeTitle: 'Die echte Folge 962'
    });
  });

  it('repairs duplicated episode numbers from the previously persisted preparation label', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-duplicate-metadata-repair-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const oldPayload = request('episode-961');
    oldPayload.payload.playbackInfo.episodeNumber = '962';
    oldPayload.payload.playbackInfo.episodeTitle = 'Fälschlich kopierter Titel';
    const oldEpisode = await service.enqueue(oldPayload);
    const oldStatus = runningPreparation();
    oldStatus.episodeLabel = '961';
    await service.update(oldEpisode.item.id, { preparationStatus: oldStatus });
    const currentPayload = request('episode-962');
    currentPayload.payload.playbackInfo.episodeNumber = '962';
    await service.enqueue(currentPayload);

    const repaired = await new EpisodeQueueService(root).initialize();
    expect(repaired.find((item) => item.episodeId === 'episode-961')).toMatchObject({
      episodeNumber: '961',
      episodeTitle: null
    });
    expect(repaired.find((item) => item.episodeId === 'episode-962')?.episodeNumber).toBe('962');
  });

  it('keeps a ready unchanged episode and requeues it only when ASS content changes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-queue-change-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const initial = await service.enqueue(request('125'));
    await service.update(initial.item.id, { status: 'ready', processedSubtitles: 1, totalSubtitles: 1, progress: 100 });

    const unchanged = await service.enqueue(request('125'));
    expect(unchanged.changed).toBe(false);
    expect(unchanged.item.status).toBe('ready');

    const changedRequest = request('125', '[Events]\nDialogue: Geändert');
    changedRequest.payload.cues = [{ startMs: 1000, endMs: 2000, style: 'Default', text: 'Geändert' }];
    const changed = await service.enqueue(changedRequest);
    expect(changed.changed).toBe(true);
    expect(changed.item).toMatchObject({ status: 'waiting', processedSubtitles: 0, progress: 0 });

    expect(await service.delete(changed.item.id)).not.toBeNull();
    expect(await service.list()).toEqual([]);
  });

  it('keeps analysis and preload state when a browser refresh changes only raw ASS formatting', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-refresh-safe-queue-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const initial = await service.enqueue(request('refresh-safe', '[Events]\nDialogue: Hallo'));
    await service.update(initial.item.id, {
      status: 'processing',
      analysisHash: 'a'.repeat(64),
      analysis: {
        schemaVersion: 4,
        seriesId: 'one-piece',
        episodeId: 'refresh-safe',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: 'refresh-safe', episodeTitle: null },
        characters: [],
        lines: []
      },
      preparationStatus: runningPreparation()
    });

    const refreshed = await service.enqueue(
      request('refresh-safe', '[Script Info]\nTitle: Neu geladen\n[Events]\nDialogue: Hallo')
    );
    expect(refreshed.changed).toBe(false);
    expect(refreshed.item).toMatchObject({
      status: 'processing',
      analysisHash: 'a'.repeat(64),
      preparationStatus: { state: 'rendering' }
    });
  });

  it('locks the analyzed episode snapshot while preloading even if refreshed cues differ', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-active-preload-refresh-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const initial = await service.enqueue(request('962', '[Events]\nDialogue: Original'));
    await service.update(initial.item.id, {
      analysisHash: 'b'.repeat(64),
      analysis: {
        schemaVersion: 5,
        seriesId: 'one-piece',
        episodeId: '962',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: '962', episodeTitle: null },
        characters: [],
        lines: []
      }
    });
    await service.claimNextPipeline('qwen', 'active-qwen-job', 'one-piece', '962');
    await service.update(initial.item.id, {
      status: 'processing',
      totalSubtitles: 100,
      processedSubtitles: 40,
      progress: 40,
      analysisHash: 'b'.repeat(64),
      analysis: {
        schemaVersion: 4,
        seriesId: 'one-piece',
        episodeId: '962',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: '962', episodeTitle: null },
        characters: [],
        lines: []
      },
      preparationStatus: runningPreparation()
    });
    const originalPayload = await service.get(initial.item.id);
    const refreshedRequest = request('962', '[Events]\nDialogue: Reload-Variante');
    refreshedRequest.payload.cues = [{
      startMs: 1000,
      endMs: 2100,
      style: 'Default',
      text: 'Reload-Variante'
    }];

    const refreshed = await service.enqueue(refreshedRequest);
    expect(refreshed.changed).toBe(false);
    expect(refreshed.previousAnalysisHash).toBeNull();
    expect(refreshed.item).toMatchObject({
      status: 'processing',
      processedSubtitles: 40,
      progress: 40,
      analysisHash: 'b'.repeat(64),
      preparationStatus: { state: 'rendering', renderedLines: 4 }
    });
    expect((await service.get(initial.item.id))?.payload.cues).toEqual(originalPayload?.payload.cues);
  });

  it('invalidates an analysed idle episode when the parsed subtitle content really changes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-corrected-subtitles-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const initial = await service.enqueue(request('corrected', '[Events]\nDialogue: Original'));
    await service.update(initial.item.id, {
      analysisHash: 'c'.repeat(64),
      analysis: {
        schemaVersion: 5,
        seriesId: 'one-piece',
        episodeId: 'corrected',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: 'corrected', episodeTitle: null },
        characters: [],
        lines: []
      }
    });
    const changedRequest = request('corrected', '[Events]\nDialogue: Korrigiert');
    changedRequest.payload.cues = [{ startMs: 1000, endMs: 2000, style: 'Default', text: 'Korrigiert' }];

    const changed = await service.enqueue(changedRequest);

    expect(changed.changed).toBe(true);
    expect(changed.previousAnalysisHash).toBe('c'.repeat(64));
    expect(changed.item).toMatchObject({ analysis: null, analysisHash: null, status: 'waiting' });
    expect((await service.get(initial.item.id))?.payload.cues[0]?.text).toBe('Korrigiert');
  });

  it('invalidates analysed work when the subtitle language changes with identical cues', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-subtitle-language-change-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const initial = await service.enqueue(request('language-change'));
    await service.update(initial.item.id, {
      status: 'ready',
      progress: 100,
      analysisHash: 'f'.repeat(64),
      analysis: {
        schemaVersion: 5,
        seriesId: 'one-piece',
        episodeId: 'language-change',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: 'language-change', episodeTitle: null },
        characters: [],
        lines: []
      },
      preparationStatus: runningPreparation()
    });

    const foreignTrack = request('language-change');
    foreignTrack.payload.playbackInfo.subtitleLanguage = 'en-US';
    foreignTrack.payload.playbackInfo.subtitleUrl = 'https://static.crunchyrollcdn.com/language-change-en.ass';
    const changed = await service.enqueue(foreignTrack);

    expect(changed.changed).toBe(true);
    expect(changed.previousAnalysisHash).toBe('f'.repeat(64));
    expect(changed.item).toMatchObject({
      subtitleLanguage: 'en-US',
      subtitleFormat: 'ass',
      analysis: null,
      analysisHash: null,
      preparationStatus: null,
      status: 'waiting',
      progress: 0
    });
  });

  it('migrates legacy queue track metadata without invalidating the same German subtitles', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-subtitle-language-migration-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const initial = await service.enqueue(request('language-migration'));
    await service.update(initial.item.id, {
      status: 'ready',
      progress: 100,
      analysisHash: 'e'.repeat(64)
    });
    const queuePath = path.join(root, 'data', 'episode-queue', 'queue.json');
    const persisted = JSON.parse(await readFile(queuePath, 'utf8')) as {
      items: Array<Record<string, unknown>>;
    };
    delete persisted.items[0]?.subtitleLanguage;
    delete persisted.items[0]?.subtitleFormat;
    await writeFile(queuePath, JSON.stringify(persisted), 'utf8');

    const restarted = new EpisodeQueueService(root);
    const unchanged = await restarted.enqueue(request('language-migration'));

    expect(unchanged.changed).toBe(false);
    expect(unchanged.previousAnalysisHash).toBeNull();
    expect(unchanged.item).toMatchObject({
      subtitleLanguage: 'de-DE',
      subtitleFormat: 'ass',
      analysisHash: 'e'.repeat(64),
      status: 'ready'
    });
  });

  it('invalidates a persisted episode analysis from the old combined schema', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-queue-schema-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const initial = await service.enqueue(request('126'));
    await service.update(initial.item.id, {
      status: 'ready',
      progress: 100,
      analysisHash: 'a'.repeat(64),
      analysis: {
        schemaVersion: 3,
        seriesId: 'one-piece',
        episodeId: '126',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: '126', episodeTitle: null },
        characters: [],
        lines: []
      }
    });

    const restarted = new EpisodeQueueService(root);
    const [migrated] = await restarted.initialize();
    expect(migrated).toMatchObject({
      status: 'waiting',
      progress: 0,
      analysisHash: null,
      analysis: null
    });
  });

  it('claims analysis, Qwen and Supertonic independently with stale-job protection', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-pipeline-queue-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const queued = await service.enqueue(request('200'));

    const analysisJob = await service.claimNextPipeline('analysis', 'analysis-job', 'one-piece', '200');
    expect(analysisJob?.item.pipelines.analysis).toMatchObject({ state: 'in_progress', jobId: 'analysis-job' });
    expect(await service.claimNextPipeline('analysis', 'duplicate-job', 'one-piece', '200')).toBeNull();
    expect(await service.updatePipeline(queued.item.id, 'analysis', 'stale-job', { state: 'completed' })).toBeNull();

    await service.update(queued.item.id, {
      analysisHash: 'a'.repeat(64),
      analysis: {
        schemaVersion: 5,
        seriesId: 'one-piece',
        episodeId: '200',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: '200', episodeTitle: null },
        characters: [],
        lines: []
      }
    });
    await service.updatePipeline(queued.item.id, 'analysis', 'analysis-job', {
      state: 'completed', completedUnits: 2, totalUnits: 2
    });

    const qwen = await service.claimNextPipeline('qwen', 'qwen-job', 'one-piece', '200');
    const supertonic = await service.claimNextPipeline('supertonic', 'supertonic-job', 'one-piece', '200');
    expect(qwen?.item.id).toBe(queued.item.id);
    expect(supertonic?.item.id).toBe(queued.item.id);
    await service.updatePipeline(queued.item.id, 'qwen', 'qwen-job', {
      state: 'partial', completedUnits: 3, totalUnits: 10
    });
    await service.updatePipeline(queued.item.id, 'supertonic', 'supertonic-job', {
      state: 'completed', completedUnits: 10, totalUnits: 10
    });

    const restored = (await service.list())[0]!;
    expect(restored.pipelines).toMatchObject({
      analysis: { state: 'completed', completedUnits: 2 },
      qwen: { state: 'partial', completedUnits: 3, totalUnits: 10 },
      supertonic: { state: 'completed', completedUnits: 10, totalUnits: 10 }
    });
    expect(restored.status).toBe('waiting');
  });

  it('recovers interrupted pipeline work as partial without losing progress', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-pipeline-recovery-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const queued = await service.enqueue(request('201'));
    const claimed = await service.claimNextPipeline('analysis', 'analysis-job', 'one-piece', '201');
    expect(claimed).not.toBeNull();
    await service.updatePipeline(queued.item.id, 'analysis', 'analysis-job', {
      state: 'in_progress', completedUnits: 1, totalUnits: 2
    });

    const [recovered] = await new EpisodeQueueService(root).recoverInProgressPipelines();
    expect(recovered?.pipelines.analysis).toMatchObject({
      state: 'partial', completedUnits: 1, totalUnits: 2, jobId: null
    });
    expect(recovered?.status).toBe('waiting');
  });

  it('reconciles a fully persisted analysis after a crash before the pipeline completion update', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-analysis-commit-recovery-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const queued = await service.enqueue(request('202'));
    await service.claimNextPipeline('analysis', 'analysis-job', 'one-piece', '202');
    await service.update(queued.item.id, {
      analysisHash: 'd'.repeat(64),
      analysis: {
        schemaVersion: 5,
        seriesId: 'one-piece',
        episodeId: '202',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: '202', episodeTitle: null },
        characters: [],
        lines: []
      }
    });

    const [recovered] = await new EpisodeQueueService(root).recoverInProgressPipelines();

    expect(recovered?.pipelines.analysis).toMatchObject({
      state: 'completed', completedUnits: 2, totalUnits: 2, jobId: null
    });
    expect(await new EpisodeQueueService(root).claimNextPipeline('analysis', 'duplicate')).toBeNull();
  });

  it('does not accept a completed pipeline state with missing units', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-premature-completion-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const queued = await service.enqueue(request('203'));
    await service.claimNextPipeline('analysis', 'analysis-job', 'one-piece', '203');

    const updated = await service.updatePipeline(queued.item.id, 'analysis', 'analysis-job', {
      state: 'completed', completedUnits: 1, totalUnits: 2
    });

    expect(updated?.pipelines.analysis).toMatchObject({ state: 'partial', completedUnits: 1, totalUnits: 2 });
  });

  it('commits an artifact only while the matching pipeline job still owns the episode', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-owned-artifact-'));
    temporaryPaths.push(root);
    const service = new EpisodeQueueService(root);
    const queued = await service.enqueue(request('204'));
    await service.update(queued.item.id, {
      analysisHash: 'e'.repeat(64),
      analysis: {
        schemaVersion: 5,
        seriesId: 'one-piece',
        episodeId: '204',
        episodeInfo: { animeTitle: 'One Piece', episodeNumber: '204', episodeTitle: null },
        characters: [],
        lines: []
      }
    });
    await service.claimNextPipeline('qwen', 'current-job', 'one-piece', '204');
    const commit = vi.fn(async () => 'stored');

    await expect(service.commitPipelineResult(queued.item.id, 'qwen', 'current-job', commit)).resolves.toBe('stored');
    await service.resetPipelines(queued.item.id, ['qwen']);
    await expect(service.commitPipelineResult(queued.item.id, 'qwen', 'current-job', commit)).resolves.toBeNull();
    expect(commit).toHaveBeenCalledOnce();
  });
});
