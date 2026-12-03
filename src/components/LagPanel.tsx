import type { BotEngine, EngineSnapshot } from '../core/botEngine';
import type { PlatformAdapter } from '../platforms/base';
import type { LagConfig, LagIntensity, LagMode } from '../types';
import type { ToastKind } from '../hooks/useToasts';

interface Props {
  engine: BotEngine;
  snap: EngineSnapshot;
  adapter: PlatformAdapter;
  cfg: LagConfig;
  setCfg: (updater: (c: LagConfig) => LagConfig) => void;
  pin: string;
  notify: (msg: string, kind?: ToastKind) => void;
}

const INTENSITIES: { value: LagIntensity; label: string; rate: string; blurb: string }[] = [
  { value: 'low', label: 'Low', rate: '~4 units/s', blurb: 'Barely visible. Safe for testing.' },
  { value: 'medium', label: 'Medium', rate: '~15 units/s', blurb: 'Noticeable on weak clients.' },
  { value: 'high', label: 'High', rate: '~45 units/s', blurb: 'Heavy. Expect instability.' },
  { value: 'max', label: 'Max', rate: '~120 units/s', blurb: 'Aggressive. Use only on your own game.' },
];

const MODES: { value: LagMode; label: string }[] = [
  { value: 'mix', label: 'Mix · rejoin + answer + malformed' },
  { value: 'rejoin', label: 'Rejoin flood · reserve/join endpoint' },
  { value: 'answer', label: 'Answer flood · live answer channel' },
  { value: 'malformed', label: 'Malformed frames · parser stress' },
];

export function LagPanel({ engine, snap, adapter, cfg, setCfg, pin, notify }: Props) {
  const lag = snap.lag;
  const impactClass = lag.impact >= 70 ? 'hot' : lag.impact >= 35 ? 'warm' : 'cool';

  const start = async () => {
    if (!pin.trim()) {
      notify('Set a game PIN before starting the lag machine.', 'warn');
      return;
    }
    if (!cfg.acknowledged) {
      notify('Tick the safety acknowledgement first.', 'warn');
      return;
    }
    if (!adapter.caps.lag) {
      notify(`${adapter.name} has no lag-machine surface in this build.`, 'warn');
      return;
    }
    await engine.startLag({ ...cfg, acknowledged: true });
    notify(`Lag machine online · ${cfg.intensity} · ${cfg.mode}`, 'success');
  };

  const stop = async () => {
    await engine.stopLag();
    notify('Lag machine offline.', 'info');
  };

  return (
    <section className="panel lag-panel">
      <div className="panel-head">
        <div>
          <h2 className="panel-title">Lag Machine</h2>
          <p className="panel-sub">Rate-limited platform flooder · ticks at 10 Hz with backpressure</p>
        </div>
        <span className={`pill ${lag.running ? 'danger-pill' : ''}`}>
          {lag.running ? 'online' : 'offline'}
        </span>
      </div>

      <div className="safety">
        <strong>Safety gate.</strong> A lag machine generates real traffic against a third-party
        service. Use it only on a game you host or are explicitly authorised to test. Automated
        traffic can violate a platform’s terms of service, disturb other players’ games and get
        accounts or networks rate-limited. There is no stealth mode; the traffic comes from this
        browser.
      </div>

      <div className="intensity-grid">
        {INTENSITIES.map((i) => (
          <button
            key={i.value}
            type="button"
            className={`intensity ${cfg.intensity === i.value ? 'selected' : ''}`}
            onClick={() => setCfg((c) => ({ ...c, intensity: i.value }))}
            disabled={lag.running}
          >
            <span className="intensity-label">{i.label}</span>
            <span className="intensity-rate">{i.rate}</span>
            <span className="intensity-blurb">{i.blurb}</span>
          </button>
        ))}
      </div>

      <div className="form-grid">
        <label className="field span-2">
          <span>Flood mode</span>
          <select
            value={cfg.mode}
            onChange={(e) => setCfg((c) => ({ ...c, mode: e.target.value as LagMode }))}
            disabled={lag.running}
          >
            {MODES.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>

        <label className="field check-field span-2">
          <span>
            I host this game or have permission to test it, and I accept the safety warning above.
          </span>
          <input
            type="checkbox"
            checked={cfg.acknowledged}
            onChange={(e) => setCfg((c) => ({ ...c, acknowledged: e.target.checked }))}
            disabled={lag.running}
          />
        </label>
      </div>

      <div className="lag-stats">
        <div className="stat">
          <span className="stat-value">{lag.packetsPerSec}</span>
          <span className="stat-label">units / sec</span>
        </div>
        <div className="stat">
          <span className="stat-value">{lag.total}</span>
          <span className="stat-label">total sent</span>
        </div>
        <div className="stat">
          <span className="stat-value">{lag.intensity}</span>
          <span className="stat-label">intensity</span>
        </div>
        <div className="impact">
          <div className="impact-head">
            <span>Estimated impact</span>
            <span className={`mono impact-num ${impactClass}`}>{lag.impact}%</span>
          </div>
          <div className="meter">
            <span className={impactClass} style={{ width: `${lag.impact}%` }} />
          </div>
          <small className="hint">Heuristic from observed units/sec, not a measurement of the host.</small>
        </div>
      </div>

      <div className="action-row">
        <button
          type="button"
          className="btn danger"
          onClick={() => void start()}
          disabled={lag.running || !cfg.acknowledged || !adapter.caps.lag}
        >
          Start lag machine
        </button>
        <button type="button" className="btn" onClick={() => void stop()} disabled={!lag.running}>
          Stop
        </button>
        <span className="spacer" />
        <span className="hint">
          {adapter.caps.lag
            ? `${adapter.name} flooder available · ${adapter.origin}`
            : `${adapter.name} exposes no flood surface`}
        </span>
      </div>
    </section>
  );
}
