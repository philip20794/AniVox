import { describe, expect, it } from 'vitest';
import { regionToPixelCrop } from '../src/renderer/services/screenGeometry';
import type { CaptureRegion, DisplayInfo } from '../src/shared/models/profile';

const display: DisplayInfo = {
  id: 'display-1',
  label: 'Display 1',
  bounds: {
    x: 0,
    y: 0,
    width: 1920,
    height: 1080
  },
  workArea: {
    x: 0,
    y: 0,
    width: 1920,
    height: 1040
  },
  scaleFactor: 1
};

describe('regionToPixelCrop', () => {
  it('maps display coordinates into video pixels', () => {
    const region: CaptureRegion = {
      displayId: 'display-1',
      x: 480,
      y: 810,
      width: 960,
      height: 180
    };

    expect(regionToPixelCrop(region, [display], 1920, 1080)).toEqual({
      x: 480,
      y: 810,
      width: 960,
      height: 180
    });
  });

  it('keeps the crop inside the video frame near the lower-right edge', () => {
    const region: CaptureRegion = {
      displayId: 'display-1',
      x: 1800,
      y: 1000,
      width: 400,
      height: 200
    };

    expect(regionToPixelCrop(region, [display], 1920, 1080)).toEqual({
      x: 1800,
      y: 1000,
      width: 120,
      height: 80
    });
  });
});
