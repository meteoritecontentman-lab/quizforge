// Lag machine. Fires platform-specific flood units at a controlled rate.
// The rate is per-second and the loop ticks at 10 Hz so the UI thread and the
// network stack both stay responsive. Memory is bounded by the flooder's own
// socket/request cap.

import type { PlatformAdapter, Flooder } from '../platforms/base';
import type { LagConfig, LagIntensity, LagMode } from '../types';
import { logger } from './logger';

const RATE: Record<LagIntensity, number> = {
  low: 4,
  medium: 15,
  high: 45,
  max: 120,
};

const TICK_MS = 100;

export interface LagSnapshot {
  running: boolean;
  intensity: LagIntensity;
  mode: LagMode;
  packetsPerSec: number;
  total: number;
  impact: number; // 0..100 heuristic
}

export class LagMachine {
  private flooder: Flooder | null = null;
  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private ppsTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private intensity: LagIntensity = 'medium';
  private mode: LagMode = 'mix';
  private total = 0;
  private windowCount = 0;
  private pps = 0;
  private inFlight = 0;
  onChange?: () => void;

  constructor(private readonly adapter: PlatformAdapter) {}

  getSnapshot(): LagSnapshot {
    return {
      running: this.running,
      intensity: this.intensity,
      mode: this.mode,
      packetsPerSec: this.pps,
      total: this.total,
      impact: Math.min(100, Math.round(this.pps * 1.35)),
    };
  }

  async start(pin: string, config: LagConfig): Promise<void> {
    if (!this.adapter.caps.lag) {
      logger.warn(this.adapter.name, 'lag machine refused: adapter does not expose a flood surface');
      return;
    }
    await this.stop();
    this.intensity = config.intensity;
    this.mode = config.mode;
    this.total = 0;
    this.pps = 0;
    this.windowCount = 0;

    try {
      this.flooder = await this.adapter.createFlooder(pin, config.mode, (level, msg) =>
        logger.log(level, this.adapter.name, msg),
      );
    } catch (err) {
      logger.error(this.adapter.name, `lag machine could not start: ${(err as Error).message}`);
      return;
    }

    this.running = true;
    const perSecond = RATE[config.intensity];
    const perTick = Math.max(1, Math.round((perSecond * TICK_MS) / 1000));

    this.tickTimer = setInterval(() => {
      if (!this.running) return;
      if (this.inFlight > perTick * 4) return; // don't pile up under backpressure
      this.inFlight += perTick;
      const jobs = Array.from({ length: perTick }, () => this.flooder!.burst());
      void Promise.allSettled(jobs).then((results) => {
        let sent = 0;
        for (const r of results) if (r.status === 'fulfilled') sent += r.value;
        this.total += sent;
        this.windowCount += sent;
        this.inFlight -= perTick;
      });
    }, TICK_MS);

    this.ppsTimer = setInterval(() => {
      this.pps = this.windowCount;
      this.windowCount = 0;
      this.onChange?.();
    }, 1000);

    logger.success(
      this.adapter.name,
      `lag machine online · ${config.intensity} · ${config.mode} · ~${perSecond} units/s`,
    );
    this.onChange?.();
  }

  async stop(): Promise<void> {
    const wasRunning = this.running;
    this.running = false;
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.ppsTimer) clearInterval(this.ppsTimer);
    this.tickTimer = null;
    this.ppsTimer = null;
    this.pps = 0;
    try {
      this.flooder?.dispose();
    } catch {
      /* ignore */
    }
    this.flooder = null;
    if (wasRunning) logger.info(this.adapter.name, 'lag machine offline');
    this.onChange?.();
  }
}
