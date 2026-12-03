import { useEffect, useMemo, useRef, useState } from 'react';
import type { BotEngine, EngineSnapshot } from '../core/botEngine';
import type { PlatformAdapter, PlayerInfo } from '../platforms/base';
import type { BotConfig } from '../types';
import type { ToastKind } from '../hooks/useToasts';

interface Props {
  engine: BotEngine;
  snap: EngineSnapshot;
  adapter: PlatformAdapter;
  cfg: BotConfig;
  setCfg: (updater: (c: BotConfig) => BotConfig) => void;
  notify: (msg: string, kind?: ToastKind) => void;
  packetLogging: boolean;
  setPacketLogging: (on: boolean) => void;
}

const HOMOGLYPHS: Record<string, string> = {
  a: 'а',
  c: 'с',
  e: 'е',
  i: 'і',
  j: 'ј',
  o: 'о',
  p: 'р',
  q: 'ԛ',
  s: 'ѕ',
  x: 'х',
  y: 'у',
  A: 'А',
  B: 'В',
  C: 'С',
  E: 'Е',
  H: 'Н',
  I: 'І',
  K: 'К',
  M: 'М',
  O: 'О',
  P: 'Р',
  S: 'Ѕ',
  T: 'Т',
  X: 'Х',
  Y: 'У',
};

function spoofName(name: string): string {
  if (!name.trim()) return '';
  return name
    .split('')
    .map((ch, i) => {
      const mapped = HOMOGLYPHS[ch];
      // Keep the string legible in the UI while still mixing codepoints.
      if (mapped && i % 3 !== 2) return mapped;
      return ch;
    })
    .join('');
}

export function UtilitiesPanel({
  engine,
  snap,
  adapter,
  cfg,
  setCfg,
  notify,
  packetLogging,
  setPacketLogging,
}: Props) {
  const [nickname, setNickname] = useState('QuizForge');
  const [score, setScore] = useState('1000000');
  const [spamValue, setSpamValue] = useState('0');
  const [spamCount, setSpamCount] = useState('20');
  const [spamDelay, setSpamDelay] = useState('250');
  const [spamLeft, setSpamLeft] = useState(0);
  const [spamming, setSpamming] = useState(false);
  const [cosmetic, setCosmetic] = useState('Chick');
  const [players, setPlayers] = useState<PlayerInfo[]>([]);
  const [playersLoading, setPlayersLoading] = useState(false);
  const spamTimer = useRef<number | null>(null);

  const spoofed = useMemo(() => spoofName(nickname), [nickname]);
  const connected = snap.connected;
  const canScore = typeof adapter.setScore === 'function';
  const canForceNext = typeof adapter.forceNext === 'function';
  const canCosmetic = typeof adapter.injectCosmetic === 'function';
  const canAnswer = adapter.caps.manualAnswer;

  const stopSpam = () => {
    if (spamTimer.current !== null) {
      window.clearInterval(spamTimer.current);
      spamTimer.current = null;
    }
    setSpamming(false);
  };

  useEffect(() => () => stopSpam(), []);

  const copySpoof = async () => {
    if (!spoofed) return;
    try {
      await navigator.clipboard.writeText(spoofed);
      notify('Spoofed nickname copied.', 'success');
    } catch {
      notify('Clipboard unavailable — select the text manually.', 'warn');
    }
  };

  const applyScore = async () => {
    const value = Math.max(0, Math.floor(Number(score) || 0));
    const n = await engine.applyScore(value);
    notify(
      n > 0 ? `Score ${value} applied to ${n} bots.` : 'No joined bots or score hack unsupported.',
      n > 0 ? 'success' : 'warn',
    );
  };

  const instantWin = async () => {
    const n = await engine.applyScore(1_000_000);
    notify(
      n > 0 ? `Instant win score pushed to ${n} bots.` : 'Instant win needs score-hack support.',
      n > 0 ? 'success' : 'warn',
    );
  };

  const forceNext = async () => {
    const ok = await engine.forceNext();
    notify(ok ? 'Next-question request sent.' : 'Force-next is not exposed by this platform.', ok ? 'success' : 'warn');
  };

  const startSpam = () => {
    if (!connected) {
      notify('No joined bots — start the botter first.', 'warn');
      return;
    }
    const total = Math.max(1, Math.min(500, Math.floor(Number(spamCount) || 1)));
    const delay = Math.max(80, Math.floor(Number(spamDelay) || 250));
    let left = total;
    setSpamLeft(left);
    setSpamming(true);
    const parsed = /^-?\d+$/.test(spamValue.trim()) ? Number(spamValue) : spamValue;
    const tick = () => {
      if (left <= 0) {
        stopSpam();
        return;
      }
      left -= 1;
      setSpamLeft(left);
      void engine.broadcastAnswer(parsed);
    };
    tick();
    spamTimer.current = window.setInterval(tick, delay);
  };

  const injectCosmetic = async () => {
    const clean = cosmetic.trim();
    if (!clean) {
      notify('Enter a cosmetic id or blook name.', 'warn');
      return;
    }
    const n = await engine.applyCosmetic(clean);
    notify(
      n > 0 ? `Cosmetic "${clean}" pushed to ${n} bots.` : 'Cosmetic injection unsupported or no live bots.',
      n > 0 ? 'success' : 'warn',
    );
  };

  const fetchPlayers = async () => {
    setPlayersLoading(true);
    try {
      const list = await engine.fetchPlayers();
      setPlayers(list);
      notify(
        list.length ? `Fetched ${list.length} players.` : 'This platform did not expose a roster.',
        list.length ? 'success' : 'warn',
      );
    } finally {
      setPlayersLoading(false);
    }
  };

  return (
    <section className="panel utilities-panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Utilities</h2>
          <p className="panel-sub">Session tools, spoofing, spam and diagnostics</p>
        </div>
        <span className="pill">{adapter.name}</span>
      </div>

      <div className="utility-grid">
        <div className="utility">
          <h3>Nickname spoof</h3>
          <p className="hint">
            Homoglyph variant for testing duplicate-name filters. Copy it into a manual join form.
          </p>
          <label className="field">
            <span>Base nickname</span>
            <input value={nickname} maxLength={24} onChange={(e) => setNickname(e.target.value)} />
          </label>
          <div className="spoof-preview mono">{spoofed || '—'}</div>
          <button type="button" className="btn ghost" onClick={() => void copySpoof()} disabled={!spoofed}>
            Copy spoofed name
          </button>
        </div>

        <div className="utility">
          <h3>Score manipulation</h3>
          <p className="hint">
            {canScore
              ? 'Writes directly through the platform score/gold surface. Values are host-visible; “Instant win” only maxes that field, it does not force the host’s win condition.'
              : `${adapter.name} exposes no score-write surface in this build.`}
          </p>
          <label className="field">
            <span>Score value</span>
            <input
              type="number"
              min={0}
              value={score}
              onChange={(e) => setScore(e.target.value)}
              disabled={!canScore}
            />
          </label>
          <div className="action-row tight">
            <button type="button" className="btn" onClick={() => void applyScore()} disabled={!canScore || !connected}>
              Set score
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => void instantWin()}
              disabled={!canScore || !connected}
            >
              Instant win
            </button>
            <button
              type="button"
              className="btn ghost"
              onClick={() => void forceNext()}
              disabled={!canForceNext}
              title={canForceNext ? 'Ask the session to advance' : 'Host-only on this platform'}
            >
              Force next
            </button>
          </div>
        </div>

        <div className="utility">
          <h3>Answer spam</h3>
          <p className="hint">
            {canAnswer
              ? 'Re-sends one answer through every live session. Bounded to 500 bursts; stop at any time.'
              : `${adapter.name} has no live answer route in this build, so answer spam is unavailable.`}
          </p>
          <div className="form-grid compact">
            <label className="field">
              <span>Answer value</span>
              <input value={spamValue} onChange={(e) => setSpamValue(e.target.value)} />
            </label>
            <label className="field">
              <span>Bursts</span>
              <input
                type="number"
                min={1}
                max={500}
                value={spamCount}
                onChange={(e) => setSpamCount(e.target.value)}
                disabled={spamming}
              />
            </label>
            <label className="field">
              <span>Interval (ms)</span>
              <input
                type="number"
                min={80}
                step={20}
                value={spamDelay}
                onChange={(e) => setSpamDelay(e.target.value)}
                disabled={spamming}
              />
            </label>
          </div>
          <div className="action-row tight">
            <button type="button" className="btn" onClick={startSpam} disabled={spamming || !connected || !canAnswer}>
              Start spam
            </button>
            <button type="button" className="btn danger" onClick={stopSpam} disabled={!spamming}>
              Stop
            </button>
            <span className="hint">{spamming ? `${spamLeft} bursts left` : 'idle'}</span>
          </div>
        </div>

        <div className="utility">
          <h3>Cosmetic injection</h3>
          <p className="hint">
            {canCosmetic
              ? 'Rewrites the player’s exposed cosmetic/blook field through the platform surface (Blooket Firebase).'
              : `${adapter.name} has no cosmetic surface in this build.`}
          </p>
          <label className="field">
            <span>Cosmetic id / blook</span>
            <input
              value={cosmetic}
              onChange={(e) => setCosmetic(e.target.value)}
              disabled={!canCosmetic}
            />
          </label>
          <button
            type="button"
            className="btn"
            onClick={() => void injectCosmetic()}
            disabled={!canCosmetic || !connected}
          >
            Push cosmetic
          </button>
        </div>

        <div className="utility">
          <h3>Session controls</h3>
          <p className="hint">
            Anti-kick and packet logging are shared with the botter. Packet logs include raw frames
            and can grow fast.
          </p>
          <label className="field check-field">
            <span>Anti-kick / auto-rejoin</span>
            <input
              type="checkbox"
              checked={cfg.antiKick}
              onChange={(e) => setCfg((c) => ({ ...c, antiKick: e.target.checked }))}
            />
          </label>
          <label className="field check-field">
            <span>Packet / raw WS logging</span>
            <input
              type="checkbox"
              checked={packetLogging}
              onChange={(e) => setPacketLogging(e.target.checked)}
            />
          </label>
          <p className="hint">
            Packet logs are always filtered through the session logger; enable only while
            diagnosing a platform.
          </p>
        </div>

        <div className="utility utility-wide">
          <div className="utility-head">
            <h3>Player list</h3>
            <button type="button" className="btn ghost" onClick={() => void fetchPlayers()} disabled={playersLoading}>
              {playersLoading ? 'Fetching…' : 'Fetch roster'}
            </button>
          </div>
          <p className="hint">
            Best-effort. Platforms that do not expose a roster return an empty list rather than a
            fabricated one.
          </p>
          <div className="table-wrap short">
            <table className="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Name</th>
                  <th className="num">Score</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {players.length === 0 && (
                  <tr>
                    <td colSpan={4} className="empty-cell">
                      No roster loaded. Fetch after bots have joined.
                    </td>
                  </tr>
                )}
                {players.map((p, i) => (
                  <tr key={`${p.name}-${i}`}>
                    <td className="mono dim">{i + 1}</td>
                    <td className="mono">{p.name}</td>
                    <td className="num">{p.score ?? '—'}</td>
                    <td className="dim">{p.status ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}
