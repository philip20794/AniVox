import type { OcrPreset } from '@shared/models/profile';

export function preprocessImage(input: ImageData, preset: OcrPreset): HTMLCanvasElement {
  const scale = preset === 'upscale3x' ? 3 : preset === 'upscale2x' ? 2 : 1;
  const canvas = document.createElement('canvas');
  canvas.width = input.width * scale;
  canvas.height = input.height * scale;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) {
    throw new Error('Canvas-Kontext für OCR-Vorverarbeitung nicht verfügbar.');
  }

  const source = document.createElement('canvas');
  source.width = input.width;
  source.height = input.height;
  const sourceContext = source.getContext('2d', { willReadFrequently: true });
  if (!sourceContext) {
    throw new Error('Canvas-Kontext für OCR-Quelle nicht verfügbar.');
  }
  sourceContext.putImageData(input, 0, 0);

  context.imageSmoothingEnabled = false;
  context.drawImage(source, 0, 0, canvas.width, canvas.height);

  if (preset === 'original' || preset === 'upscale2x' || preset === 'upscale3x') {
    return canvas;
  }

  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  const data = image.data;

  for (let index = 0; index < data.length; index += 4) {
    const red = data[index] ?? 0;
    const green = data[index + 1] ?? 0;
    const blue = data[index + 2] ?? 0;
    const gray = 0.299 * red + 0.587 * green + 0.114 * blue;
    const value = preset === 'contrast' ? Math.max(0, Math.min(255, (gray - 128) * 1.85 + 128)) : gray;
    const threshold = preset === 'threshold' ? (gray > 165 ? 255 : 0) : value;
    data[index] = threshold;
    data[index + 1] = threshold;
    data[index + 2] = threshold;
  }

  context.putImageData(image, 0, 0);
  return canvas;
}

export function imageDataToDataUrl(input: ImageData): string {
  const canvas = document.createElement('canvas');
  canvas.width = input.width;
  canvas.height = input.height;
  const context = canvas.getContext('2d');
  if (!context) {
    return '';
  }

  context.putImageData(input, 0, 0);
  return canvas.toDataURL('image/png');
}

export function meanLumaDifference(previous: ImageData | undefined, next: ImageData): number {
  if (!previous || previous.width !== next.width || previous.height !== next.height) {
    return 1;
  }

  const previousData = previous.data;
  const nextData = next.data;
  let total = 0;
  const stride = 8;
  let samples = 0;

  for (let index = 0; index < nextData.length; index += 4 * stride) {
    const previousLuma =
      0.299 * (previousData[index] ?? 0) + 0.587 * (previousData[index + 1] ?? 0) + 0.114 * (previousData[index + 2] ?? 0);
    const nextLuma = 0.299 * (nextData[index] ?? 0) + 0.587 * (nextData[index + 1] ?? 0) + 0.114 * (nextData[index + 2] ?? 0);
    total += Math.abs(previousLuma - nextLuma) / 255;
    samples += 1;
  }

  return samples === 0 ? 0 : total / samples;
}

