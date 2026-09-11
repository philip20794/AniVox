import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { once } from 'node:events';
import WebSocket from 'ws';

const projectRoot = path.resolve(import.meta.dirname, '..');
const executable = path.resolve(
  process.argv[2] ?? path.join(projectRoot, 'dist-installer', 'win-unpacked', 'resources', 'sidecar', 'anivox-sidecar.exe')
);
const appData = process.env.APPDATA;

if (!appData) {
  throw new Error('APPDATA ist nicht gesetzt.');
}

const dataRoot = path.join(appData, 'anivox', 'data');
const sidecar = spawn(executable, ['--host', '127.0.0.1', '--port', '0', '--data-root', dataRoot], {
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true
});

let stderr = '';
sidecar.stderr.setEncoding('utf8');
sidecar.stderr.on('data', (chunk) => {
  stderr += chunk;
});

function waitForPort(timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    const timeout = setTimeout(() => {
      reject(new Error(`Sidecar-Starttimeout. ${stderr}`));
    }, timeoutMs);

    sidecar.stdout.setEncoding('utf8');
    sidecar.stdout.on('data', (chunk) => {
      stdout += chunk;
      const lines = stdout.split(/\r?\n/);
      stdout = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('ANIVOX_SIDECAR_READY ')) {
          continue;
        }
        clearTimeout(timeout);
        resolve(JSON.parse(line.slice('ANIVOX_SIDECAR_READY '.length)).port);
      }
    });
    sidecar.once('exit', (code) => {
      clearTimeout(timeout);
      reject(new Error(`Sidecar wurde vorzeitig beendet (Code ${code}). ${stderr}`));
    });
  });
}

function createMessageInbox(socket) {
  const queued = [];
  const waiters = [];

  socket.on('message', (raw) => {
    const message = JSON.parse(raw.toString());
    if (message.type === 'error') {
      console.error(`sidecar-error id=${message.id ?? '-'} ${message.payload?.message ?? 'unbekannt'}`);
    }
    const waiterIndex = waiters.findIndex((waiter) => waiter.predicate(message));
    if (waiterIndex < 0) {
      queued.push(message);
      return;
    }
    const [waiter] = waiters.splice(waiterIndex, 1);
    clearTimeout(waiter.timeout);
    waiter.resolve(message);
  });

  return (predicate, timeoutMs = 45_000) => {
    const queuedIndex = queued.findIndex(predicate);
    if (queuedIndex >= 0) {
      return Promise.resolve(queued.splice(queuedIndex, 1)[0]);
    }
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, timeout: undefined };
      waiter.timeout = setTimeout(() => {
        const index = waiters.indexOf(waiter);
        if (index >= 0) {
          waiters.splice(index, 1);
        }
        reject(new Error('Antworttimeout beim Paket-Selbsttest.'));
      }, timeoutMs);
      waiters.push(waiter);
    });
  };
}

function send(socket, id, type, payload) {
  socket.send(JSON.stringify({ version: 1, id, type, payload }));
}

function audioChunk() {
  const frames = 4_800;
  const channels = 2;
  const samples = new Float32Array(frames * channels);
  for (let frame = 0; frame < frames; frame += 1) {
    const sample = Math.sin((2 * Math.PI * 440 * frame) / 48_000) * 0.05;
    samples[frame * channels] = sample;
    samples[frame * channels + 1] = sample;
  }
  return Buffer.from(samples.buffer).toString('base64');
}

function decodePiperWav(payload, gain = 1) {
  const wav = Buffer.from(payload.wavBase64, 'base64');
  const channels = wav.readUInt16LE(22);
  const sampleRate = wav.readUInt32LE(24);
  const bitsPerSample = wav.readUInt16LE(34);
  if (bitsPerSample !== 16) {
    throw new Error(`Unerwartete Piper-Bittiefe: ${bitsPerSample}`);
  }

  let offset = 12;
  let dataStart = -1;
  let dataLength = 0;
  while (offset + 8 <= wav.length) {
    const chunkId = wav.toString('ascii', offset, offset + 4);
    const chunkLength = wav.readUInt32LE(offset + 4);
    if (chunkId === 'data') {
      dataStart = offset + 8;
      dataLength = chunkLength;
      break;
    }
    offset += 8 + chunkLength + (chunkLength % 2);
  }
  if (dataStart < 0 || dataStart + dataLength > wav.length) {
    throw new Error('Piper-WAV enthält keinen gültigen data-Chunk.');
  }

  const int16 = new Int16Array(wav.buffer, wav.byteOffset + dataStart, Math.floor(dataLength / 2));
  const float32 = new Float32Array(int16.length);
  for (let index = 0; index < int16.length; index += 1) {
    float32[index] = (int16[index] / 32768) * gain;
  }
  return {
    sampleRate,
    channels,
    samplesBase64: Buffer.from(float32.buffer).toString('base64')
  };
}

function sendChunkedAudio(socket, idPrefix, sourceId, audio, startedAtMs, chunkFrames = 220) {
  const encoded = Buffer.from(audio.samplesBase64, 'base64');
  const samples = new Float32Array(encoded.length / 4);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = encoded.readFloatLE(index * 4);
  }
  const samplesPerChunk = chunkFrames * audio.channels;
  for (let offset = 0, chunkIndex = 0; offset < samples.length; offset += samplesPerChunk, chunkIndex += 1) {
    const end = Math.min(samples.length, offset + samplesPerChunk);
    const chunk = Buffer.from(samples.buffer, samples.byteOffset + offset * 4, (end - offset) * 4);
    send(socket, `${idPrefix}-${chunkIndex}`, 'audio.chunk', {
      sourceId,
      sampleRate: audio.sampleRate,
      channels: audio.channels,
      startedAtMs: startedAtMs + Math.round((offset / audio.channels) * 1000 / audio.sampleRate),
      samplesBase64: chunk.toString('base64')
    });
  }
  return Math.round((samples.length / audio.channels) * 1000 / audio.sampleRate);
}

let socket;
try {
  const port = await waitForPort();
  socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const nextMessage = createMessageInbox(socket);
  await once(socket, 'open');

  const ready = await nextMessage((message) => message.type === 'ready');
  console.log(`ready capabilities=${JSON.stringify(ready.payload.capabilities)}`);
  if (!ready.payload.capabilities?.supertonic) {
    throw new Error('Die paketierte Sidecar-EXE enthält Supertonic nicht.');
  }

  send(socket, 'tts-before', 'tts.synthesize', {
    text: 'Dies ist der erste Test.',
    voiceId: 'de_DE-thorsten-medium',
    speed: 1.15,
    queueMode: 'interrupt'
  });
  const firstTts = await nextMessage((message) => message.id === 'tts-before');
  if (firstTts.type !== 'tts.audio') {
    throw new Error(firstTts.payload?.message ?? `Unerwartete TTS-Antwort: ${firstTts.type}`);
  }
  console.log(`tts-before=ok durationMs=${firstTts.payload.durationMs}`);

  const piperAudio = decodePiperWav(firstTts.payload, 0.036);
  console.log(`decoded sampleRate=${piperAudio.sampleRate} channels=${piperAudio.channels} bytes=${Buffer.from(piperAudio.samplesBase64, 'base64').length}`);
  const audioStartedAtMs = Date.now();
  const audioDurationMs = sendChunkedAudio(
    socket,
    'audio-voice',
    'packaged-sidecar-sequence-test',
    piperAudio,
    audioStartedAtMs
  );
  console.log(`audio-sent durationMs=${audioDurationMs}`);
  await new Promise((resolve) => setTimeout(resolve, 120));
  const silence = new Float32Array(Math.round(piperAudio.sampleRate * piperAudio.channels * 0.7));
  sendChunkedAudio(
    socket,
    'audio-silence',
    'packaged-sidecar-sequence-test',
    {
      sampleRate: piperAudio.sampleRate,
      channels: piperAudio.channels,
      samplesBase64: Buffer.from(silence.buffer).toString('base64')
    },
    audioStartedAtMs + audioDurationMs
  );
  const metrics = await nextMessage((message) => message.type === 'audio.metrics' && message.payload.vadChunksProcessed > 0);
  console.log(`audio=ok bufferMs=${metrics.payload.audioBufferMs} rms=${metrics.payload.rms} vadActive=${metrics.payload.vadActive} vadChunks=${metrics.payload.vadChunksProcessed} vadRaw=${metrics.payload.vadLastDecision} pending=${metrics.payload.vadPendingSamples}`);

  send(socket, 'tts-after', 'tts.synthesize', {
    text: 'Dies ist der zweite Test nach dem Audio.',
    voiceId: 'de_DE-thorsten-medium',
    speed: 1.15,
    queueMode: 'interrupt'
  });
  const secondTts = await nextMessage((message) => message.id === 'tts-after');
  if (secondTts.type !== 'tts.audio') {
    throw new Error(secondTts.payload?.message ?? `Unerwartete TTS-Antwort: ${secondTts.type}`);
  }
  console.log(`tts-after=ok durationMs=${secondTts.payload.durationMs}`);

  let supertonicAudio;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const requestId = `tts-supertonic-${attempt}`;
    send(socket, requestId, 'tts.synthesize', {
      // German ASS subtitles commonly contain these typographic quotation marks.
      text: '„Das Schicksal im Wandel. Ankunft der Whitebeard-Piratenbande“.',
      voiceId: 'de_DE-thorsten-medium',
      supertonicVoiceId: 'F2',
      engine: 'supertonic',
      speed: 1,
      queueMode: 'interrupt'
    });
    const response = await nextMessage((message) => message.id === requestId);
    if (response.type !== 'tts.audio') {
      throw new Error(response.payload?.message ?? `Unerwartete Supertonic-Antwort: ${response.type}`);
    }
    if (response.payload.engine === 'supertonic') {
      supertonicAudio = response.payload;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  if (!supertonicAudio) {
    throw new Error('Supertonic wurde nach dem Hintergrund-Warmup nicht aktiv.');
  }
  console.log(`supertonic=ok voice=${supertonicAudio.voiceId} sampleRate=${supertonicAudio.sampleRate} durationMs=${supertonicAudio.durationMs}`);

  if (sidecar.exitCode !== null) {
    throw new Error(`Sidecar wurde während des Tests beendet (Code ${sidecar.exitCode}). ${stderr}`);
  }
  console.log('packaged-sidecar-sequence=ok');
} finally {
  socket?.terminate();
  if (sidecar.exitCode === null && sidecar.pid) {
    spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '$targetPath=$env:ANIVOX_TEST_SIDECAR_PATH; Get-Process anivox-sidecar -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $targetPath } | Stop-Process -Force'
      ],
      {
        stdio: 'ignore',
        windowsHide: true,
        timeout: 10_000,
        env: { ...process.env, ANIVOX_TEST_SIDECAR_PATH: executable }
      }
    );
  }
  sidecar.stdout.destroy();
  sidecar.stderr.destroy();
  sidecar.unref();
}

process.exit(0);
