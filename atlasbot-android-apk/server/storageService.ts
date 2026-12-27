import {
  deleteAllChatMedia,
  deleteChatMediaFiles,
  deleteChatMediaForChat,
  listAllChatMedia,
} from './mediaStore.ts';
import { recoverLegacyLogText, resolveLogText, st, type LogText } from './i18n.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AIPersonality,
  AIProviderId,
  AppConfig,
  AuditLogEntry,
  ChatMemoryMessage,
  ContactItem,
  MemoryChatSummary,
  MemoryStats,
  ProviderKeyStatus,
  SafeAppConfig,
} from './types.ts';

export const PROVIDER_PRESETS: Record<
  AIProviderId,
  {
    label: string;
    baseUrl: string;
    defaultModel: string;
    requiresKey: boolean;
    keyUrl: string;
    isLocal?: boolean;
    models: string[];
  }
> = {
  gemini: {
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    defaultModel: '',
    requiresKey: true,
    keyUrl: 'https://aistudio.google.com/app/apikey',
    models: [],
  },
  openai: {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: '',
    requiresKey: true,
    keyUrl: 'https://platform.openai.com/api-keys',
    models: [],
  },
  groq: {
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: '',
    requiresKey: true,
    keyUrl: 'https://console.groq.com/keys',
    models: [],
  },
  openrouter: {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: '',
    requiresKey: true,
    keyUrl: 'https://openrouter.ai/keys',
    models: [],
  },
  deepseek: {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: '',
    requiresKey: true,
    keyUrl: 'https://platform.deepseek.com/api_keys',
    models: [],
  },
  claude: {
    label: 'Anthropic Claude',
    // Claude API's OpenAI SDK-compatible endpoint (Anthropic: a layer for testing/comparison purposes).
    baseUrl: 'https://api.anthropic.com/v1/',
    defaultModel: '',
    requiresKey: true,
    keyUrl: 'https://platform.claude.com/keys/api-keys',
    models: [],
  },
  ollama: {
    get label() {
      return st('providerOllama');
    },
    baseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1',
    defaultModel: '',
    requiresKey: false,
    keyUrl: 'https://ollama.com',
    isLocal: true,
    models: [],
  },
  custom: {
    get label() {
      return st('providerCustom');
    },
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: '',
    // Most local/custom endpoints (LM Studio, vLLM, etc.) do not require a key; if there is no key, the request is sent without one.
    requiresKey: false,
    keyUrl: '',
    models: [],
  },
};

const DATA_DIR = path.resolve(process.cwd(), 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const WHITELIST_FILE = path.join(DATA_DIR, 'whitelist.json');
const CONTACTS_FILE = path.join(DATA_DIR, 'contacts.json');
const LOGS_FILE = path.join(DATA_DIR, 'logs.json');
const MEMORY_FILE = path.join(DATA_DIR, 'memory.json');
const MEMORY_META_FILE = path.join(DATA_DIR, 'memory_meta.json');

const VALID_PERSONALITIES: ReadonlySet<AIPersonality> = new Set([
  'friendly',
  'professional',
  'concise',
  'witty',
]);

// The personality text is written by the user; it is empty by default.
const DEFAULT_SYSTEM_PROMPT = '';

const DEFAULT_BOT_NAME = 'Atlas';

// For some model families, correct capitalization is used instead of a raw first-letter transformation.
const BOT_NAME_OVERRIDES: Record<string, string> = {
  gpt: 'GPT',
  deepseek: 'DeepSeek',
};

function cleanBotName(raw: string): string {
  return raw.trim().replace(/^@+/, '').slice(0, 32);
}

/**
 * Derives the call name from the selected model: "gemini-2.5-flash" → "Gemini",
 * "anthropic/claude-sonnet-4-6" → "Claude", "gpt-4o" → "GPT".
 */
export function botNameForModel(model: string): string {
  const cleaned = model.trim().replace(/^models\//i, '');
  const last = cleaned.split('/').pop() || '';
  const match = /^[a-z][a-z0-9]*/i.exec(last);
  if (!match) return DEFAULT_BOT_NAME;
  const key = match[0].toLowerCase();
  if (BOT_NAME_OVERRIDES[key]) return BOT_NAME_OVERRIDES[key];
  return key.charAt(0).toUpperCase() + key.slice(1);
}

/** Reads the saved call name. Older versions always saved a name; a name other than the default belongs to the user. */
function readStoredBotName(stored: Partial<AppConfig>): { name: string; custom: boolean } {
  const name = typeof stored.botName === 'string' ? cleanBotName(stored.botName) : '';
  if (!name) return { name: '', custom: false };
  if (stored.botNameCustom === true) return { name, custom: true };
  if (stored.botNameCustom === undefined && name !== DEFAULT_BOT_NAME) return { name, custom: true };
  return { name: '', custom: false };
}

const DEFAULT_CONFIG: AppConfig = {
  provider: 'gemini',
  baseUrl: PROVIDER_PRESETS.gemini.baseUrl,
  apiKey: '',
  apiKeys: {},
  tavilySearchApiKey: '',
  uiLanguage: '',
  model: PROVIDER_PRESETS.gemini.defaultModel,
  imageModel: '',
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  whitelistMode: true,
  selfChatEnabled: false,
  // The owner number is entered only in the panel; it is not auto-filled from an environment variable.
  ownerNumber: '',
  sendCooldownMs: 4000,
  allowLocalEndpoint: false,
  botActive: true,
  requireOwnApiKey: false,
  botName: DEFAULT_BOT_NAME,
  botNameCustom: false,
  autoReplyEnabled: true,
  autoReplyGroups: true,
  autoReplyContacts: true,
  replyToAllMessages: false,
  voiceRepliesEnabled: true,
  memoryEnabled: true,
  memoryLimit: 20,
  memoryStoreLimit: 0,
  personality: 'friendly',
};

function ensureDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

// Parsed JSON cache: if the file has not changed (mtime + size), it is not re-read or re-parsed.
const jsonCache = new Map<string, { mtimeMs: number; size: number; value: unknown }>();

function atomicWriteJson(filePath: string, data: unknown): void {
  ensureDir(path.dirname(filePath));
  const resolved = path.resolve(filePath);
  if (!resolved.startsWith(DATA_DIR + path.sep)) {
    throw new Error(st('invalidDataPath'));
  }
  const tmpPath = `${resolved}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmpPath, resolved);
  jsonCache.delete(resolved);
}

function readJsonOrInit<T>(filePath: string, fallback: T): T {
  ensureDir(DATA_DIR);
  if (!fs.existsSync(filePath)) {
    atomicWriteJson(filePath, fallback);
    return fallback;
  }
  try {
    const resolved = path.resolve(filePath);
    const stat = fs.statSync(resolved);
    const cached = jsonCache.get(resolved);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      return cached.value as T;
    }
    const raw = fs.readFileSync(resolved, 'utf8');
    const value = JSON.parse(raw) as T;
    jsonCache.set(resolved, { mtimeMs: stat.mtimeMs, size: stat.size, value });
    return value;
  } catch {
    // Back up a corrupt file instead of silently deleting it (to avoid data loss).
    try {
      fs.renameSync(filePath, `${filePath}.corrupt-${Date.now()}`);
    } catch {
      // if the backup fails, the new file is still created
    }
    atomicWriteJson(filePath, fallback);
    return fallback;
  }
}

export function initStorage(): void {
  ensureDir(DATA_DIR);
  readJsonOrInit<AppConfig>(CONFIG_FILE, DEFAULT_CONFIG);
  readJsonOrInit<string[]>(WHITELIST_FILE, []);
  readJsonOrInit<ContactItem[]>(CONTACTS_FILE, []);
  readJsonOrInit<AuditLogEntry[]>(LOGS_FILE, []);
  readJsonOrInit<StoredMemoryStore>(MEMORY_FILE, {});
  readJsonOrInit<StoredMemoryMetaStore>(MEMORY_META_FILE, {});
}

export function normalizeTurkish(value: string): string {
  return value
    .replace(/İ/g, 'i')
    .replace(/I/g, 'i')
    .toLowerCase()
    .replace(/ı/g, 'i')
    .replace(/ş/g, 's')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

export function normalizePhone(raw: string): string {
  return raw.replace(/[^\d]/g, '');
}

export function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••••••••';
  return `${trimmed.slice(0, 6)}••••••••••${trimmed.slice(-2)}`;
}

/**
 * Cleans a pasted key: removes spaces, surrounding quotes and the "Bearer " prefix.
 * (Common with keys copied from a .env file or documentation.)
 */
export function cleanApiKey(raw: string): string {
  return raw
    .trim()
    .replace(/^export\s+[A-Z_]+=/, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/^bearer\s+/i, '')
    .trim();
}

export function getEnvApiKeyForProvider(provider: AIProviderId): string {
  const clean = (v?: string) => {
    const t = cleanApiKey(v || '');
    if (!t || t.startsWith('MY_')) return '';
    return t;
  };
  switch (provider) {
    case 'gemini':
      return clean(process.env.GEMINI_API_KEY);
    case 'openai':
      return clean(process.env.OPENAI_API_KEY);
    case 'groq':
      return clean(process.env.GROQ_API_KEY);
    case 'openrouter':
      return clean(process.env.OPENROUTER_API_KEY);
    case 'deepseek':
      return clean(process.env.DEEPSEEK_API_KEY);
    case 'claude':
      return clean(process.env.ANTHROPIC_API_KEY);
    default:
      return '';
  }
}

function sanitizeApiKeys(raw: unknown): Partial<Record<AIProviderId, string>> {
  const result: Partial<Record<AIProviderId, string>> = {};
  if (!raw || typeof raw !== 'object') return result;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (id in PROVIDER_PRESETS && typeof value === 'string' && value.trim()) {
      result[id as AIProviderId] = value.trim();
    }
  }
  return result;
}

export function getConfig(): AppConfig {
  const stored = readJsonOrInit<Partial<AppConfig>>(CONFIG_FILE, DEFAULT_CONFIG);
  const provider: AIProviderId =
    stored.provider && stored.provider in PROVIDER_PRESETS
      ? stored.provider
      : DEFAULT_CONFIG.provider;
  const apiKeys = sanitizeApiKeys(stored.apiKeys);
  // Older versions stored a single key; fall back to it only if the new field is missing.
  if (!stored.apiKeys && typeof stored.apiKey === 'string' && stored.apiKey.trim()) {
    apiKeys[provider] = stored.apiKey.trim();
  }
  const botNameState = readStoredBotName(stored);
  const effectiveModel =
    typeof stored.model === 'string' ? stored.model.trim() : PROVIDER_PRESETS[provider].defaultModel;
  return {
    ...DEFAULT_CONFIG,
    ...stored,
    provider,
    baseUrl:
      typeof stored.baseUrl === 'string' && stored.baseUrl.trim()
        ? stored.baseUrl.trim()
        : PROVIDER_PRESETS[provider].baseUrl,
    model:
      typeof stored.model === 'string'
        ? stored.model.trim()
        : PROVIDER_PRESETS[provider].defaultModel,
    imageModel: typeof stored.imageModel === 'string' ? stored.imageModel.trim() : '',
    apiKeys,
    apiKey: apiKeys[provider] || '',
    systemPrompt: typeof stored.systemPrompt === 'string' ? stored.systemPrompt : DEFAULT_SYSTEM_PROMPT,
    whitelistMode: typeof stored.whitelistMode === 'boolean' ? stored.whitelistMode : true,
    selfChatEnabled: typeof stored.selfChatEnabled === 'boolean' ? stored.selfChatEnabled : false,
    ownerNumber:
      typeof stored.ownerNumber === 'string'
        ? normalizePhone(stored.ownerNumber)
        : DEFAULT_CONFIG.ownerNumber,
    sendCooldownMs:
      typeof stored.sendCooldownMs === 'number' && stored.sendCooldownMs >= 1000
        ? Math.min(Math.round(stored.sendCooldownMs), 60000)
        : DEFAULT_CONFIG.sendCooldownMs,
    allowLocalEndpoint:
      typeof stored.allowLocalEndpoint === 'boolean'
        ? stored.allowLocalEndpoint
        : provider === 'ollama',
    botActive: typeof stored.botActive === 'boolean' ? stored.botActive : true,
    requireOwnApiKey:
      typeof stored.requireOwnApiKey === 'boolean' ? stored.requireOwnApiKey : false,
    botName: botNameState.custom ? botNameState.name : botNameForModel(effectiveModel),
    botNameCustom: botNameState.custom,
    tavilySearchApiKey:
      typeof stored.tavilySearchApiKey === 'string' ? stored.tavilySearchApiKey.trim() : '',
    autoReplyEnabled:
      typeof stored.autoReplyEnabled === 'boolean' ? stored.autoReplyEnabled : true,
    autoReplyGroups:
      typeof stored.autoReplyGroups === 'boolean' ? stored.autoReplyGroups : true,
    autoReplyContacts:
      typeof stored.autoReplyContacts === 'boolean' ? stored.autoReplyContacts : true,
    replyToAllMessages:
      typeof stored.replyToAllMessages === 'boolean' ? stored.replyToAllMessages : false,
    voiceRepliesEnabled:
      typeof stored.voiceRepliesEnabled === 'boolean' ? stored.voiceRepliesEnabled : true,
    memoryEnabled: typeof stored.memoryEnabled === 'boolean' ? stored.memoryEnabled : true,
    memoryStoreLimit:
      typeof stored.memoryStoreLimit === 'number' && Number.isFinite(stored.memoryStoreLimit)
        ? Math.max(0, Math.min(Math.round(stored.memoryStoreLimit), MEMORY_STORE_LIMIT_MAX))
        : DEFAULT_CONFIG.memoryStoreLimit,
    memoryLimit:
      typeof stored.memoryLimit === 'number' && Number.isFinite(stored.memoryLimit)
        ? Math.max(0, Math.min(Math.round(stored.memoryLimit), MEMORY_LIMIT_MAX))
        : DEFAULT_CONFIG.memoryLimit,
    personality:
      typeof stored.personality === 'string' &&
      VALID_PERSONALITIES.has(stored.personality as AIPersonality)
        ? (stored.personality as AIPersonality)
        : DEFAULT_CONFIG.personality,
  };
}

// The wait time applies only when "Owner lock" (Self-Chat) is on.
// When it is off, replies are sent immediately without waiting.
export function getEffectiveCooldownMs(config: Pick<AppConfig, 'selfChatEnabled' | 'sendCooldownMs'>): number {
  return config.selfChatEnabled ? config.sendCooldownMs : 0;
}

export type ApiKeyResolution = { key: string; source: 'custom' | 'env' | 'none' };

// Resolves a specific provider's key: first the key saved for that provider, then the environment variable.
export function getApiKeyForProvider(config: AppConfig, provider: AIProviderId): ApiKeyResolution {
  const typed = cleanApiKey(config.apiKeys?.[provider] || '');
  if (typed) {
    return { key: typed, source: 'custom' };
  }
  if (!config.requireOwnApiKey) {
    const envKey = getEnvApiKeyForProvider(provider);
    if (envKey) {
      return { key: envKey, source: 'env' };
    }
  }
  if (provider === 'ollama') {
    return { key: 'ollama', source: 'none' };
  }
  return { key: '', source: 'none' };
}

// Key of the active provider.
export function getEffectiveApiKey(config: AppConfig): ApiKeyResolution {
  return getApiKeyForProvider(config, config.provider);
}

function buildProviderKeyStatus(config: AppConfig): Record<AIProviderId, ProviderKeyStatus> {
  const result = {} as Record<AIProviderId, ProviderKeyStatus>;
  for (const id of Object.keys(PROVIDER_PRESETS) as AIProviderId[]) {
    const resolved = getApiKeyForProvider(config, id);
    const hasKey = resolved.source !== 'none';
    result[id] = {
      hasKey,
      masked: hasKey ? maskApiKey(resolved.key) : '',
      source: resolved.source,
    };
  }
  return result;
}

export function getSafeConfig(): SafeAppConfig {
  const config = getConfig();
  const effective = getEffectiveApiKey(config);
  const hasRealKey = effective.source !== 'none';
  const tavilyKey = getTavilySearchKey();
  return {
    provider: config.provider,
    baseUrl: config.baseUrl,
    hasApiKey: hasRealKey,
    maskedApiKey: hasRealKey ? maskApiKey(effective.key) : '',
    apiKeySource: effective.source,
    model: config.model,
    imageModel: config.imageModel,
    systemPrompt: config.systemPrompt,
    whitelistMode: config.whitelistMode,
    selfChatEnabled: config.selfChatEnabled,
    ownerNumber: config.ownerNumber,
    sendCooldownMs: config.sendCooldownMs,
    allowLocalEndpoint: config.allowLocalEndpoint,
    botActive: config.botActive,
    requireOwnApiKey: config.requireOwnApiKey,
    botName: config.botName,
    autoReplyEnabled: config.autoReplyEnabled,
    autoReplyGroups: config.autoReplyGroups,
    autoReplyContacts: config.autoReplyContacts,
    replyToAllMessages: config.replyToAllMessages,
    voiceRepliesEnabled: config.voiceRepliesEnabled,
    memoryEnabled: config.memoryEnabled,
    memoryLimit: config.memoryLimit,
    memoryStoreLimit: config.memoryStoreLimit,
    personality: config.personality,
    hasTavilySearchKey: tavilyKey.key.length > 0,
    maskedTavilySearchKey: tavilyKey.key ? maskApiKey(tavilyKey.key) : '',
    tavilySearchKeySource: tavilyKey.source,
    providerKeys: buildProviderKeyStatus(config),
  };
}

// The Tavily key is taken first from the value saved in the panel, otherwise from the TAVILY_API_KEY environment variable.
export function getTavilySearchKey(): { key: string; source: 'custom' | 'env' | 'none' } {
  const custom = getConfig().tavilySearchApiKey;
  if (custom) return { key: custom, source: 'custom' };
  const env = (process.env.TAVILY_API_KEY || '').trim();
  if (env) return { key: env, source: 'env' };
  return { key: '', source: 'none' };
}

const DASHBOARD_HOST_HINTS: Array<{ match: (host: string, pathname: string) => boolean; apiUrl: string; label: string }> = [
  {
    match: (host) => host === 'aistudio.google.com' || host === 'makersuite.google.com',
    apiUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    label: 'Google Gemini',
  },
  {
    match: (host) => host === 'platform.openai.com',
    apiUrl: 'https://api.openai.com/v1',
    label: 'OpenAI',
  },
  {
    match: (host) => host === 'console.groq.com',
    apiUrl: 'https://api.groq.com/openai/v1',
    label: 'Groq',
  },
  {
    match: (host, pathname) => host === 'openrouter.ai' && /^\/(keys|settings|models)/i.test(pathname),
    apiUrl: 'https://openrouter.ai/api/v1',
    label: 'OpenRouter',
  },
  {
    match: (host) => host === 'platform.deepseek.com',
    apiUrl: 'https://api.deepseek.com',
    label: 'DeepSeek',
  },
  {
    match: (host) => host === 'platform.claude.com' || host === 'console.anthropic.com',
    apiUrl: 'https://api.anthropic.com/v1/',
    label: 'Anthropic Claude',
  },
];

/**
 * If the user pastes a full endpoint (".../v1/chat/completions") the SDK adds the path a second time and a 404 results.
 * For this reason the trailing "/chat/completions" part is removed automatically.
 */
export function stripCompletionsSuffix(rawUrl: string): string {
  return rawUrl.trim().replace(/\/chat\/completions\/?$/i, '');
}

export function validateEndpointUrl(rawUrl: string, allowLocal: boolean): { ok: boolean; error?: string; url?: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: st('invalidBaseUrl') };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: st('onlyHttp') };
  }

  const host = parsed.hostname.toLowerCase();

  const dashboardHit = DASHBOARD_HOST_HINTS.find((h) => h.match(host, parsed.pathname));
  if (dashboardHit) {
    return {
      ok: false,
      error: st('dashboardUrlHint', { label: dashboardHit.label, apiUrl: dashboardHit.apiUrl }),
    };
  }

  // Always block cloud metadata and link-local addresses
  if (host === '169.254.169.254' || host.startsWith('169.254.') || host === 'metadata.google.internal') {
    return { ok: false, error: st('ipBlocked') };
  }

  // host.docker.internal: the address used to reach host services (Ollama) from the container.
  const isLoopback =
    host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'host.docker.internal';
  if (isLoopback) {
    if (!allowLocal) {
      return {
        ok: false,
        error: st('localNeedsPermit'),
      };
    }
    return { ok: true, url: parsed.toString() };
  }

  if (/^0\./.test(host)) {
    return { ok: false, error: st('privateNetwork') };
  }

  // LAN servers on the private network are accepted only when "Local Endpoint Permission" is on.
  const isLanAddress =
    /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
  if (isLanAddress) {
    if (!allowLocal) {
      return { ok: false, error: st('privateNetwork') };
    }
    return { ok: true, url: parsed.toString() };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: st('httpsRequired') };
  }

  return { ok: true, url: parsed.toString() };
}

export function updateConfig(patch: {
  provider?: AIProviderId;
  baseUrl?: string;
  apiKey?: string;
  clearApiKey?: boolean;
  clearApiKeyFor?: AIProviderId;
  model?: string;
  imageModel?: string;
  systemPrompt?: string;
  whitelistMode?: boolean;
  selfChatEnabled?: boolean;
  ownerNumber?: string;
  sendCooldownMs?: number;
  allowLocalEndpoint?: boolean;
  botActive?: boolean;
  requireOwnApiKey?: boolean;
  botName?: string;
  autoReplyEnabled?: boolean;
  autoReplyGroups?: boolean;
  autoReplyContacts?: boolean;
  replyToAllMessages?: boolean;
  voiceRepliesEnabled?: boolean;
  memoryEnabled?: boolean;
  memoryLimit?: number;
  memoryStoreLimit?: number;
  personality?: AIPersonality;
  tavilySearchApiKey?: string;
  clearTavilySearchKey?: boolean;
  uiLanguage?: string;
}): SafeAppConfig {
  const current = getConfig();
  const nextProvider: AIProviderId =
    patch.provider && patch.provider in PROVIDER_PRESETS ? patch.provider : current.provider;

  const allowLocal =
    typeof patch.allowLocalEndpoint === 'boolean'
      ? patch.allowLocalEndpoint
      : nextProvider === 'ollama'
        ? true
        : current.allowLocalEndpoint;

  let nextBaseUrl =
    typeof patch.baseUrl === 'string' && patch.baseUrl.trim()
      ? stripCompletionsSuffix(patch.baseUrl)
      : patch.provider && patch.provider !== current.provider
        ? PROVIDER_PRESETS[nextProvider].baseUrl
        : current.baseUrl;

  const check = validateEndpointUrl(nextBaseUrl, allowLocal || nextProvider === 'ollama');
  if (!check.ok || !check.url) {
    throw new Error(check.error || st('invalidEndpoint'));
  }
  nextBaseUrl = check.url;

  let nextTavilySearchApiKey = current.tavilySearchApiKey;
  if (patch.clearTavilySearchKey) {
    nextTavilySearchApiKey = '';
  } else if (
    typeof patch.tavilySearchApiKey === 'string' &&
    patch.tavilySearchApiKey.trim() &&
    !patch.tavilySearchApiKey.includes('••••')
  ) {
    nextTavilySearchApiKey = patch.tavilySearchApiKey.trim().slice(0, 200);
  }

  const nextApiKeys: Partial<Record<AIProviderId, string>> = { ...current.apiKeys };
  // Key cleaning applies to the provider selected in the form (not the active provider).
  const clearTarget: AIProviderId =
    patch.clearApiKeyFor && patch.clearApiKeyFor in PROVIDER_PRESETS
      ? patch.clearApiKeyFor
      : nextProvider;
  if (patch.clearApiKey) {
    delete nextApiKeys[clearTarget];
  } else if (typeof patch.apiKey === 'string' && cleanApiKey(patch.apiKey) && !patch.apiKey.includes('••••')) {
    nextApiKeys[nextProvider] = cleanApiKey(patch.apiKey);
  }
  const nextApiKey = nextApiKeys[nextProvider] || '';

  // Call name: if sent empty, it returns to automatic mode (derived from the model); if not sent, the current value is kept.
  const botNameInput = typeof patch.botName === 'string' ? cleanBotName(patch.botName) : null;
  const nextBotNameCustom = botNameInput === null ? current.botNameCustom : botNameInput.length > 0;
  const nextBotNameStored = nextBotNameCustom ? botNameInput || current.botName : '';

  const next: AppConfig = {
    provider: nextProvider,
    baseUrl: nextBaseUrl,
    apiKey: nextApiKey,
    apiKeys: nextApiKeys,
    tavilySearchApiKey: nextTavilySearchApiKey,
    uiLanguage: typeof patch.uiLanguage === 'string' ? patch.uiLanguage.slice(0, 8) : current.uiLanguage,
    model:
      typeof patch.model === 'string'
        ? patch.model.trim().slice(0, 120)
        : patch.provider && patch.provider !== current.provider
          ? PROVIDER_PRESETS[nextProvider].defaultModel
          : current.model,
    imageModel:
      typeof patch.imageModel === 'string' ? patch.imageModel.trim().slice(0, 120) : current.imageModel,
    systemPrompt:
      typeof patch.systemPrompt === 'string'
        ? patch.systemPrompt.trim().slice(0, 4000)
        : current.systemPrompt,
    whitelistMode: typeof patch.whitelistMode === 'boolean' ? patch.whitelistMode : current.whitelistMode,
    selfChatEnabled:
      typeof patch.selfChatEnabled === 'boolean' ? patch.selfChatEnabled : current.selfChatEnabled,
    ownerNumber:
      typeof patch.ownerNumber === 'string' ? normalizePhone(patch.ownerNumber).slice(0, 20) : current.ownerNumber,
    sendCooldownMs:
      typeof patch.sendCooldownMs === 'number' && Number.isFinite(patch.sendCooldownMs)
        ? Math.max(1000, Math.min(Math.round(patch.sendCooldownMs), 60000))
        : current.sendCooldownMs,
    allowLocalEndpoint: allowLocal,
    botActive: typeof patch.botActive === 'boolean' ? patch.botActive : current.botActive,
    requireOwnApiKey:
      typeof patch.requireOwnApiKey === 'boolean'
        ? patch.requireOwnApiKey
        : current.requireOwnApiKey,
    botName: nextBotNameStored,
    botNameCustom: nextBotNameCustom,
    autoReplyEnabled:
      typeof patch.autoReplyEnabled === 'boolean'
        ? patch.autoReplyEnabled
        : current.autoReplyEnabled,
    autoReplyGroups:
      typeof patch.autoReplyGroups === 'boolean'
        ? patch.autoReplyGroups
        : current.autoReplyGroups,
    autoReplyContacts:
      typeof patch.autoReplyContacts === 'boolean'
        ? patch.autoReplyContacts
        : current.autoReplyContacts,
    replyToAllMessages:
      typeof patch.replyToAllMessages === 'boolean'
        ? patch.replyToAllMessages
        : current.replyToAllMessages,
    voiceRepliesEnabled:
      typeof patch.voiceRepliesEnabled === 'boolean'
        ? patch.voiceRepliesEnabled
        : current.voiceRepliesEnabled,
    memoryEnabled:
      typeof patch.memoryEnabled === 'boolean' ? patch.memoryEnabled : current.memoryEnabled,
    memoryLimit:
      typeof patch.memoryLimit === 'number' && Number.isFinite(patch.memoryLimit)
        ? Math.max(0, Math.min(Math.round(patch.memoryLimit), MEMORY_LIMIT_MAX))
        : current.memoryLimit,
    memoryStoreLimit:
      typeof patch.memoryStoreLimit === 'number' && Number.isFinite(patch.memoryStoreLimit)
        ? Math.max(0, Math.min(Math.round(patch.memoryStoreLimit), MEMORY_STORE_LIMIT_MAX))
        : current.memoryStoreLimit,
    personality:
      typeof patch.personality === 'string' &&
      VALID_PERSONALITIES.has(patch.personality as AIPersonality)
        ? (patch.personality as AIPersonality)
        : current.personality,
  };

  atomicWriteJson(CONFIG_FILE, next);
  return getSafeConfig();
}

export function getWhitelist(): string[] {
  const list = readJsonOrInit<unknown>(WHITELIST_FILE, []);
  if (!Array.isArray(list)) return [];
  return Array.from(new Set(list.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)));
}

export function saveWhitelist(ids: string[]): string[] {
  const unique = Array.from(new Set(ids.filter((id) => typeof id === 'string' && id.trim().length > 0)));
  atomicWriteJson(WHITELIST_FILE, unique);
  return unique;
}

export function toggleWhitelistId(contactId: string, allowed: boolean): string[] {
  const set = new Set(getWhitelist());
  if (allowed) {
    set.add(contactId);
  } else {
    set.delete(contactId);
  }
  return saveWhitelist(Array.from(set));
}

export function getStoredContacts(): ContactItem[] {
  const list = readJsonOrInit<unknown>(CONTACTS_FILE, []);
  if (!Array.isArray(list)) return [];
  return list as ContactItem[];
}

export function saveStoredContacts(contacts: ContactItem[]): ContactItem[] {
  atomicWriteJson(CONTACTS_FILE, contacts);
  return contacts;
}

export function getContactsWithWhitelist(contacts: ContactItem[]): ContactItem[] {
  const allowed = new Set(getWhitelist());
  return contacts.map((c) => ({
    ...c,
    whitelisted: allowed.has(c.id),
  }));
}

export function addManualContact(name: string, phone: string, whitelist = true): ContactItem {
  const cleanName = name.trim().slice(0, 80);
  const cleanPhone = normalizePhone(phone).slice(0, 20);
  if (!cleanName || cleanPhone.length < 7) {
    throw new Error(st('contactInvalid'));
  }
  const id = `${cleanPhone}@s.whatsapp.net`;
  const existing = getStoredContacts();
  const idx = existing.findIndex((c) => c.id === id);
  const record: ContactItem = {
    id,
    name: cleanName,
    phoneNumber: cleanPhone,
    isMyContact: true,
    source: 'manual',
  };
  if (idx >= 0) {
    existing[idx] = { ...existing[idx], ...record };
  } else {
    existing.unshift(record);
  }
  saveStoredContacts(existing);
  if (whitelist) {
    toggleWhitelistId(id, true);
  }
  return { ...record, whitelisted: getWhitelist().includes(id) };
}

export function removeManualContact(contactId: string): void {
  const existing = getStoredContacts().filter((c) => c.id !== contactId || c.source !== 'manual');
  saveStoredContacts(existing);
  toggleWhitelistId(contactId, false);
}

// System texts are stored as keys in the record (LogText) and translated into the selected language when read.
export type AuditLogInput = Omit<AuditLogEntry, 'id' | 'timestamp' | 'command' | 'errorDetail'> & {
  command: string | LogText;
  errorDetail?: string | LogText;
};

type StoredAuditLogEntry = AuditLogInput & { id: string; timestamp: string };

function readStoredLogs(): StoredAuditLogEntry[] {
  const list = readJsonOrInit<unknown>(LOGS_FILE, []);
  if (!Array.isArray(list)) return [];
  return list as StoredAuditLogEntry[];
}

function localizeLogEntry(entry: StoredAuditLogEntry): AuditLogEntry {
  const command = typeof entry.command === 'string' ? recoverLegacyLogText(entry.command) : entry.command;
  const errorDetail =
    typeof entry.errorDetail === 'string' ? recoverLegacyLogText(entry.errorDetail) : entry.errorDetail;
  return {
    ...entry,
    command: resolveLogText(command) ?? '',
    errorDetail: resolveLogText(errorDetail),
  };
}

export function getLogs(): AuditLogEntry[] {
  return readStoredLogs().map(localizeLogEntry);
}

export function appendLog(entry: AuditLogInput): AuditLogEntry {
  const logs = readStoredLogs();
  const created: StoredAuditLogEntry = {
    ...entry,
    id: `log_${crypto.randomUUID().slice(0, 8)}`,
    timestamp: new Date().toISOString(),
  };
  logs.unshift(created);
  const trimmed = logs.slice(0, 500);
  atomicWriteJson(LOGS_FILE, trimmed);
  return localizeLogEntry(created);
}

export function updateLogByContactOrCommand(
  logId: string,
  patch: Partial<AuditLogEntry>,
): AuditLogEntry | null {
  const logs = readStoredLogs();
  const idx = logs.findIndex((l) => l.id === logId);
  if (idx < 0) return null;
  logs[idx] = { ...logs[idx], ...patch };
  atomicWriteJson(LOGS_FILE, logs);
  return localizeLogEntry(logs[idx]);
}

// ---------- Per-Chat Conversation Memory (data/memory.json + data/memory_meta.json) ----------

interface StoredMemoryMessage {
  id?: string;
  role: 'user' | 'assistant';
  content: string;
  senderName?: string;
  timestamp: string;
  mediaId?: string;
  mediaKind?: string;
  mediaName?: string;
}

type StoredMemoryStore = Record<string, StoredMemoryMessage[]>;

interface StoredMemoryMeta {
  name: string;
  isGroup: boolean;
}

type StoredMemoryMetaStore = Record<string, StoredMemoryMeta>;

// 0 = unlimited. The user sets their own limit on the Settings screen.
const MEMORY_LIMIT_MAX = 100000;
const MEMORY_STORE_LIMIT_MAX = 1000000;

function readMemoryStore(): StoredMemoryStore {
  const raw = readJsonOrInit<unknown>(MEMORY_FILE, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  return raw as StoredMemoryStore;
}

function readMemoryMetaStore(): StoredMemoryMetaStore {
  const raw = readJsonOrInit<unknown>(MEMORY_META_FILE, {});
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  return raw as StoredMemoryMetaStore;
}

function resolveDefaultChatName(chatId: string, isGroup: boolean): string {
  if (isGroup) return 'WhatsApp Grubu';
  const digits = normalizePhone(chatId.split('@')[0] || '');
  return digits ? `+${digits}` : chatId;
}

export function getChatMemory(
  chatId: string,
  limit: number,
): Array<{ role: 'user' | 'assistant'; content: string }> {
  const key = chatId.trim();
  if (!key) return [];
  const safeLimit = Math.max(0, Math.round(limit) || 0);
  const store = readMemoryStore();
  const list = store[key];
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (item): item is StoredMemoryMessage =>
        Boolean(item) &&
        (item.role === 'user' || item.role === 'assistant') &&
        typeof item.content === 'string' &&
        item.content.trim().length > 0,
    )
    .slice(safeLimit > 0 ? -safeLimit : 0)
    .map((item) => ({
      role: item.role,
      content:
        item.role === 'user' && item.senderName
          ? `${item.senderName}: ${item.content}`
          : item.content,
    }));
}

export function appendChatMemory(
  chatId: string,
  role: 'user' | 'assistant',
  content: string,
  senderName?: string,
  meta?: { name?: string; isGroup?: boolean },
  media?: { id: string; kind: string; name: string },
): void {
  const key = chatId.trim();
  const cleanContent = content.trim().slice(0, 2000);
  if (!key || !cleanContent) return;

  const store = readMemoryStore();
  const metaStore = readMemoryMetaStore();
  const existing = Array.isArray(store[key]) ? store[key] : [];
  existing.push({
    id: crypto.randomUUID(),
    role,
    content: cleanContent,
    ...(senderName && senderName.trim() ? { senderName: senderName.trim().slice(0, 60) } : {}),
    timestamp: new Date().toISOString(),
    ...(media ? { mediaId: media.id, mediaKind: media.kind, mediaName: media.name.slice(0, 120) } : {}),
  });
  const storeLimit = getConfig().memoryStoreLimit;
  store[key] = storeLimit > 0 ? existing.slice(-storeLimit) : existing;

  const isGroup = typeof meta?.isGroup === 'boolean' ? meta.isGroup : key.endsWith('@g.us');
  const prevMeta = metaStore[key];
  const candidateName = meta?.name?.trim().slice(0, 80);
  metaStore[key] = {
    isGroup,
    name: candidateName || prevMeta?.name || resolveDefaultChatName(key, isGroup),
  };

  atomicWriteJson(MEMORY_FILE, store);
  atomicWriteJson(MEMORY_META_FILE, metaStore);
}

export function deleteChatMemory(chatId: string): boolean {
  const key = chatId.trim();
  if (!key || key.length > 160) return false;
  const store = readMemoryStore();
  const metaStore = readMemoryMetaStore();
  const existed = key in store || key in metaStore;
  if (!existed) return false;
  deleteChatMediaForChat(key);
  delete store[key];
  delete metaStore[key];
  atomicWriteJson(MEMORY_FILE, store);
  atomicWriteJson(MEMORY_META_FILE, metaStore);
  return true;
}

export function clearAllChatMemory(): void {
  deleteAllChatMedia();
  atomicWriteJson(MEMORY_FILE, {});
  atomicWriteJson(MEMORY_META_FILE, {});
}

// Old records without an ID get one assigned once, so delete requests work with stable IDs.
function ensureMessageIds(store: StoredMemoryStore, key: string): boolean {
  const list = store[key];
  if (!Array.isArray(list)) return false;
  let changed = false;
  for (const item of list) {
    if (item && !item.id) {
      item.id = crypto.randomUUID();
      changed = true;
    }
  }
  return changed;
}

export function getChatMemoryMessages(chatId: string): ChatMemoryMessage[] {
  const key = chatId.trim();
  if (!key || key.length > 160) return [];
  const store = readMemoryStore();
  if (ensureMessageIds(store, key)) atomicWriteJson(MEMORY_FILE, store);
  const list = store[key];
  if (!Array.isArray(list)) return [];
  return list
    .filter(
      (item): item is StoredMemoryMessage & { id: string } =>
        Boolean(item) &&
        typeof item.id === 'string' &&
        (item.role === 'user' || item.role === 'assistant') &&
        typeof item.content === 'string',
    )
    .map((item) => ({
      id: item.id,
      role: item.role,
      content: item.content,
      ...(item.senderName ? { senderName: item.senderName } : {}),
      timestamp: item.timestamp,
      ...(item.mediaId ? { mediaId: item.mediaId, mediaKind: item.mediaKind, mediaName: item.mediaName } : {}),
    }));
}

// Deletes messages with the given IDs. If the chat becomes empty, the chat record is also removed.
export function deleteChatMemoryMessages(chatId: string, ids: string[]): number {
  const key = chatId.trim();
  if (!key || key.length > 160 || ids.length === 0) return 0;
  const store = readMemoryStore();
  const metaStore = readMemoryMetaStore();
  ensureMessageIds(store, key);
  const list = store[key];
  if (!Array.isArray(list)) return 0;

  const wanted = new Set(ids);
  const kept = list.filter((item) => !(item && item.id && wanted.has(item.id)));
  const removed = list.length - kept.length;
  if (removed === 0) return 0;
  deleteChatMediaFiles(
    list
      .filter((item) => item && item.id && wanted.has(item.id) && item.mediaId)
      .map((item) => item.mediaId as string),
  );

  if (kept.length === 0) {
    delete store[key];
    delete metaStore[key];
    atomicWriteJson(MEMORY_META_FILE, metaStore);
  } else {
    store[key] = kept;
  }
  atomicWriteJson(MEMORY_FILE, store);
  return removed;
}

export function getMemoryStats(): MemoryStats {
  const store = readMemoryStore();
  let chatCount = 0;
  let messageCount = 0;
  for (const list of Object.values(store)) {
    if (Array.isArray(list) && list.length > 0) {
      chatCount += 1;
      messageCount += list.length;
    }
  }
  return { chatCount, messageCount, fileCount: listAllChatMedia().length };
}

export function getMemoryChatSummaries(): MemoryChatSummary[] {
  const store = readMemoryStore();
  const metaStore = readMemoryMetaStore();
  const summaries: MemoryChatSummary[] = [];
  for (const [chatId, list] of Object.entries(store)) {
    if (!Array.isArray(list) || list.length === 0) continue;
    const last = list[list.length - 1];
    const meta = metaStore[chatId];
    const isGroup = typeof meta?.isGroup === 'boolean' ? meta.isGroup : chatId.endsWith('@g.us');
    const name = meta?.name?.trim() || resolveDefaultChatName(chatId, isGroup);
    const previewBody = last.senderName ? `${last.senderName}: ${last.content}` : last.content;
    summaries.push({
      chatId,
      name,
      isGroup,
      messageCount: list.length,
      lastMessageAt: last.timestamp || new Date().toISOString(),
      lastMessagePreview: previewBody.slice(0, 90),
    });
  }
  return summaries.sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
}
