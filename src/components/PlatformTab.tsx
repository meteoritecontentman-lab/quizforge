import type { BotEngine, EngineSnapshot } from '../core/botEngine';
import type { PlatformAdapter } from '../platforms/base';
import type { AppSettings, BotConfig, LagConfig } from '../types';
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

function Cap({ on, label }: { on: boolean; label: string }) {
  return <span className={`cap ${on ? 'cap-on' : 'cap-off'}`}>{label}</span>;
}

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
  return (
    <div className="platform-tab">
      <SessionBar
        engine={engine}
        snap={snap}
        adapter={adapter}
        pin={pin}
        setPin={setPin}
        notify={notify}
      />

      <div className="primary-grid">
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
      </div>

      <details className="more-tools">
        <summary>
          <span className="more-tools-title">More tools</span>
          <span className="hint">Lag machine · utilities · protocol notes · session console</span>
        </summary>

        <div className="protocol-note">
          <div className="protocol-text">{adapter.notes}</div>
          <div className="caps">
            <Cap on={adapter.caps.join} label="join" />
            <Cap on={adapter.caps.extract} label="extract" />
            <Cap on={adapter.caps.autoAnswer} label="auto-answer" />
            <Cap on={adapter.caps.manualAnswer} label="manual" />
            <Cap on={adapter.caps.lag} label="lag" />
            <Cap on={adapter.caps.cosmetic} label="cosmetic" />
            <Cap on={adapter.caps.scoreHack} label="score" />
          </div>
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
