import { spawn, spawnSync } from 'node:child_process';
import { app } from 'electron';
import net from 'node:net';
import path from 'node:path';
import fs from 'node:fs';

export class PythonProcessManager {
  constructor(config) {
    this.process = null;
    this.isStarting = false;
    this.state = {
      isRunning: false,
      restartAttempts: 0,
    };
    this.status = 'stopped';
    this.healthCheckTimer = null;
    this.isShuttingDown = false;
    
    this.ipcClient = null;
    this.isIPCConnected = false;
    this.ipcHost = '127.0.0.1';
    this.ipcBuffer = '';
    
    this.config = this.buildConfig(config);
    const envPort = Number(process.env.PY_IPC_PORT);
    this.ipcPort = Number.isFinite(envPort) && envPort > 0 ? envPort : 65432;
    const envHost = (process.env.PY_IPC_HOST || '').trim();
    this.ipcHost = envHost || '127.0.0.1';
  }

  setMessageHandler(handler) {
    this.onMessage = handler;
  }

  send(message) {
    if (this.isHealthy() && this.ipcClient) {
      try {
        const payload = JSON.stringify(message);
        this.ipcClient.write(payload + '\\n');
      } catch (error) {
        console.error('PythonProcessManager: Failed to send message:', error);
      }
    } else {
      console.warn('PythonProcessManager: Cannot send message, IPC not connected or process not healthy.');
    }
  }

  buildConfig(userConfig) {
    const isProd = app.isPackaged;
    
    const appPath = app.getAppPath();
    const frontendRoot = isProd ? process.resourcesPath : appPath;
    
    let defaultScriptPath;
    let defaultPythonExecutable = 'python';
    
    const workspaceRoot = path.join(frontendRoot, '..');
    const venvPath = path.join(workspaceRoot, 'venv');
    
    if (isProd) {
      defaultScriptPath = path.join(frontendRoot, 'dist-python');
      
      const commonPythonPaths = [
        'python',
        'python3',
        'C:\\Python311\\python.exe',
        'C:\\Program Files\\Python311\\python.exe',
        'C:\\Program Files (x86)\\Python311\\python.exe',
        'C:\\Users\\' + process.env.USERNAME + '\\AppData\\Local\\Programs\\Python\\Python311\\python.exe',
        'C:\\Users\\' + process.env.USERNAME + '\\AppData\\Local\\Programs\\Python\\Python311-32\\python.exe'
      ];
      
      defaultPythonExecutable = 'python';
      
      for (const pythonPath of commonPythonPaths) {
        try {
          if (pythonPath === 'python' || pythonPath === 'python3') {
            defaultPythonExecutable = pythonPath;
            break;
          } else if (fs.existsSync(pythonPath)) {
            defaultPythonExecutable = pythonPath;
            console.log('PythonProcessManager: Found Python at:', pythonPath);
            break;
          }
        } catch (error) {
        }
      }
      
    } else {
      const devSourcePath = path.join(frontendRoot, 'ui-element-extractor', 'main.py');
      const devCompiledDir = path.join(frontendRoot, 'dist-python');
      
      if (fs.existsSync(devSourcePath)) {
        defaultScriptPath = devSourcePath;
      } else if (fs.existsSync(devCompiledDir)) {
        defaultScriptPath = devCompiledDir;
      } else {
        defaultScriptPath = devSourcePath;
        console.warn('PythonProcessManager: Neither source nor compiled files found');
      }
      
      if (fs.existsSync(venvPath)) {
        if (process.platform === 'win32') {
          defaultPythonExecutable = path.join(venvPath, 'Scripts', 'python.exe');
        } else {
          defaultPythonExecutable = path.join(venvPath, 'bin', 'python3');
        }
      } else {
        console.warn('PythonProcessManager: venv not found, falling back to system Python');
      }
    }

    return {
      scriptPath: defaultScriptPath,
      pythonExecutable: defaultPythonExecutable,
      maxRestartAttempts: 3,
      restartDelay: 2000,
      healthCheckInterval: 30000,
      ...userConfig,
    };
  }

  async start() {
    if (this.isShuttingDown) {
      throw new Error('Cannot start: manager is shutting down');
    }

    if (this.isStarting || this.state.isRunning) {
      console.warn('PythonProcessManager: Process already running');
      return;
    }

    this.setStatus('starting');
    this.isStarting = true;

    try {
      this.validateEnvironment();

      const isDir = fs.existsSync(this.config.scriptPath) && fs.lstatSync(this.config.scriptPath).isDirectory();
      if (isDir) {
        const pyCommand = "import sys,runpy; sys.path.insert(0, '.'); runpy.run_module('main', run_name='__main__')";
        this.process = spawn(this.config.pythonExecutable, ['-u', '-c', pyCommand], {
          cwd: this.config.scriptPath,
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } else {
        this.process = spawn(this.config.pythonExecutable, ['-u', this.config.scriptPath], {
          cwd: path.dirname(this.config.scriptPath),
          env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      }

      this.state.pid = this.process.pid;
      this.setupProcessHandlers();
      
      await this.connectIPC();

      this.state.isRunning = true;
      this.state.restartAttempts = 0;
      this.setStatus('running');
      
      this.startHealthCheck();

    } catch (error) {
      this.setStatus('error');
      this.state.lastError = error instanceof Error ? error.message : String(error);
      console.error('PythonProcessManager: Failed to start process:', error);
      
      if (this.process) {
        this.process.kill();
        this.process = null;
      }
      
      throw new Error('Failed to start Python process', { originalError: error });
    } finally {
      this.isStarting = false;
    }
  }

  async stop() {
    if (!this.state.isRunning || !this.process) {
      console.log('PythonProcessManager: Process already stopped');
      return;
    }

    this.setStatus('stopping');
    this.isShuttingDown = true;
    this.stopHealthCheck();
    this.disconnectIPC();

    try {
      this.process.kill('SIGTERM');
      
      await this.waitForExit(5000);
      
      console.log('PythonProcessManager: Process stopped successfully');
    } catch (error) {
      console.warn('PythonProcessManager: Graceful shutdown failed, forcing kill:', error);
      
      if (this.process && !this.process.killed) {
        try {
          if (process.platform === 'win32' && this.process.pid) {
            spawnSync('taskkill', ['/PID', String(this.process.pid), '/T', '/F']);
          } else {
            this.process.kill('SIGKILL');
          }
        } catch {
          try { this.process.kill('SIGKILL'); } catch {}
        }
      }
    } finally {
      this.cleanup();
      this.setStatus('stopped');
      this.isShuttingDown = false;
    }
  }

  async restart() {
    this.setStatus('restarting');
    
    try {
      await this.stop();
      
      const delay = this.calculateRestartDelay();
      if (delay > 0) {
        await this.sleep(delay);
      }
      
      await this.start();
    } catch (error) {
      console.error('PythonProcessManager: Restart failed:', error);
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
    return this.state.isRunning && this.status === 'running' && this.process !== null && !this.process.killed;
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
          console.warn('PythonProcessManager: IPC connection failed after all retries, continuing without it');
        }
      }
    }
  }

  attemptIPCConnection(attempt) {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      let readyReceived = false;
      let timeoutHandle = null;
      this.ipcBuffer = '';

      socket.on('connect', () => {
        socket.setKeepAlive(true, 1000);
        socket.setNoDelay(true);
        socket.setEncoding('utf8');
      });

      socket.on('data', (data) => {
        this.ipcBuffer += data.toString('utf-8');
        let idx = this.ipcBuffer.indexOf('\n');
        while (idx !== -1) {
          const line = this.ipcBuffer.slice(0, idx).trim();
          this.ipcBuffer = this.ipcBuffer.slice(idx + 1);
          if (line.length) {
            const hasStatus = line.includes('"status"') || line.includes("'status'");
            if (!readyReceived && hasStatus && line.toLowerCase().includes('ready')) {
              readyReceived = true;
              this.isIPCConnected = true;
              this.ipcClient = socket;
              if (timeoutHandle) {
                clearTimeout(timeoutHandle);
                timeoutHandle = null;
              }
              resolve();
              socket.removeAllListeners('data');
              socket.on('data', (chunk) => {
                this.ipcBuffer += String(chunk);
                let nl = this.ipcBuffer.indexOf('\n');
                while (nl !== -1) {
                  const line = this.ipcBuffer.slice(0, nl).trim();
                  this.ipcBuffer = this.ipcBuffer.slice(nl + 1);
                  if (line.length && line.charCodeAt(0) === 123) {
                    try {
                      const msg = JSON.parse(line);
                      if (this.onMessage) this.onMessage(msg);
                    } catch {
                    }
                  }
                  nl = this.ipcBuffer.indexOf('\n');
                }
              });
            }
          }
          idx = this.ipcBuffer.indexOf('\n');
        }
      });

      socket.on('error', (error) => {
        if (!this.isIPCConnected) {
          reject(error);
        } else {
          console.warn('PythonProcessManager: IPC error after connection:', error.message);
        }
      });

      socket.on('close', () => {
        if (readyReceived && this.isIPCConnected) {
        }
        if (this.ipcClient === socket) {
          this.isIPCConnected = false;
          this.ipcClient = null;
        }
      });

      socket.connect(this.ipcPort, this.ipcHost);

      timeoutHandle = setTimeout(() => {
        if (!readyReceived) {
          socket.destroy();
          reject(new Error('No ready status received'));
        }
      }, 2000);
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
      this.process.kill('SIGKILL');
    }

    this.cleanup();
  }

  validateEnvironment() {
    if (!fs.existsSync(this.config.scriptPath)) {
      throw new Error(
        `Python entry not found: ${this.config.scriptPath}`
      );
    }

    const isProd = app.isPackaged;
    if (isProd && (this.config.pythonExecutable === 'python' || this.config.pythonExecutable === 'python3')) {
      const alternativePaths = [
        'C:\\Python311\\python.exe',
        'C:\\Program Files\\Python311\\python.exe',
        'C:\\Program Files (x86)\\Python311\\python.exe',
        'C:\\Users\\' + process.env.USERNAME + '\\AppData\\Local\\Programs\\Python\\Python311\\python.exe',
        'C:\\Users\\' + process.env.USERNAME + '\\AppData\\Local\\Programs\\Python\\Python311-32\\python.exe'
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
        console.error('PythonProcessManager: Python not found in common locations:');
        alternativePaths.forEach(path => {
          console.error(`  - ${path}: ${fs.existsSync(path) ? 'EXISTS' : 'NOT FOUND'}`);
        });
        throw new Error(
          `Python executable not found. Tried: ${this.config.pythonExecutable} and common installation paths. Please ensure Python 3.11+ is installed and added to PATH.`
        );
      }
    } else {
      if (!(this.config.pythonExecutable === 'python' || this.config.pythonExecutable === 'python3') && !fs.existsSync(this.config.pythonExecutable)) {
        throw new Error(
          `Python executable not found: ${this.config.pythonExecutable}`
        );
      }
    }

    try {
      const exe = this.config.pythonExecutable;
      const res = spawnSync(exe, ['-c', 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")'], { encoding: 'utf-8' });
      const out = (res.stdout || '').toString().trim();
      const [majStr, minStr] = out.split('.');
      const maj = Number(majStr), min = Number(minStr);
      if (!(Number.isFinite(maj) && Number.isFinite(min) && (maj > 3 || (maj === 3 && min >= 11)))) {
        throw new Error(`Python 3.11+ required. Detected: ${out || 'unknown'}`);
      }
    } catch (e) {
      throw new Error(typeof e === 'string' ? e : (e)?.message || 'Failed to validate Python version');
    }
  }

  setupProcessHandlers() {
    if (!this.process) return;

    this.process.stdout?.on('data', (data) => {
      const output = data.toString().trim();
      if (!output) return;
      const looksJson = output.startsWith('{') || output.startsWith('[') || output.includes('"event"');
      if (looksJson) return;
      if (output.length <= 200) console.log(`[Python] ${output}`);
    });

    this.process.stderr?.on('data', (data) => {
      const output = data.toString().trim();
      if (output) {
        console.error(`[Python Error] ${output}`);
      }
    });

    this.process.on('exit', (code, signal) => {
      console.log(`PythonProcessManager: Process exited (code: ${code}, signal: ${signal})`);
      
      const wasRunning = this.state.isRunning;
      this.cleanup();

      if (!this.isShuttingDown && wasRunning) {
        this.handleUnexpectedExit(code, signal);
      }
    });

    this.process.on('error', (error) => {
      console.error('PythonProcessManager: Process error:', error);
      this.state.lastError = error.message;
      this.setStatus('error');
    });
  }

  async handleUnexpectedExit(code, signal) {
    this.setStatus('error');
    this.state.lastError = `Process exited unexpectedly (code: ${code}, signal: ${signal})`;

    if (this.state.restartAttempts < this.config.maxRestartAttempts) {
      this.state.restartAttempts++;
      console.log(
        `PythonProcessManager: Attempting restart ${this.state.restartAttempts}/${this.config.maxRestartAttempts}...`
      );

      try {
        await this.restart();
      } catch (error) {
        console.error('PythonProcessManager: Auto-restart failed:', error);
        
        if (this.state.restartAttempts >= this.config.maxRestartAttempts) {
          console.error('PythonProcessManager: Maximum restart attempts reached, giving up');
          this.setStatus('error');
        }
      }
    } else {
      console.error('PythonProcessManager: Maximum restart attempts reached');
      this.setStatus('error');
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
        reject(new Error('Process exit timeout'));
      }, timeout);

      this.process.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  startHealthCheck() {
    this.stopHealthCheck();

    this.healthCheckTimer = setInterval(() => {
      if (!this.isHealthy()) {
        console.warn('PythonProcessManager: Health check failed');
        this.handleUnexpectedExit(null, 'health-check-failed');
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
    this.state.pid = undefined;
    this.process = null;
  }

  setStatus(status) {
    this.status = status;
  }

  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}
