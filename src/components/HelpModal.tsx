import type { PlatformAdapter } from '../platforms/base';
import { HARD_BOT_LIMIT } from '../types';

interface Props {
  adapters: PlatformAdapter[];
  onClose: () => void;
}

export function HelpModal({ adapters, onClose }: Props) {
  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal modal-wide" role="dialog" aria-modal="true" aria-labelledby="help-title">
        <div className="modal-head">
          <div>
            <h2 id="help-title">QuizForge Help</h2>
            <p className="hint">
              Pure static client · {adapters.length} platform adapters · {HARD_BOT_LIMIT}-bot hard
              limit
            </p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close help">
            ✕
          </button>
        </div>

        <div className="modal-body">
          <section className="settings-section">
            <h3>Quick start</h3>
            <ol className="help-list">
              <li>
                Pick a platform tab. Each tab has its own engine, bot config, lag config and PIN, so
                sessions on different platforms do not collide.
              </li>
              <li>
                Enter the game PIN / join code and press <b>Load game</b>. If the platform publishes
                a question key, it appears in the Answer Extractor. If it does not, the panel says so
                instead of inventing answers.
              </li>
              <li>
                Choose a name mode, count and answer behavior in the Botter, then press{' '}
                <b>Start bots</b>. Joins run through a 6-worker pool with per-join jitter.
              </li>
              <li>
                Watch the live table and Session Console. <b>Pause</b> stops new joins and scheduled
                answers while keeping sessions open; <b>Stop</b> leaves where the platform supports
                it.
              </li>
              <li>
                Use <b>Export bots CSV</b> or <b>Export log</b> for a record of the run.
              </li>
            </ol>
          </section>

          <section className="settings-section">
            <h3>What each panel does</h3>
            <ul className="help-list">
              <li>
                <b>Answer Extractor</b> — resolved questions, extracted keys with a confidence
                score, manual broadcast, and auto-answer scheduling. Supports multiple choice, typed
                and image-question payloads when the adapter provides them.
              </li>
              <li>
                <b>Botter / Flooder</b> — up to {HARD_BOT_LIMIT} independent sessions, four name
                modes (realistic, prefix, numbered, bulk paste), join/answer jitter, silent/random/
                correct/wrong/custom answer modes, anti-kick rejoin, live statuses and CSV/log export.
              </li>
              <li>
                <b>Lag Machine</b> — rate-limited platform flooder with four intensities, four modes,
                a safety acknowledgement, live units/sec, total and an estimated-impact heuristic.
              </li>
              <li>
                <b>Utilities</b> — homoglyph nickname spoofer, score/instant-win, force-next, answer
                spam, cosmetic injection (Blooket), roster fetch, packet logging and anti-kick.
              </li>
              <li>
                <b>Session Console</b> — filterable log with raw packet rows, search, auto-scroll,
                clear and export.
              </li>
            </ul>
          </section>

          <section className="settings-section">
            <h3>Protocol coverage by platform</h3>
            <div className="protocol-table">
              {adapters.map((a) => (
                <div className="protocol-row" key={a.id}>
                  <div className="protocol-name">
                    <span className="platform-dot" style={{ background: a.color }} />
                    <b>{a.name}</b>
                  </div>
                  <div className="protocol-caps">
                    {Object.entries(a.caps)
                      .filter(([, on]) => on)
                      .map(([cap]) => (
                        <span className="cap cap-on" key={cap}>
                          {cap}
                        </span>
                      ))}
                    {Object.entries(a.caps)
                      .filter(([, on]) => !on)
                      .map(([cap]) => (
                        <span className="cap cap-off" key={cap}>
                          {cap}
                        </span>
                      ))}
                  </div>
                  <p className="protocol-note-text">{a.notes}</p>
                </div>
              ))}
            </div>
            <p className="hint">
              “Extract off” means the platform never sends a usable answer key to participants, so
              the adapter intentionally does not claim one. Every adapter is reverse-engineered
              against a live client and can break when that client ships an update.
            </p>
          </section>

          <section className="settings-section">
            <h3>Keyboard shortcuts</h3>
            <ul className="help-list">
              <li>
                <kbd>Space</kbd> — pause/resume the active bot session (ignored while typing).
              </li>
              <li>
                <kbd>Esc</kbd> — close the open modal or dismiss the current overlay.
              </li>
              <li>
                <kbd>⌘K</kbd> / <kbd>Ctrl K</kbd> — focus the PIN field for the active tab.
              </li>
            </ul>
          </section>

          <section className="settings-section">
            <h3>Troubleshooting</h3>
            <ul className="help-list">
              <li>
                <b>“Failed to fetch” / CORS errors</b> — normal for browser-only clients. Configure a
                CORS proxy in Settings. A proxy must forward the response body and any headers the
                adapter needs; Kahoot additionally needs{' '}
                <code>x-kahoot-session-token</code>.
              </li>
              <li>
                <b>WebSocket errors</b> — WebSockets are not proxyable from this app. Kahoot live
                sockets connect directly to <code>kahoot.it</code> and will only work where the
                origin/CSP permits it.
              </li>
              <li>
                <b>Challenge eval blocked</b> — Kahoot’s session challenge needs the{' '}
                <code>Function</code> constructor. A strict Content-Security-Policy blocks it; use a
                build/host without that restriction.
              </li>
              <li>
                <b>Join rejected</b> — check the PIN, whether the game is locked, duplicate names, or
                rate limiting. Increase join delays before retrying.
              </li>
              <li>
                <b>No answer key</b> — expected on Quizlet Live, Nearpod and Mentimeter. Their
                protocols do not push keys to participants. Use manual broadcast where the game
                accepts responses.
              </li>
            </ul>
          </section>

          <section className="settings-section warn-section">
            <h3>Acceptable use</h3>
            <p>
              QuizForge generates real sessions and real traffic. Use it only on games you host or
              are explicitly authorised to test. Automating a class quiz, disrupting another
              presenter’s game, or evading access controls can violate the platform’s terms and
              local law. The safety gate on the Lag Machine is a speed bump, not consent. You are
              responsible for what you point this at.
            </p>
          </section>
        </div>

        <div className="modal-foot">
          <span className="hint">
            No backend · no account · no telemetry. Settings and name lists stay in localStorage.
          </span>
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={onClose}>
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
