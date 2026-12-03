import { useMemo, useState } from 'react';
import type { BotEngine, EngineSnapshot } from '../core/botEngine';
import type { PlatformAdapter } from '../platforms/base';
import type { PlatformId } from '../types';
import { loadRecentPins, pushRecentPin } from '../core/storage';
import type { ToastKind } from '../hooks/useToasts';

interface Props {
  engine: BotEngine;
  snap: EngineSnapshot;
  adapter: PlatformAdapter;
  pin: string;
  setPin: (pin: string) => void;
  notify: (msg: string, kind?: ToastKind) => void;
}

const JOIN_LINKS: Record<PlatformId, string> = {
  kahoot: 'https://kahoot.it/',
  blooket: 'https://www.blooket.com/play',
  quizlet: 'https://quizlet.com/live',
  gimkit: 'https://www.gimkit.com/join',
  quizizz: 'https://quizizz.com/join',
  nearpod: 'https://nearpod.com/join',
  mentimeter: 'https://www.menti.com/',
};

export function SessionBar({ engine, snap, adapter, pin, setPin, notify }: Props) {
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState(() => loadRecentPins());

  const platformRecent = useMemo(
    () => recent.filter((r) => r.platform === adapter.id).slice(0, 6),
    [recent, adapter.id],
  );

  const resolve = async () => {
    const clean = pin.trim();
    if (clean.length < 2) {
      notify('Enter a game PIN or join code first.', 'warn');
      return;
    }
    setBusy(true);
    try {
      const game = await engine.resolve(clean);
      setRecent(pushRecentPin(adapter.id, clean));
      notify(
        game.questions && game.questions.length > 0
          ? `Loaded "${game.title}" · ${game.questions.length} questions.`
          : `PIN ${clean} accepted. No public question key — live extraction only.`,
        game.questions && game.questions.length > 0 ? 'success' : 'warn',
      );
    } catch (err) {
      notify(`Resolve failed: ${(err as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const connection = snap.connected
    ? 'Connected'
    : snap.running
      ? 'Joining'
      : snap.bots.length > 0
        ? 'Stopped'
        : 'Disconnected';

  return (
    <section className="panel control-card">
      <div className="card-head">
        <div>
          <h2 className="card-title">Control center</h2>
          <p className="card-sub">Enter a game PIN or join code to start.</p>
        </div>
        <span className={`pill ${snap.connected ? 'ok' : snap.running ? 'warn' : ''}`}>
          {connection}
        </span>
      </div>

      <label className="field big-field">
        <span>Game PIN or join code</span>
        <input
          id="pin-input"
          value={pin}
          placeholder={`${adapter.name} PIN`}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setPin(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void resolve();
          }}
        />
      </label>

      <button type="button" className="btn primary connect-btn" onClick={() => void resolve()} disabled={busy}>
        {busy ? 'Connecting…' : 'Connect to game'}
      </button>

      <div className="session-meta">
        {snap.game ? (
          <>
            <span className="chip" title={snap.game.title}>
              {snap.game.title}
            </span>
            <span className="chip dim">{snap.game.questionCount} questions</span>
            {snap.game.questions && snap.game.questions.some((q) => q.correct.length > 0) && (
              <span className="chip ok">answer key</span>
            )}
          </>
        ) : (
          <span className="chip dim">No game loaded</span>
        )}
        <span className={`chip ${snap.connected ? 'ok' : ''}`}>
          {snap.bots.filter((b) => b.status === 'joined' || b.status === 'answering').length} live
        </span>
        <a
          className="chip mono link-chip"
          href={JOIN_LINKS[adapter.id]}
          target="_blank"
          rel="noreferrer noopener"
        >
          Open join page ↗
        </a>
      </div>

      {platformRecent.length > 0 && (
        <div className="recent-row">
          <span className="hint">Recent:</span>
          {platformRecent.map((r) => (
            <button
              key={`${r.platform}-${r.pin}-${r.at}`}
              type="button"
              className="recent-chip"
              onClick={() => setPin(r.pin)}
              title={new Date(r.at).toLocaleString()}
            >
              {r.pin}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
