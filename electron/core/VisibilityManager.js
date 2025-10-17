export class VisibilityManager {
  constructor() {
    this.states = new Map();
    this.windows = new Map();
    this.onHideCallbacks = new Map();
    this.onShowCallbacks = new Map();

    this.states.set('bubble', { isVisible: false, hideTimer: null });
    this.states.set('popup', { isVisible: false, hideTimer: null });
    this.onHideCallbacks.set('bubble', []);
    this.onHideCallbacks.set('popup', []);
    this.onShowCallbacks.set('bubble', []);
    this.onShowCallbacks.set('popup', []);
  }

  registerWindow(type, window) {
    this.windows.set(type, window);
  }

  show(type) {
    const window = this.windows.get(type);
    const state = this.states.get(type);
    
    if (!window || window.isDestroyed() || !state) return;

    this.clearHideTimer(type);

    if (!window.isVisible()) {
      window.show();
      state.isVisible = true;
      if (type === 'popup' && this.windows.get('bubble')?.webContents) {
        this.windows.get('bubble')?.webContents.send('popup-visibility-changed', true);
      }
      
      this.onShowCallbacks.get(type)?.forEach(cb => cb());
    }
  }

  hide(type) {
    const window = this.windows.get(type);
    const state = this.states.get(type);
    
    if (!window || window.isDestroyed() || !state) return;

    this.clearHideTimer(type);

    if (window.isVisible()) {
      window.hide();
      state.isVisible = false;
      if (type === 'popup' && this.windows.get('bubble')?.webContents) {
        this.windows.get('bubble')?.webContents.send('popup-visibility-changed', false);
      }
      
      this.onHideCallbacks.get(type)?.forEach(cb => cb());
    }
  }

  scheduleHide(type, delayMs) {
    const state = this.states.get(type);
    if (!state) return;

    this.clearHideTimer(type);

    state.hideTimer = setTimeout(() => {
      this.hide(type);
    }, Math.max(0, delayMs));
  }

  cancelScheduledHide(type) {
    this.clearHideTimer(type);
  }

  isVisible(type) {
    const window = this.windows.get(type);
    if (!window || window.isDestroyed()) return false;
    return window.isVisible();
  }

  printStatus() {
  }

  onHide(type, callback) {
    this.onHideCallbacks.get(type)?.push(callback);
    
    return () => {
      const callbacks = this.onHideCallbacks.get(type);
      if (callbacks) {
        const index = callbacks.indexOf(callback);
        if (index > -1) callbacks.splice(index, 1);
      }
    };
  }

  onShow(type, callback) {
    this.onShowCallbacks.get(type)?.push(callback);
    
    return () => {
      const callbacks = this.onShowCallbacks.get(type);
      if (callbacks) {
        const index = callbacks.indexOf(callback);
        if (index > -1) callbacks.splice(index, 1);
      }
    };
  }

  hideAll() {
    this.hide('bubble');
    this.hide('popup');
  }

  clearHideTimer(type) {
    const state = this.states.get(type);
    if (state?.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
  }

  destroy() {
    this.clearHideTimer('bubble');
    this.clearHideTimer('popup');
    this.onHideCallbacks.clear();
    this.onShowCallbacks.clear();
    this.windows.clear();
    this.states.clear();
  }
}
