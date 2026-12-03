import { useState } from 'react';
import { DEFAULT_SETTINGS, HARD_BOT_LIMIT, type AppSettings } from '../types';
import { clamp } from '../core/util';
import type { ToastKind } from '../hooks/useToasts';

interface Props {
  settings: AppSettings;
  onSave: (settings: AppSettings) => void;
  onClose: () => void;
  notify: (msg: string, kind?: ToastKind) => void;
}

export function SettingsModal({ settings, onSave, onClose, notify }: Props) {
  const [draft, setDraft] = useState<AppSettings>({ ...settings });
  const [testing, setTesting] = useState(false);

  const patch = (p: Partial<AppSettings>) => setDraft((d) => ({ ...d, ...p }));

  const testProxy = async () => {
    const p = draft.corsProxy.trim();
    if (!p) {
      notify('Enter a relay/proxy URL first.', 'warn');
      return;
    }
    const target = 'https://hub.nearpod.com/session/valid_pin';
    const url = p.includes('{url}')
      ? p.replace('{url}', encodeURIComponent(target))
      : `${p.replace(/\/+$/, '')}/${target}`;
    setTesting(true);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          npversion: '8.4.1',
          subtype: 'html',
          'real-subtype': 'web-client',
        },
        body: 'pincode=ZZZZZ&language=en',
        credentials: 'include',
      });
      const text = await res.text();
      let json: { error_code?: number } | null = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not JSON */
      }
      if (json && typeof json.error_code === 'number') {
        notify('Proxy works: Nearpod responded through it.', 'success');
      } else {
        notify(`Proxy responded (${res.status}) but not with the expected JSON.`, 'warn');
      }
    } catch (err) {
      notify(`Proxy test failed: ${(err as Error).message}`, 'error');
    } finally {
      setTesting(false);
    }
  };

  const save = () => {
    const joinMin = Math.max(0, Math.floor(Number(draft.defaultJoinDelayMin) || 0));
    const joinMax = Math.max(joinMin, Math.floor(Number(draft.defaultJoinDelayMax) || 0));
    const answerMin = Math.max(0, Math.floor(Number(draft.defaultAnswerDelayMin) || 0));
    const answerMax = Math.max(answerMin, Math.floor(Number(draft.defaultAnswerDelayMax) || 0));
    const maxBots = clamp(Math.floor(Number(draft.maxBots) || 1), 1, HARD_BOT_LIMIT);
    const next: AppSettings = {
      ...draft,
      corsProxy: draft.corsProxy.trim(),
      maxBots,
      defaultJoinDelayMin: joinMin,
      defaultJoinDelayMax: joinMax,
      defaultAnswerDelayMin: answerMin,
      defaultAnswerDelayMax: answerMax,
    };
    onSave(next);
    notify('Settings saved.', 'success');
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <div className="modal-head">
          <div>
            <h2 id="settings-title">Settings</h2>
            <p className="hint">Stored in this browser only. Nothing is sent to a backend.</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close settings">
            ✕
          </button>
        </div>

        <div className="modal-body">
          <section className="settings-section">
            <h3>Network</h3>
            <label className="field">
              <span>CORS proxy base URL</span>
              <div className="proxy-row">
                <input
                  value={draft.corsProxy}
                  placeholder="https://quizforge-relay.<subdomain>.workers.dev/?url={url}"
                  onChange={(e) => patch({ corsProxy: e.target.value })}
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="btn ghost small"
                  onClick={() => void testProxy()}
                  disabled={testing}
                >
                  {testing ? 'Testing…' : 'Test'}
                </button>
              </div>
            </label>
            <p className="hint">
              The browser cannot read most quiz APIs cross-origin. Deploy the one-time Cloudflare
              relay in{' '}
              <a
                href="https://github.com/meteoritecontentman-lab/quizforge/blob/main/relay/README.md"
                target="_blank"
                rel="noreferrer"
              >
                relay/README.md
              </a>{' '}
              and paste its URL here. Use <code>{'{url}'}</code> in the URL for templates; the same
              template also routes WebSockets through the relay.
            </p>
            <p className="hint">
              Kahoot live sessions additionally need the <code>x-kahoot-session-token</code>{' '}
              response header exposed by the proxy. The included relay already exposes it.
            </p>
          </section>

          <section className="settings-section">
            <h3>Limits</h3>
            <label className="field">
              <span>
                Per-tab bot ceiling <b className="mono">{draft.maxBots}</b>
              </span>
              <div className="range-row">
                <input
                  type="range"
                  min={1}
                  max={HARD_BOT_LIMIT}
                  value={clamp(draft.maxBots, 1, HARD_BOT_LIMIT)}
                  onChange={(e) => patch({ maxBots: Number(e.target.value) })}
                />
                <input
                  type="number"
                  min={1}
                  max={HARD_BOT_LIMIT}
                  value={draft.maxBots}
                  onChange={(e) =>
                    patch({ maxBots: clamp(Number(e.target.value) || 1, 1, HARD_BOT_LIMIT) })
                  }
                />
              </div>
            </label>
            <p className="hint">
              The UI ceiling and the engine both clamp to {HARD_BOT_LIMIT}. This setting only lets
              you choose a lower ceiling for day-to-day use.
            </p>
          </section>

          <section className="settings-section">
            <h3>Default timing</h3>
            <div className="form-grid">
              <label className="field">
                <span>Join delay min (ms)</span>
                <input
                  type="number"
                  min={0}
                  step={20}
                  value={draft.defaultJoinDelayMin}
                  onChange={(e) => patch({ defaultJoinDelayMin: Number(e.target.value) || 0 })}
                />
              </label>
              <label className="field">
                <span>Join delay max (ms)</span>
                <input
                  type="number"
                  min={0}
                  step={20}
                  value={draft.defaultJoinDelayMax}
                  onChange={(e) => patch({ defaultJoinDelayMax: Number(e.target.value) || 0 })}
                />
              </label>
              <label className="field">
                <span>Answer delay min (ms)</span>
                <input
                  type="number"
                  min={0}
                  step={50}
                  value={draft.defaultAnswerDelayMin}
                  onChange={(e) => patch({ defaultAnswerDelayMin: Number(e.target.value) || 0 })}
                />
              </label>
              <label className="field">
                <span>Answer delay max (ms)</span>
                <input
                  type="number"
                  min={0}
                  step={50}
                  value={draft.defaultAnswerDelayMax}
                  onChange={(e) => patch({ defaultAnswerDelayMax: Number(e.target.value) || 0 })}
                />
              </label>
            </div>
            <p className="hint">
              Jitter is applied per bot. Human-like delays reduce pattern detection; they do not
              make automated traffic invisible.
            </p>
          </section>

          <section className="settings-section">
            <h3>Diagnostics</h3>
            <label className="field check-field">
              <span>Packet / raw WS logging</span>
              <input
                type="checkbox"
                checked={draft.packetLogging}
                onChange={(e) => patch({ packetLogging: e.target.checked })}
              />
            </label>
            <label className="field check-field">
              <span>Toast notifications</span>
              <input
                type="checkbox"
                checked={draft.notifications}
                onChange={(e) => patch({ notifications: e.target.checked })}
              />
            </label>
            <p className="hint">
              Packet logging records raw inbound and outbound frames for every connected bot. It is
              off by default because it is verbose and may contain session identifiers.
            </p>
          </section>
        </div>

        <div className="modal-foot">
          <button
            type="button"
            className="btn ghost"
            onClick={() => setDraft({ ...DEFAULT_SETTINGS })}
          >
            Restore defaults
          </button>
          <span className="spacer" />
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn primary" onClick={save}>
            Save settings
          </button>
        </div>
      </div>
    </div>
  );
}
