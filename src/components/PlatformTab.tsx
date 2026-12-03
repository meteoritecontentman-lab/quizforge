import type { BotEngine, EngineSnapshot } from '../core/botEngine';
import type { PlatformAdapter } from '../platforms/base';
import type { AppSettings, BotConfig, Capabilities, LagConfig, PlatformId } from '../types';
import type { ToastKind } from '../hooks/useToasts';
import { AnswerPanel } from './AnswerPanel';
import { BotterPanel } from './BotterPanel';
import { LagPanel } from './LagPanel';
import { UtilitiesPanel } from './UtilitiesPanel';
import { ConsolePanel } from './ConsolePanel';
import { SessionBar } from './SessionBar';

interface Props {
  engine: BotEngine;
  snap: EngineSnapshot;
  adapter: PlatformAdapter;
  settings: AppSettings;
  cfg: BotConfig;
  setCfg: (updater: (c: BotConfig) => BotConfig) => void;
  lagCfg: LagConfig;
  setLagCfg: (updater: (c: LagConfig) => LagConfig) => void;
  pin: string;
  setPin: (pin: string) => void;
  notify: (msg: string, kind?: ToastKind) => void;
  packetLogging: boolean;
  setPacketLogging: (on: boolean) => void;
}

const TAGLINES: Record<PlatformId, string> = {
  kahoot: 'Join a game, pull live answers and manage your bots.',
  blooket: 'Join a game, manage bots and write score or blook values.',
  quizlet: 'Scrape real term pairs from a numeric Quizlet set or set URL.',
  gimkit: 'Join a Blueboat room, follow the questions and submit answers.',
  quizizz: 'Extract question keys and manage a Quizizz session.',
  nearpod: 'Join a live lesson and manage participant sessions.',
  mentimeter: 'Submit audience responses to a Mentimeter vote id.',
};

const FEATURES: { key: keyof Capabilities; label: string }[] = [
  { key: 'extract', label: 'Answers' },
  { key: 'join', label: 'Bots' },
  { key: 'autoAnswer', label: 'Auto answer' },
  { key: 'manualAnswer', label: 'Manual answer' },
  { key: 'lag', label: 'Lag machine' },
  { key: 'cosmetic', label: 'Cosmetics' },
  { key: 'scoreHack', label: 'Score' },
];

export function PlatformTab({
  engine,
  snap,
  adapter,
  settings,
  cfg,
  setCfg,
  lagCfg,
  setLagCfg,
  pin,
  setPin,
  notify,
  packetLogging,
  setPacketLogging,
}: Props) {
  const on = FEATURES.filter((f) => adapter.caps[f.key]);
  const off = FEATURES.filter((f) => !adapter.caps[f.key]);

  return (
    <div className="platform-tab">
      <section className="hero">
        <div className="hero-badge" style={{ background: adapter.color }}>
          {adapter.name.slice(0, 1)}
        </div>
        <div className="hero-copy">
          <h1>{adapter.name}</h1>
          <p>{TAGLINES[adapter.id]}</p>
        </div>
      </section>

      <div className="feature-chips">
        {on.map((f) => (
          <span key={f.key} className="feature-chip">
            <span className="feature-check">✓</span>
            {f.label}
          </span>
        ))}
        {off.length > 0 && (
          <span className="feature-off">Not available: {off.map((f) => f.label).join(', ')}</span>
        )}
      </div>

      <SessionBar
        engine={engine}
        snap={snap}
        adapter={adapter}
        pin={pin}
        setPin={setPin}
        notify={notify}
      />

      <AnswerPanel
        engine={engine}
        snap={snap}
        adapter={adapter}
        cfg={cfg}
        setCfg={setCfg}
        notify={notify}
      />

      <BotterPanel
        engine={engine}
        snap={snap}
        adapter={adapter}
        settings={settings}
        cfg={cfg}
        setCfg={setCfg}
        pin={pin}
        notify={notify}
      />

      <details className="more-tools">
        <summary>
          <span className="more-tools-title">More tools</span>
          <span className="hint">Lag machine · utilities · protocol notes · session log</span>
        </summary>

        <div className="protocol-note">
          <div className="protocol-text">{adapter.notes}</div>
        </div>

        <div className="tools-grid">
          <LagPanel
            engine={engine}
            snap={snap}
            adapter={adapter}
            cfg={lagCfg}
            setCfg={setLagCfg}
            pin={pin}
            notify={notify}
          />
          <UtilitiesPanel
            engine={engine}
            snap={snap}
            adapter={adapter}
            cfg={cfg}
            setCfg={setCfg}
            notify={notify}
            packetLogging={packetLogging}
            setPacketLogging={setPacketLogging}
          />
        </div>

        <ConsolePanel notify={notify} />
      </details>
    </div>
  );
}
