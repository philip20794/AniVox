import { beforeEach, describe, expect, it, vi } from 'vitest';

const electronMock = vi.hoisted(() => ({
  browserWindowOptions: [] as Array<Record<string, unknown>>
}));

vi.mock('electron', () => {
  class BrowserWindowMock {
    readonly webContents = {
      isDestroyed: () => false,
      send: () => undefined
    };

    constructor(options: Record<string, unknown>) {
      electronMock.browserWindowOptions.push(options);
    }

    on(): void {}
    loadFile(): Promise<void> { return Promise.resolve(); }
    loadURL(): Promise<void> { return Promise.resolve(); }
  }

  return {
    app: { getAppPath: () => 'C:\\AniVox' },
    BrowserWindow: BrowserWindowMock,
    screen: {
      getAllDisplays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
      getPrimaryDisplay: () => ({ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } })
    }
  };
});

import { WindowManager } from '../src/main/windows';

describe('WindowManager', () => {
  beforeEach(() => {
    electronMock.browserWindowOptions.length = 0;
  });

  it('keeps the runtime renderer active while the AniVox window is backgrounded', () => {
    const manager = new WindowManager({ displayId: '1', x: 0, y: 0, width: 640, height: 360 });

    manager.createMainWindow();

    expect(electronMock.browserWindowOptions[0]).toMatchObject({
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        backgroundThrottling: false
      }
    });
  });
});
