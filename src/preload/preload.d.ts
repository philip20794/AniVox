import type { ElectronApi } from '../shared/ipc/channels';

declare global {
  interface Window {
    anivox: ElectronApi;
  }
}

export {};

