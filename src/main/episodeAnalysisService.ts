import OpenAI from 'openai';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import type {
  AnalyzeEpisodeRequest,
  AnalyzeEpisodeResult,
  CharacterAnalysis,
  CharacterIdentityEdit,
  CharacterRegistry,
  EpisodeAnalysisPhaseCache,
  EpisodeAnalysisPhaseUsage,
  EpisodeAudioManifest,
  EpisodeDialogueAnalysis,
  EpisodeIdentification,
  PreparedAudioPayload,
  EpisodeSpeakerAnalysis,
  EpisodeAnalysisProgress,
  OpenAiUsage
} from '../shared/models/episodePreparation';
import {
  CHARACTER_IDENTIFICATION_PROMPT_VERSION,
  CHARACTER_IDENTIFICATION_SCHEMA_VERSION,
  BILINGUAL_CONTEXT_PROMPT_VERSION,
  CHARACTER_REGISTRY_SCHEMA_VERSION,
  DIALOGUE_ANALYSIS_PROMPT_VERSION,
  DIALOGUE_ANALYSIS_SCHEMA_VERSION,
  DIALOGUE_TRANSLATION_PROMPT_VERSION,
  EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION,
  EPISODE_ANALYSIS_SCHEMA_VERSION,
  MULTILINGUAL_NAME_EVIDENCE_PROMPT_VERSION
} from '../shared/models/episodePreparation';
import { normalizeSubtitleLanguage, requiresGermanSubtitleTranslation } from '../shared/subtitles/language';
import { characterNameKey, identityFor, isRoleName, mergeRegistry, promptCharacters } from './characterIdentity';
import { OpenAiTokenUsageStore } from './openAiTokenUsageStore';

interface ResponseResult {
  output_text: string;
  usage?: { input_tokens: number; output_tokens: number; total_tokens: number } | null;
}

interface ResponsesApi {
  create(params: Record<string, unknown>, options?: { timeout?: number; signal?: AbortSignal }): Promise<ResponseResult>;
}

interface StoredAnalysis {
  name: string;
  analysis: EpisodeSpeakerAnalysis;
}

interface SpeakerOverrides {
  inputHash?: string;
  lines: Record<string, string | null>;
}

interface IdentityJournal {
  registry: CharacterRegistry;
  edits: Array<StoredAnalysis & { invalidated: string[] }>;
  override?: { episodeId: string; value: SpeakerOverrides };
}

interface ActiveAnalysis {
  seriesId: string;
  episodeId: string;
  controller: AbortController;
  promise: Promise<AnalyzeEpisodeResult>;
}

// The SDK default is deliberately generous. For interactive episode handling
// that would leave the queue looking permanently stuck, so fail visibly and
// let the user retry instead.
const ANALYSIS_REQUEST_TIMEOUT_MS = 12 * 60 * 1_000;
const ANALYSIS_REQUEST_TIMEOUT_LABEL = '12 Minuten';

interface PhaseCacheRecord<T> {
  cacheSchemaVersion: 1;
  inputHash: string;
  output: T;
  rawResponseJson: string;
  usage: OpenAiUsage | null;
  missingLineCount?: number;
  unknownSpeakerCount?: number;
  repairedSpeechGroupCount?: number;
}

interface PhaseState<T> {
  output: T;
  inputHash: string;
  fromCache: boolean;
  usage: OpenAiUsage | null;
  rawResponseJson: string;
  missingLineCount?: number;
  unknownSpeakerCount?: number;
  repairedSpeechGroupCount?: number;
}

class PhaseOutputError extends Error {
  constructor(
    readonly phase: 'characterIdentification' | 'speakerAssignment',
    readonly rawResponseJson: string,
    readonly usage: OpenAiUsage | null,
    cause: unknown
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

export const CHARACTER_IDENTIFICATION_SYSTEM_PROMPT = [
  'You analyze the complete subtitles of one anime episode.',
  '',
  'The supplied episode metadata is authoritative. Do not identify, correct, translate, or infer a different anime or episode.',
  'Copy animeTitle from episode.seriesName, episodeNumber from episode.episodeNumber, and episodeTitle from episode.episodeTitle exactly as supplied.',
  '',
  'Find only episode characters that are not already present in knownCharacters.',
  '',
  'Determine when reasonably inferable:',
  '- characters appearing or referenced in the episode',
  '',
  'knownCharacters is the persistent authoritative registry. Reuse those IDs later and do not return known characters again. Never create duplicates because of aliases, nicknames, titles, translations, or spelling variations.',
  '',
  'For each identified character return:',
  '- characterId',
  '- canonicalName',
  '- aliases',
  '- permanent voiceProfile:',
  '  - gender',
  '  - apparentAge',
  '  - pitch',
  '  - voiceDescription',
  '',
  'voiceDescription is shared by every TTS engine. Write a detailed, neutral description of the normal permanent voice.',
  'Preserve all voice-selection information in it: vocal weight, baseline energy, timbre/texture, resonance, breathiness, articulation and other stable acoustic qualities.',
  "Do not include temporary emotion, acting in this episode, engine names, or instructions specific to Qwen or Supertonic.",
  '',
  'You may use:',
  '- supplied metadata',
  '- knownCharacters',
  '- complete episode dialogue',
  '- ASS fields',
  '- your general knowledge of the identified anime and its characters',
  '',
  'Do not invent metadata or identities. Do not repeat episode metadata in the output.',
  '',
  'If something cannot reasonably be determined, return null or unknown.',
  '',
  'Do NOT assign speakers to individual subtitle lines in this step.',
  '',
  'Return only data matching the supplied schema.'
].join('\n');

export const DIALOGUE_ANALYSIS_SYSTEM_PROMPT = [
  'You assign speakers to subtitle lines from one complete anime episode.',
  '',
  'You receive:',
  '- episode metadata',
  '- a character registry',
  '- all subtitle lines in chronological order',
  '',
  'Analyze the complete chronological dialogue as connected turns. Do not classify each subtitle line independently.',
  '',
  'For every line determine:',
  '- speakerId',
  '- type',
  '- speechGroupId',
  '- emotion',
  '- intensity',
  '- pace only when it is slow or fast; omit it for normal pace',
  '- volume only when it is whisper, soft, loud or shout; omit it for normal volume',
  '',
  'Use evidence in this order:',
  '1. explicit ASS speaker/name information',
  '2. explicit dialogue evidence',
  '3. responses and conversational context',
  '4. continuation of an established utterance',
  '5. surrounding turn-taking',
  '6. characteristic names, titles, vocabulary or speaking patterns',
  '7. knowledge of the identified anime and characters',
  '',
  'For every assignment, consider the preceding and following dialogue context, not only the current line.',
  'Use direct address, answers, counterquestions, sentence continuations, topic continuity and known character relationships as evidence for who is speaking.',
  '',
  'A subtitle boundary alone is never evidence of a speaker change.',
  'By default, keep grammatically or semantically continuing subtitle fragments with the established speaker until there is clear positive evidence of a new speaker.',
  'Within one coherent spoken passage, change the speaker only when the dialogue flow clearly indicates a turn change.',
  '',
  'Never assume:',
  '- consecutive lines have the same speaker',
  '- speakers simply alternate',
  '- a mentioned character is the speaker',
  '- the character being addressed is the speaker',
  '',
  'Speaker accuracy is more important than assigning every line.',
  '',
  'If the speaker cannot reasonably be determined, set speakerId to null instead of guessing.',
  '',
  'Always reuse characterIds from the supplied registry.',
  '',
  'Do not invent new named characters.',
  '',
  'If multiple lines clearly belong to one unidentified recurring speaker, you may reuse one stable anonymous characterId if such an anonymous character already exists in the supplied registry.',
  '',
  'Detect subtitle fragmentation.',
  '',
  'If consecutive ASS entries form one coherent spoken passage by the same speaker, assign all of them:',
  '',
  'speechGroupId = "group_<first_line_id>"',
  '',
  'Group only when:',
  '- the speaker is the same',
  '- every member has exactly the same speakerId (including null); otherwise use speechGroupId = null for each affected line',
  '- grammar, meaning, address/response context or an unfinished thought supports continuation',
  '- the lines remain one connected turn, including short natural pauses between subtitle entries',
  '- there is no clear dialogic evidence of a speaker change',
  '- timing supports the interpretation when useful, but never acts as a hard boundary on its own',
  '',
  'Do not group:',
  '- speaker changes',
  '- a clearly separate turn after a genuine pause',
  '- separate complete statements',
  '- responses or reactions',
  '- unrelated dialogue',
  '',
  'Standalone lines use:',
  '',
  'speechGroupId = null',
  '',
  "Temporary emotion and acting must not change the character's permanent voice identity.",
  '',
  'Before returning, perform a consistency pass over the whole episode.',
  '',
  'Check for:',
  '- implausible speaker switches',
  '- subtitle fragmentation or a short pause incorrectly treated as a speaker switch',
  '- the same character accidentally using different IDs',
  '- speechGroup members with different speakers',
  '- dialogue incorrectly assigned to the person being addressed',
  '- a clear response, counterquestion or turn change incorrectly kept with the previous speaker',
  '',
  'Keep every original lineId in the response.',
  '',
  'Songs, karaoke lyrics, openings/endings, visual signs and titles are not normal character dialogue.',
  '',
  'Keep the output compact. Put emotion and intensity directly on each line; do not create a performance wrapper or repeat episode metadata.',
  '',
  'Return only data matching the supplied schema.'
].join('\n');

export const DIALOGUE_TRANSLATION_SYSTEM_PROMPT = [
  DIALOGUE_ANALYSIS_SYSTEM_PROMPT,
  '',
  'The source subtitles are not German. In this same second analysis step, translate every subtitle line into natural, idiomatic German.',
  'Return germanText for every line together with its speaker and performance fields.',
  'Use the complete episode context to resolve meaning, references, tone and ambiguity, while keeping the translation concise enough for the original timing.',
  'Each germanText must belong exclusively to its original lineId. Never merge, move, omit or reorder content across line IDs.',
  'Preserve names and intentional honorifics consistently. Translate meaning rather than word order, without adding information not supported by the dialogue.',
  'The original source text remains authoritative input; germanText is the German text used for speech synthesis.'
].join('\n');

const MULTILINGUAL_NAME_EVIDENCE_INSTRUCTIONS = [
  '',
  'Additional multilingual ASS speaker-name evidence is supplied in subtitleEvidence.',
  'speakerNameHints are extracted from explicit ASS Name fields in every downloaded subtitle track and aligned to primary line IDs by time.',
  'Treat a plausible character name there as stronger evidence than dialogue inference. Reconcile localized spellings, aliases, titles and transliterations with knownCharacters.',
  'A Name value can occasionally be a production label rather than a person. Reject it as a speaker identity when the style, text or repeated usage clearly shows that.',
  'Never create duplicate characters merely because two languages spell the same name differently.'
].join('\n');

const BILINGUAL_CONTEXT_INSTRUCTIONS = [
  '',
  'No downloaded ASS track contained explicit speaker names, so subtitleEvidence contains an English subtitle track as secondary context.',
  'The primary subtitle lines and their line IDs remain authoritative. Use the English text only to disambiguate identity, address, omitted subjects and conversational turns.',
  'Align the tracks by startMs/endMs and dialogue order; line boundaries and timings may differ slightly.',
  'Do not return English auxiliary IDs and do not replace primary text with English wording.'
].join('\n');

const STRING = { type: 'string' } as const;
const NUMBER_01 = { type: 'number', minimum: 0, maximum: 1 } as const;
const CHARACTER_PROPERTIES = {
  characterId: { type: 'string', pattern: '^char_[a-z0-9_]+$' },
  canonicalName: { type: ['string', 'null'] },
  aliases: { type: 'array', items: STRING },
  voiceProfile: {
    type: 'object',
    additionalProperties: false,
    required: ['gender', 'apparentAge', 'pitch', 'voiceDescription'],
    properties: {
      gender: { type: 'string', enum: ['male', 'female', 'androgynous', 'unknown'] },
      apparentAge: { type: 'string', enum: ['child', 'teen', 'young_adult', 'adult', 'older', 'unknown'] },
      pitch: { type: 'string', enum: ['very_low', 'low', 'medium', 'high', 'very_high', 'unknown'] },
      voiceDescription: STRING
    }
  }
} as const;

export const CHARACTER_IDENTIFICATION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['characters'],
  properties: {
    characters: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['characterId', 'canonicalName', 'aliases', 'voiceProfile'],
        properties: CHARACTER_PROPERTIES
      }
    }
  }
} as const;

const DIALOGUE_LINE_PROPERTIES = {
  lineId: STRING,
  speakerId: { type: ['string', 'null'] },
  type: { type: 'string', enum: ['dialogue', 'narration', 'song', 'sign', 'unknown'] },
  speechGroupId: { type: ['string', 'null'] },
  emotion: { type: 'string', enum: ['neutral', 'happy', 'sad', 'angry', 'fearful', 'surprised', 'disgusted', 'bored', 'sarcastic', 'embarrassed', 'excited', 'determined', 'other'] },
  intensity: NUMBER_01
} as const;

const dialogueLineSchema = (
  extras: 'none' | 'pace' | 'volume' | 'both',
  includeGermanText = false,
  allowedSpeakerIds?: readonly string[]
) => {
  const properties = {
    ...DIALOGUE_LINE_PROPERTIES,
    ...(allowedSpeakerIds
      ? { speakerId: { type: ['string', 'null'], enum: [...allowedSpeakerIds, null] } }
      : {}),
    ...(includeGermanText ? { germanText: { type: 'string', minLength: 1 } } : {}),
    ...(extras === 'pace' || extras === 'both'
      ? { pace: { type: 'string', enum: ['slow', 'fast'] } }
      : {}),
    ...(extras === 'volume' || extras === 'both'
      ? { volume: { type: 'string', enum: ['whisper', 'soft', 'loud', 'shout'] } }
      : {})
  };
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties
  };
};

function createDialogueJsonSchema(includeGermanText = false, allowedSpeakerIds?: readonly string[]) {
  return {
    type: 'object',
    additionalProperties: false,
    required: ['lines'],
    properties: {
      lines: {
        type: 'array',
        items: {
          anyOf: [
            dialogueLineSchema('none', includeGermanText, allowedSpeakerIds),
            dialogueLineSchema('pace', includeGermanText, allowedSpeakerIds),
            dialogueLineSchema('volume', includeGermanText, allowedSpeakerIds),
            dialogueLineSchema('both', includeGermanText, allowedSpeakerIds)
          ]
        }
      }
    }
  } as const;
}

export const DIALOGUE_ANALYSIS_JSON_SCHEMA = createDialogueJsonSchema();
export const DIALOGUE_TRANSLATION_JSON_SCHEMA = createDialogueJsonSchema(true);

export class EpisodeAnalysisService {
  private readonly dataRoot: string;
  private readonly api: ResponsesApi | null;
  private readonly customApi: ResponsesApi | null;
  private readonly tokenUsageStore: OpenAiTokenUsageStore;
  private readonly inFlight = new Map<string, Promise<AnalyzeEpisodeResult>>();
  private readonly activeAnalyses = new Map<string, ActiveAnalysis>();
  private readonly seriesOperations = new Map<string, Promise<unknown>>();
  private manifestOperation: Promise<unknown> = Promise.resolve();

  constructor(userDataPath: string, api?: ResponsesApi | null, tokenUsageStore?: OpenAiTokenUsageStore, customApi?: ResponsesApi | null) {
    this.dataRoot = path.join(userDataPath, 'data');
    // Only the two custom-provider values are loaded; existing OpenAI configuration is untouched.
    let env = '';
    for (const envPath of [path.join(userDataPath, '.env'), path.join(process.cwd(), '.env')]) {
      try { env = readFileSync(envPath, 'utf8'); break; } catch { /* Try the next local location. */ }
    }
    const localValue = (name: string): string => {
      const line = env.split(/\r?\n/).find((entry) => entry.trim().startsWith(name + '='));
      return (line?.trim().slice(name.length + 1).trim().replace(/^(["'])(.*)\1$/, '$2') || process.env[name] || '').trim();
    };
    const customKey = localValue('KI_API_KEY');
    const customUrl = localValue('KI_API_BASE_URL');
    this.customApi = customApi !== undefined ? customApi : customKey && customUrl ? (new OpenAI({ apiKey: customKey, baseURL: customUrl, maxRetries: 0 }).responses as unknown as ResponsesApi) : null;
    this.tokenUsageStore = tokenUsageStore ?? new OpenAiTokenUsageStore(userDataPath);
    if (api !== undefined) {
      this.api = api;
    } else {
      const apiKey = process.env.OPENAI_API_KEY?.trim();
      this.api = apiKey
        ? (new OpenAI({ apiKey, maxRetries: 0 }).responses as unknown as ResponsesApi)
        : null;
    }
  }

  async analyze(
    request: AnalyzeEpisodeRequest,
    onProgress?: (progress: EpisodeAnalysisProgress) => void
  ): Promise<AnalyzeEpisodeResult> {
    request = request.provider === 'ki-api' ? { ...request, model: 'ki-api-chat' } : request;
    const requestHash = createEpisodeAnalysisHash(request);
    const inFlightKey = requestHash + ':' + request.allowLowQuota + ':' + request.aiEnabled + ':' + (request.previousIdentityAnalysisHash ?? '');
    const running = this.inFlight.get(inFlightKey);
    if (running) return running;
    const controller = new AbortController();
    const promise = this.withSeriesLock(request.context.seriesId, async () => {
      controller.signal.throwIfAborted();
      return this.analyzeOnce(request, requestHash, controller.signal, onProgress);
    }).finally(() => {
      if (this.inFlight.get(inFlightKey) === promise) this.inFlight.delete(inFlightKey);
      if (this.activeAnalyses.get(inFlightKey)?.controller === controller) this.activeAnalyses.delete(inFlightKey);
    });
    this.inFlight.set(inFlightKey, promise);
    this.activeAnalyses.set(inFlightKey, {
      seriesId: request.context.seriesId,
      episodeId: request.context.episodeId,
      controller,
      promise
    });
    return promise;
  }

  async cancelEpisode(seriesId: string, episodeId: string): Promise<void> {
    const cancelled: Promise<AnalyzeEpisodeResult>[] = [];
    for (const [key, active] of this.activeAnalyses) {
      if (active.seriesId !== seriesId || active.episodeId !== episodeId) continue;
      active.controller.abort();
      cancelled.push(active.promise);
      this.activeAnalyses.delete(key);
      if (this.inFlight.get(key) === active.promise) this.inFlight.delete(key);
    }
    await Promise.allSettled(cancelled);
  }

  private async cancelSeries(seriesId: string): Promise<void> {
    const cancelled: Promise<AnalyzeEpisodeResult>[] = [];
    for (const [key, active] of this.activeAnalyses) {
      if (active.seriesId !== seriesId) continue;
      active.controller.abort();
      cancelled.push(active.promise);
      this.activeAnalyses.delete(key);
      if (this.inFlight.get(key) === active.promise) this.inFlight.delete(key);
    }
    await Promise.allSettled(cancelled);
  }

  getTokenUsage(policy: AnalyzeEpisodeRequest['tokenPolicy']) {
    return this.tokenUsageStore.getSnapshot(policy);
  }

  private async analyzeOnce(
    request: AnalyzeEpisodeRequest,
    requestHash: string,
    signal: AbortSignal,
    onProgress?: (progress: EpisodeAnalysisProgress) => void
  ): Promise<AnalyzeEpisodeResult> {
    const reportProgress = (
      stage: EpisodeAnalysisProgress['stage'],
      status: EpisodeAnalysisProgress['status'],
      message: string,
      durationMs?: number
    ): void => {
      try {
        onProgress?.({
          seriesId: request.context.seriesId,
          episodeId: request.context.episodeId,
          stage,
          status,
          atMs: Date.now(),
          ...(durationMs === undefined ? {} : { durationMs }),
          message
        });
      } catch {
        // Renderer progress reporting must never affect the persisted analysis.
      }
    };
    let activeStage: EpisodeAnalysisProgress['stage'] = 'character-identification';
    const seriesDir = this.seriesDir(request.context.seriesId);
    const registryPath = path.join(seriesDir, 'characters.json');
    const loadedRegistry = await this.loadRegistry(request.context.seriesId);
    let registry = loadedRegistry ?? emptyRegistry(request.context.seriesId, request.context.seriesName);
    const identityInputHash = hashJson(request.lines);

    let phaseUsage = emptyPhaseUsage();
    let phaseCache = emptyPhaseCache();
    let characterRaw: string | null = null;
    let dialogueRaw: string | null = null;
    let tokenUsage = await this.tokenUsageStore.getSnapshot(request.tokenPolicy);

    const incomplete = (error: string | null, requiresQuotaConfirmation = false): AnalyzeEpisodeResult => ({
      analysis: null,
      registry,
      analysisHash: requestHash,
      fromCache: false,
      usage: phaseUsage.total,
      phaseUsage,
      phaseCache,
      tokenUsage,
      requiresQuotaConfirmation,
      error,
      rawResponseJson: formatRawResponses(characterRaw, dialogueRaw),
      rawResponses: { characterIdentification: characterRaw, speakerAssignment: dialogueRaw }
    });

    if (!request.aiEnabled) return incomplete(null);
    if (!(request.provider === 'ki-api' ? this.customApi : this.api)) {
      if (request.provider === 'ki-api') return incomplete('KI_API_KEY oder KI_API_BASE_URL fehlt in der lokalen .env-Datei.');
      return incomplete('OPENAI_API_KEY fehlt. Die zweistufige Episodenanalyse ist nicht verfügbar; lokale TTS-Fallbacks bleiben aktiv.');
    }

    try {
      const initialCharacterHash = createCharacterIdentificationHash(request, registry);
      reportProgress('character-identification', 'started', 'KI analysiert Figuren und Stimmen â€¦');
      let characterPhase = await this.loadCharacterPhase(request, initialCharacterHash);
      if (characterPhase) reportProgress('character-identification', 'cache-hit', 'Figurenanalyse aus lokalem Cache geladen.');
      if (!characterPhase) {
        const quotaError = await this.quotaError(request);
        if (quotaError) return incomplete(quotaError.message, quotaError.requiresConfirmation);
        const requestStartedAt = Date.now();
        reportProgress('character-identification', 'request-sent', `Figuren- und Stimmenanalyse wurde an die KI gesendet (Timeout nach ${request.provider === 'ki-api' ? '15 Minuten' : ANALYSIS_REQUEST_TIMEOUT_LABEL}).`);
        characterPhase = await this.runCharacterIdentification(request, registry, initialCharacterHash, signal);
        const durationMs = Date.now() - requestStartedAt;
        reportProgress('character-identification', 'completed', `Figuren- und Stimmenanalyse nach ${formatDurationMs(durationMs)} empfangen.`, durationMs);
        tokenUsage = await this.tokenUsageStore.getSnapshot(request.tokenPolicy);
      }
      characterRaw = characterPhase.rawResponseJson;
      phaseCache = { ...phaseCache, characterIdentification: characterPhase.fromCache };
      phaseUsage = withPhaseUsage(
        phaseUsage,
        'characterIdentification',
        characterPhase.fromCache ? null : characterPhase.usage
      );

      const merged = mergeRegistry(registry, characterPhase.output.characters, request);
      if (merged.registry !== loadedRegistry) await atomicWriteJson(registryPath, merged.registry);
      registry = merged.registry;
      const stableCharacterHash = createCharacterIdentificationHash(request, registry);
      if (stableCharacterHash !== characterPhase.inputHash) {
        await this.saveCharacterPhase(request, { ...characterPhase, inputHash: stableCharacterHash });
      }

      const identification = remapIdentificationCharacterIds(characterPhase.output, merged.aliases, registry);
      const dialogueHash = createDialogueAnalysisHash(request, identification, registry);
      const translationRequired = requiresGermanSubtitleTranslation(request.subtitleLanguage);
      activeStage = 'speaker-assignment';
      reportProgress(
        'speaker-assignment',
        'started',
        translationRequired
          ? 'KI ordnet Sprecher zu und übersetzt die Untertitel ins Deutsche …'
          : 'KI ordnet die Untertitel den Sprechern zu …'
      );
      let dialoguePhase = await this.loadDialoguePhase(request, dialogueHash, registry);
      if (dialoguePhase) reportProgress('speaker-assignment', 'cache-hit', 'Sprecherzuordnung aus lokalem Cache geladen.');
      if (!dialoguePhase) {
        const quotaError = await this.quotaError(request);
        if (quotaError) return incomplete(quotaError.message, quotaError.requiresConfirmation);
        const requestStartedAt = Date.now();
        reportProgress(
          'speaker-assignment',
          'request-sent',
          translationRequired
            ? `Sprecherzuordnung und Übersetzung wurden an die KI gesendet (Timeout nach ${request.provider === 'ki-api' ? '15 Minuten' : ANALYSIS_REQUEST_TIMEOUT_LABEL}).`
            : `Sprecherzuordnung wurde an die KI gesendet (Timeout nach ${request.provider === 'ki-api' ? '15 Minuten' : ANALYSIS_REQUEST_TIMEOUT_LABEL}).`
        );
        dialoguePhase = await this.runDialogueAnalysis(request, identification, registry, dialogueHash, signal, merged.aliases);
        const durationMs = Date.now() - requestStartedAt;
        reportProgress(
          'speaker-assignment',
          'completed',
          `${translationRequired ? 'Sprecherzuordnung und Übersetzung' : 'Sprecherzuordnung'} nach ${formatDurationMs(durationMs)} empfangen.`,
          durationMs
        );
        tokenUsage = await this.tokenUsageStore.getSnapshot(request.tokenPolicy);
      }
      dialogueRaw = dialoguePhase.rawResponseJson;
      phaseCache = { ...phaseCache, speakerAssignment: dialoguePhase.fromCache };
      phaseUsage = withPhaseUsage(
        phaseUsage,
        'speakerAssignment',
        dialoguePhase.fromCache ? null : dialoguePhase.usage
      );

      const validatedDialogue = validateDialogueAnalysis(dialoguePhase.output, request, registry, true);
      const overrides = await this.readSpeakerOverrides(request.context.seriesId, request.context.episodeId);
      if (overrides && (!overrides.inputHash || overrides.inputHash === identityInputHash)) {
        const eligible = new Set(registry.characters.filter((entry) =>
          canAssignSpeaker(entry, request.context.episodeId)).map((entry) => entry.characterId));
        for (const line of validatedDialogue.analysis.lines) {
          if (!Object.hasOwn(overrides.lines, line.lineId)) continue;
          const speakerId = resolveCharacterId(registry, overrides.lines[line.lineId] ?? null);
          line.speakerId = speakerId && eligible.has(speakerId) ? speakerId : null;
        }
        repairInconsistentSpeechGroups(validatedDialogue.analysis.lines);
      }
      const usedSpeakerIds = new Set(
        validatedDialogue.analysis.lines
          .map((line) => line.speakerId)
          .filter((speakerId): speakerId is string => speakerId !== null)
      );
      const speakingIds = new Set(validatedDialogue.analysis.lines.filter(isSpeakingLine).map((line) => line.speakerId));
      const updatedCharacters = registry.characters.map((character): CharacterAnalysis =>
        speakingIds.has(character.characterId) && character.identity?.speaking === 'unverified'
          ? { ...character, identity: { ...character.identity, speaking: 'speaking' } } : character);
      if (updatedCharacters.some((character, index) => character !== registry.characters[index])) {
        registry = { ...registry, characters: updatedCharacters, updatedAt: new Date().toISOString() };
      }
      const analysisHash = createFinalAnalysisHash(dialogueHash);
      const stableAnalysis: EpisodeSpeakerAnalysis = {
        schemaVersion: EPISODE_ANALYSIS_SCHEMA_VERSION,
        seriesId: request.context.seriesId,
        episodeId: request.context.episodeId,
        episodeInfo: {
          animeTitle: identification.animeTitle,
          episodeNumber: identification.episodeNumber,
          episodeTitle: identification.episodeTitle
        },
        characters: registry.characters.filter((character) => usedSpeakerIds.has(character.characterId)),
        identityInputHash,
        lines: validatedDialogue.analysis.lines
      };
      const analysisPath = path.join(
        seriesDir,
        'episodes',
        safeId(request.context.episodeId) + '-' + analysisHash + '.json'
      );
      if (request.previousIdentityAnalysisHash && request.previousIdentityAnalysisHash !== analysisHash) {
        const previous = await this.findEpisodeAnalysis(request.context.seriesId, request.context.episodeId, request.previousIdentityAnalysisHash);
        if (previous && (!previous.analysis.identityInputHash || previous.analysis.identityInputHash === identityInputHash)) {
          await this.reuseUnaffectedAudio(previous, stableAnalysis, analysisHash);
        }
      }
      await atomicWriteJson(analysisPath, stableAnalysis);
      if (registry.legacyReview?.episodeIds.includes(request.context.episodeId)) {
        registry = { ...registry, legacyReview: {
          ...registry.legacyReview,
          episodeIds: registry.legacyReview.episodeIds.filter((id) => id !== request.context.episodeId)
        } };
      }
      if (registry !== merged.registry) await atomicWriteJson(registryPath, registry);
      if (phaseUsage.total && request.provider !== 'ki-api') {
        tokenUsage = await this.tokenUsageStore.getSnapshot(request.tokenPolicy, phaseUsage.total.totalTokens);
      }
      return {
        analysis: stableAnalysis,
        registry,
        analysisHash,
        fromCache: characterPhase.fromCache && dialoguePhase.fromCache,
        usage: phaseUsage.total,
        phaseUsage,
        phaseCache,
        tokenUsage,
        requiresQuotaConfirmation: false,
        error: null,
        warning: dialogueWarning(
          dialoguePhase.missingLineCount ?? validatedDialogue.missingLineCount,
          dialoguePhase.unknownSpeakerCount ?? validatedDialogue.unknownSpeakerCount,
          dialoguePhase.repairedSpeechGroupCount ?? validatedDialogue.repairedSpeechGroupCount
        ),
        rawResponseJson: formatRawResponses(characterRaw, dialogueRaw),
        rawResponses: { characterIdentification: characterRaw, speakerAssignment: dialogueRaw }
      };
    } catch (error) {
      // Ein bewusst abgebrochener, gelöschter Job darf keine verspätete
      // Fehlermeldung in den bereits neu gestarteten Episodenstatus senden.
      const reason = error instanceof Error ? error.message : String(error);
      if (!signal.aborted) reportProgress(activeStage, 'failed', `KI-Analyse ist fehlgeschlagen: ${reason}`);
      if (error instanceof PhaseOutputError) {
        if (error.phase === 'characterIdentification') characterRaw = error.rawResponseJson;
        else dialogueRaw = error.rawResponseJson;
        phaseUsage = withPhaseUsage(phaseUsage, error.phase, error.usage);
      }
      tokenUsage = await this.tokenUsageStore.getSnapshot(request.tokenPolicy);
      return incomplete('Episodenanalyse fehlgeschlagen: ' + reason);
    }
  }

  private async quotaError(
    request: AnalyzeEpisodeRequest
  ): Promise<{ message: string; requiresConfirmation: boolean } | null> {
    if (request.provider === 'ki-api') return null;
    const current = await this.tokenUsageStore.getSnapshot(request.tokenPolicy);
    if (request.allowLowQuota || current.remainingTokens >= current.safetyReserve) return null;
    return {
      message: 'Das kostenlose OpenAI-Kontingent ist fast aufgebraucht. Die nächste Analysephase könnte kostenpflichtig werden.',
      requiresConfirmation: true
    };
  }

  private async runCharacterIdentification(
    request: AnalyzeEpisodeRequest,
    registry: CharacterRegistry,
    inputHash: string,
    signal: AbortSignal
  ): Promise<PhaseState<EpisodeIdentification>> {
    const response = await (request.provider === 'ki-api' ? this.customApi! : this.api!).create({
      model: request.model,
      reasoning: { effort: request.reasoning },
      max_output_tokens: 50_000,
      store: false,
      tools: [],
      instructions: characterIdentificationInstructions(request),
      input: JSON.stringify({
        taskVersion: characterPromptVersion(request),
        episode: request.context,
        knownCharacters: promptCharacters(registry.characters, request.context.episodeId),
        lines: openAiLines(request),
        ...(request.subtitleEvidence ? { subtitleEvidence: request.subtitleEvidence } : {})
      }),
      text: {
        verbosity: 'low',
        format: {
          type: 'json_schema',
          name: 'episode_character_identification',
          strict: true,
          schema: CHARACTER_IDENTIFICATION_JSON_SCHEMA
        }
      }
    }, { timeout: request.provider === 'ki-api' ? 15 * 60 * 1000 : ANALYSIS_REQUEST_TIMEOUT_MS, signal });
    const usage = responseUsage(response);
    if (usage) {
      if (request.provider !== 'ki-api') await this.tokenUsageStore.record(usage, request.tokenPolicy);
      logPhaseUsage('characters', request.model, usage);
    }
    let output: EpisodeIdentification;
    try {
      output = validateIdentification(JSON.parse(response.output_text) as unknown, request);
    } catch (error) {
      throw new PhaseOutputError('characterIdentification', response.output_text, usage, error);
    }
    const state: PhaseState<EpisodeIdentification> = {
      output,
      inputHash,
      fromCache: false,
      usage,
      rawResponseJson: response.output_text
    };
    await this.saveCharacterPhase(request, state);
    return state;
  }

  private async runDialogueAnalysis(
    request: AnalyzeEpisodeRequest,
    identification: EpisodeIdentification,
    registry: CharacterRegistry,
    inputHash: string,
    signal: AbortSignal,
    aliases: ReadonlyMap<string, string>
  ): Promise<PhaseState<EpisodeDialogueAnalysis>> {
    const translationRequired = requiresGermanSubtitleTranslation(request.subtitleLanguage);
    const allowedSpeakerIds = promptCharacters(registry.characters, request.context.episodeId).map((character) => character.characterId);
    const response = await (request.provider === 'ki-api' ? this.customApi! : this.api!).create({
      model: request.model,
      reasoning: { effort: request.reasoning },
      max_output_tokens: 50_000,
      store: false,
      tools: [],
      instructions: dialogueInstructions(request, translationRequired),
      input: JSON.stringify({
        taskVersion: dialoguePromptVersion(request, translationRequired),
        episode: request.context,
        ...(translationRequired
          ? { sourceSubtitleLanguage: request.subtitleLanguage, targetSubtitleLanguage: 'de-DE' }
          : {}),
        newlyIdentifiedCharacters: promptCharacters(identification.characters, request.context.episodeId),
        knownCharacters: promptCharacters(registry.characters, request.context.episodeId),
        lines: openAiLines(request),
        ...(request.subtitleEvidence ? { subtitleEvidence: request.subtitleEvidence } : {})
      }),
      text: {
        verbosity: 'low',
        format: {
          type: 'json_schema',
          name: translationRequired ? 'episode_dialogue_translation' : 'episode_dialogue_analysis',
          strict: true,
          schema: createDialogueJsonSchema(translationRequired, allowedSpeakerIds)
        }
      }
    }, { timeout: request.provider === 'ki-api' ? 15 * 60 * 1000 : ANALYSIS_REQUEST_TIMEOUT_MS, signal });
    const usage = responseUsage(response);
    if (usage) {
      if (request.provider !== 'ki-api') await this.tokenUsageStore.record(usage, request.tokenPolicy);
      logPhaseUsage('speakers', request.model, usage);
    }
    let validated: ReturnType<typeof validateDialogueAnalysis>;
    try {
      validated = validateDialogueAnalysis(
        JSON.parse(response.output_text) as unknown,
        request,
        registry, false, aliases
      );
    } catch (error) {
      throw new PhaseOutputError('speakerAssignment', response.output_text, usage, error);
    }
    const state: PhaseState<EpisodeDialogueAnalysis> = {
      output: validated.analysis,
      inputHash,
      fromCache: false,
      usage,
      rawResponseJson: response.output_text,
      missingLineCount: validated.missingLineCount,
      unknownSpeakerCount: validated.unknownSpeakerCount,
      repairedSpeechGroupCount: validated.repairedSpeechGroupCount
    };
    await this.saveDialoguePhase(request, state);
    return state;
  }

  private async loadCharacterPhase(
    request: AnalyzeEpisodeRequest,
    inputHash: string
  ): Promise<PhaseState<EpisodeIdentification> | null> {
    const cached = await readJson<PhaseCacheRecord<unknown>>(this.characterPhasePath(request, inputHash));
    if (!cached || cached.cacheSchemaVersion !== 1 || cached.inputHash !== inputHash) return null;
    try {
      return {
        output: validateIdentification(cached.output, request, true),
        inputHash,
        fromCache: true,
        usage: cached.usage,
        rawResponseJson: cached.rawResponseJson
      };
    } catch {
      return null;
    }
  }

  private async loadDialoguePhase(
    request: AnalyzeEpisodeRequest,
    inputHash: string,
    registry: CharacterRegistry
  ): Promise<PhaseState<EpisodeDialogueAnalysis> | null> {
    const cached = await readJson<PhaseCacheRecord<unknown>>(this.dialoguePhasePath(request, inputHash));
    if (!cached || cached.cacheSchemaVersion !== 1 || cached.inputHash !== inputHash) return null;
    try {
      return {
        output: validateDialogueAnalysis(cached.output, request, registry, true).analysis,
        inputHash,
        fromCache: true,
        usage: cached.usage,
        rawResponseJson: cached.rawResponseJson,
        ...(cached.missingLineCount === undefined ? {} : { missingLineCount: cached.missingLineCount }),
        ...(cached.unknownSpeakerCount === undefined ? {} : { unknownSpeakerCount: cached.unknownSpeakerCount }),
        ...(cached.repairedSpeechGroupCount === undefined ? {} : { repairedSpeechGroupCount: cached.repairedSpeechGroupCount })
      };
    } catch {
      return null;
    }
  }

  private saveCharacterPhase(
    request: AnalyzeEpisodeRequest,
    state: PhaseState<EpisodeIdentification>
  ): Promise<void> {
    return atomicWriteJson(this.characterPhasePath(request, state.inputHash), phaseCacheRecord(state));
  }

  private saveDialoguePhase(
    request: AnalyzeEpisodeRequest,
    state: PhaseState<EpisodeDialogueAnalysis>
  ): Promise<void> {
    return atomicWriteJson(this.dialoguePhasePath(request, state.inputHash), phaseCacheRecord(state));
  }

  private characterPhasePath(request: AnalyzeEpisodeRequest, hash: string): string {
    return path.join(
      this.seriesDir(request.context.seriesId),
      'episodes',
      safeId(request.context.episodeId) + '-characters-' + hash + '.json'
    );
  }

  private dialoguePhasePath(request: AnalyzeEpisodeRequest, hash: string): string {
    return path.join(
      this.seriesDir(request.context.seriesId),
      'episodes',
      safeId(request.context.episodeId) + '-dialogue-' + hash + '.json'
    );
  }

  async readAudio(cacheKey: string): Promise<string | null> {
    if (!/^[a-f0-9]{64}$/.test(cacheKey)) return null;
    try {
      return (await readFile(path.join(this.dataRoot, 'tts-cache', cacheKey + '.wav'))).toString('base64');
    } catch {
      return null;
    }
  }

  async updateCharacter(seriesId: string, character: CharacterAnalysis): Promise<CharacterRegistry> {
    return this.withSeriesLock(seriesId, async () => {
      const registry = await this.requireRegistry(seriesId);
      const old = registry.characters.find((entry) => entry.characterId === character.characterId);
      const sanitized = sanitizeCharacter(character, true);
      if (!old || !sanitized) throw new Error('Ungültige Charakterdaten.');
      const identity = identityFor(old, 'legacy');
      const voiceChanged = JSON.stringify(old.voiceProfile) !== JSON.stringify(sanitized.voiceProfile);
      const updated: CharacterAnalysis = {
        ...old,
        canonicalName: sanitized.canonicalName,
        voiceProfile: sanitized.voiceProfile,
        identity: {
          ...identity,
          kind: sanitized.canonicalName !== old.canonicalName
            ? (isRoleName(sanitized.canonicalName) ? 'provisional' : 'named') : identity.kind,
          ...(voiceChanged ? { voiceLocked: true } : {})
        }
      };
      return this.commitIdentityEdit(seriesId, registry, {
        ...registry, characters: registry.characters.map((entry) => entry === old ? updated : entry)
      });
    });
  }

  async editCharacterIdentity(seriesId: string, edit: CharacterIdentityEdit): Promise<CharacterRegistry> {
    return this.withSeriesLock(seriesId, async () => {
      const registry = await this.requireRegistry(seriesId);
      const id = 'fromId' in edit ? edit.fromId : edit.characterId;
      const source = registry.characters.find((entry) => entry.characterId === id);
      if (!source) throw new Error('Die Figur wurde nicht gefunden.');
      const identity = identityFor(source, 'legacy');
      if (edit.kind === 'confirm-alias' || edit.kind === 'reject-alias' || edit.kind === 'set-speaking') {
        const name = edit.kind === 'set-speaking' ? null : edit.name.trim();
        const key = characterNameKey(name);
        if (edit.kind === 'confirm-alias' && (isRoleName(name) || identity.kind !== 'named')) {
          throw new Error('Für einen serienweiten Alias sind ein eindeutiger Figurenname und ein Alias ohne Rollenbezeichnung erforderlich.');
        }
        if (name === '' || (edit.kind === 'reject-alias' && !identity.aliases.some((alias) => characterNameKey(alias.name) === key))) {
          throw new Error('Der Alias wurde nicht gefunden.');
        }
        const aliases = identity.aliases.filter((alias) => alias.source !== 'manual' || characterNameKey(alias.name) !== key);
        if (name) aliases.push({
          name, kind: isRoleName(name) ? 'role' : 'name', source: 'manual',
          status: edit.kind === 'reject-alias' ? 'rejected' : 'confirmed'
        });
        const updated: CharacterAnalysis = {
          ...source,
          aliases: edit.kind === 'reject-alias' ? source.aliases.filter((alias) => characterNameKey(alias) !== key)
            : name ? [...new Set([...source.aliases, name])] : source.aliases,
          identity: edit.kind === 'set-speaking' ? { ...identity, speaking: edit.speaking } : { ...identity, aliases }
        };
        return this.commitIdentityEdit(seriesId, registry, {
          ...registry, characters: registry.characters.map((entry) => entry === source ? updated : entry),
          ...(edit.kind === 'reject-alias' ? {
            mergeProposals: registry.mergeProposals?.filter((proposal) => characterNameKey(proposal.name) !== key
              || (proposal.fromId !== id && proposal.toId !== id)) ?? []
          } : {})
        });
      }
      const at = new Date().toISOString();
      if (edit.kind === 'merge') {
        const target = registry.characters.find((entry) => entry.characterId === edit.toId);
        if (!target || target === source || target.identity?.speaking === 'non-speaking'
          || (target.identity?.kind === 'provisional' && target.identity.episodeId !== identity.episodeId)) {
          throw new Error('Ungültiges Merge-Ziel.');
        }
        const targetIdentity = identityFor(target, 'legacy');
        const confirmedName = source.canonicalName && !isRoleName(source.canonicalName) ? source.canonicalName : null;
        const aliases = [
          ...targetIdentity.aliases.filter((alias) => alias.status !== 'rejected'
            || characterNameKey(alias.name) !== characterNameKey(confirmedName)),
          ...identity.aliases.filter((alias) => alias.status !== 'rejected')
        ];
        if (confirmedName) aliases.push({ name: confirmedName, kind: 'name', source: 'manual', status: 'confirmed' });
        const merged: CharacterAnalysis = {
          ...target,
          aliases: [...new Set(aliases.map((entry) => entry.name))],
          identity: { ...targetIdentity, aliases }
        };
        return this.commitIdentityEdit(seriesId, registry, {
          ...registry,
          characters: registry.characters.filter((entry) => entry !== source).map((entry) => entry === target ? merged : entry),
          identityChanges: [...(registry.identityChanges ?? []), { kind: 'merge', fromId: id, toId: edit.toId, at, source }],
          mergeProposals: registry.mergeProposals?.filter((entry) => entry.fromId !== id && entry.toId !== id) ?? []
        });
      }
      const stored = await this.findEpisodeAnalysis(seriesId, edit.episodeId, edit.analysisHash);
      const line = stored?.analysis.lines.find((entry) => entry.lineId === edit.lineId);
      if (!stored || !line || line.speakerId !== id || !edit.name.trim()) {
        throw new Error('Für die Abspaltung muss der aktuelle Untertitel dieser Figur zugeordnet sein.');
      }
      const name = edit.name.trim();
      const split: CharacterAnalysis = {
        ...source, characterId: 'char_' + randomUUID().replace(/-/g, ''), canonicalName: name, aliases: [],
        identity: {
          kind: isRoleName(name) ? 'provisional' : 'named',
          ...(isRoleName(name) ? { episodeId: edit.episodeId } : {}),
          speaking: 'speaking', aliases: []
        }
      };
      return this.commitIdentityEdit(seriesId, registry, {
        ...registry, characters: [...registry.characters, split],
        identityChanges: [...(registry.identityChanges ?? []), {
          kind: 'split', fromId: id, toId: split.characterId, at, source, episodeId: edit.episodeId, lineId: edit.lineId
        }]
      }, { stored, lineId: edit.lineId, speakerId: split.characterId });
    });
  }

  async updateLineSpeaker(
    seriesId: string,
    episodeId: string,
    analysisHash: string,
    lineId: string,
    speakerId: string | null
  ): Promise<EpisodeSpeakerAnalysis | null> {
    return this.withSeriesLock(seriesId, async () => {
      const registry = await this.requireRegistry(seriesId);
      const stored = await this.findEpisodeAnalysis(seriesId, episodeId, analysisHash);
      if (!stored?.analysis.lines.some((line) => line.lineId === lineId)) return null;
      const candidate = registry.characters.find((entry) => entry.characterId === speakerId);
      if (speakerId && (!candidate || !canAssignSpeaker(candidate, episodeId))) return null;
      await this.commitIdentityEdit(seriesId, registry, registry, { stored, lineId, speakerId });
      return (await this.findEpisodeAnalysis(seriesId, episodeId, analysisHash))?.analysis ?? null;
    });
  }

  async loadAudioManifest(
    seriesId: string,
    episodeId: string,
    analysisHash: string
  ): Promise<EpisodeAudioManifest | null> {
    if (!/^[a-f0-9]{64}$/.test(analysisHash)) return null;
    return this.withManifestLock(async () => {
      const manifestPath = this.manifestPath(seriesId, episodeId, analysisHash);
      const stored = await readJson<unknown>(manifestPath);
      const manifest = await this.normalizeAudioManifest(stored, seriesId, episodeId, analysisHash);
      if (!manifest) return null;
      // A missing cache file invalidates only that engine/line, never all
      // already completed work for the episode.
      if (!isCurrentAudioManifest(stored, manifest)) await atomicWriteJson(manifestPath, manifest);
      return manifest;
    });
  }

  async saveAudioManifest(manifest: EpisodeAudioManifest): Promise<EpisodeAudioManifest> {
    if (!/^[a-f0-9]{64}$/.test(manifest.analysisHash)) throw new Error('Ungültiger Analyse-Hash.');
    const normalized: EpisodeAudioManifest = {
      ...manifest,
      schemaVersion: EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION,
      lines: manifest.lines.map((line) => ({
        lineId: line.lineId,
        qwen: line.qwen?.engine === 'qwen' ? line.qwen : line.audio?.engine === 'qwen' ? line.audio : null,
        supertonic: line.supertonic?.engine === 'supertonic' ? line.supertonic : line.audio?.engine === 'supertonic' ? line.audio : null
      }))
    };
    await this.withManifestLock(async () => {
      await atomicWriteJson(this.manifestPath(normalized.seriesId, normalized.episodeId, normalized.analysisHash), normalized);
    });
    return normalized;
  }

  async updateAudioManifestLine(
    seriesId: string,
    episodeId: string,
    analysisHash: string,
    lineId: string,
    engine: 'qwen' | 'supertonic',
    audio: PreparedAudioPayload
  ): Promise<EpisodeAudioManifest> {
    if (!/^[a-f0-9]{64}$/.test(analysisHash)) throw new Error('Invalid analysis hash.');
    if (audio.engine !== engine) throw new Error(`Audio engine ${audio.engine} does not match manifest slot ${engine}.`);
    return this.withManifestLock(async () => {
      const manifestPath = this.manifestPath(seriesId, episodeId, analysisHash);
      const stored = await readJson<unknown>(manifestPath);
      const current = await this.normalizeAudioManifest(stored, seriesId, episodeId, analysisHash) ?? {
        schemaVersion: EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION,
        seriesId,
        episodeId,
        analysisHash,
        lines: [],
        updatedAt: new Date().toISOString()
      };
      const lines = current.lines.map((line) => ({ ...line }));
      const index = lines.findIndex((line) => line.lineId === lineId);
      const existing = index >= 0 ? lines[index]! : { lineId, qwen: null, supertonic: null };
      const next = { ...existing, [engine]: audio };
      if (index >= 0) lines[index] = next;
      else lines.push(next);
      const result: EpisodeAudioManifest = {
        ...current,
        lines,
        updatedAt: new Date().toISOString()
      };
      await atomicWriteJson(manifestPath, result);
      return result;
    });
  }

  async clearAudioManifestEngine(
    seriesId: string,
    episodeId: string,
    analysisHash: string,
    engine: 'qwen' | 'supertonic'
  ): Promise<EpisodeAudioManifest | null> {
    if (!/^[a-f0-9]{64}$/.test(analysisHash)) return null;
    const removedCacheKeys = new Set<string>();
    const result = await this.withManifestLock(async () => {
      const manifestPath = this.manifestPath(seriesId, episodeId, analysisHash);
      const stored = await readJson<unknown>(manifestPath);
      const current = await this.normalizeAudioManifest(stored, seriesId, episodeId, analysisHash);
      if (!current) return null;
      const lines = current.lines.flatMap((line) => {
        const removed = line[engine];
        if (removed) removedCacheKeys.add(removed.cacheKey);
        const next = { ...line, [engine]: null };
        return next.qwen || next.supertonic ? [next] : [];
      });
      const next: EpisodeAudioManifest = {
        ...current,
        lines,
        updatedAt: new Date().toISOString()
      };
      await atomicWriteJson(manifestPath, next);
      return next;
    });
    if (removedCacheKeys.size > 0) {
      const stillReferenced = await this.referencedAudioCacheKeys();
      await Promise.all(
        [...removedCacheKeys]
          .filter((cacheKey) => /^[a-f0-9]{64}$/.test(cacheKey) && !stillReferenced.has(cacheKey))
          .flatMap((cacheKey) => [
            unlink(path.join(this.dataRoot, 'tts-cache', cacheKey + '.wav')).catch(() => undefined),
            unlink(path.join(this.dataRoot, 'tts-cache', cacheKey + '.json')).catch(() => undefined)
          ])
      );
    }
    return result;
  }

  async deleteEpisodeAudioData(seriesId: string, episodeId: string, analysisHash: string): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(analysisHash)) return;
    const manifestFile = this.manifestPath(seriesId, episodeId, analysisHash);
    const manifest = await readJson<EpisodeAudioManifest>(manifestFile);
    if (!manifest || manifest.analysisHash !== analysisHash) return;
    const cacheKeys = audioCacheKeys(manifest);
    await unlink(manifestFile).catch(() => undefined);
    const stillReferenced = await this.referencedAudioCacheKeys();
    await Promise.all(
      [...cacheKeys]
        .filter((cacheKey) => /^[a-f0-9]{64}$/.test(cacheKey) && !stillReferenced.has(cacheKey))
        .flatMap((cacheKey) => [
          unlink(path.join(this.dataRoot, 'tts-cache', cacheKey + '.wav')).catch(() => undefined),
          unlink(path.join(this.dataRoot, 'tts-cache', cacheKey + '.json')).catch(() => undefined)
        ])
    );
  }

  async deleteEpisodeData(seriesId: string, episodeId: string): Promise<void> {
    await this.cancelEpisode(seriesId, episodeId);
    return this.withSeriesLock(seriesId, () => this.deleteEpisodeFiles(seriesId, episodeId));
  }

  private async deleteEpisodeFiles(seriesId: string, episodeId: string): Promise<void> {
    await this.finishIdentityEdit(seriesId);
    const targetDirectory = path.join(this.seriesDir(seriesId), 'episodes');
    const prefix = safeId(episodeId) + '-';
    const overridesName = safeId(episodeId) + '.speakers.json';
    const cacheKeys = new Set<string>();
    try {
      const names = await readdir(targetDirectory);
      for (const name of names.filter((candidate) => candidate.startsWith(prefix) && candidate.endsWith('.audio.json'))) {
        const manifest = await readJson<EpisodeAudioManifest>(path.join(targetDirectory, name));
        for (const cacheKey of audioCacheKeys(manifest)) cacheKeys.add(cacheKey);
      }
      await Promise.all(
        names
          .filter((name) => name === overridesName || (name.startsWith(prefix) && name.endsWith('.json')))
          .map((name) => unlink(path.join(targetDirectory, name)).catch(() => undefined))
      );
    } catch {
      // Die Episode kann noch ohne Analyse-/Audio-Dateien in der Queue liegen.
    }
    const stillReferenced = await this.referencedAudioCacheKeys();
    await Promise.all(
      [...cacheKeys]
        .filter((cacheKey) => /^[a-f0-9]{64}$/.test(cacheKey) && !stillReferenced.has(cacheKey))
        .flatMap((cacheKey) => [
          unlink(path.join(this.dataRoot, 'tts-cache', cacheKey + '.wav')).catch(() => undefined),
          unlink(path.join(this.dataRoot, 'tts-cache', cacheKey + '.json')).catch(() => undefined)
        ])
    );
  }

  async getCharacterRegistry(seriesId: string): Promise<CharacterRegistry | null> {
    return this.withSeriesLock(seriesId, () => this.loadRegistry(seriesId));
  }

  async getStoredAnalysis(seriesId: string, episodeId: string, hash: string): Promise<EpisodeSpeakerAnalysis | null> {
    return this.withSeriesLock(seriesId, async () => {
      await this.finishIdentityEdit(seriesId);
      return (await this.findEpisodeAnalysis(seriesId, episodeId, hash))?.analysis ?? null;
    });
  }

  private async withSeriesLock<T>(seriesId: string, task: () => Promise<T>): Promise<T> {
    const key = safeId(seriesId);
    const operation = (this.seriesOperations.get(key) ?? Promise.resolve()).then(task);
    const settled = operation.then(() => undefined, () => undefined);
    this.seriesOperations.set(key, settled);
    try {
      return await operation;
    } finally {
      if (this.seriesOperations.get(key) === settled) this.seriesOperations.delete(key);
    }
  }

  private async requireRegistry(seriesId: string): Promise<CharacterRegistry> {
    const registry = await this.loadRegistry(seriesId);
    if (!registry) throw new Error('Die Charakter-Registry wurde noch nicht erstellt.');
    return registry;
  }

  private async loadRegistry(seriesId: string): Promise<CharacterRegistry | null> {
    await this.finishIdentityEdit(seriesId);
    const file = path.join(this.seriesDir(seriesId), 'characters.json');
    const original = await readOptionalText(file);
    if (original === null) return null;
    const registry = JSON.parse(original) as CharacterRegistry;
    if (registry.schemaVersion === CHARACTER_REGISTRY_SCHEMA_VERSION) return registry;
    if (![1, 2, 3].includes(registry.schemaVersion) || !Array.isArray(registry.characters)) {
      throw new Error('Unbekannte Charakter-Registry-Version.');
    }
    const backup = path.join(this.seriesDir(seriesId), 'characters.pre-v4.json');
    if (await readOptionalText(backup) === null) await atomicWriteText(backup, original);
    const characters = registry.characters.flatMap((raw) => {
      const character = sanitizeCharacter(raw, true);
      return character ? [{ ...character, identity: identityFor(character, 'legacy') }] : [];
    });
    const suspectIds = new Set(registry.characters.filter((character) =>
      !characters.some((entry) => entry.characterId === character.characterId)
      || (Array.isArray(character.aliases) && character.aliases.some((alias) =>
        typeof alias === 'string' && characterNameKey(alias) !== characterNameKey(character.canonicalName)
      ))).map((character) => character.characterId));
    const affected = (await this.episodeAnalyses(seriesId)).filter(({ analysis }) =>
      analysis.lines.some((line) => line.speakerId !== null && suspectIds.has(line.speakerId))
    );
    const migrated: CharacterRegistry = {
      ...registry, schemaVersion: CHARACTER_REGISTRY_SCHEMA_VERSION, characters,
      updatedAt: new Date().toISOString(),
      legacyReview: { characterIds: [...suspectIds], episodeIds: [...new Set(affected.map(({ analysis }) => analysis.episodeId))] }
    };
    await atomicWriteJson(file, migrated);
    return migrated;
  }

  private async episodeAnalyses(seriesId: string): Promise<StoredAnalysis[]> {
    const dir = path.join(this.seriesDir(seriesId), 'episodes');
    const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const analyses: StoredAnalysis[] = [];
    for (const name of names) {
      if (!/-[a-f0-9]{64}\.json$/.test(name)) continue;
      const analysis = await readJson<EpisodeSpeakerAnalysis>(path.join(dir, name));
      if (analysis?.schemaVersion === EPISODE_ANALYSIS_SCHEMA_VERSION && analysis.seriesId === seriesId
        && Array.isArray(analysis.lines) && Array.isArray(analysis.characters)) analyses.push({ name, analysis });
    }
    return analyses;
  }

  private async findEpisodeAnalysis(seriesId: string, episodeId: string, hash: string): Promise<StoredAnalysis | null> {
    if (!/^[a-f0-9]{64}$/.test(hash)) return null;
    const name = safeId(episodeId) + '-' + hash + '.json';
    const analysis = await readJson<EpisodeSpeakerAnalysis>(path.join(this.seriesDir(seriesId), 'episodes', name));
    return analysis?.schemaVersion === EPISODE_ANALYSIS_SCHEMA_VERSION && analysis.seriesId === seriesId
      && analysis.episodeId === episodeId ? { name, analysis } : null;
  }

  private speakerOverridesPath(seriesId: string, episodeId: string): string {
    return path.join(this.seriesDir(seriesId), 'episodes', safeId(episodeId) + '.speakers.json');
  }

  private readSpeakerOverrides(seriesId: string, episodeId: string): Promise<SpeakerOverrides | null> {
    return readJson<SpeakerOverrides>(this.speakerOverridesPath(seriesId, episodeId));
  }

  private async commitIdentityEdit(
    seriesId: string,
    previous: CharacterRegistry,
    registry: CharacterRegistry,
    lineEdit?: { stored: StoredAnalysis; lineId: string; speakerId: string | null }
  ): Promise<CharacterRegistry> {
    const at = new Date().toISOString();
    const next = { ...registry, updatedAt: at };
    const byId = new Map(registry.characters.map((entry) => [entry.characterId, entry]));
    const previousById = new Map(previous.characters.map((entry) => [entry.characterId, entry]));
    const edits: IdentityJournal['edits'] = [];
    for (const stored of await this.episodeAnalyses(seriesId)) {
      const analysis = structuredClone(stored.analysis);
      const editLine = lineEdit?.stored.name === stored.name ? lineEdit : undefined;
      const used = new Set<string>();
      for (const line of analysis.lines) {
        const id = line.lineId === editLine?.lineId ? editLine.speakerId : resolveCharacterId(registry, line.speakerId);
        line.speakerId = id && byId.get(id)?.identity?.speaking === 'non-speaking' ? null : id;
        if (line.speakerId) used.add(line.speakerId);
      }
      const historical = new Map(analysis.characters.map((entry) => [entry.characterId, entry]));
      analysis.characters = [...used].flatMap((id) => {
        const current = byId.get(id);
        const snapshot = historical.get(id);
        const character = current !== previousById.get(id) ? current ?? snapshot : snapshot ?? current;
        return character ? [character] : [];
      });
      repairInconsistentSpeechGroups(analysis.lines);
      if (JSON.stringify(analysis) !== JSON.stringify(stored.analysis)) {
        const invalidated = changedAudioLines(stored.analysis, analysis);
        if (invalidated.size > 0) analysis.identityAudioRevision = randomUUID();
        edits.push({ name: stored.name, analysis, invalidated: [...invalidated] });
      }
    }
    let override: IdentityJournal['override'];
    if (lineEdit) {
      const { episodeId, identityInputHash } = lineEdit.stored.analysis;
      const previous = await this.readSpeakerOverrides(seriesId, episodeId);
      override = {
        episodeId, value: {
          ...(identityInputHash ? { inputHash: identityInputHash } : {}),
          lines: {
            ...(previous?.inputHash && previous.inputHash !== identityInputHash ? {} : previous?.lines),
            [lineEdit.lineId]: lineEdit.speakerId
          }
        }
      };
    }
    const journal: IdentityJournal = { registry: next, edits, ...(override ? { override } : {}) };
    await atomicWriteJson(path.join(this.seriesDir(seriesId), 'characters.pending.json'), journal);
    await this.finishIdentityEdit(seriesId);
    return next;
  }

  private async finishIdentityEdit(seriesId: string): Promise<void> {
    const dir = this.seriesDir(seriesId);
    const journalPath = path.join(dir, 'characters.pending.json');
    const text = await readOptionalText(journalPath);
    if (text === null) return;
    const { registry, edits, override } = JSON.parse(text) as IdentityJournal;
    await this.withManifestLock(async () => {
      for (const { name, analysis, invalidated } of edits) {
        const file = path.join(dir, 'episodes', name);
        const manifestFile = file.replace(/\.json$/, '.audio.json');
        if (invalidated.length) {
          const text = await readOptionalText(manifestFile);
          if (text !== null) {
            const manifest = JSON.parse(text) as EpisodeAudioManifest;
            const invalidatedIds = new Set(invalidated);
            await atomicWriteJson(manifestFile, {
              ...manifest, lines: manifest.lines.filter((line) => !invalidatedIds.has(line.lineId))
            });
          }
        }
        await atomicWriteJson(file, analysis);
      }
      if (override) await atomicWriteJson(this.speakerOverridesPath(seriesId, override.episodeId), override.value);
      await atomicWriteJson(path.join(dir, 'characters.json'), registry);
      await unlink(journalPath);
    });
  }

  private async reuseUnaffectedAudio(
    previous: StoredAnalysis, analysis: EpisodeSpeakerAnalysis, hash: string
  ): Promise<void> {
    const { seriesId, episodeId } = analysis;
    const oldHash = previous.name.slice(-69, -5);
    await this.withManifestLock(async () => {
      const manifestFile = this.manifestPath(seriesId, episodeId, hash);
      if (await readOptionalText(manifestFile) !== null) return;
      const manifest = await readJson<EpisodeAudioManifest>(this.manifestPath(seriesId, episodeId, oldHash));
      if (!manifest) return;
      const changed = changedAudioLines(previous.analysis, analysis);
      await atomicWriteJson(manifestFile, {
        ...manifest, analysisHash: hash, lines: manifest.lines.filter((line) => !changed.has(line.lineId))
      });
    });
  }

  async deleteSeriesData(seriesId: string): Promise<void> {
    // A profile deletion must win over an analysis that was already writing
    // this series. Queue deletion prevents new work from being claimed.
    await this.cancelSeries(seriesId);
    return this.withSeriesLock(seriesId, () => this.deleteSeriesFiles(seriesId));
  }

  private async deleteSeriesFiles(seriesId: string): Promise<void> {
    const targetDirectory = this.seriesDir(seriesId);
    const cacheKeys = new Set<string>();
    try {
      const episodesDirectory = path.join(targetDirectory, 'episodes');
      const names = await readdir(episodesDirectory);
      for (const name of names.filter((candidate) => candidate.endsWith('.audio.json'))) {
        const manifest = await readJson<EpisodeAudioManifest>(path.join(episodesDirectory, name));
        for (const cacheKey of audioCacheKeys(manifest)) cacheKeys.add(cacheKey);
      }
    } catch {
      // Ein Profil kann noch keine vorbereiteten Audio-Manifeste besitzen.
    }
    await rm(targetDirectory, { recursive: true, force: true });
    const stillReferenced = await this.referencedAudioCacheKeys();
    try {
      const cacheDirectory = path.join(this.dataRoot, 'tts-cache');
      const names = await readdir(cacheDirectory);
      for (const name of names.filter((candidate) => /^[a-f0-9]{64}\.json$/.test(candidate))) {
        const metadata = await readJson<{ seriesId?: string }>(path.join(cacheDirectory, name));
        if (metadata?.seriesId === seriesId) cacheKeys.add(name.slice(0, 64));
      }
    } catch {
      // Noch kein globaler TTS-Cache vorhanden.
    }
    await Promise.all(
      [...cacheKeys]
        .filter((cacheKey) => /^[a-f0-9]{64}$/.test(cacheKey) && !stillReferenced.has(cacheKey))
        .flatMap((cacheKey) => [
          unlink(path.join(this.dataRoot, 'tts-cache', cacheKey + '.wav')).catch(() => undefined),
          unlink(path.join(this.dataRoot, 'tts-cache', cacheKey + '.json')).catch(() => undefined)
        ])
    );
  }

  private seriesDir(seriesId: string): string {
    return path.join(this.dataRoot, 'series', safeId(seriesId));
  }

  private manifestPath(seriesId: string, episodeId: string, analysisHash: string): string {
    return path.join(
      this.seriesDir(seriesId),
      'episodes',
      safeId(episodeId) + '-' + analysisHash + '.audio.json'
    );
  }

  private async referencedAudioCacheKeys(): Promise<Set<string>> {
    const referenced = new Set<string>();
    try {
      const series = await readdir(path.join(this.dataRoot, 'series'), { withFileTypes: true });
      for (const seriesEntry of series) {
        if (!seriesEntry.isDirectory()) continue;
        const episodesDirectory = path.join(this.dataRoot, 'series', seriesEntry.name, 'episodes');
        try {
          const names = await readdir(episodesDirectory);
          for (const name of names.filter((candidate) => candidate.endsWith('.audio.json'))) {
            const manifest = await readJson<EpisodeAudioManifest>(path.join(episodesDirectory, name));
            for (const cacheKey of audioCacheKeys(manifest)) referenced.add(cacheKey);
          }
        } catch {
          // Serien ohne vorbereitete Episoden enthalten kein Manifest.
        }
      }
    } catch {
      // Noch keine Seriendaten vorhanden.
    }
    return referenced;
  }

  private async normalizeAudioManifest(
    value: unknown,
    seriesId: string,
    episodeId: string,
    analysisHash: string
  ): Promise<EpisodeAudioManifest | null> {
    if (!isRecord(value) || value.analysisHash !== analysisHash || !Array.isArray(value.lines)) return null;
    const lines: EpisodeAudioManifest['lines'] = [];
    for (const candidate of value.lines) {
      if (!isRecord(candidate) || typeof candidate.lineId !== 'string') continue;
      const legacyAudio = isPreparedAudio(candidate.audio) ? candidate.audio : null;
      const qwenCandidate = isPreparedAudio(candidate.qwen) && candidate.qwen.engine === 'qwen'
        ? candidate.qwen
        : legacyAudio?.engine === 'qwen' ? legacyAudio : null;
      const supertonicCandidate = isPreparedAudio(candidate.supertonic) && candidate.supertonic.engine === 'supertonic'
        ? candidate.supertonic
        : legacyAudio?.engine === 'supertonic' ? legacyAudio : null;
      const qwen = qwenCandidate && await this.audioFileExists(qwenCandidate) ? qwenCandidate : null;
      const supertonic = supertonicCandidate && await this.audioFileExists(supertonicCandidate) ? supertonicCandidate : null;
      if (qwen || supertonic) lines.push({ lineId: candidate.lineId, qwen, supertonic });
    }
    return {
      schemaVersion: EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION,
      seriesId,
      episodeId,
      analysisHash,
      lines,
      updatedAt: typeof value.updatedAt === 'string' ? value.updatedAt : new Date().toISOString()
    };
  }

  private audioFileExists(audio: PreparedAudioPayload): Promise<boolean> {
    if (!/^[a-f0-9]{64}$/.test(audio.cacheKey)) return Promise.resolve(false);
    return fileExists(path.join(this.dataRoot, 'tts-cache', audio.cacheKey + '.wav'));
  }

  private async withManifestLock<T>(task: () => Promise<T>): Promise<T> {
    const running = this.manifestOperation.then(task, task);
    this.manifestOperation = running.then(() => undefined, () => undefined);
    return running;
  }
}

function isPreparedAudio(value: unknown): value is PreparedAudioPayload {
  return isRecord(value)
    && typeof value.cacheKey === 'string'
    && (value.engine === 'qwen' || value.engine === 'supertonic' || value.engine === 'piper')
    && typeof value.voiceId === 'string';
}

function audioCacheKeys(manifest: EpisodeAudioManifest | null): Set<string> {
  const keys = new Set<string>();
  for (const line of manifest?.lines ?? []) {
    if (line.qwen) keys.add(line.qwen.cacheKey);
    if (line.supertonic) keys.add(line.supertonic.cacheKey);
    if (line.audio) keys.add(line.audio.cacheKey);
  }
  return keys;
}

function isCurrentAudioManifest(value: unknown, normalized: EpisodeAudioManifest): boolean {
  if (!isRecord(value) || value.schemaVersion !== EPISODE_AUDIO_MANIFEST_SCHEMA_VERSION || !Array.isArray(value.lines)) return false;
  return JSON.stringify(value) === JSON.stringify(normalized);
}

export function createEpisodeAnalysisHash(request: AnalyzeEpisodeRequest): string {
  const translationRequired = requiresGermanSubtitleTranslation(request.subtitleLanguage);
  const sourceSubtitleLanguage = normalizeSubtitleLanguage(request.subtitleLanguage);
  return hashJson({
    schemaVersion: EPISODE_ANALYSIS_SCHEMA_VERSION,
    characterPromptVersion: characterPromptVersion(request),
    dialoguePromptVersion: dialoguePromptVersion(request, translationRequired),
    ...(request.provider === 'ki-api' ? { provider: 'ki-api' } : {}),
    model: request.model,
    reasoning: request.reasoning,
    seriesId: request.context.seriesId,
    episodeId: request.context.episodeId,
    ...(translationRequired
      ? {
          sourceSubtitleLanguage,
          translationPromptVersion: DIALOGUE_TRANSLATION_PROMPT_VERSION
        }
      : {}),
    lines: openAiLines(request),
    ...(request.subtitleEvidence ? { subtitleEvidence: request.subtitleEvidence } : {})
  });
}

export function createCharacterIdentificationHash(
  request: AnalyzeEpisodeRequest,
  registry: CharacterRegistry
): string {
  return hashJson({
    schemaVersion: CHARACTER_IDENTIFICATION_SCHEMA_VERSION,
    promptVersion: characterPromptVersion(request),
    ...(request.provider === 'ki-api' ? { provider: 'ki-api' } : {}),
    model: request.model,
    reasoning: request.reasoning,
    episode: request.context,
    knownCharacters: registryFingerprint(registry, request.context.episodeId),
    lines: openAiLines(request),
    ...(request.subtitleEvidence ? { subtitleEvidence: request.subtitleEvidence } : {})
  });
}

export function createDialogueAnalysisHash(
  request: AnalyzeEpisodeRequest,
  identification: EpisodeIdentification,
  registry: CharacterRegistry
): string {
  const translationRequired = requiresGermanSubtitleTranslation(request.subtitleLanguage);
  const sourceSubtitleLanguage = normalizeSubtitleLanguage(request.subtitleLanguage);
  return hashJson({
    schemaVersion: DIALOGUE_ANALYSIS_SCHEMA_VERSION,
    promptVersion: dialoguePromptVersion(request, translationRequired),
    ...(request.provider === 'ki-api' ? { provider: 'ki-api' } : {}),
    model: request.model,
    reasoning: request.reasoning,
    ...(translationRequired ? { sourceSubtitleLanguage, targetSubtitleLanguage: 'de-DE' } : {}),
    newCharacters: promptCharacters(identification.characters, request.context.episodeId),
    knownCharacters: registryFingerprint(registry, request.context.episodeId),
    lines: openAiLines(request),
    ...(request.subtitleEvidence ? { subtitleEvidence: request.subtitleEvidence } : {})
  });
}

export function createAudioCacheKey(input: object): string {
  return hashJson(input);
}

function createFinalAnalysisHash(dialogueHash: string): string {
  return hashJson({ schemaVersion: EPISODE_ANALYSIS_SCHEMA_VERSION, dialogueHash });
}

function openAiLines(request: AnalyzeEpisodeRequest) {
  return request.lines.map(({ id, startMs, endMs, style, name, text, localTypeHint }) => ({
    id,
    startMs,
    endMs,
    style,
    name,
    text,
    localTypeHint
  }));
}

function characterIdentificationInstructions(request: AnalyzeEpisodeRequest): string {
  if (request.subtitleEvidence?.mode === 'speaker-names') {
    return `${CHARACTER_IDENTIFICATION_SYSTEM_PROMPT}\n${MULTILINGUAL_NAME_EVIDENCE_INSTRUCTIONS}`;
  }
  if (request.subtitleEvidence?.mode === 'bilingual-context') {
    return `${CHARACTER_IDENTIFICATION_SYSTEM_PROMPT}\n${BILINGUAL_CONTEXT_INSTRUCTIONS}`;
  }
  return CHARACTER_IDENTIFICATION_SYSTEM_PROMPT;
}

function dialogueInstructions(request: AnalyzeEpisodeRequest, translationRequired: boolean): string {
  const base = translationRequired ? DIALOGUE_TRANSLATION_SYSTEM_PROMPT : DIALOGUE_ANALYSIS_SYSTEM_PROMPT;
  if (request.subtitleEvidence?.mode === 'speaker-names') return `${base}\n${MULTILINGUAL_NAME_EVIDENCE_INSTRUCTIONS}`;
  if (request.subtitleEvidence?.mode === 'bilingual-context') return `${base}\n${BILINGUAL_CONTEXT_INSTRUCTIONS}`;
  return base;
}

function characterPromptVersion(request: AnalyzeEpisodeRequest): string {
  if (request.subtitleEvidence?.mode === 'speaker-names') {
    return `${CHARACTER_IDENTIFICATION_PROMPT_VERSION}+${MULTILINGUAL_NAME_EVIDENCE_PROMPT_VERSION}`;
  }
  if (request.subtitleEvidence?.mode === 'bilingual-context') {
    return `${CHARACTER_IDENTIFICATION_PROMPT_VERSION}+${BILINGUAL_CONTEXT_PROMPT_VERSION}`;
  }
  return CHARACTER_IDENTIFICATION_PROMPT_VERSION;
}

function dialoguePromptVersion(request: AnalyzeEpisodeRequest, translationRequired: boolean): string {
  const base = translationRequired ? DIALOGUE_TRANSLATION_PROMPT_VERSION : DIALOGUE_ANALYSIS_PROMPT_VERSION;
  if (request.subtitleEvidence?.mode === 'speaker-names') return `${base}+${MULTILINGUAL_NAME_EVIDENCE_PROMPT_VERSION}`;
  if (request.subtitleEvidence?.mode === 'bilingual-context') return `${base}+${BILINGUAL_CONTEXT_PROMPT_VERSION}`;
  return base;
}

function registryFingerprint(registry: CharacterRegistry, episodeId: string) {
  return {
    schemaVersion: registry.schemaVersion,
    seriesId: registry.seriesId,
    seriesName: registry.seriesName,
    characters: promptCharacters(registry.characters, episodeId)
  };
}

function validateIdentification(
  value: unknown,
  request: AnalyzeEpisodeRequest,
  allowCachedInternal = false
): EpisodeIdentification {
  if (!isRecord(value) || 'lines' in value || 'confidence' in value || !Array.isArray(value.characters)) {
    throw new Error('Character Structured Output hat nicht die erwartete Form oder Episode.');
  }
  const isCachedInternal = allowCachedInternal;
  if (isCachedInternal && (
    value.schemaVersion !== CHARACTER_IDENTIFICATION_SCHEMA_VERSION
    || value.seriesId !== request.context.seriesId
    || value.episodeId !== request.context.episodeId
  )) {
    throw new Error('Character Structured Output hat nicht die erwartete Form oder Episode.');
  }
  if (!isCachedInternal && Object.keys(value).some((key) => key !== 'characters')) {
    throw new Error('Character Structured Output enthält redundante Metadaten.');
  }
  const characters: CharacterAnalysis[] = [];
  const ids = new Set<string>();
  for (const candidate of value.characters) {
    const character = sanitizeCharacter(candidate);
    if (!character || ids.has(character.characterId)) {
      throw new Error('Character Structured Output enthält ungültige oder doppelte Charakterdaten.');
    }
    ids.add(character.characterId);
    characters.push(character);
  }
  return {
    schemaVersion: CHARACTER_IDENTIFICATION_SCHEMA_VERSION,
    seriesId: request.context.seriesId,
    episodeId: request.context.episodeId,
    animeTitle: request.context.seriesName,
    episodeNumber: request.context.episodeNumber,
    episodeTitle: request.context.episodeTitle,
    characters
  };
}

function validateDialogueAnalysis(
  value: unknown,
  request: AnalyzeEpisodeRequest,
  registry: CharacterRegistry,
  allowCachedInternal = false,
  aliases: ReadonlyMap<string, string> = new Map()
): {
  analysis: EpisodeDialogueAnalysis;
  missingLineCount: number;
  unknownSpeakerCount: number;
  repairedSpeechGroupCount: number;
} {
  if (!isRecord(value) || !Array.isArray(value.lines)) {
    throw new Error('Dialogue Structured Output hat nicht die erwartete Form oder Episode.');
  }
  const isCachedInternal = allowCachedInternal;
  if (isCachedInternal && (
    value.schemaVersion !== DIALOGUE_ANALYSIS_SCHEMA_VERSION
    || value.seriesId !== request.context.seriesId
    || value.episodeId !== request.context.episodeId
  )) {
    throw new Error('Dialogue Structured Output hat nicht die erwartete Form oder Episode.');
  }
  if (!isCachedInternal && Object.keys(value).some((key) => key !== 'lines')) {
    throw new Error('Dialogue Structured Output enthält redundante Metadaten.');
  }
  const knownLineIds = new Set(request.lines.map((line) => line.id));
  const characterIds = new Set(promptCharacters(registry.characters, request.context.episodeId).map((character) => character.characterId));
  const lineIds = new Set<string>();
  const linesById = new Map<string, EpisodeDialogueAnalysis['lines'][number]>();
  let unknownSpeakerCount = 0;
  for (const candidate of value.lines) {
    const line = normalizeDialogueLine(
      candidate,
      isCachedInternal,
      requiresGermanSubtitleTranslation(request.subtitleLanguage)
    );
    if (!line || !knownLineIds.has(line.lineId) || lineIds.has(line.lineId)) {
      throw new Error('Dialogue Structured Output enthält eine unbekannte oder doppelte Line-ID.');
    }
    if (line.speakerId && !characterIds.has(line.speakerId)) {
      line.speakerId = resolveCharacterId(registry, aliases.get(line.speakerId) ?? line.speakerId);
    }
    if (isMissingLineSpeaker(line.speakerId, characterIds)) {
      // A model may still emit a plausible character that the preceding
      // identification phase did not register. Never invent that character
      // locally or discard the otherwise valid episode: only this assignment
      // is downgraded to the explicit unknown-speaker path.
      line.speakerId = null;
      unknownSpeakerCount += 1;
    }
    lineIds.add(line.lineId);
    linesById.set(line.lineId, line);
  }
  const missingLineCount = knownLineIds.size - lineIds.size;
  if (missingLineCount > 0) {
    throw new Error(`Dialogue Structured Output enthält nicht alle Untertitelzeilen (${missingLineCount} fehlen).`);
  }
  const orderedLines = request.lines.map((line) => linesById.get(line.id) ?? neutralLine(line.id, line.localTypeHint));
  const repairedSpeechGroupCount = repairInconsistentSpeechGroups(orderedLines);
  return {
    analysis: {
      schemaVersion: DIALOGUE_ANALYSIS_SCHEMA_VERSION,
      seriesId: request.context.seriesId,
      episodeId: request.context.episodeId,
      lines: orderedLines
    },
    missingLineCount,
    unknownSpeakerCount,
    repairedSpeechGroupCount
  };
}

function sanitizeCharacter(value: unknown, allowLegacyConfidence = false): CharacterAnalysis | null {
  if (
    !isRecord(value)
    || (!allowLegacyConfidence && 'identificationConfidence' in value)
    || (!allowLegacyConfidence && Object.keys(value).some((key) =>
      !['characterId', 'canonicalName', 'aliases', 'voiceProfile'].includes(key)))
    || typeof value.characterId !== 'string'
    || !/^char_[a-z0-9_]+$/.test(value.characterId)
    || !isNullableString(value.canonicalName)
    || !Array.isArray(value.aliases)
    || !value.aliases.every((entry) => typeof entry === 'string')
    || !isRecord(value.voiceProfile)
  ) {
    return null;
  }
  const profile = value.voiceProfile;
  const voiceDescription = migrateVoiceDescription(profile);
  if (
    !['male', 'female', 'androgynous', 'unknown'].includes(String(profile.gender))
    || !['child', 'teen', 'young_adult', 'adult', 'older', 'unknown'].includes(String(profile.apparentAge))
    || !['very_low', 'low', 'medium', 'high', 'very_high', 'unknown'].includes(String(profile.pitch))
    || voiceDescription === null
    || (!allowLegacyConfidence && Object.keys(profile).some((key) =>
      !['gender', 'apparentAge', 'pitch', 'voiceDescription'].includes(key)))
    || (!allowLegacyConfidence && ['description', 'qwenVoiceDescription', 'timbreTags', 'vocalWeight', 'baseEnergy']
      .some((key) => key in profile))
  ) {
    return null;
  }
  return {
    characterId: value.characterId,
    canonicalName: value.canonicalName,
    aliases: [...new Set(value.aliases)],
    voiceProfile: {
      gender: profile.gender as CharacterAnalysis['voiceProfile']['gender'],
      apparentAge: profile.apparentAge as CharacterAnalysis['voiceProfile']['apparentAge'],
      pitch: profile.pitch as CharacterAnalysis['voiceProfile']['pitch'],
      voiceDescription
    }
  };
}

function migrateVoiceDescription(profile: Record<string, unknown>): string | null {
  const descriptions = [profile.voiceDescription, profile.description, profile.qwenVoiceDescription]
    .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    .map((entry) => entry.trim());
  const traits: string[] = [];
  if (Array.isArray(profile.timbreTags) && profile.timbreTags.every((entry) => typeof entry === 'string')) {
    const tags = profile.timbreTags.map((entry) => entry.trim()).filter(Boolean);
    if (tags.length > 0) traits.push(`timbre: ${tags.join(', ')}`);
  }
  if (['light', 'medium', 'heavy'].includes(String(profile.vocalWeight))) {
    traits.push(`vocal weight: ${String(profile.vocalWeight)}`);
  }
  if (['low', 'medium', 'high'].includes(String(profile.baseEnergy))) {
    traits.push(`baseline energy: ${String(profile.baseEnergy)}`);
  }
  const uniqueDescriptions = [...new Set(descriptions)];
  const migrated = [...uniqueDescriptions, traits.length > 0 ? `Stable acoustic traits — ${traits.join('; ')}.` : '']
    .filter(Boolean)
    .join(' ')
    .trim();
  return migrated || null;
}

function normalizeDialogueLine(
  value: unknown,
  allowInternalPerformance: boolean,
  requireGermanText: boolean
): EpisodeDialogueAnalysis['lines'][number] | null {
  if (
    !isRecord(value)
    || 'confidence' in value
    || typeof value.lineId !== 'string'
    || !(value.speakerId === null || typeof value.speakerId === 'string')
    || !(value.speechGroupId === null || typeof value.speechGroupId === 'string')
    || !['dialogue', 'narration', 'song', 'sign', 'unknown'].includes(String(value.type))
  ) return null;
  const germanText = typeof value.germanText === 'string' && value.germanText.trim().length > 0
    ? value.germanText.trim()
    : undefined;
  if ((requireGermanText && !germanText) || (!requireGermanText && 'germanText' in value)) return null;
  if (!allowInternalPerformance && Object.keys(value).some((key) =>
    ![
      'lineId', 'speakerId', 'type', 'speechGroupId', 'emotion', 'intensity', 'pace', 'volume',
      ...(requireGermanText ? ['germanText'] : [])
    ].includes(key))) {
    return null;
  }

  const performance = allowInternalPerformance && isRecord(value.performance)
    ? value.performance
    : value;
  if (!allowInternalPerformance && 'performance' in value) return null;
  if (!['neutral', 'happy', 'sad', 'angry', 'fearful', 'surprised', 'disgusted', 'bored', 'sarcastic', 'embarrassed', 'excited', 'determined', 'other']
    .includes(String(performance.emotion)) || !isProbability(performance.intensity)) return null;
  const pace = performance.pace ?? 'normal';
  const volume = performance.volume ?? 'normal';
  if (!['slow', 'normal', 'fast'].includes(String(pace)) || !['whisper', 'soft', 'normal', 'loud', 'shout'].includes(String(volume))) {
    return null;
  }
  if (!allowInternalPerformance && (
    (pace === 'normal' && 'pace' in performance)
    || (volume === 'normal' && 'volume' in performance)
  )) {
    return null;
  }
  return {
    lineId: value.lineId,
    speakerId: value.speakerId,
    type: value.type as EpisodeDialogueAnalysis['lines'][number]['type'],
    speechGroupId: value.speechGroupId,
    ...(germanText ? { germanText } : {}),
    performance: {
      emotion: performance.emotion as EpisodeDialogueAnalysis['lines'][number]['performance']['emotion'],
      intensity: performance.intensity,
      pace: pace as EpisodeDialogueAnalysis['lines'][number]['performance']['pace'],
      volume: volume as EpisodeDialogueAnalysis['lines'][number]['performance']['volume']
    }
  };
}

function isMissingLineSpeaker(speakerId: string | null, characterIds: ReadonlySet<string>): boolean {
  return speakerId !== null && !characterIds.has(speakerId);
}

/**
 * The model occasionally reuses a group ID across a real speaker change.
 * A group becomes one TTS job, so retaining such an ID would concatenate two
 * voices. Keep all valid groups and safely split only the malformed ones.
 */
function repairInconsistentSpeechGroups(lines: EpisodeDialogueAnalysis['lines'][number][]): number {
  const speakers = new Map<string, string | null>();
  const inconsistentGroups = new Set<string>();
  for (const line of lines) {
    if (!line.speechGroupId) continue;
    if (!speakers.has(line.speechGroupId)) {
      speakers.set(line.speechGroupId, line.speakerId);
      continue;
    }
    if (speakers.get(line.speechGroupId) !== line.speakerId) {
      inconsistentGroups.add(line.speechGroupId);
    }
  }
  if (inconsistentGroups.size === 0) return 0;
  for (const line of lines) {
    if (line.speechGroupId && inconsistentGroups.has(line.speechGroupId)) {
      line.speechGroupId = null;
    }
  }
  return inconsistentGroups.size;
}

function remapIdentificationCharacterIds(
  identification: EpisodeIdentification,
  aliases: ReadonlyMap<string, string>,
  registry: CharacterRegistry
): EpisodeIdentification {
  const registryById = new Map(registry.characters.map((character) => [character.characterId, character]));
  const characters = new Map<string, CharacterAnalysis>();
  for (const character of identification.characters) {
    const characterId = aliases.get(character.characterId) ?? character.characterId;
    const stable = registryById.get(characterId);
    if (aliases.has(character.characterId) && stable) characters.set(characterId, stable);
  }
  return { ...identification, characters: [...characters.values()] };
}

function changedAudioLines(before: EpisodeSpeakerAnalysis, after: EpisodeSpeakerAnalysis): Set<string> {
  const priorLines = new Map(before.lines.map((line) => [line.lineId, line]));
  const beforeVoices = new Map(before.characters.map((entry) => [entry.characterId, JSON.stringify(entry.voiceProfile)]));
  const afterVoices = new Map(after.characters.map((entry) => [entry.characterId, JSON.stringify(entry.voiceProfile)]));
  const changed = new Set(before.lines.map((line) => line.lineId));
  for (const line of after.lines) {
    if (JSON.stringify(priorLines.get(line.lineId)) === JSON.stringify(line)
      && (line.speakerId === null || beforeVoices.get(line.speakerId) === afterVoices.get(line.speakerId))) {
      changed.delete(line.lineId);
    } else {
      changed.add(line.lineId);
    }
  }
  const groups = new Set([...before.lines, ...after.lines]
    .filter((line) => changed.has(line.lineId) && line.speechGroupId)
    .map((line) => line.speechGroupId));
  for (const line of [...before.lines, ...after.lines]) {
    if (groups.has(line.speechGroupId)) changed.add(line.lineId);
  }
  return changed;
}

function resolveCharacterId(registry: CharacterRegistry, id: string | null): string | null {
  for (const change of registry.identityChanges ?? []) {
    if (change.kind === 'merge' && change.fromId === id) id = change.toId;
  }
  return id;
}

function isSpeakingLine(line: EpisodeSpeakerAnalysis['lines'][number]): boolean {
  return line.type === 'dialogue' || line.type === 'narration' || line.type === 'unknown';
}

function canAssignSpeaker(character: CharacterAnalysis, episodeId: string): boolean {
  return character.identity?.speaking !== 'non-speaking'
    && (character.identity?.kind !== 'provisional' || !character.identity.episodeId || character.identity.episodeId === episodeId);
}

function emptyRegistry(seriesId: string, seriesName: string): CharacterRegistry {
  return {
    schemaVersion: CHARACTER_REGISTRY_SCHEMA_VERSION,
    seriesId,
    seriesName,
    characters: [],
    updatedAt: new Date(0).toISOString()
  };
}

function neutralLine(
  lineId: string,
  type: EpisodeDialogueAnalysis['lines'][number]['type']
): EpisodeDialogueAnalysis['lines'][number] {
  return {
    lineId,
    speakerId: null,
    type,
    speechGroupId: null,
    performance: { emotion: 'neutral', intensity: 0, pace: 'normal', volume: 'normal' }
  };
}

function emptyPhaseUsage(): EpisodeAnalysisPhaseUsage {
  return { characterIdentification: null, speakerAssignment: null, total: null };
}

function emptyPhaseCache(): EpisodeAnalysisPhaseCache {
  return { characterIdentification: false, speakerAssignment: false };
}

function withPhaseUsage(
  current: EpisodeAnalysisPhaseUsage,
  phase: 'characterIdentification' | 'speakerAssignment',
  usage: OpenAiUsage | null
): EpisodeAnalysisPhaseUsage {
  const next = { ...current, [phase]: usage };
  return {
    ...next,
    total: addUsage(next.characterIdentification, next.speakerAssignment)
  };
}

function addUsage(left: OpenAiUsage | null, right: OpenAiUsage | null): OpenAiUsage | null {
  if (!left && !right) return null;
  return {
    inputTokens: (left?.inputTokens ?? 0) + (right?.inputTokens ?? 0),
    outputTokens: (left?.outputTokens ?? 0) + (right?.outputTokens ?? 0),
    totalTokens: (left?.totalTokens ?? 0) + (right?.totalTokens ?? 0)
  };
}

function responseUsage(response: ResponseResult): OpenAiUsage | null {
  return response.usage
    ? {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        totalTokens: response.usage.total_tokens
      }
    : null;
}

function logPhaseUsage(phase: 'characters' | 'speakers', model: string, usage: OpenAiUsage): void {
  console.info(
    '[episode-analysis:' + phase + '] model=' + model
    + ' input_tokens=' + usage.inputTokens
    + ' output_tokens=' + usage.outputTokens
    + ' total_tokens=' + usage.totalTokens
  );
}

function phaseCacheRecord<T>(state: PhaseState<T>): PhaseCacheRecord<T> {
  return {
    cacheSchemaVersion: 1,
    inputHash: state.inputHash,
    output: state.output,
    rawResponseJson: state.rawResponseJson,
    usage: state.usage,
    ...(state.missingLineCount === undefined ? {} : { missingLineCount: state.missingLineCount }),
    ...(state.unknownSpeakerCount === undefined ? {} : { unknownSpeakerCount: state.unknownSpeakerCount }),
    ...(state.repairedSpeechGroupCount === undefined ? {} : { repairedSpeechGroupCount: state.repairedSpeechGroupCount })
  };
}

function formatRawResponses(characterRaw: string | null, dialogueRaw: string | null): string | null {
  if (!characterRaw && !dialogueRaw) return null;
  const characterOutput = parseJsonForDebug(characterRaw);
  const dialogueOutput = parseJsonForDebug(dialogueRaw);
  if (isRecord(characterOutput) && Array.isArray(characterOutput.characters)
    && isRecord(dialogueOutput) && Array.isArray(dialogueOutput.lines)) {
    return JSON.stringify({ characters: characterOutput.characters, lines: dialogueOutput.lines }, null, 2);
  }
  return JSON.stringify({ characters: characterOutput, lines: dialogueOutput }, null, 2);
}

function parseJsonForDebug(value: string | null): unknown {
  if (value === null) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

function dialogueWarning(
  missingLineCount: number,
  unknownSpeakerCount: number,
  repairedSpeechGroupCount = 0
): string | null {
  const warnings: string[] = [];
  if (missingLineCount > 0) {
    warnings.push(
      'OpenAI hat ' + missingLineCount
      + ' Untertitelzeilen ausgelassen; diese Zeilen verwenden die Unknown-/Fallback-Stimme.'
    );
  }
  if (unknownSpeakerCount > 0) {
    warnings.push(
      unknownSpeakerCount + ' ungültige Sprecher-IDs wurden sicherheitshalber auf unbekannt gesetzt.'
    );
  }
  if (repairedSpeechGroupCount > 0) {
    warnings.push(
      repairedSpeechGroupCount + ' fehlerhafte Sprechgruppen mit mehreren Sprechern wurden getrennt; die betroffenen Zeilen werden einzeln gesprochen.'
    );
  }
  return warnings.length > 0 ? warnings.join(' ') : null;
}

function formatDurationMs(durationMs: number): string {
  return durationMs >= 1_000
    ? `${(durationMs / 1_000).toFixed(1)} s`
    : `${durationMs} ms`;
}

function hashJson(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function safeId(value: string): string {
  const safe = value.normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return safe || createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isProbability(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as T;
  } catch {
    return null;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await readFile(filePath);
    return true;
  } catch {
    return false;
  }
}

async function readOptionalText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  return atomicWriteText(filePath, JSON.stringify(value, null, 2));
}

async function atomicWriteText(filePath: string, contents: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = filePath + '.' + process.pid + '.tmp';
  await writeFile(temporaryPath, contents, 'utf8');
  await rename(temporaryPath, filePath);
}
