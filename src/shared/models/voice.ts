export type VoiceClass = 'male' | 'female' | 'unknown';

export type SpeechQueueMode = 'interrupt' | 'finish' | 'smart';

export interface TtsVoice {
  id: string;
  name: string;
  locale: string;
  quality: string;
  modelPath?: string | undefined;
  configPath?: string | undefined;
  installed: boolean;
  voiceClass: VoiceClass;
  sourceUrl?: string | undefined;
  license?: string | undefined;
}

export interface VoiceClassResult {
  voiceClass: VoiceClass;
  confidence: number;
  probabilities?: {
    male: number;
    female: number;
  };
}
