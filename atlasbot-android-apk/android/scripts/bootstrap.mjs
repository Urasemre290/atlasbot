// Entry point used by the Android app. Sets the working directory to the folder that
// holds this file (data/, dist/ and .wa_auth/ are resolved from the working directory),
// then starts the bundled server.
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
await import('./server.mjs');
