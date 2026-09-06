import type { CaptureRegion, DisplayInfo } from '@shared/models/profile';

export interface PixelCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function regionToPixelCrop(region: CaptureRegion, displays: readonly DisplayInfo[], videoWidth: number, videoHeight: number): PixelCrop {
  const display = displays.find((candidate) => candidate.id === region.displayId) ?? displays[0];
  if (!display) {
    return {
      x: 0,
      y: Math.round(videoHeight * 0.72),
      width: videoWidth,
      height: Math.round(videoHeight * 0.2)
    };
  }

  const scaleX = videoWidth / display.bounds.width;
  const scaleY = videoHeight / display.bounds.height;

  const x = clamp(Math.round((region.x - display.bounds.x) * scaleX), 0, Math.max(0, videoWidth - 1));
  const y = clamp(Math.round((region.y - display.bounds.y) * scaleY), 0, Math.max(0, videoHeight - 1));

  return {
    x,
    y,
    width: clamp(Math.round(region.width * scaleX), 1, Math.max(1, videoWidth - x)),
    height: clamp(Math.round(region.height * scaleY), 1, Math.max(1, videoHeight - y))
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
