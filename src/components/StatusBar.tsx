import type { EngineSnapshot } from '../core/botEngine';
import type { PlatformAdapter } from '../platforms/base';

interface Props {
  snap: EngineSnapshot;
  adapter: PlatformAdapter;
  proxySet: boolean;
  onSettings: () => void;
}

export function StatusBar({ snap, adapter, proxySet, onSettings }: Props) {
  const live = snap.bots.filter((b) => b.status === 'joined' || b.status === 'answering').length;
  const errors = snap.bots.filter((b) => b.status === 'error' || b.status === 'kicked').length;
  const connection = live > 0 ? (snap.paused ? 'paused' : 'connected') : snap.running ? 'connecting' : 'idle';
  const lag = snap.lag;

  return (
    <footer className="status-bar">
      <div className="status-group">
        <span className={`conn-dot conn-${connection}`} />
        <span className="status-label">{connection}</span>
        <span className="status-sep" />
        <span className="platform-dot small" style={{ background: adapter.color }} />
        <span>{adapter.name}</span>
      </div>

      <div className="status-group">
        <span className="status-label">bots</span>
        <span className="mono">
          {live}/{snap.bots.length}
        </span>
        {errors > 0 && <span className="status-error">{errors} err</span>}
      </div>

      <div className="status-group">
        <span className="status-label">PIN</span>
        <span className="mono">{snap.pin || '—'}</span>
      </div>

      <div className="status-group">
        <span className="status-label">lag</span>
        <span className={`mono ${lag.running ? 'status-hot' : ''}`}>
          {lag.running ? `${lag.packetsPerSec}/s · ${lag.intensity}` : 'off'}
        </span>
      </div>

      <span className="spacer" />

      <div className="status-group">
        <span className="status-label">proxy</span>
        <span className={`mono ${proxySet ? '' : 'dim'}`}>{proxySet ? 'set' : 'none'}</span>
      </div>

      {!proxySet && (
        <button type="button" className="status-btn status-btn-warn" onClick={onSettings}>
          Set proxy
        </button>
      )}
    </footer>
  );
}
