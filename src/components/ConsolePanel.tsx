import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { logger } from '../core/logger';
import { download } from '../core/download';
import { formatTime, truncate } from '../core/util';
import type { LogEntry, LogLevel } from '../types';
import type { ToastKind } from '../hooks/useToasts';

interface Props {
  notify: (msg: string, kind?: ToastKind) => void;
}

const LEVELS: { value: 'all' | LogLevel; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'info', label: 'Info' },
  { value: 'success', label: 'Success' },
  { value: 'warn', label: 'Warn' },
  { value: 'error', label: 'Error' },
  { value: 'packet', label: 'Packet' },
];

function dataText(data: unknown): string {
  if (data === undefined) return '';
  try {
    return truncate(JSON.stringify(data), 600);
  } catch {
    return String(data);
  }
}

function LogRow({ entry }: { entry: LogEntry }) {
  return (
    <div className={`log-row log-${entry.level}`}>
      <span className="log-time mono">{formatTime(entry.ts)}</span>
      <span className={`log-level level-${entry.level}`}>{entry.level}</span>
      <span className="log-scope mono">{entry.scope}</span>
      <span className="log-msg">
        {entry.msg}
        {entry.data !== undefined && <span className="log-data mono"> {dataText(entry.data)}</span>}
      </span>
    </div>
  );
}

export function ConsolePanel({ notify }: Props) {
  const logs = useSyncExternalStore(logger.subscribe, logger.getSnapshot);
  const [level, setLevel] = useState<'all' | LogLevel>('all');
  const [scope, setScope] = useState('all');
  const [search, setSearch] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const bodyRef = useRef<HTMLDivElement | null>(null);

  const scopes = useMemo(() => {
    const set = new Set<string>();
    for (const l of logs) set.add(l.scope);
    return [...set].sort();
  }, [logs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = logs.filter((l) => {
      if (level !== 'all' && l.level !== level) return false;
      if (scope !== 'all' && l.scope !== scope) return false;
      if (!q) return true;
      return (
        l.msg.toLowerCase().includes(q) ||
        l.scope.toLowerCase().includes(q) ||
        (l.data !== undefined && dataText(l.data).toLowerCase().includes(q))
      );
    });
    return list.slice(-700);
  }, [logs, level, scope, search]);

  useEffect(() => {
    if (!autoScroll) return;
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [filtered.length, autoScroll]);

  const clear = () => {
    logger.clear();
    notify('Session log cleared.', 'info');
  };

  const exportLog = () => {
    download(`quizforge-log-${Date.now()}.log`, logger.exportText());
    notify('Session log exported.', 'success');
  };

  return (
    <section className="panel console-panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Session log</h2>
          <p className="panel-sub">
            {logs.length} entries · {filtered.length} shown · packet rows include raw frames
          </p>
        </div>
        <div className="console-actions">
          <label className="check-inline">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
            />
            auto-scroll
          </label>
          <button type="button" className="btn ghost small" onClick={exportLog}>
            Export
          </button>
          <button type="button" className="btn ghost small" onClick={clear}>
            Clear
          </button>
        </div>
      </div>

      <div className="console-toolbar">
        <div className="level-tabs">
          {LEVELS.map((l) => (
            <button
              key={l.value}
              type="button"
              className={`level-tab ${level === l.value ? 'active' : ''}`}
              onClick={() => setLevel(l.value)}
            >
              {l.label}
            </button>
          ))}
        </div>
        <select value={scope} onChange={(e) => setScope(e.target.value)}>
          <option value="all">All scopes</option>
          {scopes.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <input
          className="table-search"
          placeholder="search log"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="log-body" ref={bodyRef}>
        {filtered.length === 0 ? (
          <div className="empty">
            No log entries match. Start a session or resolve a PIN to populate the console.
          </div>
        ) : (
          filtered.map((entry) => <LogRow key={entry.id} entry={entry} />)
        )}
      </div>
    </section>
  );
}
