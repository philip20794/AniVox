import { contextBridge, ipcRenderer } from 'electron';
import type { ElectronApi, IpcEventChannel, IpcEventMap, IpcInvokeChannel, IpcInvokeMap } from '../shared/ipc/channels';

const validInvokeChannels = new Set<IpcInvokeChannel>([
  'settings:load',
  'settings:save',
  'anime-profile:ensure',
  'anime-profile:reconcile',
  'anime-profile:delete',
  'anime-profile:select',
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
  'qwen:install',
  'audio-capture:start',
  'audio-capture:stop',
  'browser-bridge:get-snapshot',
  'episode:analyze',
  'episode:cancel-analysis',
  'episode:get-token-usage',
  'episode:read-audio',
  'episode:update-character',
  'episode:get-characters',
  'episode:edit-character-identity',
  'episode-queue:reanalyze-identity',
  'episode:update-line-speaker',
  'episode:load-audio-manifest',
  'episode:save-audio-manifest',
  'episode:update-audio-manifest-line',
  'episode:clear-audio-engine',
  'episode:delete-audio',
  'episode:delete-data',
  'episode-queue:list',
  'episode-queue:recover',
  'episode-queue:enqueue',
  'episode-queue:claim-next',
  'episode-queue:claim-pipeline',
  'episode-queue:update-pipeline',
  'episode-queue:reset-pipelines',
  'episode-queue:get',
  'episode-queue:update',
  'episode-queue:delete'
]);

const validEventChannels = new Set<IpcEventChannel>([
  'runtime:status',
  'overlay:state',
  'hotkey:start-pause',
  'hotkey:toggle-frame',
  'hotkey:edit-region',
  'hotkey:stop-tts',
  'audio-capture:status',
  'browser-bridge:status',
  'browser-bridge:route',
  'browser-bridge:subtitles',
  'browser-bridge:player-state',
  'episode:analysis-progress'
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
