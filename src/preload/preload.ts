import { contextBridge, ipcRenderer } from 'electron';
import type { ElectronApi, IpcEventChannel, IpcEventMap, IpcInvokeChannel, IpcInvokeMap } from '../shared/ipc/channels';

const validInvokeChannels = new Set<IpcInvokeChannel>([
  'settings:load',
  'settings:save',
  'sources:list-video',
  'sources:list-audio',
  'display:list',
  'overlay:show',
  'overlay:hide',
  'overlay:set-edit-mode',
  'overlay:set-frame-visible',
  'overlay:get-state',
  'overlay:update-region',
  'sidecar:ensure',
  'sidecar:stop',
  'audio-capture:start',
  'audio-capture:stop'
]);

const validEventChannels = new Set<IpcEventChannel>([
  'runtime:status',
  'overlay:state',
  'hotkey:start-pause',
  'hotkey:toggle-frame',
  'hotkey:edit-region',
  'hotkey:stop-tts',
  'audio-capture:status'
]);

const api: ElectronApi = {
  invoke(channel, ...args) {
    if (!validInvokeChannels.has(channel)) {
      return Promise.reject(new Error(`IPC-Kanal nicht erlaubt: ${channel}`));
    }

    return ipcRenderer.invoke(channel, ...args) as Promise<IpcInvokeMap[typeof channel]['result']>;
  },
  on(channel, listener) {
    if (!validEventChannels.has(channel)) {
      throw new Error(`IPC-Event nicht erlaubt: ${channel}`);
    }

    const wrapped = (_event: Electron.IpcRendererEvent, payload: IpcEventMap[typeof channel]) => {
      listener(payload);
    };

    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
  platform: process.platform,
  versions: {
    node: process.versions.node,
    chrome: process.versions.chrome,
    electron: process.versions.electron
  }
};

contextBridge.exposeInMainWorld('anivox', api);
