import { ipcMain } from 'electron';
import type { AudioCaptureManager } from './audioCaptureManager';
import type { SettingsStore } from './settingsStore';
import type { SidecarManager } from './sidecarManager';
import type { WindowManager } from './windows';
import { listAudioSources, listDisplays, listVideoSources } from './sources';
import type { IpcInvokeChannel, IpcInvokeMap } from '../shared/ipc/channels';

type Handler<T extends IpcInvokeChannel> = (
  ...args: IpcInvokeMap[T]['args']
) => Promise<IpcInvokeMap[T]['result']> | IpcInvokeMap[T]['result'];

function handle<T extends IpcInvokeChannel>(channel: T, handler: Handler<T>): void {
  ipcMain.handle(channel, (_event, ...args: IpcInvokeMap[T]['args']) => handler(...args));
}

export function registerIpcHandlers(
  settingsStore: SettingsStore,
  windowManager: WindowManager,
  sidecarManager: SidecarManager,
  audioCaptureManager: AudioCaptureManager
): void {
  handle('settings:load', () => settingsStore.load());
  handle('settings:save', (settings) => settingsStore.save(settings));
  handle('sources:list-video', () => listVideoSources());
  handle('sources:list-audio', () => listAudioSources());
  handle('display:list', () => listDisplays());
  handle('overlay:show', () => windowManager.showOverlay());
  handle('overlay:hide', () => windowManager.hideOverlay());
  handle('overlay:set-edit-mode', (editMode) => windowManager.setEditMode(editMode));
  handle('overlay:set-frame-visible', (visible) => windowManager.setFrameVisible(visible));
  handle('overlay:get-state', () => windowManager.getOverlayState());
  handle('overlay:update-region', (region) => windowManager.updateRegion(region));
  handle('sidecar:ensure', () => sidecarManager.ensureStarted());
  handle('sidecar:stop', () => sidecarManager.stop());
  handle('audio-capture:start', (request) => audioCaptureManager.start(request));
  handle('audio-capture:stop', () => audioCaptureManager.stop());
}
