
export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface LogEntry {
  id: string;
  timestamp: string;
  level: LogLevel;
  message: string;
  details?: any;
}

class Logger {
  private static instance: Logger;
  private logs: LogEntry[] = [];
  private listeners: ((logs: LogEntry[]) => void)[] = [];
  private maxLogs = 500;

  private constructor() {
    // Load existing logs from localStorage if needed (optional)
    try {
      const saved = localStorage.getItem('app_logs');
      if (saved) {
        this.logs = JSON.parse(saved);
      }
    } catch (e) {
      console.warn('Failed to load logs from localStorage', e);
    }
  }

  public static getInstance(): Logger {
    if (!Logger.instance) {
      Logger.instance = new Logger();
    }
    return Logger.instance;
  }

  private addLog(level: LogLevel, message: string, details?: any) {
    const entry: LogEntry = {
      id: Math.random().toString(36).substring(7),
      timestamp: new Date().toISOString(),
      level,
      message,
      details
    };

    this.logs = [entry, ...this.logs].slice(0, this.maxLogs);
    
    // Save to localStorage
    try {
      localStorage.setItem('app_logs', JSON.stringify(this.logs));
    } catch (e) {
      // If quota exceeded, clear some logs
      if (this.logs.length > 100) {
        this.logs = this.logs.slice(0, 100);
      }
    }

    this.notify();
    
    // Also log to console for standard debugging
    const consoleMethod = level === 'debug' ? 'debug' : level;
    if (details) {
      console[consoleMethod](`[${level.toUpperCase()}] ${message}`, details);
    } else {
      console[consoleMethod](`[${level.toUpperCase()}] ${message}`);
    }
  }

  public info(message: string, details?: any) {
    this.addLog('info', message, details);
  }

  public warn(message: string, details?: any) {
    this.addLog('warn', message, details);
  }

  public error(message: string, details?: any) {
    this.addLog('error', message, details);
  }

  public debug(message: string, details?: any) {
    this.addLog('debug', message, details);
  }

  public getLogs(): LogEntry[] {
    return this.logs;
  }

  public clear() {
    this.logs = [];
    localStorage.removeItem('app_logs');
    this.notify();
  }

  public subscribe(listener: (logs: LogEntry[]) => void) {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter(l => l !== listener);
    };
  }

  private notify() {
    this.listeners.forEach(l => l([...this.logs]));
  }
}

export const logger = Logger.getInstance();
