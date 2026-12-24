// Bu dosya, ayar okuyan diğer modüllerden ÖNCE yüklenmelidir (ESM import sırası).
// server.ts içinde ilk import olarak çağrılır; böylece .env değerleri modül
// seviyesinde okunan ayarlarda (OWNER_NUMBER, OLLAMA_BASE_URL vb.) da geçerli olur.
import dotenv from 'dotenv';

dotenv.config({ quiet: true });
