/**
 * Main process entry point for the Floating Bubble Application
 *
 * This file has been refactored to use a clean, modular architecture with:
 * - Separation of concerns through dedicated managers
 * - Comprehensive error handling and recovery
 * - System-wide overlay optimizations
 * - Cross-platform compatibility
 * - Memory leak prevention
 */

import { app as electronApp } from 'electron';
import { MainApp } from './MainApp.js';

/**
 * Main application instance
 */
let app = null;

/**
 * Set DPI awareness before app initialization
 */
function setupDPIAwareness() {
  try {
    if (process.platform === 'win32') {
      // Make the app DPI-aware to prevent Windows from applying automatic scaling
      electronApp.commandLine.appendSwitch('high-dpi-support', 'true');
      electronApp.commandLine.appendSwitch('force-device-scale-factor', '1');
      electronApp.commandLine.appendSwitch('disable-features', 'VizDisplayCompositor');
    }
  } catch (error) {
    console.error('Failed to set DPI awareness:', error);
  }
}

/**
 * Establish Windows App Identity early
 */
function setupWindowsIdentity() {
  try {
    if (process.platform === 'win32') {
      // Must be set before any windows are created for notifications/taskbar grouping
      const aumid = 'com.doffa.app';
      electronApp.setAppUserModelId(aumid);
      electronApp.setName('Doffa');
    }
  } catch (error) {
    console.error('Failed to set Windows identity:', error);
  }
}

/**
 * Initialize and start the application
 */
async function main() {
  try {
    // Set DPI awareness before anything else
    setupDPIAwareness();
    // Set Windows AppUserModelID and app name
    setupWindowsIdentity();
    
    // Create and initialize the application
    app = new MainApp();
    await app.initialize();
    
    
    // Development mode enhancements
    if (process.env.NODE_ENV === 'development') {
    }
    
  } catch (error) {
    console.error('Failed to start application:', error);
    
    // Try to clean up if initialization failed
    if (app) {
      try {
        await app.shutdown();
      } catch (shutdownError) {
        console.error('Error during cleanup:', shutdownError);
      }
    }
    
    // Exit with error code
    process.exit(1);
  }
}

/**
 * Handle graceful shutdown
 */
async function shutdown() {
  
  if (app) {
    try {
      await app.shutdown();
      app = null;
    } catch (error) {
      console.error('Error during shutdown:', error);
    }
  }
}

/**
 * Setup process event handlers
 */
function setupProcessHandlers() {
  // Handle SIGTERM (e.g., from process manager)
  process.on('SIGTERM', async () => {
    await shutdown();
    process.exit(0);
  });

  // Handle SIGINT (Ctrl+C)
  process.on('SIGINT', async () => {
    await shutdown();
    process.exit(0);
  });

  // Handle SIGHUP (terminal closed)
  process.on('SIGHUP', async () => {
    await shutdown();
    process.exit(0);
  });

  // Windows-specific shutdown handler
  if (process.platform === 'win32') {
    // Handle Windows console events
    process.on('message', async (message) => {
      if (message === 'shutdown') {
        await shutdown();
        process.exit(0);
      }
    });
  }
}

/**
 * Entry point
 */
// Always run the main function in development/production
// The import.meta.url check doesn't work reliably with vite-plugin-electron

// Setup process handlers before starting
setupProcessHandlers();

// Start the application
main().catch((error) => {
  console.error('Unhandled error in main:', error);
  process.exit(1);
});
