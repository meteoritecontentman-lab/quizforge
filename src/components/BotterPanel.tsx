import { useEffect, useMemo, useState } from 'react';
import type { BotEngine, EngineSnapshot } from '../core/botEngine';
import type { PlatformAdapter } from '../platforms/base';
import type { AnswerMode, AppSettings, BotConfig, NameMode } from '../types';
import { HARD_BOT_LIMIT } from '../types';
import { clamp } from '../core/util';
import { parseNameList } from '../core/nameGen';
import { download } from '../core/download';
import { logger } from '../core/logger';
import { saveNames } from '../core/storage';
import type { ToastKind } from '../hooks/useToasts';

interface Props {
  engine: BotEngine;
  snap: EngineSnapshot;
  adapter: PlatformAdapter;
  settings: AppSettings;
  cfg: BotConfig;
  setCfg: (updater: (c: BotConfig) => BotConfig) => void;
  pin: string;
  notify: (msg: string, kind?: ToastKind) => void;
}

const NAME_MODES: { value: NameMode; label: string }[] = [
  { value: 'random', label: 'Realistic random' },
  { value: 'prefix', label: 'Prefix + random suffix' },
  { value: 'numbered', label: 'Prefix + number' },
  { value: 'paste', label: 'Bulk paste list' },
];

const ANSWER_MODES: { value: AnswerMode; label: string }[] = [
  { value: 'silent', label: 'Silent · no answers' },
  { value: 'random', label: 'Random choice' },
  { value: 'correct', label: 'Correct when known' },
  { value: 'wrong', label: 'Wrong answer spam' },
  { value: 'custom', label: 'Custom distribution' },
];

const STATUS_ORDER = ['joined', 'joining', 'answering', 'kicked', 'error', 'leaving', 'idle'] as const;

function parseDistribution(text: string): { value: string; weight: number }[] {
  return text
    .split(/[\n,]+/)
    .map((row) => row.trim())
    .filter(Boolean)
    .map((row) => {
      const [value, weight] = row.split(/[:=]/);
      return { value: (value ?? '').trim(), weight: Math.max(0, Number(weight ?? 1) || 0) };
    })
    .filter((d) => d.value.length > 0 && d.weight > 0)
    .slice(0, 64);
}

function distributionText(cfg: BotConfig): string {
  return cfg.customDistribution.map((d) => `${d.value}:${d.weight}`).join(', ');
}

export function BotterPanel({
  engine,
  snap,
  adapter,
  settings,
  cfg,
  setCfg,
  pin,
  notify,
}: Props) {
  const ceiling = Math.min(HARD_BOT_LIMIT, Math.max(1, settings.maxBots));
  const [query, setQuery] = useState('');
  const [distText, setDistText] = useState(() => distributionText(cfg));
  const [nameText, setNameText] = useState(() => cfg.customNames.join('\n'));

  useEffect(() => {
    if (cfg.nameMode === 'paste') setNameText(cfg.customNames.join('\n'));
  }, [cfg.nameMode, cfg.customNames]);

  const counts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const b of snap.bots) map[b.status] = (map[b.status] ?? 0) + 1;
    return map;
  }, [snap.bots]);

  const joined = (counts.joined ?? 0) + (counts.answering ?? 0);
  const totalAnswers = snap.bots.reduce((sum, b) => sum + b.answers, 0);
  const totalScore = snap.bots.reduce((sum, b) => sum + b.score, 0);

  const visibleBots = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? snap.bots.filter(
          (b) =>
            b.name.toLowerCase().includes(q) ||
            b.status.toLowerCase().includes(q) ||
            (b.error ?? '').toLowerCase().includes(q),
        )
      : snap.bots;
    return list.slice(0, 250);
  }, [snap.bots, query]);

  const setCount = (n: number) => {
    setCfg((c) => ({ ...c, count: clamp(Math.floor(Number.isFinite(n) ? n : 1), 1, ceiling) }));
  };

  const start = async () => {
    const cleanPin = pin.trim();
    if (!cleanPin) {
      notify('Enter a game PIN in the session bar first.', 'warn');
      return;
    }
    const joinMin = Math.max(0, cfg.joinDelayMin);
    const joinMax = Math.max(joinMin, cfg.joinDelayMax);
    const answerMin = Math.max(0, cfg.answerDelayMin);
    const answerMax = Math.max(answerMin, cfg.answerDelayMax);
    const count = clamp(Math.floor(cfg.count), 1, ceiling);
    if (cfg.count > ceiling) notify(`Count clamped to the ${ceiling}-bot ceiling.`, 'warn');
    const next: BotConfig = {
      ...cfg,
      count,
      joinDelayMin: joinMin,
      joinDelayMax: joinMax,
      answerDelayMin: answerMin,
      answerDelayMax: answerMax,
      customNames:
        cfg.nameMode === 'paste' ? parseNameList(nameText) : cfg.customNames,
    };
    setCfg(() => next);
    if (next.nameMode === 'paste') saveNames(nameText);
    try {
      await engine.start(cleanPin, next);
      notify(`Spawning ${count} ${adapter.name} bot${count === 1 ? '' : 's'}…`, 'info');
    } catch (err) {
      notify(`${(err as Error).message}`, 'error');
    }
  };

  const pauseToggle = () => {
    if (snap.paused) {
      engine.resume();
      notify('Bots resumed.', 'success');
    } else {
      engine.pause();
      notify('Bots paused. Existing sessions stay open.', 'info');
    }
  };

  const stop = async () => {
    await engine.stop();
    notify('Bot session stopped and leave sent where the platform supports it.', 'info');
  };

  const exportBots = () => {
    if (snap.bots.length === 0) {
      notify('No bots to export yet.', 'warn');
      return;
    }
    download(`${adapter.id}-bots-${Date.now()}.csv`, engine.exportBots(), 'text/csv');
    notify(`Exported ${snap.bots.length} bots.`, 'success');
  };

  const exportLog = () => {
    download(`quizforge-${adapter.id}-${Date.now()}.log`, logger.exportText());
    notify('Session log exported.', 'success');
  };

  const onPasteNames = (text: string) => {
    setNameText(text);
    const names = parseNameList(text);
    saveNames(text);
    setCfg((c) => ({
      ...c,
      nameMode: 'paste',
      customNames: names,
      count: clamp(Math.max(c.count, Math.min(names.length, ceiling)), 1, ceiling),
    }));
  };

  return (
    <section className="panel botter-panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Bots</h2>
          <p className="panel-sub">
            Up to {ceiling} independent players · {HARD_BOT_LIMIT} hard limit
          </p>
        </div>
        <span className={`pill ${snap.running ? (snap.paused ? 'warn' : 'ok') : ''}`}>
          {snap.running ? (snap.paused ? 'paused' : 'running') : 'idle'}
        </span>
      </div>

      {snap.fatalError && (
        <div className="fatal-banner" role="alert">
          <strong>Pool stopped.</strong> {snap.fatalError}
        </div>
      )}

      <div className="stat-row">
        <div className="stat">
          <span className="stat-value">{snap.bots.length}</span>
          <span className="stat-label">spawned</span>
        </div>
        <div className="stat">
          <span className="stat-value">{joined}</span>
          <span className="stat-label">live</span>
        </div>
        <div className="stat">
          <span className="stat-value">{totalAnswers}</span>
          <span className="stat-label">answers</span>
        </div>
        <div className="stat">
          <span className="stat-value">{totalScore}</span>
          <span className="stat-label">score seen</span>
        </div>
        <div className="stat stat-wide">
          <span className="stat-value">
            {STATUS_ORDER.filter((s) => counts[s]).map((s) => `${s}:${counts[s]}`).join(' · ') || '—'}
          </span>
          <span className="stat-label">status breakdown</span>
        </div>
      </div>

      <div className="form-grid">
        <label className="field span-2">
          <span>
            Bot count <b className="mono">{cfg.count}</b>
          </span>
          <div className="range-row">
            <input
              type="range"
              min={1}
              max={ceiling}
              value={Math.min(cfg.count, ceiling)}
              onChange={(e) => setCount(Number(e.target.value))}
            />
            <input
              type="number"
              min={1}
              max={ceiling}
              value={cfg.count}
              onChange={(e) => setCount(Number(e.target.value))}
            />
          </div>
          <small className="hint">
            The engine clamps every start to {HARD_BOT_LIMIT}. Raise the ceiling in Settings up to{' '}
            {HARD_BOT_LIMIT}.
          </small>
        </label>

        <label className="field">
          <span>Name mode</span>
          <select
            value={cfg.nameMode}
            onChange={(e) => setCfg((c) => ({ ...c, nameMode: e.target.value as NameMode }))}
          >
            {NAME_MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>

        {(cfg.nameMode === 'prefix' || cfg.nameMode === 'numbered') && (
          <label className="field">
            <span>{cfg.nameMode === 'numbered' ? 'Base name' : 'Prefix'}</span>
            <input
              value={cfg.prefix}
              placeholder={cfg.nameMode === 'numbered' ? 'bot' : 'guest'}
              onChange={(e) => setCfg((c) => ({ ...c, prefix: e.target.value }))}
            />
          </label>
        )}

        {cfg.nameMode === 'paste' && (
          <label className="field span-2">
            <span>Bulk name list · one per line or comma separated</span>
            <textarea
              rows={5}
              value={nameText}
              placeholder={'AvaChen\nNoahReyes\nguest_1042'}
              onChange={(e) => onPasteNames(e.target.value)}
            />
            <small className="hint">
              {cfg.customNames.length} unique candidate names. Short lists are topped up with
              realistic names; duplicates get a numeric suffix. Saved in this browser.
            </small>
          </label>
        )}

        <label className="field narrow">
          <span>Join delay min (ms)</span>
          <input
            type="number"
            min={0}
            step={20}
            value={cfg.joinDelayMin}
            onChange={(e) => setCfg((c) => ({ ...c, joinDelayMin: Number(e.target.value) || 0 }))}
          />
        </label>

        <label className="field narrow">
          <span>Join delay max (ms)</span>
          <input
            type="number"
            min={0}
            step={20}
            value={cfg.joinDelayMax}
            onChange={(e) => setCfg((c) => ({ ...c, joinDelayMax: Number(e.target.value) || 0 }))}
          />
        </label>

        <label className="field">
          <span>Answer behavior</span>
          <select
            value={cfg.answerMode}
            onChange={(e) => setCfg((c) => ({ ...c, answerMode: e.target.value as AnswerMode }))}
          >
            {ANSWER_MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>

        {!adapter.caps.autoAnswer && (
          <div className="field span-2">
            <small className="hint">
              {adapter.caps.manualAnswer
                ? `Automatic answering is unavailable for ${adapter.name} in this build. Bots still join; send answers manually from the Answer Extractor panel.`
                : `Automatic answering is unavailable for ${adapter.name} in this build. Bots still join, but this build has no live answer route, so answers cannot be submitted.`}
            </small>
          </div>
        )}

        <label className="field check-field">
          <span>Anti-kick / auto-rejoin</span>
          <input
            type="checkbox"
            checked={cfg.antiKick}
            onChange={(e) => setCfg((c) => ({ ...c, antiKick: e.target.checked }))}
          />
        </label>

        {cfg.answerMode === 'custom' && (
          <label className="field span-2">
            <span>Custom distribution · value:weight (choice id or typed answer)</span>
            <input
              value={distText}
              placeholder="0:3, 1:1, 2:1, 3:0"
              onChange={(e) => {
                const text = e.target.value;
                setDistText(text);
                const dist = parseDistribution(text);
                setCfg((c) => ({ ...c, customDistribution: dist }));
              }}
            />
            <small className="hint">
              Weights are relative per answer. Use choice ids (0-based) for multiple choice, or
              literal text for typed questions.
            </small>
          </label>
        )}
      </div>

      <div className="action-row">
        <button
          type="button"
          className="btn primary"
          onClick={() => void start()}
          disabled={snap.running || !adapter.caps.join}
          title={
            adapter.caps.join
              ? 'Spawn independent sessions'
              : `${adapter.name} cannot register participants from this build`
          }
        >
          Start bots
        </button>
        <button
          type="button"
          className="btn"
          onClick={pauseToggle}
          disabled={!snap.running}
        >
          {snap.paused ? 'Resume' : 'Pause'}
        </button>
        <button
          type="button"
          className="btn danger"
          onClick={() => void stop()}
          disabled={!snap.running}
        >
          Stop
        </button>
        <span className="spacer" />
        {!adapter.caps.join && (
          <span className="pill warn">join unavailable · extraction only</span>
        )}
        <button type="button" className="btn ghost" onClick={exportBots}>
          Export bots CSV
        </button>
        <button type="button" className="btn ghost" onClick={exportLog}>
          Export log
        </button>
        <button
          type="button"
          className="btn ghost"
          onClick={() => engine.clear()}
          disabled={snap.running || snap.bots.length === 0}
        >
          Clear
        </button>
      </div>

      <div className="table-head">
        <span className="table-title">Live bot list</span>
        <input
          className="table-search"
          placeholder="filter by name / status"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="hint">
          {visibleBots.length}/{snap.bots.length} shown
          {snap.bots.length > 250 ? ' · table capped at 250 rows' : ''}
        </span>
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Name</th>
              <th>Status</th>
              <th className="num">Answers</th>
              <th className="num">Score</th>
              <th>Last action</th>
            </tr>
          </thead>
          <tbody>
            {visibleBots.length === 0 && (
              <tr>
                <td colSpan={6} className="empty-cell">
                  {snap.bots.length === 0
                    ? 'No bots yet. Set a PIN, choose a count and press Start bots.'
                    : 'No bots match this filter.'}
                </td>
              </tr>
            )}
            {visibleBots.map((b, i) => (
              <tr key={b.id}>
                <td className="mono dim">{i + 1}</td>
                <td className="mono">{b.name}</td>
                <td>
                  <span className={`status status-${b.status}`}>{b.status}</span>
                  {b.error && <span className="row-error" title={b.error}> !</span>}
                </td>
                <td className="num">{b.answers}</td>
                <td className="num">{b.score}</td>
                <td className="dim ellipsis" title={b.error ?? b.lastAction}>
                  {b.error ?? b.lastAction}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
