// Minimal typings for the `process/browser` shim resolved by the Vite alias.
declare module 'process' {
  interface BrowserProcess {
    browser: boolean;
    env: Record<string, string | undefined>;
    argv: string[];
    version: string;
    versions: Record<string, string>;
    pid: number;
    platform: string;
    title: string;
    stdout: null;
    stderr: null;
    nextTick(fn: (...args: unknown[]) => void, ...args: unknown[]): void;
    cwd(): string;
    chdir(): void;
    umask(): number;
    on(): void;
    once(): void;
    off(): void;
    emit(): void;
    binding(): void;
    throwDeprecation?: boolean;
    traceDeprecation?: boolean;
    noDeprecation?: boolean;
  }
  const processShim: BrowserProcess;
  export default processShim;
}
