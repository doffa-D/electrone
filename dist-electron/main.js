import { screen, app as app$1, BrowserWindow, ipcMain, nativeImage, Tray, Menu } from "electron";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { spawn, spawnSync } from "node:child_process";
import net from "node:net";
const DEFAULT_CONFIG = {
  bubble: {
    size: 48
  },
  positioning: {
    screenProtection: {
      margin: 10,
      cornerZone: 50
    },
    tailHeight: 0,
    hysteresisBuffer: 50,
    screenZoneThreshold: 0.4,
    minTailPosition: 24
  }
};
class PositionManager {
  static GAP = 2;
  // px to prevent overlap
  constructor() {
    this.config = DEFAULT_CONFIG;
    this.lastPositioningMode = null;
    this.lastDistance = null;
  }
  getPositioningConfig() {
    return this.config.positioning;
  }
  getAllDisplays() {
    try {
      const displays = screen.getAllDisplays();
      const primaryDisplay = screen.getPrimaryDisplay();
      return displays.map((display) => ({
        id: display.id,
        bounds: display.bounds,
        workArea: display.workArea,
        scaleFactor: display.scaleFactor,
        isPrimary: display.id === primaryDisplay.id
      }));
    } catch (error) {
      throw new Error("Failed to get display information", { cause: error });
    }
  }
  getDisplayAtPosition(position) {
    try {
      const electronDisplay = screen.getDisplayNearestPoint(position);
      const primaryDisplay = screen.getPrimaryDisplay();
      return {
        id: electronDisplay.id,
        bounds: electronDisplay.bounds,
        workArea: electronDisplay.workArea,
        scaleFactor: electronDisplay.scaleFactor,
        isPrimary: electronDisplay.id === primaryDisplay.id
      };
    } catch (error) {
      throw new Error("Failed to get display at position", { cause: error });
    }
  }
  getDefaultBubblePosition() {
    try {
      const primaryDisplay = screen.getPrimaryDisplay();
      const screenBounds = primaryDisplay.bounds;
      const bubbleSize = this.config.bubble.size;
      const margin = this.config.positioning.screenProtection.margin;
      const positions = {
        "bottom-right": {
          x: screenBounds.x + screenBounds.width - bubbleSize - margin,
          y: screenBounds.y + screenBounds.height - bubbleSize - margin
        },
        "bottom-left": {
          x: screenBounds.x + margin,
          y: screenBounds.y + screenBounds.height - bubbleSize - margin
        },
        "top-right": {
          x: screenBounds.x + screenBounds.width - bubbleSize - margin,
          y: screenBounds.y + margin
        },
        "top-left": {
          x: screenBounds.x + margin,
          y: screenBounds.y + margin
        }
      };
      const position = positions[this.config.bubble.defaultPosition];
      return position;
    } catch (error) {
      throw new Error("Failed to calculate default bubble position", { cause: error });
    }
  }
  clampToScreen(position, size, enableSnapping = false) {
    try {
      const { bounds: screenBounds } = this.getScreenResolution(position);
      const protectionMargin = this.config.positioning.screenProtection.margin;
      const cornerProtectionZone = this.config.positioning.screenProtection.cornerZone;
      const minX = screenBounds.x + protectionMargin;
      const maxX = screenBounds.x + screenBounds.width - size.width - protectionMargin;
      const minY = screenBounds.y + protectionMargin;
      const maxY = screenBounds.y + screenBounds.height - size.height - protectionMargin;
      let x = Math.max(minX, Math.min(position.x, maxX));
      let y = Math.max(minY, Math.min(position.y, maxY));
      const isNearLeftEdge = x - screenBounds.x <= cornerProtectionZone;
      const isNearRightEdge = screenBounds.x + screenBounds.width - (x + size.width) <= cornerProtectionZone;
      const isNearTopEdge = y - screenBounds.y <= cornerProtectionZone;
      const isNearBottomEdge = screenBounds.y + screenBounds.height - (y + size.height) <= cornerProtectionZone;
      if ((isNearLeftEdge || isNearRightEdge) && (isNearTopEdge || isNearBottomEdge)) {
        if (isNearLeftEdge && isNearTopEdge) {
          x = Math.max(x, screenBounds.x + cornerProtectionZone);
          y = Math.max(y, screenBounds.y + cornerProtectionZone);
        } else if (isNearRightEdge && isNearTopEdge) {
          x = Math.min(x, screenBounds.x + screenBounds.width - size.width - cornerProtectionZone);
          y = Math.max(y, screenBounds.y + cornerProtectionZone);
        } else if (isNearLeftEdge && isNearBottomEdge) {
          x = Math.max(x, screenBounds.x + cornerProtectionZone);
          y = Math.min(y, screenBounds.y + screenBounds.height - size.height - cornerProtectionZone);
        } else if (isNearRightEdge && isNearBottomEdge) {
          x = Math.min(x, screenBounds.x + screenBounds.width - size.width - cornerProtectionZone);
          y = Math.min(y, screenBounds.y + screenBounds.height - size.height - cornerProtectionZone);
        }
      }
      if (enableSnapping) {
        const snapDistance = 15;
        const protectedMinX = screenBounds.x + protectionMargin;
        const protectedMaxX = screenBounds.x + screenBounds.width - size.width - protectionMargin;
        const protectedMinY = screenBounds.y + protectionMargin;
        const protectedMaxY = screenBounds.y + screenBounds.height - size.height - protectionMargin;
        if (Math.abs(x - protectedMinX) <= snapDistance) x = protectedMinX;
        else if (Math.abs(x - protectedMaxX) <= snapDistance) x = protectedMaxX;
        if (Math.abs(y - protectedMinY) <= snapDistance) y = protectedMinY;
        else if (Math.abs(y - protectedMaxY) <= snapDistance) y = protectedMaxY;
      }
      const finalPosition = {
        x: Math.round(x),
        y: Math.round(y)
      };
      return finalPosition;
    } catch (error) {
      console.error("PositionManager: Error in clampToScreen:", error);
      throw new Error("Failed to clamp position to screen", {
        cause: {
          position,
          size,
          originalError: error
        }
      });
    }
  }
  clampRectToScreen(rect, enableSnapping = false) {
    const { x, y, width, height } = rect;
    const clampedPosition = this.clampToScreen({ x, y }, { width, height }, enableSnapping);
    return { ...clampedPosition, width, height };
  }
  calculatePopupPositionFixed(bubblePosition, popupSize, preferredSide) {
    try {
      const bubbleSize = this.config.bubble.size;
      const { bounds: screenBounds } = this.getScreenResolution(bubblePosition);
      const spaceAbove = bubblePosition.y - screenBounds.y;
      const spaceBelow = screenBounds.y + screenBounds.height - (bubblePosition.y + bubbleSize);
      const popupNeedsHeight = popupSize.height;
      let side;
      const stickThreshold = popupNeedsHeight + this.config.positioning.hysteresisBuffer;
      const switchThreshold = popupNeedsHeight;
      if (preferredSide === "above") {
        if (spaceAbove >= stickThreshold) {
          side = "above";
        } else if (spaceBelow >= switchThreshold) {
          side = "below";
        } else {
          side = "above";
        }
      } else if (preferredSide === "below") {
        if (spaceBelow >= stickThreshold) {
          side = "below";
        } else if (spaceAbove >= switchThreshold) {
          side = "above";
        } else {
          side = "below";
        }
      } else {
        if (spaceAbove >= popupNeedsHeight && spaceAbove >= spaceBelow + this.config.positioning.hysteresisBuffer) {
          side = "above";
        } else if (spaceBelow >= popupNeedsHeight) {
          side = "below";
        } else {
          side = spaceAbove > spaceBelow ? "above" : "below";
        }
      }
      let targetPopupPosition;
      const bubbleCenterX = bubblePosition.x + bubbleSize / 2;
      const leftZone = screenBounds.x + screenBounds.width * this.config.positioning.screenZoneThreshold;
      const rightZone = screenBounds.x + screenBounds.width * (1 - this.config.positioning.screenZoneThreshold);
      const minTailPosition = this.config.positioning.minTailPosition;
      const maxTailPosition = popupSize.width - this.config.positioning.minTailPosition;
      let targetPopupX;
      if (bubbleCenterX < leftZone) {
        targetPopupX = bubbleCenterX - minTailPosition;
      } else if (bubbleCenterX > rightZone) {
        targetPopupX = bubbleCenterX - maxTailPosition;
      } else {
        targetPopupX = bubbleCenterX - popupSize.width / 2;
      }
      if (side === "above") {
        targetPopupPosition = {
          x: targetPopupX,
          y: bubblePosition.y - popupSize.height - this.config.positioning.tailHeight
        };
      } else {
        targetPopupPosition = {
          x: targetPopupX,
          y: bubblePosition.y + bubbleSize + this.config.positioning.tailHeight
        };
      }
      const displays = this.getAllDisplays();
      const virtualDesktop = this.calculateVirtualDesktopBounds(displays);
      const minX = virtualDesktop.x;
      const maxX = virtualDesktop.x + virtualDesktop.width - popupSize.width;
      targetPopupPosition.x = Math.round(Math.max(minX, Math.min(targetPopupPosition.x, maxX)));
      return { position: targetPopupPosition, side };
    } catch (error) {
      throw new Error("Failed to calculate smart popup position", {
        cause: {
          bubblePosition,
          popupSize,
          originalError: error
        }
      });
    }
  }
  getScreenResolution(position) {
    const display = this.getDisplayAtPosition(position);
    return {
      bounds: display.bounds,
      displayId: display.id
    };
  }
  getScreenBounds(position) {
    return this.getScreenResolution(position);
  }
  getBubblePositionFromMouse(mousePosition, actualBubbleSize) {
    try {
      const bubbleSize = actualBubbleSize || { width: this.config.bubble.size, height: this.config.bubble.size };
      const rawX = mousePosition.x - bubbleSize.width / 2;
      const rawY = mousePosition.y - bubbleSize.height / 2;
      const bubblePosition = {
        x: Math.round(rawX),
        y: Math.round(rawY)
      };
      const clampedPosition = this.clampToMultiScreenBounds(bubblePosition, bubbleSize);
      return clampedPosition;
    } catch (error) {
      throw new Error("Failed to calculate bubble position from mouse", {
        cause: {
          mousePosition,
          originalError: error
        }
      });
    }
  }
  clampToMultiScreenBounds(position, size) {
    try {
      const displays = this.getAllDisplays();
      if (displays.length === 1) {
        const screenBounds = displays[0].bounds;
        return this.clampToScreenWithResolution(position, size, screenBounds);
      }
      const virtualDesktop = this.calculateVirtualDesktopBounds(displays);
      const minX = virtualDesktop.x;
      const maxX = virtualDesktop.x + virtualDesktop.width - size.width;
      const minY = virtualDesktop.y;
      const maxY = virtualDesktop.y + virtualDesktop.height - size.height;
      const popupRect = {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height
      };
      const isVisibleOnAnyScreen = displays.some(
        (display) => this.rectanglesOverlap(popupRect, display.bounds)
      );
      if (!isVisibleOnAnyScreen) {
        return this.snapToNearestScreen(position, size, displays);
      }
      let x = Math.max(minX, Math.min(position.x, maxX));
      let y = Math.max(minY, Math.min(position.y, maxY));
      const finalPosition = { x: Math.round(x), y: Math.round(y) };
      return finalPosition;
    } catch (error) {
      console.error("PositionManager: Error in multi-screen popup clamping:", error);
      const primaryDisplay = screen.getPrimaryDisplay();
      return this.clampToScreenWithResolution(position, size, primaryDisplay.bounds);
    }
  }
  calculateVirtualDesktopBounds(displays) {
    if (displays.length === 0) {
      throw new Error("No displays available");
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    displays.forEach((display) => {
      minX = Math.min(minX, display.bounds.x);
      minY = Math.min(minY, display.bounds.y);
      maxX = Math.max(maxX, display.bounds.x + display.bounds.width);
      maxY = Math.max(maxY, display.bounds.y + display.bounds.height);
    });
    return {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY
    };
  }
  rectanglesOverlap(rect1, rect2) {
    return rect1.x < rect2.x + rect2.width && rect1.x + rect1.width > rect2.x && rect1.y < rect2.y + rect2.height && rect1.y + rect1.height > rect2.y;
  }
  snapToNearestScreen(position, size, displays) {
    let nearestScreen = displays[0];
    let minDistance = Infinity;
    displays.forEach((display) => {
      const centerX = display.bounds.x + display.bounds.width / 2;
      const centerY = display.bounds.y + display.bounds.height / 2;
      const distance = Math.sqrt(
        Math.pow(position.x - centerX, 2) + Math.pow(position.y - centerY, 2)
      );
      if (distance < minDistance) {
        minDistance = distance;
        nearestScreen = display;
      }
    });
    return this.clampToScreenWithResolution(position, size, nearestScreen.bounds);
  }
  clampToScreenWithResolution(position, size, screenBounds) {
    const protectionMargin = this.config.positioning.screenProtection.margin;
    const cornerProtectionZone = this.config.positioning.screenProtection.cornerZone;
    const minX = screenBounds.x + protectionMargin;
    const maxX = screenBounds.x + screenBounds.width - size.width - protectionMargin;
    const minY = screenBounds.y + protectionMargin;
    const maxY = screenBounds.y + screenBounds.height - size.height - protectionMargin;
    let x = Math.max(minX, Math.min(position.x, maxX));
    let y = Math.max(minY, Math.min(position.y, maxY));
    const isNearLeftEdge = x - screenBounds.x <= cornerProtectionZone;
    const isNearRightEdge = screenBounds.x + screenBounds.width - (x + size.width) <= cornerProtectionZone;
    const isNearTopEdge = y - screenBounds.y <= cornerProtectionZone;
    const isNearBottomEdge = screenBounds.y + screenBounds.height - (y + size.height) <= cornerProtectionZone;
    if ((isNearLeftEdge || isNearRightEdge) && (isNearTopEdge || isNearBottomEdge)) {
      if (isNearLeftEdge && isNearTopEdge) {
        x = Math.max(x, screenBounds.x + cornerProtectionZone);
        y = Math.max(y, screenBounds.y + cornerProtectionZone);
      } else if (isNearRightEdge && isNearTopEdge) {
        x = Math.min(x, screenBounds.x + screenBounds.width - size.width - cornerProtectionZone);
        y = Math.max(y, screenBounds.y + cornerProtectionZone);
      } else if (isNearLeftEdge && isNearBottomEdge) {
        x = Math.max(x, screenBounds.x + cornerProtectionZone);
        y = Math.min(y, screenBounds.y + screenBounds.height - size.height - cornerProtectionZone);
      } else if (isNearRightEdge && isNearBottomEdge) {
        x = Math.min(x, screenBounds.x + screenBounds.width - size.width - cornerProtectionZone);
        y = Math.min(y, screenBounds.y + screenBounds.height - size.height - cornerProtectionZone);
      }
    }
    return {
      x: Math.round(x),
      y: Math.round(y)
    };
  }
  async placeBubbleByBoundingBox(box, click) {
    try {
      const bubbleSize = { width: this.config.bubble.size, height: this.config.bubble.size };
      const offset = 28;
      const anchors = [
        { name: "OutsideTopLeft", cx: box.left - offset, cy: box.top - offset },
        { name: "OutsideTopRight", cx: box.left + box.width + offset, cy: box.top - offset },
        { name: "OutsideBottomLeft", cx: box.left - offset, cy: box.top + box.height + offset },
        { name: "OutsideBottomRight", cx: box.left + box.width + offset, cy: box.top + box.height + offset }
      ];
      const basePreference = {
        OutsideBottomRight: 5,
        OutsideBottomLeft: 4,
        OutsideTopRight: 3,
        OutsideTopLeft: 2
      };
      let best = null;
      let bestScore = -Infinity;
      for (let i = 0; i < anchors.length; i++) {
        const anchor = anchors[i];
        const target = {
          x: anchor.cx - bubbleSize.width / 2,
          y: anchor.cy - bubbleSize.height / 2
        };
        const clamped = this.clampToScreen(target, bubbleSize);
        let score = basePreference[anchor.name] || 0;
        const dx = Math.abs(clamped.x - target.x);
        const dy = Math.abs(clamped.y - target.y);
        score -= (dx + dy) * 0.1;
        if (score > bestScore) {
          bestScore = score;
          best = clamped;
        }
      }
      if (!best) {
        return this.getDefaultBubblePosition();
      }
      return best;
    } catch (error) {
      console.error("PositionManager: Failed to place bubble by bounding box:", error);
      return this.getDefaultBubblePosition();
    }
  }
}
class PersistenceManager {
  constructor() {
    this.configFileName = "bubble-settings.json";
    this.savePositionDelay = 500;
    this.savePositionTimer = null;
    this.settingsFilePath = path.join(app$1.getPath("userData"), this.configFileName);
    this.ensureDirectoryExists(app$1.getPath("userData"));
  }
  async loadSettings() {
    try {
      if (!fs.existsSync(this.settingsFilePath)) {
        return null;
      }
      const data = await fs.promises.readFile(this.settingsFilePath, "utf8");
      const settings = JSON.parse(data);
      if (!this.isValidSettings(settings)) {
        console.warn("Invalid settings file, ignoring saved data");
        return null;
      }
      const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1e3;
      if (settings.lastUsed < thirtyDaysAgo) {
        return null;
      }
      return settings;
    } catch (error) {
      console.error("Failed to load settings:", error);
      await this.backupCorruptedFile();
      return null;
    }
  }
  async saveSettings(settings) {
    try {
      const currentSettings = await this.loadSettings() || {};
      const updatedSettings = {
        ...currentSettings,
        ...settings,
        lastUsed: Date.now(),
        version: app$1.getVersion()
      };
      const tempPath = `${this.settingsFilePath}.tmp`;
      const data = JSON.stringify(updatedSettings, null, 2);
      await fs.promises.writeFile(tempPath, data, "utf8");
      await fs.promises.rename(tempPath, this.settingsFilePath);
    } catch (error) {
      throw new Error("Failed to save settings", { cause: error });
    }
  }
  saveBubblePosition(position) {
    if (this.savePositionTimer) {
      clearTimeout(this.savePositionTimer);
    }
    this.savePositionTimer = setTimeout(async () => {
      try {
        await this.saveSettings({ bubblePosition: position });
      } catch (error) {
        console.error("Failed to save bubble position:", error);
      }
      this.savePositionTimer = null;
    }, this.savePositionDelay);
  }
  async loadBubblePosition() {
    try {
      const settings = await this.loadSettings();
      return settings?.bubblePosition || null;
    } catch (error) {
      console.error("Failed to load bubble position:", error);
      return null;
    }
  }
  async flushPendingSaves() {
    if (this.savePositionTimer) {
      clearTimeout(this.savePositionTimer);
      this.savePositionTimer = null;
      try {
        const settings = await this.loadSettings();
        if (settings) {
          await this.saveSettings({ lastUsed: Date.now() });
        }
      } catch (error) {
        console.error("Failed to flush pending saves:", error);
      }
    }
  }
  async clearSettings() {
    try {
      if (fs.existsSync(this.settingsFilePath)) {
        await fs.promises.unlink(this.settingsFilePath);
      }
    } catch (error) {
      throw new Error("Failed to clear settings", { cause: error });
    }
  }
  getSettingsPath() {
    return this.settingsFilePath;
  }
  isValidSettings(settings) {
    return typeof settings === "object" && settings !== null && (settings.bubblePosition === void 0 || this.isValidPosition(settings.bubblePosition)) && (settings.lastUsed === void 0 || typeof settings.lastUsed === "number") && (settings.version === void 0 || typeof settings.version === "string");
  }
  isValidPosition(position) {
    return typeof position === "object" && position !== null && typeof position.x === "number" && typeof position.y === "number" && isFinite(position.x) && isFinite(position.y);
  }
  ensureDirectoryExists(dirPath) {
    try {
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }
    } catch (error) {
      console.error("Failed to create directory:", dirPath, error);
    }
  }
  async backupCorruptedFile() {
    try {
      if (fs.existsSync(this.settingsFilePath)) {
        const backupPath = `${this.settingsFilePath}.corrupted.${Date.now()}`;
        await fs.promises.copyFile(this.settingsFilePath, backupPath);
      }
    } catch (error) {
      console.error("Failed to backup corrupted file:", error);
    }
  }
  destroy() {
    if (this.savePositionTimer) {
      clearTimeout(this.savePositionTimer);
      this.savePositionTimer = null;
    }
  }
}
class VisibilityManager {
  constructor() {
    this.states = /* @__PURE__ */ new Map();
    this.windows = /* @__PURE__ */ new Map();
    this.onHideCallbacks = /* @__PURE__ */ new Map();
    this.onShowCallbacks = /* @__PURE__ */ new Map();
    this.states.set("bubble", { isVisible: false, hideTimer: null });
    this.states.set("popup", { isVisible: false, hideTimer: null });
    this.onHideCallbacks.set("bubble", []);
    this.onHideCallbacks.set("popup", []);
    this.onShowCallbacks.set("bubble", []);
    this.onShowCallbacks.set("popup", []);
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
      if (type === "popup" && this.windows.get("bubble")?.webContents) {
        this.windows.get("bubble")?.webContents.send("popup-visibility-changed", true);
      }
      this.onShowCallbacks.get(type)?.forEach((cb) => cb());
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
      if (type === "popup" && this.windows.get("bubble")?.webContents) {
        this.windows.get("bubble")?.webContents.send("popup-visibility-changed", false);
      }
      this.onHideCallbacks.get(type)?.forEach((cb) => cb());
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
    this.hide("bubble");
    this.hide("popup");
  }
  clearHideTimer(type) {
    const state = this.states.get(type);
    if (state?.hideTimer) {
      clearTimeout(state.hideTimer);
      state.hideTimer = null;
    }
  }
  destroy() {
    this.clearHideTimer("bubble");
    this.clearHideTimer("popup");
    this.onHideCallbacks.clear();
    this.onShowCallbacks.clear();
    this.windows.clear();
    this.states.clear();
  }
}
function buildBubbleHTML(params) {
  const { bubbleSize, iconPath, clickCooldown } = params;
  const logoSize = bubbleSize;
  const useGradient = !iconPath;
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=${bubbleSize}, height=${bubbleSize}, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no">
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'unsafe-inline'; img-src 'self' file:; script-src 'self' 'unsafe-inline';">
  <style>
    * { box-sizing: border-box; }
    html { width: ${bubbleSize}px; height: ${bubbleSize}px; overflow: hidden; zoom: 1; -webkit-transform: scale(1); transform: scale(1); }
    body { margin: 0; padding: 0; width: ${bubbleSize}px; height: ${bubbleSize}px; background: transparent; overflow: hidden; user-select: none; -webkit-user-select: none; position: absolute; top: 0; left: 0; transition: opacity 0.2s ease, transform 0.2s ease; }
    .bubble { 
      width: ${bubbleSize}px; 
      height: ${bubbleSize}px; 
      cursor: pointer; 
      border-radius: 16px; 
      position: absolute; 
      top: 0; 
      left: 0; 
      transition: opacity 0.2s ease, transform 0.2s ease;
      ${useGradient ? `background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); 
         display: flex; 
         align-items: center; 
         justify-content: center; 
         font-size: ${Math.floor(bubbleSize * 0.4)}px; 
         font-weight: bold; 
         color: white; 
         font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;` : `background-color: transparent; 
         background-image: url('file:///${iconPath.replace(/\\/g, "/")}'); 
         background-size: ${logoSize}px ${logoSize}px; 
         background-repeat: no-repeat; 
         background-position: center;`}
    }
    .bubble:hover { opacity: 0.9; transform: scale(1.05); transition: transform 0.2s ease; }
    .bubble:active { opacity: 0.8; }
  </style>
</head>
<body>
  <div class="bubble" id="bubble">${useGradient ? "G" : ""}</div>
  <script>
    console.log('Bubble HTML loaded');
    console.log('bubbleAPI available:', !!window.bubbleAPI);
    
    let isDragging = false;
    let dragThresholdMet = false;
    let lastClickTime = 0;
    const clickCooldown = ${clickCooldown};
    const bubble = document.getElementById('bubble');
    if (!bubble) { console.error('Bubble element missing'); }

    bubble.addEventListener('mousedown', (e) => {
      // Only respond to left clicks
      if (e.button !== 0) return;

      console.log('[Bubble] Mouse down detected, starting drag');
      isDragging = true;
      dragThresholdMet = false;
      const startPos = { x: e.screenX, y: e.screenY };
      
      // Notify the main process that a drag gesture has started
      console.log('[Bubble] Calling startDrag with:', startPos);
      window.bubbleAPI.startDrag(startPos.x, startPos.y).catch(console.error);
      
      const onMouseMove = (moveEvent) => {
        if (!isDragging) return;

        // Check if the mouse has moved beyond a small threshold
        const distance = Math.sqrt(
          Math.pow(moveEvent.screenX - startPos.x, 2) +
          Math.pow(moveEvent.screenY - startPos.y, 2)
        );
        
        console.log('[Bubble] Mouse move distance:', distance);
        
        if (distance > 5) { // 5px drag threshold
          dragThresholdMet = true;
          console.log('[Bubble] Drag threshold met, sending move event');
        }

        // Only send move events if it's confirmed to be a drag
        if (dragThresholdMet) {
          console.log('[Bubble] Sending drag move:', moveEvent.screenX, moveEvent.screenY);
          window.bubbleAPI.dragMove(moveEvent.screenX, moveEvent.screenY).catch(console.error);
        }
      };
      
      const onMouseUp = (upEvent) => {
        if (!isDragging) return;
        isDragging = false;
        
        document.removeEventListener('mousemove', onMouseMove);
        document.removeEventListener('mouseup', onMouseUp);

        // Notify the main process that the drag gesture has ended
        window.bubbleAPI.endDrag().catch(console.error);
        
        // If the drag threshold was never met, we treat it as a click.
        if (!dragThresholdMet) {
          const currentTime = Date.now();
          if ((currentTime - lastClickTime) > clickCooldown) {
            lastClickTime = currentTime;
            console.log('[Bubble] Click detected, toggling popup.');
            window.bubbleAPI.openMain().catch(console.error);
          }
        } else {
          console.log('[Bubble] Drag ended.');
        }
      };
      
      console.log('[Bubble] Attaching mousemove and mouseup listeners');
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });

    document.addEventListener('contextmenu', (e) => { e.preventDefault(); });
  <\/script>
</body>
</html>`;
}
const SYSTEM_OVERLAY_CONFIG = {
  windowLevel: {
    darwin: "screen-saver",
    win32: void 0,
    linux: void 0
  },
  webSecurity: true,
  backgroundThrottling: false,
  enableRemoteModule: false,
  nodeIntegration: false,
  contextIsolation: true
};
function optimizeForSystemOverlay(window) {
  if (!window || window.isDestroyed()) return;
  const platform = process.platform;
  try {
    if (platform === "darwin") {
      const level = SYSTEM_OVERLAY_CONFIG.windowLevel.darwin;
      if (level) {
        window.setWindowButtonVisibility(false);
        window.setAlwaysOnTop(true, level);
      }
    }
    if (platform === "win32") {
      window.setAlwaysOnTop(true, "screen-saver");
      window.setSkipTaskbar(true);
    }
    if (platform === "linux") {
      window.setAlwaysOnTop(true);
    }
  } catch {
  }
}
function safeWriteFileSync(filePath, data) {
  try {
    fs.writeFileSync(filePath, data);
  } catch {
  }
}
function safeDeleteFileSync(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
  }
}
const __filename$3 = fileURLToPath(import.meta.url);
const __dirname$1 = path.dirname(__filename$3);
class BubbleManager {
  constructor(positionManager, persistenceManager, visibilityManager) {
    this.positionManager = positionManager;
    this.persistenceManager = persistenceManager;
    this.visibilityManager = visibilityManager;
    this.bubbleWindow = null;
    this.currentBubblePosition = null;
    this.dragState = {
      isActive: false,
      startPosition: { x: 0, y: 0 },
      startTime: 0,
      mode: "bubble"
    };
    this.onPositionChangeCallbacks = [];
    this.onDragStateChangeCallbacks = [];
    this.bubbleHTML = this.generateBubbleHTML();
    const tempDir = app$1.isPackaged ? os.tmpdir() : __dirname$1;
    this.tempBubbleHtmlPath = path.join(tempDir, "bubble-temp.html");
  }
  async createBubble() {
    try {
      if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
        return;
      }
      const position = await this.persistenceManager.loadBubblePosition() || this.positionManager.getDefaultBubblePosition();
      const webPrefs = {
        nodeIntegration: false,
        contextIsolation: true,
        enableRemoteModule: false,
        webSecurity: true,
        preload: path.join(app$1.getAppPath(), "dist-electron/bubble.mjs"),
        backgroundThrottling: false,
        offscreen: false
      };
      this.bubbleWindow = new BrowserWindow({
        width: 48,
        height: 48,
        x: position.x,
        y: position.y,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        transparent: true,
        hasShadow: false,
        useContentSize: true,
        minimizable: false,
        maximizable: false,
        closable: true,
        focusable: false,
        // Prevent focus to avoid premature destruction
        webPreferences: webPrefs
      });
      this.enforceBubbleSize();
      optimizeForSystemOverlay(this.bubbleWindow);
      await this.loadBubbleContent();
      if (process.env.NODE_ENV === "development") {
        this.bubbleWindow.webContents.openDevTools({ mode: "detach" });
      }
      this.setupBubbleEventHandlers();
      this.enforceBubbleSize();
      this.visibilityManager.registerWindow("bubble", this.bubbleWindow);
      this.visibilityManager.show("bubble");
      this.updateCurrentBubblePosition();
    } catch (error) {
      console.error("BubbleManager: Failed to create bubble window:", error);
      throw new Error("Failed to create bubble window", { cause: error });
    }
  }
  showBubble() {
    this.visibilityManager.show("bubble");
  }
  hideBubble() {
    this.visibilityManager.hide("bubble");
  }
  getCurrentBubblePosition() {
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      const [x, y] = this.bubbleWindow.getPosition();
      const livePosition = { x, y, size: 48 };
      if (this.currentBubblePosition) {
        const deltaX = Math.abs(this.currentBubblePosition.x - x);
        const deltaY = Math.abs(this.currentBubblePosition.y - y);
        if (deltaX > 1 || deltaY > 1) {
          this.currentBubblePosition = livePosition;
        }
      } else {
        this.currentBubblePosition = livePosition;
      }
      return this.currentBubblePosition;
    } else {
      return this.currentBubblePosition;
    }
  }
  getBubbleWindow() {
    return this.bubbleWindow;
  }
  isBubbleVisible() {
    return this.visibilityManager.isVisible("bubble");
  }
  startDrag(startPosition) {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) {
      console.log(`[BubbleManager] startDrag - no bubble window, returning early`);
      return;
    }
    this.dragState = {
      isActive: true,
      startPosition,
      startTime: Date.now(),
      mode: "bubble"
    };
    this.notifyDragStateChange();
  }
  handleDragMove(currentPosition) {
    if (!this.dragState.isActive || !this.bubbleWindow || this.bubbleWindow.isDestroyed()) {
      return;
    }
    const bubblePosition = this.positionManager.getBubblePositionFromMouse(currentPosition, {
      width: 48,
      height: 48
    });
    this.bubbleWindow.setBounds({
      x: bubblePosition.x,
      y: bubblePosition.y,
      width: 48,
      height: 48
    }, false);
    this.updateCurrentBubblePosition();
    this.notifyPositionChange();
    this.persistenceManager.saveBubblePosition(bubblePosition);
  }
  endDrag() {
    if (!this.dragState.isActive) return;
    this.resetDragState();
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      const [x, y] = this.bubbleWindow.getPosition();
      this.persistenceManager.saveBubblePosition({ x, y });
      this.updateCurrentBubblePosition();
    }
  }
  setPosition(position) {
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      this.bubbleWindow.setPosition(position.x, position.y, false);
      this.updateCurrentBubblePosition();
      this.notifyPositionChange();
    }
  }
  onPositionChange(callback) {
    this.onPositionChangeCallbacks.push(callback);
  }
  onDragStateChange(callback) {
    this.onDragStateChangeCallbacks.push(callback);
  }
  getIconPath() {
    try {
      if (app$1.isPackaged) {
        const resourcesPath = process.resourcesPath || path.dirname(process.execPath);
        const iconPath = path.join(resourcesPath, "icon.png");
        if (fs.existsSync(iconPath)) return iconPath;
        const execIconPath = path.join(path.dirname(process.execPath), "icon.png");
        if (fs.existsSync(execIconPath)) return execIconPath;
        return "";
      } else {
        const devIconPath = path.join(__dirname$1, "../../icon.png");
        return fs.existsSync(devIconPath) ? devIconPath : "";
      }
    } catch {
      return "";
    }
  }
  destroy() {
    if (this.bubbleWindow && !this.bubbleWindow.isDestroyed()) {
      this.bubbleWindow.destroy();
    }
    this.cleanupTempFiles();
    this.bubbleWindow = null;
    this.currentBubblePosition = null;
  }
  generateBubbleHTML() {
    return buildBubbleHTML({
      bubbleSize: 48,
      iconPath: this.getIconPath(),
      clickCooldown: 300
      // Default click cooldown in ms
    });
  }
  async loadBubbleContent() {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;
    try {
      safeWriteFileSync(this.tempBubbleHtmlPath, this.bubbleHTML);
      await this.bubbleWindow.loadFile(this.tempBubbleHtmlPath);
    } catch (error) {
      console.error("BubbleManager: Failed to load bubble content:", error);
      throw error;
    }
  }
  setupBubbleEventHandlers() {
    if (!this.bubbleWindow) return;
    this.bubbleWindow.on("closed", () => {
      this.bubbleWindow = null;
      this.currentBubblePosition = null;
    });
    this.bubbleWindow.on("moved", () => {
      this.updateCurrentBubblePosition();
      this.notifyPositionChange();
    });
    this.bubbleWindow.on("focus", () => {
    });
    this.bubbleWindow.on("blur", () => {
      this.resetDragState();
    });
  }
  enforceBubbleSize() {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;
    try {
      const targetSize = 48;
      this.bubbleWindow.setSize(targetSize, targetSize, false);
      this.bubbleWindow.setMinimumSize(targetSize, targetSize);
      this.bubbleWindow.setMaximumSize(targetSize, targetSize);
    } catch (error) {
      console.warn("BubbleManager: Failed to enforce bubble size:", error);
    }
  }
  updateCurrentBubblePosition() {
    if (!this.bubbleWindow || this.bubbleWindow.isDestroyed()) return;
    try {
      const [x, y] = this.bubbleWindow.getPosition();
      this.currentBubblePosition = {
        x,
        y,
        size: 48
      };
    } catch (error) {
      console.warn("BubbleManager: Failed to update current position:", error);
    }
  }
  resetDragState() {
    this.dragState = {
      isActive: false,
      startPosition: { x: 0, y: 0 },
      startTime: 0,
      mode: "bubble"
    };
    this.notifyDragStateChange();
  }
  notifyPositionChange() {
    if (!this.currentBubblePosition) return;
    const position = {
      x: this.currentBubblePosition.x,
      y: this.currentBubblePosition.y
    };
    this.onPositionChangeCallbacks.forEach((callback) => {
      try {
        callback(position);
      } catch (error) {
        console.error("BubbleManager: Error in position change callback:", error);
      }
    });
  }
  notifyDragStateChange() {
    this.onDragStateChangeCallbacks.forEach((callback) => {
      try {
        callback({ ...this.dragState });
      } catch (error) {
        console.error("BubbleManager: Error in drag state change callback:", error);
      }
    });
  }
  cleanupTempFiles() {
    try {
      if (fs.existsSync(this.tempBubbleHtmlPath)) {
        safeDeleteFileSync(this.tempBubbleHtmlPath);
      }
    } catch (error) {
      console.warn("BubbleManager: Failed to cleanup temp files:", error);
    }
  }
}
function applyAdaptiveZoom(popupWindow) {
  if (!popupWindow || popupWindow.isDestroyed()) return;
  try {
    const popupBounds = popupWindow.getBounds();
    const display = screen.getDisplayNearestPoint({ x: popupBounds.x, y: popupBounds.y });
    const zoomFactor = 1 / display.scaleFactor;
    const finalZoomFactor = Math.max(0.8, Math.min(1, zoomFactor));
    popupWindow.webContents.setZoomFactor(finalZoomFactor);
  } catch (error) {
    try {
      popupWindow.webContents.setZoomFactor(1);
    } catch {
    }
  }
}
const __filename$2 = fileURLToPath(import.meta.url);
path.dirname(__filename$2);
class PopupManager {
  constructor(positionManager, visibilityManager) {
    this.positionManager = positionManager;
    this.visibilityManager = visibilityManager;
    this.popupWindow = null;
    this.isPopupInitialized = false;
    this.autoHideTimer = null;
    this.lastAttachmentSide = null;
    this.lastPlacedPosition = null;
  }
  async createPopup(bubblePosition) {
    try {
      if (!this.popupWindow || this.popupWindow.isDestroyed()) {
        this.isPopupInitialized = false;
        const initialSize = {
          width: 1,
          height: 1
        };
        const { position: initialPos, side: initialSide } = this.positionManager.calculatePopupPositionFixed(
          bubblePosition,
          initialSize,
          null
        );
        this.lastAttachmentSide = initialSide;
        this.popupWindow = new BrowserWindow({
          width: initialSize.width,
          height: initialSize.height,
          x: initialPos.x,
          y: initialPos.y,
          show: false,
          frame: false,
          alwaysOnTop: true,
          resizable: false,
          transparent: true,
          hasShadow: false,
          useContentSize: true,
          skipTaskbar: true,
          minimizable: false,
          maximizable: false,
          focusable: true,
          webPreferences: {
            preload: path.join(app$1.getAppPath(), "dist-electron/main.mjs"),
            contextIsolation: true,
            nodeIntegration: false,
            webSecurity: true,
            backgroundThrottling: false
          }
        });
        if (process.env.NODE_ENV === "development") {
          this.popupWindow.webContents.openDevTools({ mode: "detach" });
        }
        await this.loadPopupContent();
        this.setupPopupEventHandlers();
        this.visibilityManager.registerWindow("popup", this.popupWindow);
      }
      const currentBounds = this.popupWindow.getBounds();
      const { position: newPosition, side: newSide } = this.positionManager.calculatePopupPositionFixed(
        bubblePosition,
        { width: currentBounds.width, height: currentBounds.height },
        null
      );
      this.lastAttachmentSide = newSide;
      this.popupWindow.setPosition(newPosition.x, newPosition.y, false);
      this.visibilityManager.show("popup");
      if (!this.isPopupInitialized) {
        this.popupWindow.focus();
        this.isPopupInitialized = true;
      }
      this.sendTailPositionUpdate(bubblePosition);
      this.applyAdaptiveZoom();
    } catch (error) {
      console.error("PopupManager: Failed to create popup window:", error);
      throw new Error("Failed to create popup window", { cause: error });
    }
  }
  showPopup() {
    this.visibilityManager.show("popup");
    this.clearAutoHide();
  }
  hidePopup() {
    this.visibilityManager.hide("popup");
    this.clearAutoHide();
  }
  isPopupVisible() {
    return this.visibilityManager.isVisible("popup");
  }
  getPopupWindow() {
    if (this.popupWindow && !this.popupWindow.isDestroyed()) {
      return this.popupWindow;
    }
    console.log("[PopupManager] getPopupWindow returning NULL. Window destroyed or not set.");
    return null;
  }
  getWindowSize() {
    if (this.popupWindow && !this.popupWindow.isDestroyed()) {
      const [width, height] = this.popupWindow.getSize();
      return { width, height };
    }
    console.log("[PopupManager] getWindowSize returning NULL. Window destroyed or not set.");
    return null;
  }
  movePopupWithBubble(bubblePosition) {
    if (this.popupWindow && !this.popupWindow.isDestroyed()) {
      const popupSize = this.popupWindow.getSize();
      const currentPopupBounds = this.popupWindow.getBounds();
      const bubbleSize = 24;
      const bubbleCenterX = bubblePosition.x + bubbleSize / 2;
      const { position: tempPosition, side: newSide } = this.positionManager.calculatePopupPositionFixed(
        bubblePosition,
        { width: popupSize[0], height: popupSize[1] },
        this.lastAttachmentSide
      );
      const newPopupY = tempPosition.y;
      let newPopupX = currentPopupBounds.x;
      const minTailPosition = this.positionManager.getPositioningConfig().minTailPosition;
      const maxTailPosition = popupSize[0] - this.positionManager.getPositioningConfig().minTailPosition;
      const relativeTailPosition = bubbleCenterX - newPopupX;
      const tailOutOfBounds = relativeTailPosition < minTailPosition || relativeTailPosition > maxTailPosition;
      if (tailOutOfBounds) {
        if (relativeTailPosition < minTailPosition) {
          newPopupX = bubbleCenterX - minTailPosition;
        } else {
          newPopupX = bubbleCenterX - maxTailPosition;
        }
      }
      const allDisplays = screen.getAllDisplays();
      let minX = Infinity;
      let maxX = -Infinity;
      allDisplays.forEach((d) => {
        minX = Math.min(minX, d.bounds.x);
        maxX = Math.max(maxX, d.bounds.x + d.bounds.width);
      });
      const finalMaxX = maxX - popupSize[0];
      newPopupX = Math.round(Math.max(minX, Math.min(newPopupX, finalMaxX)));
      this.popupWindow.setPosition(newPopupX, newPopupY, false);
      this.lastAttachmentSide = newSide;
      this.sendTailPositionUpdate(bubblePosition);
    }
  }
  setSize(width, height, bubblePosition) {
    if (!this.popupWindow || this.popupWindow.isDestroyed()) return;
    try {
      const intWidth = Math.round(width);
      const intHeight = Math.round(height);
      console.log(`[PopupManager] Setting window size to: ${intWidth}px width, ${intHeight}px height`);
      this.popupWindow.setSize(intWidth, intHeight, false);
      if (bubblePosition) {
        const { position: newPosition } = this.positionManager.calculatePopupPositionFixed(
          bubblePosition,
          { width: intWidth, height: intHeight },
          this.lastAttachmentSide
        );
        this.popupWindow.setPosition(newPosition.x, newPosition.y, false);
        const popupBounds = this.popupWindow.getBounds();
        const bubbleSize = 24;
        const bubbleCenterX = bubblePosition.x + bubbleSize / 2;
        const bubbleCenterY = bubblePosition.y + bubbleSize / 2;
        const popupCenterX = popupBounds.x + popupBounds.width / 2;
        const popupCenterY = popupBounds.y + popupBounds.height / 2;
        const distance = Math.sqrt(
          Math.pow(popupCenterX - bubbleCenterX, 2) + Math.pow(popupCenterY - bubbleCenterY, 2)
        );
        console.log(`[PopupManager] Distance between bubble and popup centers: ${distance.toFixed(2)}px`);
        const bubbleLeft = bubblePosition.x;
        const bubbleRight = bubblePosition.x + bubbleSize;
        const bubbleTop = bubblePosition.y;
        const bubbleBottom = bubblePosition.y + bubbleSize;
        const popupLeft = popupBounds.x;
        const popupRight = popupBounds.x + popupBounds.width;
        const popupTop = popupBounds.y;
        const popupBottom = popupBounds.y + popupBounds.height;
        const horizontalGap = Math.max(
          bubbleLeft - popupRight,
          // bubble left to popup right
          popupLeft - bubbleRight
          // popup left to bubble right
        );
        const verticalGap = Math.max(
          bubbleTop - popupBottom,
          // bubble top to popup bottom
          popupTop - bubbleBottom
          // popup top to bubble bottom
        );
        const actualGap = Math.max(horizontalGap, verticalGap);
        console.log(`[PopupManager] === GAP ANALYSIS ===`);
        console.log(`[PopupManager] Bubble: x=${bubblePosition.x}, y=${bubblePosition.y}, size=${bubbleSize}px`);
        console.log(`[PopupManager] Popup: x=${popupBounds.x}, y=${popupBounds.y}, size=${popupBounds.width}x${popupBounds.height}px`);
        console.log(`[PopupManager] Horizontal gap: ${horizontalGap.toFixed(2)}px`);
        console.log(`[PopupManager] Vertical gap: ${verticalGap.toFixed(2)}px`);
        console.log(`[PopupManager] Minimum edge-to-edge gap: ${actualGap.toFixed(2)}px`);
        console.log(`[PopupManager] Center-to-center distance: ${distance.toFixed(2)}px`);
      }
    } catch (error) {
      console.warn("PopupManager: Failed to set popup size:", error);
    }
  }
  handlePopupResize(newSize) {
    if (!this.popupWindow || this.popupWindow.isDestroyed()) return;
    try {
      this.popupWindow.setSize(newSize.width, newSize.height, false);
    } catch (error) {
      console.warn("PopupManager: Failed to handle popup resize:", error);
    }
  }
  setAutoHide(delay = 1e4) {
    this.clearAutoHide();
    this.autoHideTimer = setTimeout(() => {
      this.hidePopup();
    }, delay);
  }
  clearAutoHide() {
    if (this.autoHideTimer) {
      clearTimeout(this.autoHideTimer);
      this.autoHideTimer = null;
    }
  }
  destroy() {
    this.clearAutoHide();
    if (this.popupWindow && !this.popupWindow.isDestroyed()) {
      this.popupWindow.destroy();
    }
    this.popupWindow = null;
    this.isPopupInitialized = false;
    this.lastAttachmentSide = null;
    this.lastPlacedPosition = null;
  }
  async loadPopupContent() {
    if (!this.popupWindow || this.popupWindow.isDestroyed()) return;
    try {
      if (process.env.VITE_DEV_SERVER_URL) {
        const popupUrl = new URL("popup", process.env.VITE_DEV_SERVER_URL).href;
        await this.popupWindow.loadURL(popupUrl);
      } else {
        await this.popupWindow.loadFile(path.join(app$1.getAppPath(), "dist/index.html"), { hash: "/popup" });
      }
      console.log("PopupManager: Popup content loaded successfully");
    } catch (error) {
      console.error("PopupManager: Failed to load popup content:", error);
      throw error;
    }
  }
  setupPopupEventHandlers() {
    if (!this.popupWindow) return;
    this.popupWindow.on("closed", () => {
      this.popupWindow = null;
      this.isPopupInitialized = false;
    });
    this.popupWindow.on("ready-to-show", () => {
      this.isPopupInitialized = true;
    });
    this.popupWindow.on("focus", () => {
      this.clearAutoHide();
    });
    this.popupWindow.webContents.on("did-finish-load", () => {
      console.log("[PopupManager] Event: did-finish-load. Sending popup-is-ready.");
      this.isPopupInitialized = true;
      this.popupWindow?.webContents.send("popup-is-ready");
    });
  }
  sendTailPositionUpdate(bubblePosition) {
    if (!this.popupWindow || this.popupWindow.isDestroyed()) return;
    const popupBounds = this.popupWindow.getBounds();
    const bubbleSize = 24;
    const bubbleCenterX = bubblePosition.x + bubbleSize / 2;
    const tailPosition = Math.max(
      24,
      Math.min(popupBounds.width - 24, bubbleCenterX - popupBounds.x)
    );
    if (!this.lastAttachmentSide) return;
    const rendererSide = this.lastAttachmentSide === "above" ? "below" : "above";
    const data = {
      attachmentSide: rendererSide,
      tailPosition,
      tailHeight: 10
      // Hardcoded default value
    };
    this.popupWindow.webContents.send("tail-position-update", data);
  }
  applyAdaptiveZoom() {
    if (!this.popupWindow || this.popupWindow.isDestroyed()) return;
    try {
      applyAdaptiveZoom(this.popupWindow);
    } catch (error) {
      console.warn("PopupManager: Failed to apply adaptive zoom:", error);
    }
  }
}
const __filename$1 = fileURLToPath(import.meta.url);
path.dirname(__filename$1);
class StandaloneManager {
  constructor() {
    this.standaloneWindow = null;
  }
  async openStandalone(route) {
    try {
      const normalizedRoute2 = (route || "").replace(/^#?\/?/, "");
      const pageConfig = { width: 800, height: 600, resizable: true };
      if (this.standaloneWindow && !this.standaloneWindow.isDestroyed()) {
        if (!this.standaloneWindow.isVisible()) {
          this.standaloneWindow.show();
        }
        this.standaloneWindow.focus();
        await this.updateWindowConfiguration(pageConfig);
        if (normalizedRoute2) {
          await this.navigateToRoute(normalizedRoute2);
        }
        return;
      }
      this.standaloneWindow = new BrowserWindow({
        width: Math.round(pageConfig.width),
        height: Math.round(pageConfig.height),
        minWidth: pageConfig.minWidth || 100,
        minHeight: pageConfig.minHeight || 100,
        maxWidth: pageConfig.maxWidth,
        maxHeight: pageConfig.maxHeight,
        frame: pageConfig.frame !== false,
        alwaysOnTop: false,
        skipTaskbar: false,
        resizable: Boolean(pageConfig.resizable),
        transparent: false,
        hasShadow: true,
        useContentSize: false,
        minimizable: true,
        maximizable: Boolean(pageConfig.resizable),
        closable: true,
        focusable: true,
        show: false,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          enableRemoteModule: false,
          webSecurity: true,
          preload: path.join(app$1.getAppPath(), "dist-electron/standalone.mjs"),
          backgroundThrottling: false,
          offscreen: false
        }
      });
      this.setupStandaloneEventHandlers();
      await this.loadStandaloneContent(normalizedRoute2);
      if (pageConfig.frame === false) {
        this.standaloneWindow.setMenuBarVisibility(false);
      }
      this.standaloneWindow.once("ready-to-show", () => {
        this.standaloneWindow?.show();
        this.standaloneWindow?.focus();
      });
    } catch (error) {
      console.error("StandaloneManager: Failed to open standalone window:", error);
      throw new Error("Failed to open standalone window", { cause: error });
    }
  }
  minimizeStandalone() {
    if (this.standaloneWindow && !this.standaloneWindow.isDestroyed()) {
      this.standaloneWindow.minimize();
    }
  }
  toggleMaximizeStandalone() {
    if (!this.standaloneWindow || this.standaloneWindow.isDestroyed()) return;
    if (this.standaloneWindow.isMaximized()) {
      this.standaloneWindow.restore();
    } else {
      this.standaloneWindow.maximize();
    }
  }
  closeStandalone() {
    if (this.standaloneWindow && !this.standaloneWindow.isDestroyed()) {
      this.standaloneWindow.close();
    }
  }
  getStandaloneWindow() {
    return this.standaloneWindow;
  }
  isStandaloneVisible() {
    return this.standaloneWindow && !this.standaloneWindow.isDestroyed() && this.standaloneWindow.isVisible();
  }
  async navigateToRoute(route) {
    if (!this.standaloneWindow || this.standaloneWindow.isDestroyed()) {
      throw new Error("Cannot navigate: standalone window does not exist");
    }
    try {
      const normalizedRoute2 = route.replace(/^#?\/?/, "");
      const finalURL = new URL(
        `#/${normalizedRoute2}`,
        process.env.VITE_DEV_SERVER_URL || `file://${path.join(app$1.getAppPath(), "dist/index.html")}`
      ).toString();
      await this.standaloneWindow.loadURL(finalURL);
    } catch (error) {
      console.error("StandaloneManager: Failed to navigate to route:", route, error);
      throw error;
    }
  }
  destroy() {
    if (this.standaloneWindow && !this.standaloneWindow.isDestroyed()) {
      this.standaloneWindow.destroy();
    }
    this.standaloneWindow = null;
  }
  async loadStandaloneContent(route) {
    if (!this.standaloneWindow || this.standaloneWindow.isDestroyed()) return;
    try {
      const finalURL = new URL(
        `#/${normalizedRoute}`,
        process.env.VITE_DEV_SERVER_URL || `file://${path.join(app$1.getAppPath(), "dist/index.html")}`
      ).toString();
      await this.standaloneWindow.loadURL(finalURL);
    } catch (error) {
      console.error("StandaloneManager: Failed to load content:", error);
      throw error;
    }
  }
  setupStandaloneEventHandlers() {
    if (!this.standaloneWindow) return;
    this.standaloneWindow.on("closed", () => {
      this.standaloneWindow = null;
    });
    this.standaloneWindow.on("focus", () => {
    });
    this.standaloneWindow.on("blur", () => {
    });
    this.standaloneWindow.on("maximize", () => {
    });
    this.standaloneWindow.on("unmaximize", () => {
    });
    this.standaloneWindow.on("minimize", () => {
    });
    this.standaloneWindow.on("restore", () => {
    });
    this.standaloneWindow.webContents.on("did-finish-load", () => {
    });
    this.standaloneWindow.webContents.on("did-fail-load", (event, errorCode, errorDescription) => {
      console.error("StandaloneManager: Failed to load content:", errorCode, errorDescription);
    });
  }
  async updateWindowConfiguration(pageConfig) {
    if (!this.standaloneWindow || this.standaloneWindow.isDestroyed()) return;
    try {
      const bounds = this.standaloneWindow.getBounds();
      if (pageConfig.frame === false) {
        this.standaloneWindow.setMenuBarVisibility(false);
      }
      if (bounds.width !== Math.round(pageConfig.width) || bounds.height !== Math.round(pageConfig.height)) {
        this.standaloneWindow.setMinimumSize(pageConfig.minWidth || 100, pageConfig.minHeight || 100);
        if (pageConfig.maxWidth || pageConfig.maxHeight) {
          this.standaloneWindow.setMaximumSize(
            pageConfig.maxWidth || 1e5,
            pageConfig.maxHeight || 1e5
          );
        }
        this.standaloneWindow.setResizable(Boolean(pageConfig.resizable));
        this.standaloneWindow.setBounds({
          x: bounds.x,
          y: bounds.y,
          width: Math.round(pageConfig.width),
          height: Math.round(pageConfig.height)
        }, false);
      }
    } catch (error) {
      console.warn("StandaloneManager: Failed to update window configuration:", error);
    }
  }
}
class WindowManager {
  constructor(positionManager, persistenceManager, _trayManager) {
    this.positionManager = positionManager;
    this.persistenceManager = persistenceManager;
    this.visibilityManager = new VisibilityManager();
    this.bubbleManager = new BubbleManager(
      this.positionManager,
      this.persistenceManager,
      this.visibilityManager
    );
    this.popupManager = new PopupManager(
      this.positionManager,
      this.visibilityManager
    );
    this.standaloneManager = new StandaloneManager();
    this.setupAppEventHandlers();
    this.setupVisibilityCallbacks();
    this.setupBubbleCallbacks();
  }
  async createBubble() {
    return this.bubbleManager.createBubble();
  }
  showBubble() {
    this.bubbleManager.showBubble();
  }
  hideBubble() {
    this.bubbleManager.hideBubble();
  }
  isBubbleVisible() {
    return this.bubbleManager.isBubbleVisible();
  }
  getBubbleWindow() {
    return this.bubbleManager.getBubbleWindow();
  }
  getCurrentBubblePosition() {
    return this.bubbleManager.getCurrentBubblePosition();
  }
  onBubblePositionChange(callback) {
    this.bubbleManager.onPositionChange(callback);
  }
  onDragStateChange(callback) {
    this.bubbleManager.onDragStateChange(callback);
  }
  async createPopup() {
    const bubblePosition = this.bubbleManager.getCurrentBubblePosition();
    if (!bubblePosition) {
      throw new Error("Cannot create popup: bubble position not available");
    }
    return this.popupManager.createPopup({ x: bubblePosition.x, y: bubblePosition.y });
  }
  showPopup() {
    this.popupManager.showPopup();
  }
  hidePopup() {
    this.popupManager.hidePopup();
  }
  isPopupVisible() {
    return this.popupManager.isPopupVisible();
  }
  async togglePopup() {
    if (this.popupManager.isPopupVisible()) {
      this.popupManager.hidePopup();
    } else {
      if (!this.bubbleManager.isBubbleVisible()) {
        await this.bubbleManager.createBubble();
      }
      let bubblePosition = this.bubbleManager.getCurrentBubblePosition();
      if (!bubblePosition) {
        const bubbleWindow = this.bubbleManager.getBubbleWindow();
        if (bubbleWindow && !bubbleWindow.isDestroyed()) {
          const [x, y] = bubbleWindow.getPosition();
          bubblePosition = { x, y };
        }
      }
      if (!bubblePosition) {
        throw new Error("Cannot create popup: bubble position not available");
      }
      await this.popupManager.createPopup({ x: bubblePosition.x, y: bubblePosition.y });
    }
  }
  setPopupSize(width, height) {
    const bubblePosition = this.bubbleManager.getCurrentBubblePosition();
    this.popupManager.setSize(width, height, bubblePosition);
  }
  getPopupWindowSize() {
    return this.popupManager.getWindowSize();
  }
  async openStandalone(route) {
    return this.standaloneManager.openStandalone(route);
  }
  minimizeStandalone() {
    this.standaloneManager.minimizeStandalone();
  }
  toggleMaximizeStandalone() {
    this.standaloneManager.toggleMaximizeStandalone();
  }
  closeStandalone() {
    this.standaloneManager.closeStandalone();
  }
  isStandaloneVisible() {
    return this.standaloneManager.isStandaloneVisible();
  }
  startDrag(startPosition) {
    this.bubbleManager.startDrag(startPosition);
  }
  handleDragMove(currentPosition) {
    this.bubbleManager.handleDragMove(currentPosition);
    if (this.popupManager.isPopupVisible()) {
      const bubblePos = this.bubbleManager.getCurrentBubblePosition();
      if (bubblePos) {
        this.popupManager.movePopupWithBubble({ x: bubblePos.x, y: bubblePos.y });
      }
    }
  }
  dragMove(currentPosition) {
    this.handleDragMove(currentPosition);
  }
  endDrag() {
    this.bubbleManager.endDrag();
  }
  async placeBubbleByBoundingBox(box, click) {
    const newPosition = await this.positionManager.placeBubbleByBoundingBox(box, click);
    this.bubbleManager.setPosition(newPosition);
  }
  getPopupWindow() {
    return this.popupManager.getPopupWindow();
  }
  getStandaloneWindow() {
    return this.standaloneManager.getStandaloneWindow();
  }
  getIconPath() {
    return this.bubbleManager.getIconPath();
  }
  printVisibilityStatus() {
  }
  destroy() {
    this.visibilityManager.destroy();
    this.bubbleManager.destroy();
    this.popupManager.destroy();
    this.standaloneManager.destroy();
  }
  setupAppEventHandlers() {
    app$1.on("before-quit", () => {
      this.destroy();
    });
    app$1.on("window-all-closed", () => {
    });
  }
  setupVisibilityCallbacks() {
    this.visibilityManager.onHide("popup", () => {
    });
    this.visibilityManager.onShow("popup", () => {
    });
    this.visibilityManager.onHide("bubble", () => {
      this.popupManager.hidePopup();
    });
    this.visibilityManager.onShow("bubble", () => {
    });
  }
  setupBubbleCallbacks() {
    this.bubbleManager.onPositionChange((position) => {
      if (this.popupManager.isPopupVisible()) {
        this.popupManager.movePopupWithBubble(position);
      }
    });
  }
}
class IPCManager {
  constructor(windowManager, positionManager, pythonProcessManager) {
    this.windowManager = windowManager;
    this.positionManager = positionManager;
    this.pythonProcessManager = pythonProcessManager;
    this.setupIPCHandlers();
  }
  setupIPCHandlers() {
    ipcMain.handle("window:open-main", this.handleOpenMain.bind(this));
    ipcMain.handle("window:open-standalone", this.handleOpenStandalone.bind(this));
    ipcMain.handle("window:spawn-popup", this.handleSpawnPopup.bind(this));
    ipcMain.handle("window:set-size", this.handleSetSize.bind(this));
    ipcMain.handle("window:get-popup-size", this.handleGetPopupSize.bind(this));
    ipcMain.handle("window:standalone:minimize", this.handleStandaloneMinimize.bind(this));
    ipcMain.handle("window:standalone:maximize-toggle", this.handleStandaloneMaximizeToggle.bind(this));
    ipcMain.handle("window:standalone:close", this.handleStandaloneClose.bind(this));
    ipcMain.handle("window:close", this.handleCloseWindow.bind(this));
    ipcMain.handle("window:get-popup-position", this.handleGetPopupPosition.bind(this));
    ipcMain.on("log", this.handleLog.bind(this));
    ipcMain.handle("drag:start", this.handleDragStart.bind(this));
    ipcMain.handle("drag:move", this.handleDragMove.bind(this));
    ipcMain.handle("drag:end", this.handleDragEnd.bind(this));
    ipcMain.handle("app:get-config", this.handleGetConfig.bind(this));
    ipcMain.handle("app:quit", this.handleQuit.bind(this));
    ipcMain.handle("system:get-displays", this.handleGetDisplays.bind(this));
    ipcMain.handle("system:get-platform", this.handleGetPlatform.bind(this));
    ipcMain.handle("system:get-bubble-position", this.handleGetBubblePosition.bind(this));
    ipcMain.handle("system:get-display-info", this.handleGetDisplayInfo.bind(this));
    ipcMain.handle("python:get-status", this.handleGetPythonStatus.bind(this));
    ipcMain.handle("python:get-state", this.handleGetPythonState.bind(this));
    ipcMain.handle("python:restart", this.handleRestartPython.bind(this));
    ipcMain.on("debug:positions", this.handleDebugPositions.bind(this));
    if (process.env.NODE_ENV === "development") {
      ipcMain.handle("dev:reload-bubble", this.handleReloadBubble.bind(this));
      ipcMain.handle("dev:toggle-devtools", this.handleToggleDevTools.bind(this));
    }
    ipcMain.on("debug:log", this.handleDebugLog.bind(this));
    ipcMain.handle("debug:send-log", this.handleSendDebugLog.bind(this));
    ipcMain.handle("debug:print", this.handlePrint.bind(this));
    ipcMain.handle("is-popup-visible", async () => {
      return this.windowManager?.isPopupVisible() ?? false;
    });
    ipcMain.handle("end-drag", this.handleDragEnd.bind(this));
    ipcMain.handle("get-initial-popup-state", async () => {
      return this.windowManager?.getInitialPopupState() ?? {};
    });
    ipcMain.handle("window:is-standalone", (event) => {
      const webContents = event.sender;
      const standalone = this.windowManager.getStandaloneWindow();
      if (standalone && !standalone.isDestroyed()) {
        return webContents === standalone.webContents;
      }
      return false;
    });
  }
  setupAppHandlers() {
    ipcMain.handle("app:get-config", this.handleGetConfig.bind(this));
    ipcMain.handle("app:quit", this.handleQuit.bind(this));
  }
  setupSystemHandlers() {
    ipcMain.handle("system:get-displays", this.handleGetDisplays.bind(this));
    ipcMain.handle("system:get-platform", this.handleGetPlatform.bind(this));
  }
  setupDebugHandlers() {
    ipcMain.on("debug:positions", this.handleDebugPositions.bind(this));
    ipcMain.on("debug:log", this.handleDebugLog.bind(this));
    ipcMain.handle("debug:send-log", this.handleSendDebugLog.bind(this));
  }
  async handleSpawnPopup(_event, options) {
    try {
      if (!this.isValidNumber(options?.x) || !this.isValidNumber(options?.y) || !this.isValidNumber(options?.width) || !this.isValidNumber(options?.height)) {
        throw new Error("Invalid spawn options", "INVALID_ARGUMENTS");
      }
      await this.windowManager.spawnPopupAt(options);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to spawn popup:", error);
      return { success: false, error: message };
    }
  }
  async handleSetSize(_event, width, height) {
    try {
      if (!this.isValidNumber(width) || !this.isValidNumber(height)) {
        throw new Error("Invalid size arguments", "INVALID_ARGUMENTS");
      }
      this.windowManager.setPopupSize(width, height);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to set popup size:", error);
      return { success: false, error: message };
    }
  }
  async handleGetPopupSize(_event) {
    try {
      console.log("[IPCManager] Handling getPopupSize...");
      const size = this.windowManager.getPopupWindowSize();
      if (!size) {
        console.error("[IPCManager] getPopupWindowSize returned null.");
        throw new Error("Popup window not available", "WINDOW_NOT_AVAILABLE");
      }
      return { success: true, size };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to get popup size:", error);
      return { success: false, error: message };
    }
  }
  placeBubbleFromBoundingBox(box, click) {
    try {
      this.windowManager.placeBubbleByBoundingBox(box, click);
    } catch (e) {
    }
  }
  async handleOpenMain(_event) {
    try {
      await this.windowManager.togglePopup();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to open main window:", error);
      return { success: false, error: message };
    }
  }
  async handleOpenStandalone(_event, route) {
    try {
      await this.windowManager.openStandalone(route);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to open standalone window:", error);
      return { success: false, error: message };
    }
  }
  async handleStandaloneMinimize() {
    try {
      const win = this.windowManager.getStandaloneWindow();
      if (!win) throw new Error("Standalone window not available", "WINDOW_NOT_AVAILABLE");
      win.minimize();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return { success: false, error: message };
    }
  }
  async handleStandaloneMaximizeToggle() {
    try {
      const win = this.windowManager.getStandaloneWindow();
      if (!win) throw new Error("Standalone window not available", "WINDOW_NOT_AVAILABLE");
      if (win.isMaximized()) {
        win.unmaximize();
        return { success: true, maximized: false };
      } else {
        win.maximize();
        return { success: true, maximized: true };
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return { success: false, error: message };
    }
  }
  async handleStandaloneClose() {
    try {
      const win = this.windowManager.getStandaloneWindow();
      if (!win) throw new Error("Standalone window not available", "WINDOW_NOT_AVAILABLE");
      win.close();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return { success: false, error: message };
    }
  }
  async handleCloseWindow(_event) {
    try {
      this.windowManager.hidePopup();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to close window:", error);
      return { success: false, error: message };
    }
  }
  async handleDragStart(_event, screenX, screenY) {
    try {
      if (!this.isValidNumber(screenX) || !this.isValidNumber(screenY)) {
        throw new Error("Invalid drag coordinates", "INVALID_COORDINATES");
      }
      this.windowManager.startDrag({ x: screenX, y: screenY });
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to start drag:", error);
      return { success: false, error: message };
    }
  }
  async handleDragMove(_event, screenX, screenY) {
    try {
      if (!this.isValidNumber(screenX) || !this.isValidNumber(screenY)) {
        throw new Error("Invalid drag coordinates", "INVALID_COORDINATES");
      }
      this.windowManager.handleDragMove({ x: screenX, y: screenY });
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to handle drag move:", error);
      return { success: false, error: message };
    }
  }
  handleDragEnd() {
    try {
      this.windowManager.endDrag();
    } catch (error) {
      console.error("Failed to handle drag end:", error);
    }
  }
  async handleGetConfig(_event) {
    try {
      const configWithIcon = {
        ...this.config,
        bubble: {
          ...this.config.bubble,
          iconPath: this.windowManager.getIconPath()
        }
      };
      return { success: true, config: configWithIcon };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to get config:", error);
      return { success: false, error: message };
    }
  }
  async handleQuit(_event) {
    try {
      const { app: app2 } = await import("electron");
      app2.quit();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to quit app:", error);
      return { success: false, error: message };
    }
  }
  async handleGetDisplays(_event) {
    try {
      const displays = this.positionManager.getAllDisplays();
      return { success: true, displays };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to get displays:", error);
      return { success: false, error: message };
    }
  }
  async handleGetPlatform(_event) {
    try {
      return { success: true, platform: process.platform };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to get platform:", error);
      return { success: false, error: message };
    }
  }
  async handleGetBubblePosition(_event) {
    try {
      const bubbleWindow = this.windowManager.getBubbleWindow();
      if (!bubbleWindow || bubbleWindow.isDestroyed()) {
        throw new Error("Bubble window not available", "WINDOW_NOT_AVAILABLE");
      }
      const position = bubbleWindow.getPosition();
      return { success: true, position: { x: position[0], y: position[1] } };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to get bubble position:", error);
      return { success: false, error: message };
    }
  }
  async handleReloadBubble(_event) {
    try {
      const bubble = this.windowManager.getBubbleWindow();
      if (bubble && !bubble.isDestroyed()) {
        bubble.reload();
        return { success: true };
      } else {
        throw new Error("Bubble window not available", "WINDOW_NOT_AVAILABLE");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to reload bubble:", error);
      return { success: false, error: message };
    }
  }
  async handleToggleDevTools(_event, windowType = "popup") {
    try {
      const window = windowType === "bubble" ? this.windowManager.getBubbleWindow() : this.windowManager.getPopupWindow();
      if (window && !window.isDestroyed()) {
        window.webContents.toggleDevTools();
        return { success: true };
      } else {
        throw new Error(`${windowType} window not available`, "WINDOW_NOT_AVAILABLE");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to toggle dev tools:", error);
      return { success: false, error: message };
    }
  }
  handleDebugLog(_event, message, data) {
  }
  async handleSendDebugLog(_event, data) {
    try {
      return { success: true };
    } catch (error) {
      console.error("Failed to send debug log:", error);
      return { success: false, error: error instanceof Error ? error.message : "Unknown error" };
    }
  }
  async handleGetPythonStatus(_event) {
    try {
      if (!this.pythonProcessManager) {
        throw new Error("Python process manager not available", "MANAGER_NOT_AVAILABLE");
      }
      const status = this.pythonProcessManager.getStatus();
      return { success: true, status };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to get Python process status:", error);
      return { success: false, error: message };
    }
  }
  async handleGetPythonState(_event) {
    try {
      if (!this.pythonProcessManager) {
        throw new Error("Python process manager not available", "MANAGER_NOT_AVAILABLE");
      }
      const state = this.pythonProcessManager.getState();
      return { success: true, state };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to get Python process state:", error);
      return { success: false, error: message };
    }
  }
  async handleRestartPython(_event) {
    try {
      if (!this.pythonProcessManager) {
        throw new Error("Python process manager not available", "MANAGER_NOT_AVAILABLE");
      }
      await this.pythonProcessManager.restart();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to restart Python process:", error);
      return { success: false, error: message };
    }
  }
  isValidNumber(value) {
    return typeof value === "number" && isFinite(value);
  }
  destroy() {
    const handlers = [
      "window:open-main",
      "window:close",
      "drag:start",
      "drag:move",
      "drag:end",
      "app:get-config",
      "app:quit",
      "system:get-displays",
      "system:get-platform",
      "system:get-bubble-position",
      "python:get-status",
      "python:get-state",
      "python:restart"
    ];
    if (process.env.NODE_ENV === "development") {
      handlers.push("dev:reload-bubble", "dev:toggle-devtools");
    }
    handlers.forEach((handler) => {
      ipcMain.removeHandler(handler);
    });
    ipcMain.removeAllListeners("debug:positions");
    ipcMain.removeAllListeners("debug:send-log");
  }
  handleDebugPositions(_event, data) {
    this.windowManager.getCurrentBubblePosition();
  }
  async handlePrint(_event, data) {
    try {
      console.info(data);
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      console.error("Failed to print to terminal:", error);
      return { success: false, error: message };
    }
  }
  handleLog(_event, ...args) {
    console.log("[Renderer]", ...args);
  }
  async handleGetPopupPosition(_event) {
    try {
      const popup = this.windowManager.getPopupWindow();
      if (!popup || popup.isDestroyed()) {
        throw new Error("Popup window not available");
      }
      const [x, y] = popup.getPosition();
      return { success: true, position: { x, y } };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return { success: false, error: message };
    }
  }
  async handleGetDisplayInfo(_event, position) {
    try {
      const display = this.positionManager.getDisplayAtPosition(position);
      return { success: true, display };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      return { success: false, error: message };
    }
  }
}
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
class TrayManager {
  constructor() {
    this.windowManager = null;
    this.tray = null;
    this.trayEnabled = true;
  }
  setWindowManager(windowManager) {
    this.windowManager = windowManager;
  }
  createTray() {
    if (this.tray || !this.trayEnabled) {
      return;
    }
    try {
      const iconPath = this.getIconPath();
      let trayIcon;
      if (iconPath) {
        trayIcon = nativeImage.createFromPath(iconPath);
        if (!trayIcon.isEmpty()) {
          const scaleFactor = process.platform === "win32" ? screen.getPrimaryDisplay().scaleFactor || 1 : 1;
          const targetSize = process.platform === "win32" ? scaleFactor >= 2 ? 32 : scaleFactor >= 1.5 ? 24 : scaleFactor >= 1.25 ? 20 : 16 : 16;
          trayIcon = trayIcon.resize({ width: targetSize, height: targetSize, quality: "best" });
        } else {
          trayIcon = nativeImage.createFromDataURL(this.createFallbackIcon());
        }
      } else {
        trayIcon = nativeImage.createFromDataURL(this.createFallbackIcon());
      }
      this.tray = new Tray(trayIcon);
      this.setupTrayMenu();
      this.setupTrayEvents();
      this.tray.setToolTip("Doffa");
    } catch (error) {
      console.error("TrayManager: Failed to create system tray:", error);
      console.error("TrayManager: Error details:", error);
      throw new Error("Failed to create system tray", { cause: error });
    }
  }
  setupTrayMenu() {
    if (!this.tray) return;
    const openIcon = (() => {
      try {
        const svg = `<svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><path fill="#FFFFFF" d="M2 3.5A1.5 1.5 0 0 1 3.5 2H9v2H3.5a.5.5 0 0 0-.5.5V12h9V8h2v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 13V3.5Z"/><path fill="#FFFFFF" d="M10 2h4v4h-2V4.414L7.707 8.707l-1.414-1.414L10.586 3H10V2Z"/></svg>`;
        return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
      } catch {
        return void 0;
      }
    })();
    const quitIcon = (() => {
      try {
        const svg = `<svg width="16" height="16" viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><path fill="#FF4D4F" d="M4.222 4.222a1 1 0 0 1 1.414 0L8 6.586l2.364-2.364a1 1 0 0 1 1.414 1.414L9.414 8l2.364 2.364a1 1 0 1 1-1.414 1.414L8 9.414l-2.364 2.364a1 1 0 1 1-1.414-1.414L6.586 8 4.222 5.636a1 1 0 0 1 0-1.414Z"/></svg>`;
        return nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
      } catch {
        return void 0;
      }
    })();
    const contextMenu = Menu.buildFromTemplate([
      {
        label: "Open",
        type: "normal",
        icon: openIcon,
        click: () => this.togglePopup()
      },
      {
        label: "Toggle Bubble",
        type: "normal",
        click: () => {
          const isVisible = this.windowManager?.getBubbleWindow()?.isVisible();
          if (isVisible) {
            this.hideBubble();
          } else {
            this.showBubble();
          }
        }
      },
      { type: "separator" },
      {
        label: "Open Main App",
        click: () => {
          this.windowManager?.openStandalone();
        }
      },
      {
        label: "Quit Doffa",
        type: "normal",
        icon: quitIcon,
        click: () => this.quitApp()
      }
    ]);
    this.tray.setContextMenu(contextMenu);
  }
  setupTrayEvents() {
    if (!this.tray) return;
    this.tray.on("click", () => {
      this.windowManager?.openStandalone();
    });
    this.tray.on("double-click", () => {
      const bubble = this.windowManager?.getBubbleWindow();
      if (bubble && bubble.isVisible()) {
        this.hideBubble();
      } else {
        this.showBubble();
      }
    });
  }
  getIconPath() {
    try {
      if (app$1.isPackaged) {
        const resourcesPath = process.resourcesPath || path.dirname(process.execPath);
        const iconPath = path.join(resourcesPath, "icon.png");
        if (fs.existsSync(iconPath)) {
          return iconPath;
        }
        const execIconPath = path.join(path.dirname(process.execPath), "icon.png");
        if (fs.existsSync(execIconPath)) {
          return execIconPath;
        }
        return "";
      } else {
        const iconPath = path.join(__dirname, "../../icon.png");
        return fs.existsSync(iconPath) ? iconPath : "";
      }
    } catch (error) {
      return "";
    }
  }
  createFallbackIcon() {
    const canvas = `
      <svg width="16" height="16" xmlns="http://www.w3.org/2000/svg">
        <circle cx="8" cy="8" r="6" fill="#4F46E5" stroke="#FFFFFF" stroke-width="2"/>
        <circle cx="8" cy="8" r="3" fill="#FFFFFF"/>
      </svg>
    `;
    const dataUrl = `data:image/svg+xml;base64,${Buffer.from(canvas).toString("base64")}`;
    return dataUrl;
  }
  async showBubble() {
    try {
      const bubble = this.windowManager?.getBubbleWindow();
      if (!bubble) {
        await this.windowManager?.createBubble();
      } else {
        this.windowManager?.showBubble?.();
      }
    } catch (error) {
      console.error("Failed to show bubble from tray:", error);
    }
  }
  hideBubble() {
    try {
      this.windowManager?.hideBubble();
    } catch (error) {
      console.error("Failed to hide bubble from tray:", error);
    }
  }
  async togglePopup() {
    try {
      await this.windowManager?.togglePopup();
    } catch (error) {
      console.error("Failed to toggle popup from tray:", error);
    }
  }
  quitApp() {
    try {
      app$1.quit();
      setTimeout(() => {
        try {
          app$1.exit(0);
        } catch {
        }
      }, 3e3);
    } catch (error) {
      try {
        app$1.exit(0);
      } catch {
      }
    }
  }
  setEnabled(enabled) {
    this.trayEnabled = enabled;
    if (!enabled && this.tray) {
      this.destroy();
    } else if (enabled && !this.tray) {
      this.createTray();
    }
  }
  isTrayEnabled() {
    return this.trayEnabled && !!this.tray;
  }
  updateMenu() {
    if (this.tray) {
      this.setupTrayMenu();
    }
  }
  destroy() {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}
class PythonProcessManager {
  constructor(config) {
    this.process = null;
    this.isStarting = false;
    this.state = {
      isRunning: false,
      restartAttempts: 0
    };
    this.status = "stopped";
    this.healthCheckTimer = null;
    this.isShuttingDown = false;
    this.ipcClient = null;
    this.isIPCConnected = false;
    this.ipcHost = "127.0.0.1";
    this.ipcBuffer = "";
    this.config = this.buildConfig(config);
    const envPort = Number(process.env.PY_IPC_PORT);
    this.ipcPort = Number.isFinite(envPort) && envPort > 0 ? envPort : 65432;
    const envHost = (process.env.PY_IPC_HOST || "").trim();
    this.ipcHost = envHost || "127.0.0.1";
  }
  setMessageHandler(handler) {
    this.onMessage = handler;
  }
  send(message) {
    if (this.isHealthy() && this.ipcClient) {
      try {
        const payload = JSON.stringify(message);
        this.ipcClient.write(payload + "\\n");
      } catch (error) {
        console.error("PythonProcessManager: Failed to send message:", error);
      }
    } else {
      console.warn("PythonProcessManager: Cannot send message, IPC not connected or process not healthy.");
    }
  }
  buildConfig(userConfig) {
    const isProd = app$1.isPackaged;
    const appPath = app$1.getAppPath();
    const frontendRoot = isProd ? process.resourcesPath : appPath;
    let defaultScriptPath;
    let defaultPythonExecutable = "python";
    const workspaceRoot = path.join(frontendRoot, "..");
    const venvPath = path.join(workspaceRoot, "venv");
    if (isProd) {
      defaultScriptPath = path.join(frontendRoot, "dist-python");
      const commonPythonPaths = [
        "python",
        "python3",
        "C:\\Python311\\python.exe",
        "C:\\Program Files\\Python311\\python.exe",
        "C:\\Program Files (x86)\\Python311\\python.exe",
        "C:\\Users\\" + process.env.USERNAME + "\\AppData\\Local\\Programs\\Python\\Python311\\python.exe",
        "C:\\Users\\" + process.env.USERNAME + "\\AppData\\Local\\Programs\\Python\\Python311-32\\python.exe"
      ];
      defaultPythonExecutable = "python";
      for (const pythonPath of commonPythonPaths) {
        try {
          if (pythonPath === "python" || pythonPath === "python3") {
            defaultPythonExecutable = pythonPath;
            break;
          } else if (fs.existsSync(pythonPath)) {
            defaultPythonExecutable = pythonPath;
            console.log("PythonProcessManager: Found Python at:", pythonPath);
            break;
          }
        } catch (error) {
        }
      }
    } else {
      const devSourcePath = path.join(frontendRoot, "ui-element-extractor", "main.py");
      const devCompiledDir = path.join(frontendRoot, "dist-python");
      if (fs.existsSync(devSourcePath)) {
        defaultScriptPath = devSourcePath;
      } else if (fs.existsSync(devCompiledDir)) {
        defaultScriptPath = devCompiledDir;
      } else {
        defaultScriptPath = devSourcePath;
        console.warn("PythonProcessManager: Neither source nor compiled files found");
      }
      if (fs.existsSync(venvPath)) {
        if (process.platform === "win32") {
          defaultPythonExecutable = path.join(venvPath, "Scripts", "python.exe");
        } else {
          defaultPythonExecutable = path.join(venvPath, "bin", "python3");
        }
      } else {
        console.warn("PythonProcessManager: venv not found, falling back to system Python");
      }
    }
    return {
      scriptPath: defaultScriptPath,
      pythonExecutable: defaultPythonExecutable,
      maxRestartAttempts: 3,
      restartDelay: 2e3,
      healthCheckInterval: 3e4,
      ...userConfig
    };
  }
  async start() {
    if (this.isShuttingDown) {
      throw new Error("Cannot start: manager is shutting down");
    }
    if (this.isStarting || this.state.isRunning) {
      console.warn("PythonProcessManager: Process already running");
      return;
    }
    this.setStatus("starting");
    this.isStarting = true;
    try {
      this.validateEnvironment();
      const isDir = fs.existsSync(this.config.scriptPath) && fs.lstatSync(this.config.scriptPath).isDirectory();
      if (isDir) {
        const pyCommand = "import sys,runpy; sys.path.insert(0, '.'); runpy.run_module('main', run_name='__main__')";
        this.process = spawn(this.config.pythonExecutable, ["-u", "-c", pyCommand], {
          cwd: this.config.scriptPath,
          env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" },
          stdio: ["ignore", "pipe", "pipe"]
        });
      } else {
        this.process = spawn(this.config.pythonExecutable, ["-u", this.config.scriptPath], {
          cwd: path.dirname(this.config.scriptPath),
          env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" },
          stdio: ["ignore", "pipe", "pipe"]
        });
      }
      this.state.pid = this.process.pid;
      this.setupProcessHandlers();
      await this.connectIPC();
      this.state.isRunning = true;
      this.state.restartAttempts = 0;
      this.setStatus("running");
      this.startHealthCheck();
    } catch (error) {
      this.setStatus("error");
      this.state.lastError = error instanceof Error ? error.message : String(error);
      console.error("PythonProcessManager: Failed to start process:", error);
      if (this.process) {
        this.process.kill();
        this.process = null;
      }
      throw new Error("Failed to start Python process", { originalError: error });
    } finally {
      this.isStarting = false;
    }
  }
  async stop() {
    if (!this.state.isRunning || !this.process) {
      console.log("PythonProcessManager: Process already stopped");
      return;
    }
    this.setStatus("stopping");
    this.isShuttingDown = true;
    this.stopHealthCheck();
    this.disconnectIPC();
    try {
      this.process.kill("SIGTERM");
      await this.waitForExit(5e3);
      console.log("PythonProcessManager: Process stopped successfully");
    } catch (error) {
      console.warn("PythonProcessManager: Graceful shutdown failed, forcing kill:", error);
      if (this.process && !this.process.killed) {
        try {
          if (process.platform === "win32" && this.process.pid) {
            spawnSync("taskkill", ["/PID", String(this.process.pid), "/T", "/F"]);
          } else {
            this.process.kill("SIGKILL");
          }
        } catch {
          try {
            this.process.kill("SIGKILL");
          } catch {
          }
        }
      }
    } finally {
      this.cleanup();
      this.setStatus("stopped");
      this.isShuttingDown = false;
    }
  }
  async restart() {
    this.setStatus("restarting");
    try {
      await this.stop();
      const delay = this.calculateRestartDelay();
      if (delay > 0) {
        await this.sleep(delay);
      }
      await this.start();
    } catch (error) {
      console.error("PythonProcessManager: Restart failed:", error);
      throw error;
    }
  }
  getStatus() {
    return this.status;
  }
  getState() {
    return { ...this.state };
  }
  isHealthy() {
    return this.state.isRunning && this.status === "running" && this.process !== null && !this.process.killed;
  }
  async connectIPC() {
    const maxRetries = 15;
    const retryDelay = 500;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        if (this.ipcClient && !this.isIPCConnected) {
          this.ipcClient.removeAllListeners();
          this.ipcClient.destroy();
          this.ipcClient = null;
        }
        await this.attemptIPCConnection(attempt);
        return;
      } catch (error) {
        if (attempt < maxRetries) {
          await this.sleep(retryDelay);
        } else {
          console.warn("PythonProcessManager: IPC connection failed after all retries, continuing without it");
        }
      }
    }
  }
  attemptIPCConnection(attempt) {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      let readyReceived = false;
      let timeoutHandle = null;
      this.ipcBuffer = "";
      socket.on("connect", () => {
        socket.setKeepAlive(true, 1e3);
        socket.setNoDelay(true);
        socket.setEncoding("utf8");
      });
      socket.on("data", (data) => {
        this.ipcBuffer += data.toString("utf-8");
        let idx = this.ipcBuffer.indexOf("\n");
        while (idx !== -1) {
          const line = this.ipcBuffer.slice(0, idx).trim();
          this.ipcBuffer = this.ipcBuffer.slice(idx + 1);
          if (line.length) {
            const hasStatus = line.includes('"status"') || line.includes("'status'");
            if (!readyReceived && hasStatus && line.toLowerCase().includes("ready")) {
              readyReceived = true;
              this.isIPCConnected = true;
              this.ipcClient = socket;
              if (timeoutHandle) {
                clearTimeout(timeoutHandle);
                timeoutHandle = null;
              }
              resolve();
              socket.removeAllListeners("data");
              socket.on("data", (chunk) => {
                this.ipcBuffer += String(chunk);
                let nl = this.ipcBuffer.indexOf("\n");
                while (nl !== -1) {
                  const line2 = this.ipcBuffer.slice(0, nl).trim();
                  this.ipcBuffer = this.ipcBuffer.slice(nl + 1);
                  if (line2.length && line2.charCodeAt(0) === 123) {
                    try {
                      const msg = JSON.parse(line2);
                      if (this.onMessage) this.onMessage(msg);
                    } catch {
                    }
                  }
                  nl = this.ipcBuffer.indexOf("\n");
                }
              });
            }
          }
          idx = this.ipcBuffer.indexOf("\n");
        }
      });
      socket.on("error", (error) => {
        if (!this.isIPCConnected) {
          reject(error);
        } else {
          console.warn("PythonProcessManager: IPC error after connection:", error.message);
        }
      });
      socket.on("close", () => {
        if (readyReceived && this.isIPCConnected) ;
        if (this.ipcClient === socket) {
          this.isIPCConnected = false;
          this.ipcClient = null;
        }
      });
      socket.connect(this.ipcPort, this.ipcHost);
      timeoutHandle = setTimeout(() => {
        if (!readyReceived) {
          socket.destroy();
          reject(new Error("No ready status received"));
        }
      }, 2e3);
    });
  }
  disconnectIPC() {
    if (this.ipcClient) {
      this.ipcClient.destroy();
      this.ipcClient = null;
    }
    this.isIPCConnected = false;
  }
  destroy() {
    this.isShuttingDown = true;
    this.stopHealthCheck();
    this.disconnectIPC();
    if (this.process && !this.process.killed) {
      this.process.kill("SIGKILL");
    }
    this.cleanup();
  }
  validateEnvironment() {
    if (!fs.existsSync(this.config.scriptPath)) {
      throw new Error(
        `Python entry not found: ${this.config.scriptPath}`
      );
    }
    const isProd = app$1.isPackaged;
    if (isProd && (this.config.pythonExecutable === "python" || this.config.pythonExecutable === "python3")) {
      const alternativePaths = [
        "C:\\Python311\\python.exe",
        "C:\\Program Files\\Python311\\python.exe",
        "C:\\Program Files (x86)\\Python311\\python.exe",
        "C:\\Users\\" + process.env.USERNAME + "\\AppData\\Local\\Programs\\Python\\Python311\\python.exe",
        "C:\\Users\\" + process.env.USERNAME + "\\AppData\\Local\\Programs\\Python\\Python311-32\\python.exe"
      ];
      let foundPython = false;
      for (const pythonPath of alternativePaths) {
        if (fs.existsSync(pythonPath)) {
          console.log(`PythonProcessManager: Switching to found Python: ${pythonPath}`);
          this.config.pythonExecutable = pythonPath;
          foundPython = true;
          break;
        }
      }
      if (!foundPython) {
        console.error("PythonProcessManager: Python not found in common locations:");
        alternativePaths.forEach((path2) => {
          console.error(`  - ${path2}: ${fs.existsSync(path2) ? "EXISTS" : "NOT FOUND"}`);
        });
        throw new Error(
          `Python executable not found. Tried: ${this.config.pythonExecutable} and common installation paths. Please ensure Python 3.11+ is installed and added to PATH.`
        );
      }
    } else {
      if (!(this.config.pythonExecutable === "python" || this.config.pythonExecutable === "python3") && !fs.existsSync(this.config.pythonExecutable)) {
        throw new Error(
          `Python executable not found: ${this.config.pythonExecutable}`
        );
      }
    }
    try {
      const exe = this.config.pythonExecutable;
      const res = spawnSync(exe, ["-c", 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")'], { encoding: "utf-8" });
      const out = (res.stdout || "").toString().trim();
      const [majStr, minStr] = out.split(".");
      const maj = Number(majStr), min = Number(minStr);
      if (!(Number.isFinite(maj) && Number.isFinite(min) && (maj > 3 || maj === 3 && min >= 11))) {
        throw new Error(`Python 3.11+ required. Detected: ${out || "unknown"}`);
      }
    } catch (e) {
      throw new Error(typeof e === "string" ? e : e?.message || "Failed to validate Python version");
    }
  }
  setupProcessHandlers() {
    if (!this.process) return;
    this.process.stdout?.on("data", (data) => {
      const output = data.toString().trim();
      if (!output) return;
      const looksJson = output.startsWith("{") || output.startsWith("[") || output.includes('"event"');
      if (looksJson) return;
      if (output.length <= 200) console.log(`[Python] ${output}`);
    });
    this.process.stderr?.on("data", (data) => {
      const output = data.toString().trim();
      if (output) {
        console.error(`[Python Error] ${output}`);
      }
    });
    this.process.on("exit", (code, signal) => {
      console.log(`PythonProcessManager: Process exited (code: ${code}, signal: ${signal})`);
      const wasRunning = this.state.isRunning;
      this.cleanup();
      if (!this.isShuttingDown && wasRunning) {
        this.handleUnexpectedExit(code, signal);
      }
    });
    this.process.on("error", (error) => {
      console.error("PythonProcessManager: Process error:", error);
      this.state.lastError = error.message;
      this.setStatus("error");
    });
  }
  async handleUnexpectedExit(code, signal) {
    this.setStatus("error");
    this.state.lastError = `Process exited unexpectedly (code: ${code}, signal: ${signal})`;
    if (this.state.restartAttempts < this.config.maxRestartAttempts) {
      this.state.restartAttempts++;
      console.log(
        `PythonProcessManager: Attempting restart ${this.state.restartAttempts}/${this.config.maxRestartAttempts}...`
      );
      try {
        await this.restart();
      } catch (error) {
        console.error("PythonProcessManager: Auto-restart failed:", error);
        if (this.state.restartAttempts >= this.config.maxRestartAttempts) {
          console.error("PythonProcessManager: Maximum restart attempts reached, giving up");
          this.setStatus("error");
        }
      }
    } else {
      console.error("PythonProcessManager: Maximum restart attempts reached");
      this.setStatus("error");
    }
  }
  calculateRestartDelay() {
    const baseDelay = this.config.restartDelay;
    const attempt = this.state.restartAttempts;
    return baseDelay * Math.pow(2, attempt - 1);
  }
  async waitForExit(timeout) {
    return new Promise((resolve, reject) => {
      if (!this.process) {
        resolve();
        return;
      }
      const timer = setTimeout(() => {
        reject(new Error("Process exit timeout"));
      }, timeout);
      this.process.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
  startHealthCheck() {
    this.stopHealthCheck();
    this.healthCheckTimer = setInterval(() => {
      if (!this.isHealthy()) {
        console.warn("PythonProcessManager: Health check failed");
        this.handleUnexpectedExit(null, "health-check-failed");
      } else {
        this.state.lastHealthCheck = Date.now();
      }
    }, this.config.healthCheckInterval);
  }
  stopHealthCheck() {
    if (this.healthCheckTimer) {
      clearInterval(this.healthCheckTimer);
      this.healthCheckTimer = null;
    }
  }
  cleanup() {
    this.state.isRunning = false;
    this.state.pid = void 0;
    this.process = null;
  }
  setStatus(status) {
    this.status = status;
  }
  sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
class MainApp {
  static BUBBLE_AUTOHIDE_DELAY_MS = 300;
  constructor() {
    this.positionManager = new PositionManager();
    this.persistenceManager = new PersistenceManager();
    this.visibilityManager = new VisibilityManager();
    this.popupManager = new PopupManager(
      this.positionManager,
      this.visibilityManager
    );
    this.standaloneManager = new StandaloneManager();
    this.windowManager = new WindowManager(
      this.positionManager,
      this.persistenceManager
    );
    this.trayManager = new TrayManager();
    this.pythonProcessManager = new PythonProcessManager();
    this.ipcManager = new IPCManager(
      this.windowManager,
      this.positionManager,
      this.pythonProcessManager
    );
    this.isInitialized = false;
    this.isDestroyed = false;
    this.trayManager.setWindowManager(this.windowManager);
    this.setupBubbleCallbacks();
    this.setupPythonMessageHandler();
    app$1.on("before-quit", () => {
      this.shutdown().catch(() => {
      });
    });
  }
  async initialize() {
    if (this.isInitialized) return;
    if (!app$1.isReady()) {
      await app$1.whenReady();
    }
    await this.windowManager.createBubble();
    this.trayManager.createTray();
    try {
      await this.pythonProcessManager.start();
    } catch (e) {
      console.warn("Failed to start Python process, continuing without it");
    }
    this.isInitialized = true;
  }
  async shutdown() {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    console.log("MainApp: Shutting down...");
    try {
      if (this.pythonProcessManager) {
        await this.pythonProcessManager.stop();
      }
    } catch (e) {
    }
    try {
      this.trayManager.destroy();
    } catch {
    }
    try {
      this.ipcManager.destroy();
    } catch {
    }
    try {
      this.windowManager.destroy();
    } catch {
    }
    app$1.quit();
  }
  setupBubbleCallbacks() {
    this.windowManager.onBubblePositionChange((position) => {
      if (this.pythonProcessManager?.isHealthy()) {
        this.pythonProcessManager.send({
          type: "bubble_position_changed",
          payload: {
            x: position.x,
            y: position.y,
            width: 48,
            // Bubble size is fixed for now
            height: 48
          }
        });
      }
    });
    this.windowManager.onDragStateChange((dragState) => {
      if (dragState.isActive) {
        if (this.popupManager.isPopupVisible()) {
          this.popupManager.hidePopup();
        }
      }
    });
  }
  setupPythonMessageHandler() {
    this.pythonProcessManager.setMessageHandler((message) => {
      this.handlePythonMessage(message);
    });
  }
  handlePythonMessage(message) {
    if (!message || !message.type) return;
    switch (message.type) {
      case "show_bubble":
        this.handleShowBubble(message.payload);
        break;
      case "hide_bubble":
        this.windowManager.hideBubble();
        break;
      case "activate_and_position_bubble":
        this.handleActivateAndPosition(message.payload);
        break;
    }
  }
  handleShowBubble(payload) {
    payload?.is_editable ?? false;
    {
      if (!this.windowManager.isBubbleVisible()) {
        this.windowManager.showBubble();
      }
    }
  }
  async handleActivateAndPosition(payload) {
    try {
      const bb = payload.bounding_box;
      const click = payload.click_coordinates;
      const bubbleWindow = this.windowManager.getBubbleWindow();
      const isClickOnBubble = bubbleWindow && !bubbleWindow.isDestroyed() && click.x >= bubbleWindow.getBounds().x && click.x <= bubbleWindow.getBounds().x + bubbleWindow.getBounds().width && click.y >= bubbleWindow.getBounds().y && click.y <= bubbleWindow.getBounds().y + bubbleWindow.getBounds().height;
      if (isClickOnBubble) {
        console.log("[MainApp] Click on bubble detected, ignoring activation.");
        return;
      }
      if (this.popupManager.isPopupVisible()) {
        console.log("[MainApp] Click on Electron window (bubble/popup) -> ignoring");
        return;
      }
      await this.windowManager.placeBubbleByBoundingBox(bb, click);
    } catch (error) {
      console.error("Failed to activate and position bubble:", error);
    }
  }
  scheduleBubbleHide(delayMs) {
    setTimeout(() => {
      this.windowManager.hideBubble();
    }, delayMs);
  }
  cancelScheduledBubbleHide() {
    if (!this.windowManager.isBubbleVisible()) {
      this.windowManager.showBubble();
    }
  }
  printVisibilityStatus() {
    console.log("[MainApp] Visibility Status:", {
      bubbleVisible: this.windowManager.isBubbleVisible(),
      popupVisible: this.popupManager.isPopupVisible()
      // standaloneVisible: this.standaloneManager.isStandaloneVisible(),
    });
  }
}
let app = null;
function setupDPIAwareness() {
  try {
    if (process.platform === "win32") {
      app$1.commandLine.appendSwitch("high-dpi-support", "true");
      app$1.commandLine.appendSwitch("force-device-scale-factor", "1");
      app$1.commandLine.appendSwitch("disable-features", "VizDisplayCompositor");
    }
  } catch (error) {
    console.error("Failed to set DPI awareness:", error);
  }
}
function setupWindowsIdentity() {
  try {
    if (process.platform === "win32") {
      const aumid = "com.doffa.app";
      app$1.setAppUserModelId(aumid);
      app$1.setName("Doffa");
    }
  } catch (error) {
    console.error("Failed to set Windows identity:", error);
  }
}
async function main() {
  try {
    setupDPIAwareness();
    setupWindowsIdentity();
    app = new MainApp();
    await app.initialize();
    if (process.env.NODE_ENV === "development") {
    }
  } catch (error) {
    console.error("Failed to start application:", error);
    if (app) {
      try {
        await app.shutdown();
      } catch (shutdownError) {
        console.error("Error during cleanup:", shutdownError);
      }
    }
    process.exit(1);
  }
}
async function shutdown() {
  if (app) {
    try {
      await app.shutdown();
      app = null;
    } catch (error) {
      console.error("Error during shutdown:", error);
    }
  }
}
function setupProcessHandlers() {
  process.on("SIGTERM", async () => {
    await shutdown();
    process.exit(0);
  });
  process.on("SIGINT", async () => {
    await shutdown();
    process.exit(0);
  });
  process.on("SIGHUP", async () => {
    await shutdown();
    process.exit(0);
  });
  if (process.platform === "win32") {
    process.on("message", async (message) => {
      if (message === "shutdown") {
        await shutdown();
        process.exit(0);
      }
    });
  }
}
setupProcessHandlers();
main().catch((error) => {
  console.error("Unhandled error in main:", error);
  process.exit(1);
});
