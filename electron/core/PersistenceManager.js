import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

export class PersistenceManager {

  constructor() {
    this.configFileName = 'bubble-settings.json';
    this.savePositionDelay = 500;
    this.savePositionTimer = null;
    this.settingsFilePath = path.join(app.getPath('userData'), this.configFileName);
    
    // Ensure user data directory exists
    this.ensureDirectoryExists(app.getPath('userData'));
  }

  async loadSettings() {
    try {
      if (!fs.existsSync(this.settingsFilePath)) {
        return null;
      }

      const data = await fs.promises.readFile(this.settingsFilePath, 'utf8');
      const settings = JSON.parse(data);

      if (!this.isValidSettings(settings)) {
        console.warn('Invalid settings file, ignoring saved data');
        return null;
      }

      const thirtyDaysAgo = Date.now() - (30 * 24 * 60 * 60 * 1000);
      if (settings.lastUsed < thirtyDaysAgo) {
        return null;
      }

      return settings;
    } catch (error) {
      console.error('Failed to load settings:', error);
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
        version: app.getVersion(),
      };

      const tempPath = `${this.settingsFilePath}.tmp`;
      const data = JSON.stringify(updatedSettings, null, 2);
      
      await fs.promises.writeFile(tempPath, data, 'utf8');
      await fs.promises.rename(tempPath, this.settingsFilePath);
      
    } catch (error) {
      throw new Error('Failed to save settings', { cause: error });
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
        console.error('Failed to save bubble position:', error);
      }
      this.savePositionTimer = null;
    }, this.savePositionDelay);
  }

  async loadBubblePosition() {
    try {
      const settings = await this.loadSettings();
      return settings?.bubblePosition || null;
    } catch (error) {
      console.error('Failed to load bubble position:', error);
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
        console.error('Failed to flush pending saves:', error);
      }
    }
  }

  async clearSettings() {
    try {
      if (fs.existsSync(this.settingsFilePath)) {
        await fs.promises.unlink(this.settingsFilePath);
      }
    } catch (error) {
      throw new Error('Failed to clear settings', { cause: error });
    }
  }

  getSettingsPath() {
    return this.settingsFilePath;
  }

  isValidSettings(settings) {
    return (
      typeof settings === 'object' &&
      settings !== null &&
      (settings.bubblePosition === undefined || this.isValidPosition(settings.bubblePosition)) &&
      (settings.lastUsed === undefined || typeof settings.lastUsed === 'number') &&
      (settings.version === undefined || typeof settings.version === 'string')
    );
  }

  isValidPosition(position) {
    return (
      typeof position === 'object' &&
      position !== null &&
      typeof position.x === 'number' &&
      typeof position.y === 'number' &&
      isFinite(position.x) &&
      isFinite(position.y)
    );
  }

  ensureDirectoryExists(dirPath) {
    try {
      if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
      }
    } catch (error) {
      console.error('Failed to create directory:', dirPath, error);
    }
  }

  async backupCorruptedFile() {
    try {
      if (fs.existsSync(this.settingsFilePath)) {
        const backupPath = `${this.settingsFilePath}.corrupted.${Date.now()}`;
        await fs.promises.copyFile(this.settingsFilePath, backupPath);
      }
    } catch (error) {
      console.error('Failed to backup corrupted file:', error);
    }
  }

  destroy() {
    if (this.savePositionTimer) {
      clearTimeout(this.savePositionTimer);
      this.savePositionTimer = null;
    }
  }
}
