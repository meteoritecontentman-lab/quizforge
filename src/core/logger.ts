// Central log store. Panels subscribe; the console renders; export dumps text.

import type { LogEntry, LogLevel } from '../types';

type Listener = () => void;

class Logger {
  private entries: LogEntry[] = [];
  private listeners = new Set<Listener>();
  private seq = 0;
  private limit = 4000;

  log(level: LogLevel, scope: string, msg: string, data?: unknown): void {
    this.seq += 1;
    const entry: LogEntry = { id: this.seq, ts: Date.now(), level, scope, msg, data };
    this.entries = [...this.entries.slice(-(this.limit - 1)), entry];
    this.listeners.forEach((l) => l());
  }

  info = (scope: string, msg: string, data?: unknown) => this.log('info', scope, msg, data);
  warn = (scope: string, msg: string, data?: unknown) => this.log('warn', scope, msg, data);
  error = (scope: string, msg: string, data?: unknown) => this.log('error', scope, msg, data);
  success = (scope: string, msg: string, data?: unknown) => this.log('success', scope, msg, data);
  packet = (scope: string, msg: string, data?: unknown) => this.log('packet', scope, msg, data);

  subscribe = (l: Listener): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  getSnapshot = (): LogEntry[] => this.entries;

  clear(): void {
    this.entries = [];
    this.listeners.forEach((l) => l());
  }

  exportText(): string {
    return this.entries
      .map((e) => {
        const t = new Date(e.ts).toISOString();
        const d = e.data === undefined ? '' : ` ${JSON.stringify(e.data)}`;
        return `[${t}] ${e.level.toUpperCase().padEnd(7)} ${e.scope}: ${e.msg}${d}`;
      })
      .join('\n');
  }
}

export const logger = new Logger();
