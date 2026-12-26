// This file must be loaded BEFORE other modules that read settings (ESM import order).
// It is imported first in server.ts, so .env values
// also apply to settings read at module level (OWNER_NUMBER, OLLAMA_BASE_URL, etc.).
import dotenv from 'dotenv';

dotenv.config({ quiet: true });
