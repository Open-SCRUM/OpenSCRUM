import { z } from 'zod';

// In a browser, Zod would first test whether it may generate code with
// `Function`, which the app's Content-Security-Policy forbids (see Caddyfile),
// so every page logged a blocked script. It works just as well without, so it
// is told not to try. This must run before any schema is made, which is why
// index.ts imports this module first. On the server nothing changes.
if ('document' in globalThis) z.config({ jitless: true });
