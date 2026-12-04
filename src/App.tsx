import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { adapters, adapterById } from './platforms';
import { BotEngine } from './core/botEngine';
import { loadSettings } from './core/storage';
import { setProxyBase } from './platforms/http';
import { DEFAULT_SETTINGS, HARD_BOT_LIMIT } from './types';
import type { AppSettings, BotConfig, LagConfig, PlatformId } from './types';
import { useToasts } from './hooks/useToasts';
import { ToastStack } from './components/ToastStack';
import { PlatformTab } from './components/PlatformTab';
import { StatusBar } from './components/StatusBar';
import { SettingsModal } from './components/SettingsModal';
import { HelpModal } from './components/HelpModal';

function makeConfig(settings: AppSettings): BotConfig {
  const ceiling = Math.min(HARD_BOT_LIMIT, Math.max(1, settings.maxBots));
  return {
    count: Math.min(50, ceiling),
    nameMode: 'random',
    prefix: 'guest',
    customNames: [],
    answerMode: 'correct',
    customDistribution: [
      { value: '0', weight: 3 },
      { value: '1', weight: 1 },
      { value: '2', weight: 1 },
      { value: '3', weight: 1 },
    ],
    joinDelayMin: settings.defaultJoinDelayMin,
    joinDelayMax: settings.defaultJoinDelayMax,
    answerDelayMin: settings.defaultAnswerDelayMin,
    answerDelayMax: settings.defaultAnswerDelayMax,
    antiKick: true,
  };
}

function makeLagConfig(): LagConfig {
  return { intensity: 'medium', mode: 'mix', acknowledged: false, independent: false };
}

function buildRecord<T>(factory: () => T): Record<PlatformId, T> {
  const out = {} as Record<PlatformId, T>;
  for (const a of adapters) out[a.id] = factory();
  return out;
}

function initialTab(): PlatformId {
  const hash = window.location.hash.replace(/^#\/?/, '').trim();
  return adapterById.has(hash as PlatformId) ? (hash as PlatformId) : 'kahoot';
}

export default function App() {
  const [settings, setSettings] = useState<AppSettings>(() => {
    const loaded = loadSettings();
    setProxyBase(loaded.corsProxy);
    return loaded;
  });
  const [activeId, setActiveId] = useState<PlatformId>(initialTab);
  const [configs, setConfigs] = useState<Record<PlatformId, BotConfig>>(() =>
    buildRecord(() => makeConfig(loadSettings())),
  );
  const [lagConfigs, setLagConfigs] = useState<Record<PlatformId, LagConfig>>(() =>
    buildRecord(makeLagConfig),
  );
  const [pins, setPins] = useState<Record<PlatformId, string>>(() => buildRecord(() => ''));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [relayDown, setRelayDown] = useState<string | null>(null);

  const enginesRef = useRef<Map<PlatformId, BotEngine> | null>(null);
  if (!enginesRef.current) {
    enginesRef.current = new Map(adapters.map((a) => [a.id, new BotEngine(a)]));
  }
  const engines = enginesRef.current;

  const adapter = adapterById.get(activeId) ?? adapters[0];
  const engine = engines.get(activeId) ?? engines.get(adapters[0].id)!;
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot);

  const { toasts, notify: pushToast, dismiss } = useToasts();
  const notify = useCallback(
    (msg: string, kind: Parameters<typeof pushToast>[1] = 'info') => {
      if (!settings.notifications) return;
      pushToast(msg, kind);
    },
    [pushToast, settings.notifications],
  );

  // Persist settings and keep the HTTP proxy in sync before any request.
  useEffect(() => {
    setProxyBase(settings.corsProxy);
    try {
      localStorage.setItem('quizforge.settings.v1', JSON.stringify(settings));
    } catch {
      /* storage unavailable — settings stay in memory */
    }
  }, [settings]);

  // One health check per proxy change. A dead relay should say so, not just
  // fail every platform with an opaque network error.
  useEffect(() => {
    const proxy = settings.corsProxy.trim();
    if (!proxy) {
      setRelayDown(null);
      return;
    }
    const target = 'https://hub.nearpod.com/session/ZZZZZ';
    const url = proxy.includes('{url}')
      ? proxy.replace('{url}', encodeURIComponent(target))
      : `${proxy.replace(/\/+$/, '')}/${target}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    fetch(url, { signal: controller.signal, credentials: 'include' })
      .then(async (res) => {
        const text = await res.text();
        const json = JSON.parse(text) as { error_code?: number };
        if (typeof json.error_code !== 'number') throw new Error('unexpected relay response');
        setRelayDown(null);
      })
      .catch(() => {
        setRelayDown('Redeploy the Worker or update Settings → CORS proxy.');
      })
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [settings.corsProxy]);

  useEffect(() => {
    for (const e of engines.values()) e.setPacketLogging(settings.packetLogging);
  }, [engines, settings.packetLogging]);

  // Keep the URL shareable: #kahoot / #blooket / ...
  useEffect(() => {
    const next = `#${activeId}`;
    if (window.location.hash !== next) {
      window.history.replaceState(null, '', next);
    }
  }, [activeId]);

  useEffect(() => {
    const onHash = () => {
      const id = window.location.hash.replace(/^#\/?/, '').trim();
      if (adapterById.has(id as PlatformId)) setActiveId(id as PlatformId);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const saveSettings = (next: AppSettings) => {
    setSettings(next);
    setConfigs((prev) => {
      const out = { ...prev };
      for (const a of adapters) {
        const cfg = prev[a.id];
        out[a.id] = {
          ...cfg,
          count: Math.min(cfg.count, next.maxBots, HARD_BOT_LIMIT),
          joinDelayMin: next.defaultJoinDelayMin,
          joinDelayMax: next.defaultJoinDelayMax,
          answerDelayMin: next.defaultAnswerDelayMin,
          answerDelayMax: next.defaultAnswerDelayMax,
        };
      }
      return out;
    });
  };

  const setCfg = useCallback(
    (updater: (c: BotConfig) => BotConfig) => {
      setConfigs((prev) => ({ ...prev, [activeId]: updater(prev[activeId]) }));
    },
    [activeId],
  );

  const setLagCfg = useCallback(
    (updater: (c: LagConfig) => LagConfig) => {
      setLagConfigs((prev) => ({ ...prev, [activeId]: updater(prev[activeId]) }));
    },
    [activeId],
  );

  const setPin = useCallback(
    (pin: string) => setPins((prev) => ({ ...prev, [activeId]: pin })),
    [activeId],
  );

  const setPacketLogging = useCallback((on: boolean) => {
    setSettings((s) => ({ ...s, packetLogging: on }));
    for (const e of engines.values()) e.setPacketLogging(on);
  }, [engines]);

  // Keyboard: Space pause/resume, Esc close, Cmd/Ctrl+K focus PIN.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);

      if (e.key === 'Escape') {
        setSettingsOpen(false);
        setHelpOpen(false);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const el = document.getElementById('pin-input') as HTMLInputElement | null;
        el?.focus();
        el?.select();
        return;
      }
      if (e.code === 'Space' && !typing && !settingsOpen && !helpOpen) {
        e.preventDefault();
        if (snap.running) {
          if (snap.paused) {
            engine.resume();
            notify('Bots resumed.', 'success');
          } else {
            engine.pause();
            notify('Bots paused.', 'info');
          }
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [engine, snap.running, snap.paused, settingsOpen, helpOpen, notify]);

  const runningCount = useMemo(
    () => adapters.filter((a) => engines.get(a.id)?.getSnapshot().running).length,
    [engines, snap.running, activeId],
  );

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <div className="brand-mark">QF</div>
          <div className="brand-text">
            <h1>QuizForge</h1>
            <span>quiz toolkit</span>
          </div>
        </div>

        <nav className="tabs" role="tablist" aria-label="Platforms">
          {adapters.map((a) => {
            const isActive = a.id === activeId;
            const live = engines.get(a.id)?.getSnapshot().running;
            return (
              <button
                key={a.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                className={`tab ${isActive ? 'active' : ''}`}
                style={isActive ? { borderColor: a.color } : undefined}
                onClick={() => setActiveId(a.id)}
                title={a.notes}
              >
                <span className="platform-dot small" style={{ background: a.color }} />
                {a.name}
                {live && <span className="tab-live" aria-label="session running" />}
              </button>
            );
          })}
        </nav>

        <div className="header-actions">
          <button type="button" className="btn ghost small" onClick={() => setHelpOpen(true)}>
            Help
          </button>
          <button type="button" className="btn ghost small" onClick={() => setSettingsOpen(true)}>
            Settings
          </button>
        </div>
      </header>

      {runningCount > 0 && (
        <div className="running-strip">
          <span className="conn-dot conn-connected" />
          {runningCount} platform session{runningCount === 1 ? '' : 's'} running in the background.
          Switching tabs does not stop them.
        </div>
      )}

      <main className="app-main">
        {(!settings.corsProxy.trim() || relayDown) && (
          <div className={`setup-banner ${relayDown ? 'setup-banner-error' : ''}`}>
            <div>
              {relayDown ? (
                <>
                  <strong>Relay unreachable.</strong> {relayDown}
                </>
              ) : (
                <>
                  <strong>One-time setup:</strong> live quizzes need a CORS relay. Deploy the
                  included Worker once, then paste its URL here.
                </>
              )}
            </div>
            <div className="setup-actions">
              <a
                className="btn ghost small"
                href="https://deploy.workers.cloudflare.com/?url=https://github.com/meteoritecontentman-lab/quizforge"
                target="_blank"
                rel="noreferrer"
              >
                Deploy relay
              </a>
              <a
                className="btn ghost small"
                href="https://github.com/meteoritecontentman-lab/quizforge/blob/main/relay/README.md"
                target="_blank"
                rel="noreferrer"
              >
                Setup guide
              </a>
              <button
                type="button"
                className="btn primary small"
                onClick={() => setSettingsOpen(true)}
              >
                Set proxy
              </button>
            </div>
          </div>
        )}
        <PlatformTab
          key={activeId}
          engine={engine}
          snap={snap}
          adapter={adapter}
          settings={settings}
          cfg={configs[activeId]}
          setCfg={setCfg}
          lagCfg={lagConfigs[activeId]}
          setLagCfg={setLagCfg}
          pin={pins[activeId]}
          setPin={setPin}
          notify={notify}
          packetLogging={settings.packetLogging}
          setPacketLogging={setPacketLogging}
        />
      </main>

      <StatusBar
        snap={snap}
        adapter={adapter}
        proxySet={settings.corsProxy.trim().length > 0}
        onSettings={() => setSettingsOpen(true)}
      />

      <ToastStack toasts={toasts} onDismiss={dismiss} />

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          onSave={saveSettings}
          onClose={() => setSettingsOpen(false)}
          notify={notify}
        />
      )}

      {helpOpen && <HelpModal adapters={adapters} onClose={() => setHelpOpen(false)} />}

      <span className="sr-only" aria-live="polite">
        {snap.running ? `${snap.bots.length} bots on ${adapter.name}` : 'idle'}
      </span>
    </div>
  );
}

export { DEFAULT_SETTINGS };
