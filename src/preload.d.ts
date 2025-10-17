export interface IElectronAPI {
  log: (...args: any[]) => void;
  setSize: (width: number, height: number) => void;
  getPopupPosition: () => Promise<{ success: boolean, position?: { x: number, y: number }, error?: string }>;
  getBubblePosition: () => Promise<{ success: boolean, position?: { x: number, y: number }, error?: string }>;
  getDisplayInfo: (position: { x: number, y: number }) => Promise<{ success: boolean, display?: any, error?: string }>;
  // Define other functions exposed by preload script here
}

declare global {
  interface Window {
    electronAPI: IElectronAPI;
  }
}

