import type { AppSettings, AudioSource, CaptureRegion, DisplayInfo, VideoSource } from '../models/profile';

export interface RuntimeStatus {
  active: boolean;
  paused: boolean;
  videoSource?: string | undefined;
  audioSource?: string | undefined;
  ocrReady: boolean;
  audioReady: boolean;
  ttsReady: boolean;
  currentSpeakerId?: string | undefined;
  currentVoiceId?: string | undefined;
  sidecarPort?: number | undefined;
  lastError?: string | undefined;
}

export interface OverlayState {
  visible: boolean;
  editMode: boolean;
  keepFrameVisible: boolean;
  region: CaptureRegion;
}

export interface ProcessAudioCaptureRequest {
  source: AudioSource;
  sidecarPort: number;
}

export interface ProcessAudioCaptureStatus {
  running: boolean;
  sourceId?: string | undefined;
  error?: string | undefined;
}

export interface IpcInvokeMap {
  'settings:load': {
    args: [];
    result: AppSettings;
  };
  'settings:save': {
    args: [settings: AppSettings];
    result: AppSettings;
  };
  'sources:list-video': {
    args: [];
    result: VideoSource[];
  };
  'sources:list-audio': {
    args: [];
    result: AudioSource[];
  };
  'display:list': {
    args: [];
    result: DisplayInfo[];
  };
  'overlay:show': {
    args: [];
    result: OverlayState;
  };
  'overlay:hide': {
    args: [];
    result: OverlayState;
  };
  'overlay:set-edit-mode': {
    args: [editMode: boolean];
    result: OverlayState;
  };
  'overlay:set-frame-visible': {
    args: [visible: boolean];
    result: OverlayState;
  };
  'overlay:get-state': {
    args: [];
    result: OverlayState;
  };
  'overlay:update-region': {
    args: [region: CaptureRegion];
    result: OverlayState;
  };
  'sidecar:ensure': {
    args: [];
    result: RuntimeStatus;
  };
  'sidecar:stop': {
    args: [];
    result: RuntimeStatus;
  };
  'audio-capture:start': {
    args: [request: ProcessAudioCaptureRequest];
    result: ProcessAudioCaptureStatus;
  };
  'audio-capture:stop': {
    args: [];
    result: ProcessAudioCaptureStatus;
  };
}

export interface IpcEventMap {
  'runtime:status': RuntimeStatus;
  'overlay:state': OverlayState;
  'hotkey:start-pause': undefined;
  'hotkey:toggle-frame': undefined;
  'hotkey:edit-region': undefined;
  'hotkey:stop-tts': undefined;
  'audio-capture:status': ProcessAudioCaptureStatus;
}

export type IpcInvokeChannel = keyof IpcInvokeMap;
export type IpcEventChannel = keyof IpcEventMap;

export interface ElectronApi {
  invoke<T extends IpcInvokeChannel>(
    channel: T,
    ...args: IpcInvokeMap[T]['args']
  ): Promise<IpcInvokeMap[T]['result']>;
  on<T extends IpcEventChannel>(
    channel: T,
    listener: (payload: IpcEventMap[T]) => void
  ): () => void;
  platform: string;
  versions: {
    node: string;
    chrome: string;
    electron: string;
  };
}
