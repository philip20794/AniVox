import { BrowserWindow, globalShortcut } from 'electron';
import type { AppSettings } from '../shared/models/profile';
import type { IpcEventChannel } from '../shared/ipc/channels';

export function registerHotkeys(settings: AppSettings, targetWindow: BrowserWindow): void {
  globalShortcut.unregisterAll();

  const registrations: Array<[string, IpcEventChannel]> = [
    [settings.hotkeys.startPause, 'hotkey:start-pause'],
    [settings.hotkeys.toggleFrame, 'hotkey:toggle-frame'],
    [settings.hotkeys.editRegion, 'hotkey:edit-region'],
    [settings.hotkeys.stopTts, 'hotkey:stop-tts']
  ];

  for (const [accelerator, channel] of registrations) {
    if (!accelerator) {
      continue;
    }

    globalShortcut.register(accelerator, () => {
      targetWindow.webContents.send(channel);
    });
  }
}

