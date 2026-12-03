// The Gimkit adapter bundles StegCloak -> lzutf8 -> readable-stream, which
// reference the Node `process` and `Buffer` globals at module scope. Vite's
// `buffer`/`process` aliases only rewrite explicit imports, so install both
// shims globally before any other module is evaluated.
import processShim from 'process';
import { Buffer as BufferShim } from 'buffer';

interface NodeGlobals {
  process?: unknown;
  Buffer?: unknown;
}

const globalScope = globalThis as unknown as NodeGlobals;

if (typeof globalScope.process === 'undefined') {
  globalScope.process = processShim;
}

if (typeof globalScope.Buffer === 'undefined') {
  globalScope.Buffer = BufferShim;
}
