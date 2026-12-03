import { useEffect, useState } from 'react';
import type { BotEngine, EngineSnapshot } from '../core/botEngine';
import type { PlatformAdapter } from '../platforms/base';
import type { AnswerMode, BotConfig, Question } from '../types';
import type { ToastKind } from '../hooks/useToasts';

interface Props {
  engine: BotEngine;
  snap: EngineSnapshot;
  adapter: PlatformAdapter;
  cfg: BotConfig;
  setCfg: (updater: (c: BotConfig) => BotConfig) => void;
  notify: (msg: string, kind?: ToastKind) => void;
}

const MODES: { value: AnswerMode; label: string }[] = [
  { value: 'silent', label: 'Silent (no answers)' },
  { value: 'random', label: 'Random choice' },
  { value: 'correct', label: 'Correct (when known)' },
  { value: 'wrong', label: 'Wrong answer spam' },
  { value: 'custom', label: 'Custom distribution' },
];

function confidenceClass(c: number): string {
  if (c >= 0.85) return 'high';
  if (c >= 0.5) return 'mid';
  return 'low';
}

function QuestionCard({ q }: { q: Question }) {
  return (
    <div className="q-card">
      <div className="q-top">
        <span className="q-index">Q{q.index + 1}</span>
        <span className={`conf conf-${confidenceClass(q.confidence)}`}>
          {q.confidence > 0 ? `${Math.round(q.confidence * 100)}% key` : 'no key'}
        </span>
      </div>
      <div className="q-text">{q.text}</div>
      {q.image && <div className="q-image">image question · {q.image.slice(0, 48)}</div>}
      {q.choices.length > 0 && (
        <ul className="q-choices">
          {q.choices.map((c) => {
            const correct = q.correct.includes(c.id);
            return (
              <li key={String(c.id)} className={correct ? 'correct' : ''}>
                <span className="choice-dot" />
                {c.text}
                {correct && <span className="choice-tag">key</span>}
              </li>
            );
          })}
        </ul>
      )}
      {q.choices.length === 0 && q.correct.length > 0 && (
        <div className="q-answer">typed answer · {q.correct.map(String).join(' / ')}</div>
      )}
    </div>
  );
}

export function AnswerPanel({ engine, snap, adapter, cfg, setCfg, notify }: Props) {
  const questions = snap.questions;
  const [qIndex, setQIndex] = useState(0);
  const [value, setValue] = useState('');

  useEffect(() => {
    if (qIndex >= questions.length) setQIndex(0);
  }, [questions.length, qIndex]);

  const current = questions[qIndex];
  const keyed = questions.filter((q) => q.correct.length > 0).length;
  const canBroadcast = adapter.caps.manualAnswer;

  const send = async () => {
    if (!current) {
      notify('Load a game with questions first.', 'warn');
      return;
    }
    let parsed: number | string = value;
    if (current.choices.length > 0) {
      const n = Number(value);
      parsed = Number.isFinite(n) ? n : value;
    }
    const sent = await engine.broadcastAnswer(parsed);
    notify(sent ? `answer sent to ${sent} bots` : 'no joined bots to answer', sent ? 'success' : 'warn');
  };

  const sendCorrect = async () => {
    if (!current || current.correct.length === 0) {
      notify('No extracted key for this question.', 'warn');
      return;
    }
    const sent = await engine.broadcastAnswer(current.correct[0]);
    notify(sent ? `key sent to ${sent} bots` : 'no joined bots', sent ? 'success' : 'warn');
  };

  return (
    <section className="panel answer-panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Answers</h2>
          <p className="panel-sub">
            {snap.game
              ? `${snap.game.title} · ${questions.length} questions · ${keyed} keyed`
              : 'Load a game to see questions and keys.'}
          </p>
        </div>
        <span className={`pill ${adapter.caps.extract ? 'ok' : 'warn'}`}>
          {adapter.caps.extract ? 'extract on' : 'extract n/a'}
        </span>
      </div>

      <details className="join-options">
        <summary>
          Answer options <span className="hint">· behaviour and timing</span>
        </summary>
        <div className="controls-row answer-options-row">
          <label className="field">
            <span>Auto-answer</span>
            <select
              value={cfg.answerMode}
              onChange={(e) =>
                setCfg((c) => ({ ...c, answerMode: e.target.value as AnswerMode }))
              }
            >
              {MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field narrow">
            <span>Answer min (ms)</span>
            <input
              type="number"
              min={0}
              step={50}
              value={cfg.answerDelayMin}
              onChange={(e) => setCfg((c) => ({ ...c, answerDelayMin: Number(e.target.value) || 0 }))}
            />
          </label>
          <label className="field narrow">
            <span>Answer max (ms)</span>
            <input
              type="number"
              min={0}
              step={50}
              value={cfg.answerDelayMax}
              onChange={(e) => setCfg((c) => ({ ...c, answerDelayMax: Number(e.target.value) || 0 }))}
            />
          </label>
        </div>

        {!adapter.caps.autoAnswer && (
          <p className="hint answer-options-hint">
            {canBroadcast
              ? `Automatic answering is unavailable for ${adapter.name} in this build. Use “Send to all bots” below for a manual broadcast.`
              : `${adapter.name} has no live answer route in this build (the answer key and active slide stay server-side), so both automatic and manual answering are unavailable.`}
          </p>
        )}
      </details>

      <div className="q-list">
        {questions.length === 0 && (
          <div className="empty">Answers will appear when the game starts.</div>
        )}
        {questions.map((q) => (
          <QuestionCard key={q.index} q={q} />
        ))}
      </div>

      <div className="broadcast">
        <div className="broadcast-head">
          <span>Broadcast</span>
          {questions.length > 0 && (
            <select value={qIndex} onChange={(e) => setQIndex(Number(e.target.value))}>
              {questions.map((q) => (
                <option key={q.index} value={q.index}>
                  Q{q.index + 1}: {q.text.slice(0, 42)}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="broadcast-body">
          {current && current.choices.length > 0 ? (
            <select value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">choose an answer…</option>
              {current.choices.map((c) => (
                <option key={String(c.id)} value={String(c.id)}>
                  {c.text}
                </option>
              ))}
            </select>
          ) : (
            <input
              placeholder="typed answer"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
          <button type="button" className="btn" onClick={send} disabled={!snap.connected || !canBroadcast}>
            Send to all bots
          </button>
          <button
            type="button"
            className="btn ghost"
            onClick={sendCorrect}
            disabled={!snap.connected || !canBroadcast || !current || current.correct.length === 0}
          >
            Send key
          </button>
        </div>
        <p className="hint">
          {snap.connected
            ? 'Broadcasts use each bot’s independent session.'
            : 'No joined bots yet — start the botter.'}
        </p>
      </div>
    </section>
  );
}
