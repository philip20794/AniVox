import { app, BrowserWindow, screen } from 'electron';
import path from 'node:path';
import type { CaptureRegion } from '../shared/models/profile';
import type { OverlayState } from '../shared/ipc/channels';

type OverlayPreferences = Pick<OverlayState, 'visible' | 'editMode' | 'keepFrameVisible'>;

export class WindowManager {
  private mainWindow: BrowserWindow | undefined;
  private overlayWindow: BrowserWindow | undefined;
  private overlayState: OverlayState;

  constructor(initialRegion: CaptureRegion, initialOverlay?: Partial<OverlayPreferences>) {
    this.overlayState = {
      visible: initialOverlay?.visible ?? true,
      editMode: initialOverlay?.editMode ?? false,
      keepFrameVisible: initialOverlay?.keepFrameVisible ?? true,
      region: initialRegion
    };
  }

  createMainWindow(): BrowserWindow {
    const preloadPath = this.resolvePreloadPath();
    const mainWindow = new BrowserWindow({
      width: 1280,
      height: 860,
      minWidth: 1040,
      minHeight: 720,
      title: 'AniVox',
      backgroundColor: '#101114',
      webPreferences: {
        preload: preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false,
        // Cue selection, sidecar reconnects and the episode workers currently
        // run in this renderer. Chromium otherwise throttles their timers once
        // AniVox has been covered/minimized for a while, even though Crunchyroll
        // playback and local TTS must continue in the background.
        backgroundThrottling: false
      }
    });

    this.mainWindow = mainWindow;
    mainWindow.on('closed', () => {
      if (this.mainWindow === mainWindow) {
        this.mainWindow = undefined;
      }
    });
    void this.loadRenderer(mainWindow, 'main');
    return mainWindow;
  }

  createOverlayWindow(): BrowserWindow {
    const bounds = this.regionToBounds(this.overlayState.region);
    const preloadPath = this.resolvePreloadPath();
    const overlayWindow = new BrowserWindow({
      ...bounds,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      focusable: this.overlayState.editMode,
      hasShadow: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: false
      }
    });
    this.overlayWindow = overlayWindow;
    overlayWindow.on('closed', () => {
      if (this.overlayWindow === overlayWindow) {
        this.overlayWindow = undefined;
      }
    });
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    this.applyOverlayMousePolicy();
    void this.loadRenderer(this.overlayWindow, 'overlay');

    if (!this.overlayState.visible) {
      this.overlayWindow.hide();
    }

    return this.overlayWindow;
  }

  getMainWindow(): BrowserWindow | undefined {
    return this.mainWindow;
  }

  getOverlayWindow(): BrowserWindow | undefined {
    return this.overlayWindow;
  }

  getOverlayState(): OverlayState {
    return {
      ...this.overlayState,
      region: { ...this.overlayState.region }
    };
  }

  showOverlay(): OverlayState {
    this.overlayState.visible = true;
    this.ensureOverlay().showInactive();
    this.broadcastOverlayState();
    return this.getOverlayState();
  }

  hideOverlay(): OverlayState {
    this.overlayState.visible = false;
    this.overlayWindow?.hide();
    this.broadcastOverlayState();
    return this.getOverlayState();
  }

  setEditMode(editMode: boolean): OverlayState {
    this.overlayState.editMode = editMode;
    if (editMode) {
      this.overlayState.visible = true;
      this.ensureOverlay().show();
    }
    this.overlayWindow?.setFocusable(editMode);
    this.applyOverlayMousePolicy();
    this.broadcastOverlayState();
    return this.getOverlayState();
  }

  setFrameVisible(visible: boolean): OverlayState {
    this.overlayState.keepFrameVisible = visible;
    this.broadcastOverlayState();
    return this.getOverlayState();
  }

  updateRegion(region: CaptureRegion): OverlayState {
    this.overlayState.region = this.clampRegion(region);
    const window = this.ensureOverlay();
    window.setBounds(this.regionToBounds(this.overlayState.region), false);
    this.broadcastOverlayState();
    return this.getOverlayState();
  }

  private ensureOverlay(): BrowserWindow {
    return this.overlayWindow ?? this.createOverlayWindow();
  }

  private async loadRenderer(window: BrowserWindow, target: 'main' | 'overlay'): Promise<void> {
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    if (devServerUrl) {
      await window.loadURL(`${devServerUrl}?window=${target}`);
      return;
    }

    await window.loadFile(path.join(app.getAppPath(), 'dist/renderer/index.html'), {
      query: {
        window: target
      }
    });
  }

  private resolvePreloadPath(): string {
    return path.join(app.getAppPath(), 'dist/preload/preload.js');
  }

  private applyOverlayMousePolicy(): void {
    if (!this.overlayWindow) {
      return;
    }

    this.overlayWindow.setIgnoreMouseEvents(!this.overlayState.editMode, { forward: true });
  }

  private broadcastOverlayState(): void {
    const state = this.getOverlayState();
    if (
      this.mainWindow &&
      !(typeof this.mainWindow.isDestroyed === 'function' && this.mainWindow.isDestroyed()) &&
      !(typeof this.mainWindow.webContents.isDestroyed === 'function' && this.mainWindow.webContents.isDestroyed())
    ) {
      this.mainWindow.webContents.send('overlay:state', state);
    }
    if (
      this.overlayWindow &&
      !(typeof this.overlayWindow.isDestroyed === 'function' && this.overlayWindow.isDestroyed()) &&
      !(typeof this.overlayWindow.webContents.isDestroyed === 'function' && this.overlayWindow.webContents.isDestroyed())
    ) {
      this.overlayWindow.webContents.send('overlay:state', state);
    }
  }

  private regionToBounds(region: CaptureRegion): Electron.Rectangle {
    return {
      x: Math.round(region.x),
      y: Math.round(region.y),
      width: Math.round(region.width),
      height: Math.round(region.height)
    };
  }

  private clampRegion(region: CaptureRegion): CaptureRegion {
    const displays = screen.getAllDisplays();
    const display = displays.find((candidate) => String(candidate.id) === region.displayId) ?? screen.getPrimaryDisplay();
    const bounds = display.bounds;
    const minWidth = 180;
    const minHeight = 80;
    const width = Math.max(minWidth, Math.min(region.width, bounds.width));
    const height = Math.max(minHeight, Math.min(region.height, bounds.height));

    return {
      displayId: String(display.id),
      x: Math.max(bounds.x, Math.min(region.x, bounds.x + bounds.width - width)),
      y: Math.max(bounds.y, Math.min(region.y, bounds.y + bounds.height - height)),
      width,
      height
    };
  }
}
