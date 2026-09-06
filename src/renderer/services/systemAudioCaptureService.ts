import type { AudioSource, VideoSource } from '@shared/models/profile';
import type { SidecarClient } from './sidecarClient';

interface DesktopAudioConstraints extends MediaTrackConstraints {
  mandatory: {
    chromeMediaSource: 'desktop';
    chromeMediaSourceId: string;
  };
}

export class SystemAudioCaptureService {
  private stream: MediaStream | undefined;
  private context: AudioContext | undefined;
  private processor: ScriptProcessorNode | undefined;
  private sourceNode: MediaStreamAudioSourceNode | undefined;
  private silentOutput: GainNode | undefined;

  constructor(
    private readonly getSidecar: () => SidecarClient | undefined,
    private readonly getVideoSource: () => VideoSource | undefined,
    private readonly onError: (error: Error) => void
  ) {}

  async start(audioSource: AudioSource): Promise<void> {
    await this.stop();
    const videoSource = this.getVideoSource();
    if (!videoSource) {
      this.onError(new Error('Systemaudio benötigt eine ausgewählte Bildschirmquelle.'));
      return;
    }

    const audioConstraints: DesktopAudioConstraints = {
      mandatory: {
        chromeMediaSource: 'desktop',
        chromeMediaSourceId: videoSource.id
      }
    };

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: audioConstraints,
      video: false
    });
    this.context = new AudioContext();
    this.sourceNode = this.context.createMediaStreamSource(this.stream);
    this.processor = this.context.createScriptProcessor(4096, this.sourceNode.channelCount || 2, this.sourceNode.channelCount || 2);
    this.silentOutput = this.context.createGain();
    this.silentOutput.gain.value = 0;
    this.sourceNode.connect(this.processor);
    this.processor.connect(this.silentOutput);
    this.silentOutput.connect(this.context.destination);

    this.processor.onaudioprocess = (event) => {
      const input = event.inputBuffer;
      const channels = input.numberOfChannels;
      const frameCount = input.length;
      const interleaved = new Float32Array(frameCount * channels);

      for (let channel = 0; channel < channels; channel += 1) {
        const channelData = input.getChannelData(channel);
        for (let index = 0; index < frameCount; index += 1) {
          interleaved[index * channels + channel] = channelData[index] ?? 0;
        }
      }

      const startedAtMs = Date.now() - Math.round((frameCount * 1000) / input.sampleRate);
      this.getSidecar()?.sendAudioChunk(audioSource.id, interleaved, input.sampleRate, channels, startedAtMs);
    };
  }

  async stop(): Promise<void> {
    if (this.processor) {
      this.processor.onaudioprocess = null;
      this.processor.disconnect();
    }
    this.sourceNode?.disconnect();
    this.silentOutput?.disconnect();
    await this.context?.close();
    this.stream?.getTracks().forEach((track) => track.stop());
    this.processor = undefined;
    this.sourceNode = undefined;
    this.silentOutput = undefined;
    this.context = undefined;
    this.stream = undefined;
  }
}
