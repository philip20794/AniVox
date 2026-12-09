import { mkdir, mkdtemp, readFile, readdir, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { createServer } from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHARACTER_IDENTIFICATION_JSON_SCHEMA,
  CHARACTER_IDENTIFICATION_SYSTEM_PROMPT,
  createAudioCacheKey,
  createEpisodeAnalysisHash,
  DIALOGUE_ANALYSIS_JSON_SCHEMA,
  DIALOGUE_ANALYSIS_SYSTEM_PROMPT,
  DIALOGUE_TRANSLATION_JSON_SCHEMA,
  DIALOGUE_TRANSLATION_SYSTEM_PROMPT,
  EpisodeAnalysisService
} from '../src/main/episodeAnalysisService';
import type {
  AnalyzeEpisodeRequest,
  CharacterAnalysis
} from '../src/shared/models/episodePreparation';
import {
  CHARACTER_REGISTRY_SCHEMA_VERSION,
  EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION,
  EPISODE_ANALYSIS_SCHEMA_VERSION,
  createEpisodeDialogueLines,
  resolveEpisodeLineSpeechText
} from '../src/shared/models/episodePreparation';
import { defaultSubtitleStyleFilterSettings } from '../src/shared/subtitles/styleFilter';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function request(episodeId = 'episode-1'): AnalyzeEpisodeRequest {
  return {
    context: {
      seriesId: 'sample-series',
      seriesName: 'Sample Series',
      episodeId,
      episodeNumber: '1',
      episodeTitle: 'Start',
      fileName: 'sample.ass'
    },
    model: 'gpt-5.6-luna',
    reasoning: 'medium',
    aiEnabled: true,
    allowLowQuota: false,
    tokenPolicy: { dailyLimit: 2_500_000, safetyReserve: 100_000 },
    lines: [
      {
        id: 'line_000001',
        cueIndex: 0,
        startMs: 1000,
        endMs: 2400,
        style: 'Default',
        name: 'Aki',
        originalText: '{\\i1}Hallo,{\\i0}',
        text: 'Hallo,',
        localTypeHint: 'dialogue'
      },
      {
        id: 'line_000002',
        cueIndex: 1,
        startMs: 2450,
        endMs: 3900,
        style: 'Default',
        name: 'Aki',
        originalText: 'wie geht es dir?',
        text: 'wie geht es dir?',
        localTypeHint: 'dialogue'
      }
    ]
  };
}

interface CharacterResponse {
  characters: CharacterAnalysis[];
}

interface DialogueResponse {
  lines: Array<{
    lineId: string;
    speakerId: string | null;
    type: 'dialogue';
    speechGroupId: string | null;
    emotion: 'neutral' | 'happy';
    intensity: number;
    pace?: 'slow' | 'fast';
    volume?: 'whisper' | 'soft' | 'loud' | 'shout';
    germanText?: string;
  }>;
}

function characterResponse(_input: AnalyzeEpisodeRequest, characterId = 'char_aki'): CharacterResponse {
  return {
    characters: [{
      characterId,
      canonicalName: 'Aki',
      aliases: [],
      voiceProfile: {
        gender: 'female',
        apparentAge: 'young_adult',
        pitch: 'medium',
        voiceDescription: 'Young adult female voice with medium pitch, light vocal weight, medium baseline energy, clear timbre and controlled articulation.'
      }
    }]
  };
}

function dialogueResponse(
  input: AnalyzeEpisodeRequest,
  speakerId: string | null = 'char_aki'
): DialogueResponse {
  return {
    lines: input.lines.map((line) => ({
      lineId: line.id,
      speakerId,
      type: 'dialogue',
      speechGroupId: 'group_line_000001',
      emotion: line.id === 'line_000001' ? 'neutral' : 'happy',
      intensity: line.id === 'line_000001' ? 0.2 : 0.4
    }))
  };
}

function twoPhaseApi(
  input: AnalyzeEpisodeRequest,
  character: CharacterResponse = characterResponse(input),
  dialogue: DialogueResponse = dialogueResponse(input)
) {
  return vi.fn(async (params: Record<string, unknown>) => {
    const isCharacters = params.instructions === CHARACTER_IDENTIFICATION_SYSTEM_PROMPT;
    return {
      output_text: JSON.stringify(isCharacters ? character : dialogue),
      usage: isCharacters
        ? { input_tokens: 100, output_tokens: 40, total_tokens: 140 }
        : { input_tokens: 80, output_tokens: 30, total_tokens: 110 }
    };
  });
}

describe('episode preparation input', () => {
  it('creates stable IDs and keeps original plus normalized ASS text', () => {
    const cues = [
      { startMs: 1000, endMs: 2000, style: 'Default', name: 'Aki', text: '{\\i1}Hallo\\NWelt!{\\i0}' },
      { startMs: 3000, endMs: 4000, style: 'OP_Schild', text: 'Titel' }
    ];
    const first = createEpisodeDialogueLines(cues, defaultSubtitleStyleFilterSettings);
    const second = createEpisodeDialogueLines(cues, defaultSubtitleStyleFilterSettings);
    expect(first).toEqual(second);
    expect(first[0]).toMatchObject({ id: 'line_000001', originalText: cues[0]?.text, text: 'Hallo Welt!' });
    expect(first[1]).toMatchObject({ id: 'line_000002', localTypeHint: 'sign' });
  });

  it('invalidates hashes for relevant model and subtitle changes', () => {
    const base = request();
    expect(createEpisodeAnalysisHash(base)).toBe(createEpisodeAnalysisHash(structuredClone(base)));
    expect(createEpisodeAnalysisHash({ ...base, provider: 'ki-api' })).not.toBe(createEpisodeAnalysisHash(base));
    expect(createEpisodeAnalysisHash({ ...base, model: 'different-model' })).not.toBe(createEpisodeAnalysisHash(base));
    expect(createEpisodeAnalysisHash({ ...base, reasoning: 'high' })).not.toBe(createEpisodeAnalysisHash(base));
    expect(createEpisodeAnalysisHash({
      ...base,
      lines: [{ ...base.lines[0]!, text: 'Anderer Text' }, ...base.lines.slice(1)]
    })).not.toBe(createEpisodeAnalysisHash(base));
    expect(createEpisodeAnalysisHash({ ...base, subtitleLanguage: 'de-DE' })).toBe(createEpisodeAnalysisHash(base));
    expect(createEpisodeAnalysisHash({ ...base, subtitleLanguage: 'en-US' })).not.toBe(createEpisodeAnalysisHash(base));
  });

  it('uses translated German text only when analysis provides it', () => {
    const line = request().lines[0]!;
    expect(resolveEpisodeLineSpeechText(line, { germanText: undefined })).toBe(line.text);
    expect(resolveEpisodeLineSpeechText(line, { germanText: '  Guten Morgen.  ' })).toBe('Guten Morgen.');
  });

  it('keeps Qwen/TTS cache keys sensitive to text, speaker and performance', () => {
    const base = {
      text: 'Hallo',
      speakerId: 'char_aki',
      performance: { emotion: 'neutral', intensity: 0.2, pace: 'normal', volume: 'normal' },
      model: 'qwen',
      speed: 1
    };
    expect(createAudioCacheKey(base)).toBe(createAudioCacheKey({ ...base }));
    expect(createAudioCacheKey({ ...base, text: 'Tschüss' })).not.toBe(createAudioCacheKey(base));
    expect(createAudioCacheKey({ ...base, speakerId: 'char_b' })).not.toBe(createAudioCacheKey(base));
    expect(createAudioCacheKey({
      ...base,
      performance: { ...base.performance, emotion: 'sad' }
    })).not.toBe(createAudioCacheKey(base));
  });
});

describe('two-phase OpenAI episode analysis', () => {
  it('loads the installed user-data .env independently of the working directory', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-env-'));
    temporaryPaths.push(root);
    let authorization: string | undefined;
    const server = createServer((req, res) => {
      authorization = req.headers.authorization;
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'test response' } }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing test server address');
      await writeFile(path.join(root, '.env'), `KI_API_KEY=local-test-key\nKI_API_BASE_URL=http://127.0.0.1:${address.port}/v1\n`);
      const service = new EpisodeAnalysisService(root, null);
      const result = await service.analyze({ ...request(), provider: 'ki-api' });
      expect(authorization).toBe('Bearer local-test-key');
      expect(result.error).toContain('test response');
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('uses the custom provider without consuming the OpenAI quota', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-custom-api-'));
    temporaryPaths.push(root);
    const input = { ...request(), provider: 'ki-api' as const, tokenPolicy: { dailyLimit: 0, safetyReserve: 100 } };
    const custom = twoPhaseApi(input);
    const openai = twoPhaseApi(input);
    const service = new EpisodeAnalysisService(root, { create: openai }, undefined, { create: custom });
    const result = await service.analyze(input);
    expect(result.analysis).not.toBeNull();
    expect(result.requiresQuotaConfirmation).toBe(false);
    expect(result.tokenUsage.totalTokens).toBe(0);
    expect(openai).not.toHaveBeenCalled();
    expect(custom).toHaveBeenCalledTimes(2);
    expect(custom.mock.calls[0]![0].model).toBe('ki-api-chat');
  });

  it('reconstructs authoritative episode metadata without asking the AI to repeat it', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-authoritative-metadata-'));
    temporaryPaths.push(root);
    const input = request();
    const service = new EpisodeAnalysisService(root, { create: twoPhaseApi(input) });

    const result = await service.analyze(input);

    expect(result.analysis?.episodeInfo).toEqual({
      animeTitle: input.context.seriesName,
      episodeNumber: input.context.episodeNumber,
      episodeTitle: input.context.episodeTitle
    });
  });

  it('runs character identification first and speaker assignment second with strict schemas', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-two-phase-'));
    temporaryPaths.push(root);
    const input = request();
    input.subtitleLanguage = 'de-DE';
    input.reasoning = 'high';
    const create = twoPhaseApi(input);
    const service = new EpisodeAnalysisService(root, { create });

    const result = await service.analyze(input);

    expect(create).toHaveBeenCalledTimes(2);
    const first = create.mock.calls[0]![0];
    const second = create.mock.calls[1]![0];
    expect(first.instructions).toBe(CHARACTER_IDENTIFICATION_SYSTEM_PROMPT);
    expect(second.instructions).toBe(DIALOGUE_ANALYSIS_SYSTEM_PROMPT);
    expect(first.model).toBe('gpt-5.6-luna');
    expect(second.model).toBe('gpt-5.6-luna');
    expect(first.reasoning).toEqual({ effort: 'high' });
    expect(second.reasoning).toEqual({ effort: 'high' });
    expect(first.tools).toEqual([]);
    expect(second.tools).toEqual([]);

    const firstFormat = (first.text as { format: unknown }).format;
    const secondFormat = (second.text as { format: unknown }).format;
    expect(firstFormat).toMatchObject({
      type: 'json_schema',
      strict: true,
      schema: CHARACTER_IDENTIFICATION_JSON_SCHEMA
    });
    expect(secondFormat).toMatchObject({
      type: 'json_schema',
      strict: true,
      schema: DIALOGUE_ANALYSIS_JSON_SCHEMA
    });
    expect(CHARACTER_IDENTIFICATION_JSON_SCHEMA.properties).not.toHaveProperty('lines');
    expect(Object.keys(CHARACTER_IDENTIFICATION_JSON_SCHEMA.properties)).toEqual(['characters']);
    expect(Object.keys(DIALOGUE_ANALYSIS_JSON_SCHEMA.properties)).toEqual(['lines']);
    const constrainedDialogueSchema = (secondFormat as {
      schema: { properties: { lines: { items: { anyOf: Array<{ properties: { speakerId: { enum: unknown[] } } }> } } } };
    }).schema;
    for (const variant of constrainedDialogueSchema.properties.lines.items.anyOf) {
      expect(variant.properties.speakerId.enum).toEqual(['char_aki', null]);
    }

    const firstInput = JSON.parse(String(first.input)) as Record<string, unknown>;
    const secondInput = JSON.parse(String(second.input)) as {
      episode: { seriesName: string };
      newlyIdentifiedCharacters: Array<{ characterId: string }>;
      knownCharacters: Array<{ characterId: string }>;
      lines: Array<{ id: string; startMs: number; endMs: number; text: string }>;
    };
    expect(firstInput).toHaveProperty('knownCharacters');
    expect(firstInput).toHaveProperty('lines');
    expect(firstInput).not.toHaveProperty('speakerAssignments');
    expect(secondInput.episode.seriesName).toBe('Sample Series');
    expect(secondInput.newlyIdentifiedCharacters.map((entry) => entry.characterId)).toContain('char_aki');
    expect(secondInput.knownCharacters.map((entry) => entry.characterId)).toContain('char_aki');
    expect(secondInput.lines[0]).toMatchObject({
      id: 'line_000001',
      startMs: 1000,
      endMs: 2400,
      text: 'Hallo,'
    });
    expect(result.analysis?.schemaVersion).toBe(EPISODE_ANALYSIS_SCHEMA_VERSION);
    expect(result.analysis?.lines.every((line) => line.germanText === undefined)).toBe(true);
  });

  it('adds multilingual ASS name evidence to both phases without changing the output schema', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-name-evidence-'));
    temporaryPaths.push(root);
    const input = request();
    input.subtitleLanguage = 'de-DE';
    input.subtitleEvidence = {
      mode: 'speaker-names',
      availableLanguages: ['de-de', 'en-us'],
      speakerNameHints: [{
        startMs: 1000,
        endMs: 3900,
        lineIds: ['line_000001', 'line_000002'],
        names: [{ language: 'en-us', name: 'Aki Hayakawa' }]
      }]
    };
    let call = 0;
    const create = vi.fn<(params: Record<string, unknown>) => Promise<{ output_text: string }>>(async () => ({
      output_text: JSON.stringify(call++ === 0 ? characterResponse(input) : dialogueResponse(input))
    }));
    const service = new EpisodeAnalysisService(root, { create });

    const result = await service.analyze(input);

    expect(result.analysis).not.toBeNull();
    expect(create).toHaveBeenCalledTimes(2);
    for (const requestCall of create.mock.calls) {
      const params = requestCall[0] as Record<string, unknown>;
      expect(String(params.instructions)).toContain('multilingual ASS speaker-name evidence');
      expect(JSON.parse(String(params.input))).toMatchObject({ subtitleEvidence: input.subtitleEvidence });
    }
    expect(createEpisodeAnalysisHash(input)).not.toBe(createEpisodeAnalysisHash({ ...input, subtitleEvidence: undefined }));
  });

  it('translates non-German subtitles in phase two and keeps every translation bound to its line ID', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-dialogue-translation-'));
    temporaryPaths.push(root);
    const input = request();
    input.subtitleLanguage = 'en-US';
    input.lines[0]!.text = 'Good morning.';
    input.lines[1]!.text = 'How are you?';
    const dialogue = dialogueResponse(input);
    dialogue.lines[0]!.germanText = 'Guten Morgen.';
    dialogue.lines[1]!.germanText = 'Wie geht es dir?';
    const create = twoPhaseApi(input, characterResponse(input), dialogue);
    const service = new EpisodeAnalysisService(root, { create });

    const result = await service.analyze(input);

    expect(result.analysis?.lines.map(({ lineId, germanText }) => ({ lineId, germanText }))).toEqual([
      { lineId: 'line_000001', germanText: 'Guten Morgen.' },
      { lineId: 'line_000002', germanText: 'Wie geht es dir?' }
    ]);
    const second = create.mock.calls[1]![0];
    expect(second.instructions).toBe(DIALOGUE_TRANSLATION_SYSTEM_PROMPT);
    expect((second.text as { format: { schema: unknown } }).format.schema).toMatchObject(DIALOGUE_TRANSLATION_JSON_SCHEMA);
    expect(JSON.parse(String(second.input))).toMatchObject({
      sourceSubtitleLanguage: 'en-US',
      targetSubtitleLanguage: 'de-DE'
    });
  });

  it('rejects a non-German phase-two response without a line-bound German translation', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-missing-dialogue-translation-'));
    temporaryPaths.push(root);
    const input = { ...request(), subtitleLanguage: 'en-US' };
    const service = new EpisodeAnalysisService(root, { create: twoPhaseApi(input) });

    const result = await service.analyze(input);

    expect(result.analysis).toBeNull();
    expect(result.error).toContain('Episodenanalyse fehlgeschlagen');
  });

  it('instructs Luna to preserve contextual speaker turns and speech groups across subtitle boundaries', () => {
    expect(DIALOGUE_ANALYSIS_SYSTEM_PROMPT).toContain('Do not classify each subtitle line independently.');
    expect(DIALOGUE_ANALYSIS_SYSTEM_PROMPT).toContain('A subtitle boundary alone is never evidence of a speaker change.');
    expect(DIALOGUE_ANALYSIS_SYSTEM_PROMPT).toContain('preceding and following dialogue context');
    expect(DIALOGUE_ANALYSIS_SYSTEM_PROMPT).toContain('including short natural pauses between subtitle entries');
    expect(DIALOGUE_ANALYSIS_SYSTEM_PROMPT).toContain('never acts as a hard boundary on its own');
  });

  it('reports the exact API dispatch and response duration for both phases', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-analysis-timing-'));
    temporaryPaths.push(root);
    const input = request();
    const service = new EpisodeAnalysisService(root, { create: twoPhaseApi(input) });
    const events: Array<{ stage: string; status: string; durationMs?: number | undefined }> = [];

    await service.analyze(input, (event) => events.push({
      stage: event.stage,
      status: event.status,
      durationMs: event.durationMs
    }));

    expect(events.map((event) => `${event.stage}:${event.status}`)).toEqual([
      'character-identification:started',
      'character-identification:request-sent',
      'character-identification:completed',
      'speaker-assignment:started',
      'speaker-assignment:request-sent',
      'speaker-assignment:completed'
    ]);
    expect(events.filter((event) => event.status === 'completed').every((event) =>
      typeof event.durationMs === 'number' && event.durationMs >= 0
    )).toBe(true);
  });

  it('contains no Confidence fields and preserves grouping, performance and stable speakers', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-no-confidence-'));
    temporaryPaths.push(root);
    const input = request();
    const service = new EpisodeAnalysisService(root, { create: twoPhaseApi(input) });
    const result = await service.analyze(input);

    expect(JSON.stringify(result.analysis)).not.toMatch(/confidence/i);
    expect(JSON.stringify(result.registry)).not.toMatch(/confidence/i);
    expect(result.analysis?.lines.map((line) => line.speakerId)).toEqual(['char_aki', 'char_aki']);
    expect(result.analysis?.lines.map((line) => line.speechGroupId)).toEqual([
      'group_line_000001',
      'group_line_000001'
    ]);
    expect(result.analysis?.lines[1]?.performance.emotion).toBe('happy');
    expect(result.rawResponseJson).not.toContain('"performance"');
    expect(result.rawResponseJson).not.toContain('"pace"');
    expect(result.rawResponseJson).not.toContain('"volume"');
  });

  it('downgrades an undefined speaker ID without discarding the episode analysis', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-unknown-speaker-'));
    temporaryPaths.push(root);
    const input = request();
    const service = new EpisodeAnalysisService(root, {
      create: twoPhaseApi(input, characterResponse(input), dialogueResponse(input, 'char_invented'))
    });
    const result = await service.analyze(input);

    expect(result.analysis?.lines.map((line) => line.speakerId)).toEqual([null, null]);
    expect(result.error).toBeNull();
    expect(result.warning).toContain('2 ungültige Sprecher-IDs wurden sicherheitshalber auf unbekannt gesetzt');
    expect(result.registry.characters.some((character) => character.characterId === 'char_invented')).toBe(false);
  });

  it('rejects an incomplete line response before the analysis can be used', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-missing-line-'));
    temporaryPaths.push(root);
    const input = request();
    const partial = dialogueResponse(input);
    partial.lines = partial.lines.slice(0, 1);
    const service = new EpisodeAnalysisService(root, {
      create: twoPhaseApi(input, characterResponse(input), partial)
    });
    const result = await service.analyze(input);

    expect(result.analysis).toBeNull();
    expect(result.error).toContain('1 fehlen');
  });

  it('caches both phases separately and a valid cache prevents all API calls', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-analysis-cache-'));
    temporaryPaths.push(root);
    const input = request();
    const create = twoPhaseApi(input);
    const service = new EpisodeAnalysisService(root, { create });

    const first = await service.analyze(input);
    const second = await service.analyze(input);

    expect(create).toHaveBeenCalledTimes(2);
    expect(first.fromCache).toBe(false);
    expect(second.fromCache).toBe(true);
    expect(second.phaseCache).toEqual({ characterIdentification: true, speakerAssignment: true });
    expect(second.usage).toBeNull();
    const names = await readdir(path.join(root, 'data', 'series', 'sample-series', 'episodes'));
    expect(names.some((name) => name.includes('-characters-'))).toBe(true);
    expect(names.some((name) => name.includes('-dialogue-'))).toBe(true);
  });

  it('reuses analysis 1 when only the analysis 2 cache is missing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-partial-cache-'));
    temporaryPaths.push(root);
    const input = request();
    const create = twoPhaseApi(input);
    const service = new EpisodeAnalysisService(root, { create });
    await service.analyze(input);
    const episodesDir = path.join(root, 'data', 'series', 'sample-series', 'episodes');
    const dialogueFiles = (await readdir(episodesDir)).filter((name) => name.includes('-dialogue-'));
    await Promise.all(dialogueFiles.map((name) => unlink(path.join(episodesDir, name))));

    const second = await service.analyze(input);

    expect(create).toHaveBeenCalledTimes(3);
    expect(create.mock.calls[2]![0].instructions).toBe(DIALOGUE_ANALYSIS_SYSTEM_PROMPT);
    expect(second.phaseCache.characterIdentification).toBe(true);
    expect(second.phaseCache.speakerAssignment).toBe(false);
  });

  it('adds token usage from both requests and keeps the daily total combined', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-token-total-'));
    temporaryPaths.push(root);
    const input = request();
    const service = new EpisodeAnalysisService(root, { create: twoPhaseApi(input) });
    const result = await service.analyze(input);

    expect(result.phaseUsage.characterIdentification).toEqual({
      inputTokens: 100,
      outputTokens: 40,
      totalTokens: 140
    });
    expect(result.phaseUsage.speakerAssignment).toEqual({
      inputTokens: 80,
      outputTokens: 30,
      totalTokens: 110
    });
    expect(result.usage).toEqual({ inputTokens: 180, outputTokens: 70, totalTokens: 250 });
    expect(result.tokenUsage.totalTokens).toBe(250);
    expect(result.tokenUsage.lastEpisodeTokens).toBe(250);
  });

  it('does not call OpenAI when the AI toggle is off', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-ai-off-'));
    temporaryPaths.push(root);
    const input = { ...request(), aiEnabled: false };
    const create = twoPhaseApi(input);
    const service = new EpisodeAnalysisService(root, { create });
    const result = await service.analyze(input);

    expect(create).not.toHaveBeenCalled();
    expect(result.analysis).toBeNull();
    expect(result.error).toBeNull();
    expect(result.tokenUsage.totalTokens).toBe(0);
  });

  it('does not crash or call an API when no key/client is available', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-no-key-'));
    temporaryPaths.push(root);
    const service = new EpisodeAnalysisService(root, null);
    const result = await service.analyze(request());
    expect(result.analysis).toBeNull();
    expect(result.error).toContain('OPENAI_API_KEY');
  });

  it('requires confirmation before the first uncached phase below the safety reserve', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-quota-'));
    temporaryPaths.push(root);
    const input = request();
    input.tokenPolicy = { dailyLimit: 50, safetyReserve: 100 };
    const create = twoPhaseApi(input);
    const service = new EpisodeAnalysisService(root, { create });
    const blocked = await service.analyze(input);
    expect(blocked.requiresQuotaConfirmation).toBe(true);
    expect(create).not.toHaveBeenCalled();

    const allowed = await service.analyze({ ...input, allowLowQuota: true });
    expect(allowed.analysis).not.toBeNull();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('reuses a known character and permanent voice instead of recreating it per episode', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-registry-'));
    temporaryPaths.push(root);
    const firstInput = request('episode-1');
    const secondInput = request('episode-2');
    const firstCharacter = characterResponse(firstInput, 'char_zoro');
    firstCharacter.characters[0]!.canonicalName = 'Roronoa Zoro';
    firstCharacter.characters[0]!.aliases = ['Zoro'];
    const secondCharacter: CharacterResponse = { characters: [] };
    const create = vi.fn(async (params: Record<string, unknown>) => {
      const isCharacters = params.instructions === CHARACTER_IDENTIFICATION_SYSTEM_PROMPT;
      const inputJson = JSON.parse(String(params.input)) as {
        episode?: { episodeId: string };
      };
      const episodeId = inputJson.episode?.episodeId;
      if (isCharacters) {
        return { output_text: JSON.stringify(episodeId === 'episode-1' ? firstCharacter : secondCharacter) };
      }
      const current = episodeId === 'episode-1' ? firstInput : secondInput;
      return { output_text: JSON.stringify(dialogueResponse(current, 'char_zoro')) };
    });
    const service = new EpisodeAnalysisService(root, { create });

    const first = await service.analyze(firstInput);
    const second = await service.analyze(secondInput);

    expect(second.registry.characters).toHaveLength(1);
    expect(second.registry.characters[0]?.characterId).toBe('char_zoro');
    expect(second.registry.characters[0]?.voiceProfile.voiceDescription)
      .toBe(first.registry.characters[0]?.voiceProfile.voiceDescription);
    expect(second.analysis?.lines.every((line) => line.speakerId === 'char_zoro')).toBe(true);
    const secondCharacterInput = JSON.parse(String(create.mock.calls[2]![0].input)) as {
      knownCharacters: Array<{ characterId: string }>;
    };
    expect(secondCharacterInput.knownCharacters.map((entry) => entry.characterId)).toContain('char_zoro');
  });

  it('rejects Confidence fields from a new character response', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-reject-confidence-'));
    temporaryPaths.push(root);
    const input = request();
    const invalid = characterResponse(input) as unknown as Record<string, unknown>;
    const characters = invalid.characters as Array<Record<string, unknown>>;
    characters[0]!.identificationConfidence = 0.9;
    const create = twoPhaseApi(input, invalid as unknown as CharacterResponse);
    const service = new EpisodeAnalysisService(root, { create });
    const result = await service.analyze(input);

    expect(result.analysis).toBeNull();
    expect(result.error).toContain('ungültige oder doppelte Charakterdaten');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('repairs a model speech group that incorrectly spans multiple speakers', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-repair-groups-'));
    temporaryPaths.push(root);
    const input = request();
    const dialogue = dialogueResponse(input);
    dialogue.lines[1]!.speakerId = null;
    const service = new EpisodeAnalysisService(root, { create: twoPhaseApi(input, characterResponse(input), dialogue) });

    const result = await service.analyze(input);

    expect(result.analysis).not.toBeNull();
    expect(result.analysis?.lines.map((line) => line.speechGroupId)).toEqual([null, null]);
    expect(result.warning).toContain('fehlerhafte Sprechgruppen');
  });

  it('aborts an in-flight model request when the episode is deleted', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-cancel-analysis-'));
    temporaryPaths.push(root);
    const input = request();
    let requestSignal: AbortSignal | undefined;
    let callCount = 0;
    const create = vi.fn((
      params: Record<string, unknown>,
      options?: { timeout?: number; signal?: AbortSignal }
    ): Promise<{ output_text: string }> => {
      callCount += 1;
      if (callCount > 1) {
        const output = params.instructions === CHARACTER_IDENTIFICATION_SYSTEM_PROMPT
          ? characterResponse(input)
          : dialogueResponse(input);
        return Promise.resolve({ output_text: JSON.stringify(output) });
      }
      return new Promise((_resolve, reject) => {
        requestSignal = options?.signal;
        options?.signal?.addEventListener('abort', () => reject(new Error('request aborted')), { once: true });
      });
    });
    const service = new EpisodeAnalysisService(root, { create });
    const progressStatuses: string[] = [];

    const pending = service.analyze(input, (progress) => progressStatuses.push(progress.status));
    await vi.waitFor(() => expect(requestSignal).toBeDefined());
    await service.cancelEpisode(input.context.seriesId, input.context.episodeId);
    const result = await pending;

    expect(requestSignal?.aborted).toBe(true);
    expect(result.analysis).toBeNull();
    expect(result.error).toContain('request aborted');
    expect(progressStatuses).not.toContain('failed');

    const retry = await service.analyze(input);
    expect(retry.analysis).not.toBeNull();
    expect(create).toHaveBeenCalledTimes(3);
  });
});

describe('character identity and registry migration', () => {
  async function fixture(episodeId?: string) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-identity-'));
    temporaryPaths.push(root);
    const input = request(episodeId);
    const seriesDir = path.join(root, 'data', 'series', input.context.seriesId);
    const named = (characterId: string, canonicalName: string, aliases: string[] = []): CharacterAnalysis => ({
      ...characterResponse(input, characterId).characters[0]!, canonicalName, aliases
    });
    return { root, input, seriesDir, named };
  }

  it('keeps full names, directions, numbered roles and generic aliases distinct', async () => {
    const { root, input, named } = await fixture();
    const warriors = [named('char_warrior_1', 'Warrior 1'), named('char_warrior_2', 'Warrior 2')];
    const characters = [
      ...warriors, named('char_left', 'Black Left', ['Black']), named('char_right', 'Black Right', ['Black']),
      named('char_father', 'Father'), named('char_son', 'Son'), named('char_aisas', 'Aisas', ['Father', 'Son'])
    ];
    const dialogue = dialogueResponse(input, 'char_warrior_1');
    dialogue.lines[1]!.speakerId = 'char_warrior_2';
    const unnamed = { ...named('char_unknown', 'Unknown'), canonicalName: null };
    const service = new EpisodeAnalysisService(root, {
      create: twoPhaseApi(input, { characters: [...characters, unnamed] }, dialogue)
    });
    const first = await service.analyze(input);
    expect(first.registry.characters.map((entry) => entry.canonicalName)).toEqual(characters.map((entry) => entry.canonicalName));
    const firstWarriorIds = first.analysis?.lines.map((line) => line.speakerId);
    expect(new Set(firstWarriorIds).size).toBe(2);
    expect(firstWarriorIds).not.toContain(null);
    expect(first.registry.mergeProposals).toEqual([]);
    expect((await service.analyze(input)).analysis?.lines.map((line) => line.speakerId)).toEqual(firstWarriorIds);

    const next = request('episode-2');
    const api = twoPhaseApi(next, { characters: warriors }, dialogueResponse(next, 'char_warrior_1'));
    const second = await new EpisodeAnalysisService(root, { create: api }).analyze(next);
    expect(second.analysis?.lines[0]?.speakerId).not.toBe(firstWarriorIds?.[0]);
    expect(second.registry.characters.filter((entry) => entry.identity?.episodeId === next.context.episodeId)).toHaveLength(2);
    const prompt = JSON.parse(String(api.mock.calls[0]?.[0].input)) as { knownCharacters: CharacterAnalysis[] };
    expect(prompt.knownCharacters.map((entry) => entry.canonicalName)).toEqual(['Black Left', 'Black Right', 'Aisas']);
    expect(prompt.knownCharacters.find((entry) => entry.characterId === 'char_aisas')?.aliases).toEqual([]);
  });

  it.each([['Ruche', 'Luce'], ['Elymas', 'Lord-Elymas']])('uses a confirmed %s / %s alias and preserves the manual voice', async (name, alias) => {
    const { root, input, named } = await fixture();
    const source = named('char_original', name, [alias]);
    const service = new EpisodeAnalysisService(root, {
      create: twoPhaseApi(input, { characters: [source] }, dialogueResponse(input, source.characterId))
    });
    await service.analyze(input);
    const voiceProfile = { ...source.voiceProfile, voiceDescription: 'Manually selected voice.' };
    await service.updateCharacter(input.context.seriesId, { ...source, voiceProfile });
    await service.editCharacterIdentity(input.context.seriesId, { kind: 'confirm-alias', characterId: source.characterId, name: alias });
    const next = request('episode-2');
    const variant = named('char_variant', alias);
    const second = await new EpisodeAnalysisService(root, {
      create: twoPhaseApi(next, { characters: [variant] }, dialogueResponse(next, variant.characterId))
    }).analyze(next);
    expect(second.analysis?.lines[0]?.speakerId).toBe(source.characterId);
    expect(second.registry.characters).toMatchObject([{ characterId: source.characterId, voiceProfile, identity: { voiceLocked: true } }]);
  });

  it('keeps localized subtitle evidence proposed until a manual merge chooses the target voice', async () => {
    const { root, input, named } = await fixture();
    input.subtitleEvidence = {
      mode: 'speaker-names', availableLanguages: ['en-US'],
      speakerNameHints: [{ startMs: 1000, endMs: 2400, lineIds: [input.lines[0]!.id], names: [{ name: 'Luce', language: 'en-US' }] }]
    };
    const characters = [
      named('char_luce', 'Luce'),
      { ...named('char_ruche', 'Ruche', ['Luce']), voiceProfile: { ...named('char_ruche', 'Ruche').voiceProfile, voiceDescription: 'Ruche voice.' } }
    ];
    const create = vi.fn(async (params: Record<string, unknown>) => ({
      output_text: JSON.stringify(String(params.instructions).startsWith(CHARACTER_IDENTIFICATION_SYSTEM_PROMPT)
        ? { characters } : dialogueResponse(input, 'char_ruche'))
    }));
    const service = new EpisodeAnalysisService(root, { create });
    const result = await service.analyze(input);
    expect(result.registry.characters).toHaveLength(2);
    expect(result.registry.characters[1]?.identity?.aliases).toContainEqual(expect.objectContaining({
      name: 'Luce', source: 'subtitle', language: 'en-US', episodeId: input.context.episodeId, status: 'proposed'
    }));
    expect(result.registry.mergeProposals).toEqual([{ fromId: 'char_ruche', toId: 'char_luce', name: 'Luce' }]);
    const registry = await service.editCharacterIdentity(input.context.seriesId, { kind: 'merge', fromId: 'char_ruche', toId: 'char_luce' });
    expect(registry.characters).toMatchObject([{ characterId: 'char_luce', voiceProfile: characters[0]!.voiceProfile }]);
    expect(registry.identityChanges?.[0]).toMatchObject({ fromId: 'char_ruche', toId: 'char_luce', source: { voiceProfile: characters[1]!.voiceProfile } });
    expect((await service.getStoredAnalysis(input.context.seriesId, input.context.episodeId, result.analysisHash))
      ?.lines.map((line) => line.speakerId)).toEqual(['char_luce', 'char_luce']);
    expect((await service.analyze(input)).analysis?.lines.map((line) => line.speakerId)).toEqual(['char_luce', 'char_luce']);
  });

  it('backs up v3 verbatim, flags only affected episodes and migrates a restored backup identically', async () => {
    const { root, input, seriesDir, named } = await fixture();
    const { seriesId, seriesName, episodeId } = input.context;
    const characters = [
      named('char_aisas', 'Aisas', ['Father', 'Son', 'Purple Clothes Man']),
      named('char_warrior_1', 'Warrior 1', ['Warrior 2']),
      named('char_left', 'Black Left', ['Black Right']),
      named('char_aki', 'Aki')
    ];
    const service = new EpisodeAnalysisService(root, { create: twoPhaseApi(input, { characters: [] }, dialogueResponse(input, 'char_aisas')) });
    const episodes = path.join(seriesDir, 'episodes');
    await mkdir(episodes, { recursive: true });
    const registryFile = path.join(seriesDir, 'characters.json');
    const backupFile = path.join(seriesDir, 'characters.pre-v4.json');
    const original = JSON.stringify({ schemaVersion: 3, seriesId, seriesName, characters, updatedAt: new Date(0).toISOString() }, null, 2) + '\n';
    await writeFile(registryFile, original);
    const legacy = (id: string, speakerId: string) => ({
      schemaVersion: EPISODE_ANALYSIS_SCHEMA_VERSION, seriesId, episodeId: id,
      characters: characters.filter((entry) => entry.characterId === speakerId),
      lines: input.lines.map((line) => ({
        lineId: line.id, speakerId, type: 'dialogue', speechGroupId: 'group_line_000001',
        performance: { emotion: line.id === 'line_000001' ? 'neutral' : 'happy', intensity: line.id === 'line_000001' ? 0.2 : 0.4,
          pace: 'normal', volume: 'normal' }
      }))
    });
    const affectedHash = 'a'.repeat(64);
    const affectedFile = path.join(episodes, episodeId + '-' + affectedHash + '.json');
    await writeFile(affectedFile, JSON.stringify(legacy(episodeId, 'char_aisas')));
    await writeFile(path.join(episodes, 'episode-2-' + 'b'.repeat(64) + '.json'), JSON.stringify(legacy('episode-2', 'char_aki')));
    const first = await service.getCharacterRegistry(seriesId);
    expect(first).toMatchObject({ schemaVersion: CHARACTER_REGISTRY_SCHEMA_VERSION, characters,
      legacyReview: { characterIds: ['char_aisas', 'char_warrior_1', 'char_left'], episodeIds: [episodeId] } });
    const persisted = await readFile(registryFile, 'utf8');
    expect(await service.getCharacterRegistry(seriesId)).toEqual(first);
    expect(await readFile(registryFile, 'utf8')).toBe(persisted);
    expect(await readFile(backupFile, 'utf8')).toBe(original);
    await writeFile(registryFile, await readFile(backupFile));
    const restored = await service.getCharacterRegistry(seriesId);
    expect(restored).toMatchObject({ characters: first!.characters, legacyReview: first!.legacyReview });
    expect(await readFile(backupFile, 'utf8')).toBe(original);
    expect(await readFile(affectedFile, 'utf8')).toBe(JSON.stringify(legacy(episodeId, 'char_aisas')));
    const cacheKey = 'c'.repeat(64);
    const cacheDir = path.join(root, 'data', 'tts-cache');
    await mkdir(cacheDir, { recursive: true });
    await writeFile(path.join(cacheDir, cacheKey + '.wav'), 'wav');
    await service.updateAudioManifestLine(seriesId, episodeId, affectedHash, input.lines[0]!.id, 'qwen', {
      cacheKey, engine: 'qwen', voiceId: 'voice', speakerId: 'char_aisas', sampleRate: 24000,
      durationMs: 100, generationMs: 40, fromCache: false, timingWarning: null
    });
    const rerun = await service.analyze({ ...input, previousIdentityAnalysisHash: affectedHash });
    expect(rerun.analysis).not.toBeNull();
    expect(rerun.registry.legacyReview?.episodeIds).toEqual([]);
    expect((await service.loadAudioManifest(seriesId, episodeId, rerun.analysisHash))?.lines[0]?.qwen?.cacheKey).toBe(cacheKey);
  });

  it('persists a split and manual line correction without discarding unrelated audio', async () => {
    const { root, input } = await fixture();
    const { seriesId, episodeId } = input.context;
    const dialogue = dialogueResponse(input);
    dialogue.lines.forEach((line) => { line.speechGroupId = null; });
    const create = twoPhaseApi(input, characterResponse(input), dialogue);
    const service = new EpisodeAnalysisService(root, { create });
    const { analysisHash } = await service.analyze(input);
    const lineId = input.lines[0]!.id;
    const otherLineId = input.lines[1]!.id;
    const cacheDir = path.join(root, 'data', 'tts-cache');
    await mkdir(cacheDir, { recursive: true });
    for (const [id, cacheKey] of [[lineId, 'a'.repeat(64)], [otherLineId, 'b'.repeat(64)]] as const) {
      await writeFile(path.join(cacheDir, cacheKey + '.wav'), 'wav');
      await service.updateAudioManifestLine(seriesId, episodeId, analysisHash, id, 'qwen', {
        cacheKey, engine: 'qwen', voiceId: 'voice', speakerId: 'char_aki', sampleRate: 24000,
        durationMs: 100, generationMs: 40, fromCache: false, timingWarning: null
      });
    }
    const registry = await service.editCharacterIdentity(seriesId, {
      kind: 'split', fromId: 'char_aki', name: 'Ami', episodeId, analysisHash, lineId
    });
    const newId = registry.identityChanges?.[0]?.toId ?? '';
    expect(newId).toMatch(/^char_/);
    expect((await service.getStoredAnalysis(seriesId, episodeId, analysisHash))?.lines.map((line) => line.speakerId))
      .toEqual([newId, 'char_aki']);
    const manifest = await service.loadAudioManifest(seriesId, episodeId, analysisHash);
    expect(manifest?.lines.map((line) => line.lineId)).toEqual([otherLineId]);
    expect(await readFile(path.join(cacheDir, 'b'.repeat(64) + '.wav'), 'utf8')).toBe('wav');
    const restarted = new EpisodeAnalysisService(root, { create });
    expect((await restarted.analyze(input)).analysis?.lines[0]?.speakerId).toBe(newId);
    await restarted.updateLineSpeaker(seriesId, episodeId, analysisHash, lineId, null);
    expect((await restarted.analyze(input)).analysis?.lines[0]?.speakerId).toBeNull();
    await restarted.editCharacterIdentity(seriesId, { kind: 'set-speaking', characterId: 'char_aki', speaking: 'non-speaking' });
    expect((await restarted.analyze(input)).analysis?.lines.every((line) => line.speakerId === null)).toBe(true);
  });
});

describe('audio manifest compatibility', () => {
  it('migrates legacy manifests and prunes only missing cached audio', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-manifest-'));
    temporaryPaths.push(root);
    const service = new EpisodeAnalysisService(root, null);
    const cacheKey = 'a'.repeat(64);
    const cacheDir = path.join(root, 'data', 'tts-cache');
    await mkdir(cacheDir, { recursive: true });
    await writeFile(path.join(cacheDir, cacheKey + '.wav'), 'wav');
    const manifest = {
      schemaVersion: 1,
      seriesId: 'sample-series',
      episodeId: 'episode-1',
      analysisHash: 'b'.repeat(64),
      lines: [{
        lineId: 'line_000001',
        audio: {
          cacheKey,
          engine: 'qwen' as const,
          voiceId: 'char_aki',
          sampleRate: 24_000,
          durationMs: 100,
          generationMs: 1,
          fromCache: false,
          timingWarning: null
        }
      }],
      updatedAt: new Date().toISOString()
    };
    const saved = await service.saveAudioManifest(manifest);
    expect(saved).toMatchObject({
      schemaVersion: EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION,
      lines: [{ lineId: 'line_000001', qwen: manifest.lines[0]!.audio, supertonic: null }]
    });
    expect(await service.loadAudioManifest('sample-series', 'episode-1', manifest.analysisHash)).toEqual(saved);
    await rm(path.join(cacheDir, cacheKey + '.wav'));
    expect(await service.loadAudioManifest('sample-series', 'episode-1', manifest.analysisHash)).toMatchObject({
      schemaVersion: EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION,
      lines: []
    });
  });

  it('merges concurrent engine results and retains the valid engine when one WAV is missing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-manifest-merge-'));
    temporaryPaths.push(root);
    const service = new EpisodeAnalysisService(root, null);
    const qwenKey = '1'.repeat(64);
    const supertonicKey = '2'.repeat(64);
    const analysisHash = '3'.repeat(64);
    const cacheDir = path.join(root, 'data', 'tts-cache');
    await mkdir(cacheDir, { recursive: true });
    await Promise.all([
      writeFile(path.join(cacheDir, qwenKey + '.wav'), 'qwen'),
      writeFile(path.join(cacheDir, supertonicKey + '.wav'), 'supertonic')
    ]);
    const base = {
      voiceId: 'voice', sampleRate: 24_000, durationMs: 100,
      generationMs: 1, fromCache: false, timingWarning: null
    };
    await Promise.all([
      service.updateAudioManifestLine('sample-series', 'episode-1', analysisHash, 'line_000001', 'qwen', {
        ...base, cacheKey: qwenKey, engine: 'qwen'
      }),
      service.updateAudioManifestLine('sample-series', 'episode-1', analysisHash, 'line_000001', 'supertonic', {
        ...base, cacheKey: supertonicKey, engine: 'supertonic'
      })
    ]);
    expect(await service.loadAudioManifest('sample-series', 'episode-1', analysisHash)).toMatchObject({
      lines: [{
        lineId: 'line_000001',
        qwen: { cacheKey: qwenKey },
        supertonic: { cacheKey: supertonicKey }
      }]
    });

    await rm(path.join(cacheDir, qwenKey + '.wav'));
    expect(await service.loadAudioManifest('sample-series', 'episode-1', analysisHash)).toMatchObject({
      lines: [{ lineId: 'line_000001', qwen: null, supertonic: { cacheKey: supertonicKey } }]
    });
  });

  it('invalidates one TTS engine without discarding the other engine cache', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-manifest-engine-reset-'));
    temporaryPaths.push(root);
    const service = new EpisodeAnalysisService(root, null);
    const qwenKey = '4'.repeat(64);
    const supertonicKey = '5'.repeat(64);
    const analysisHash = '6'.repeat(64);
    const cacheDir = path.join(root, 'data', 'tts-cache');
    await mkdir(cacheDir, { recursive: true });
    await Promise.all([
      writeFile(path.join(cacheDir, qwenKey + '.wav'), 'qwen'),
      writeFile(path.join(cacheDir, qwenKey + '.json'), '{}'),
      writeFile(path.join(cacheDir, supertonicKey + '.wav'), 'supertonic'),
      writeFile(path.join(cacheDir, supertonicKey + '.json'), '{}')
    ]);
    const base = {
      voiceId: 'voice', sampleRate: 24_000, durationMs: 100,
      generationMs: 1, fromCache: false, timingWarning: null
    };
    await service.updateAudioManifestLine('sample-series', 'episode-1', analysisHash, 'line_000001', 'qwen', {
      ...base, cacheKey: qwenKey, engine: 'qwen'
    });
    await service.updateAudioManifestLine('sample-series', 'episode-1', analysisHash, 'line_000001', 'supertonic', {
      ...base, cacheKey: supertonicKey, engine: 'supertonic'
    });

    const remaining = await service.clearAudioManifestEngine('sample-series', 'episode-1', analysisHash, 'qwen');

    expect(remaining).toMatchObject({
      lines: [{ lineId: 'line_000001', qwen: null, supertonic: { cacheKey: supertonicKey } }]
    });
    await expect(readFile(path.join(cacheDir, qwenKey + '.wav'))).rejects.toThrow();
    await expect(readFile(path.join(cacheDir, supertonicKey + '.wav'))).resolves.toBeTruthy();
  });

  it('deletes only episode audio while preserving the analysis file', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-audio-reset-'));
    temporaryPaths.push(root);
    const service = new EpisodeAnalysisService(root, null);
    const cacheKey = 'c'.repeat(64);
    const analysisHash = 'd'.repeat(64);
    const cacheDir = path.join(root, 'data', 'tts-cache');
    const episodeDir = path.join(root, 'data', 'series', 'sample-series', 'episodes');
    await mkdir(cacheDir, { recursive: true });
    await mkdir(episodeDir, { recursive: true });
    await writeFile(path.join(cacheDir, cacheKey + '.wav'), 'wav');
    await writeFile(path.join(cacheDir, cacheKey + '.json'), '{}');
    const analysisFile = path.join(episodeDir, 'episode-1-' + analysisHash + '.json');
    await writeFile(analysisFile, '{"analysis":"keep"}');
    await service.saveAudioManifest({
      schemaVersion: 1,
      seriesId: 'sample-series',
      episodeId: 'episode-1',
      analysisHash,
      lines: [{
        lineId: 'line_000001',
        audio: {
          cacheKey,
          engine: 'qwen',
          voiceId: 'char_aki',
          sampleRate: 24_000,
          durationMs: 100,
          generationMs: 1,
          fromCache: false,
          timingWarning: null
        }
      }],
      updatedAt: new Date().toISOString()
    });

    await service.deleteEpisodeAudioData('sample-series', 'episode-1', analysisHash);

    expect(await service.loadAudioManifest('sample-series', 'episode-1', analysisHash)).toBeNull();
    await expect(readFile(path.join(cacheDir, cacheKey + '.wav'))).rejects.toThrow();
    await expect(readFile(path.join(cacheDir, cacheKey + '.json'))).rejects.toThrow();
    await expect(readFile(analysisFile, 'utf8')).resolves.toContain('keep');
  });

  it('writes the registry without legacy Confidence fields', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-registry-file-'));
    temporaryPaths.push(root);
    const input = request();
    const service = new EpisodeAnalysisService(root, { create: twoPhaseApi(input) });
    await service.analyze(input);
    const registryText = await readFile(
      path.join(root, 'data', 'series', 'sample-series', 'characters.json'),
      'utf8'
    );
    expect(registryText).not.toMatch(/confidence/i);
  });

  it('migrates legacy voice fields into one lossless engine-neutral description', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-registry-migration-'));
    temporaryPaths.push(root);
    const input = request();
    const registryPath = path.join(root, 'data', 'series', 'sample-series', 'characters.json');
    await mkdir(path.dirname(registryPath), { recursive: true });
    await writeFile(registryPath, JSON.stringify({
      schemaVersion: 2,
      seriesId: 'sample-series',
      seriesName: 'Sample Series',
      updatedAt: new Date(0).toISOString(),
      characters: [{
        characterId: 'char_aki',
        canonicalName: 'Aki',
        aliases: [],
        voiceProfile: {
          gender: 'female',
          apparentAge: 'young_adult',
          pitch: 'medium',
          timbreTags: ['clear', 'warm'],
          vocalWeight: 'light',
          baseEnergy: 'medium',
          description: 'Klare, warme Stimme.',
          qwenVoiceDescription: 'Controlled neutral delivery.'
        }
      }]
    }));
    const service = new EpisodeAnalysisService(root, {
      create: twoPhaseApi(input, { characters: [] }, dialogueResponse(input))
    });

    const result = await service.analyze(input);
    const description = result.registry.characters[0]?.voiceProfile.voiceDescription ?? '';
    expect(description).toContain('Klare, warme Stimme.');
    expect(description).toContain('Controlled neutral delivery.');
    expect(description).toContain('timbre: clear, warm');
    expect(description).toContain('vocal weight: light');
    expect(description).toContain('baseline energy: medium');
    expect(JSON.stringify(result.registry)).not.toMatch(/qwenVoiceDescription|timbreTags|vocalWeight|baseEnergy/);
  });
});
