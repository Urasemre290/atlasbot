export type AIProviderId =
  | 'gemini'
  | 'openai'
  | 'groq'
  | 'openrouter'
  | 'deepseek'
  | 'claude'
  | 'ollama'
  | 'custom';

export type AIPersonality = 'friendly' | 'professional' | 'concise' | 'witty';

export interface MemoryStats {
  chatCount: number;
  messageCount: number;
  fileCount: number;
}

// Summary of files saved from the panel and WhatsApp (includes an ID for download and delete).
export interface MediaFileItem {
  id: string;
  name: string;
  kind: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
  chatId: string;
  chatName: string;
}

export interface MemoryChatSummary {
  chatId: string;
  name: string;
  isGroup: boolean;
  messageCount: number;
  lastMessageAt: string;
  lastMessagePreview: string;
}

export interface AppConfig {
  provider: AIProviderId;
  baseUrl: string;
  /** Key of the active provider (derived from apiKeys). */
  apiKey: string;
  /** Each provider's own key. */
  apiKeys: Partial<Record<AIProviderId, string>>;
  model: string;
  imageModel: string;
  systemPrompt: string;
  whitelistMode: boolean;
  selfChatEnabled: boolean;
  ownerNumber: string;
  sendCooldownMs: number;
  allowLocalEndpoint: boolean;
  botActive: boolean;
  requireOwnApiKey: boolean;
  /** Effective call name: the user's name if set, otherwise derived from the selected model. */
  botName: string;
  /** If true, the call name was given by the user and does not change when the model changes. */
  botNameCustom: boolean;
  autoReplyEnabled: boolean;
  autoReplyGroups: boolean;
  autoReplyContacts: boolean;
  replyToAllMessages: boolean;
  voiceRepliesEnabled: boolean;
  memoryEnabled: boolean;
  memoryLimit: number;
  memoryStoreLimit: number;
  personality: AIPersonality;
  /** Tavily Search key entered in the panel (if empty, the TAVILY_API_KEY environment variable is used). */
  tavilySearchApiKey: string;
  /** Saved control panel language (en, de, ru, tr); empty means the browser/system language is used. */
  uiLanguage: string;
}

export interface SafeAppConfig {
  provider: AIProviderId;
  baseUrl: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  apiKeySource: 'custom' | 'env' | 'none';
  model: string;
  imageModel: string;
  systemPrompt: string;
  whitelistMode: boolean;
  selfChatEnabled: boolean;
  ownerNumber: string;
  sendCooldownMs: number;
  allowLocalEndpoint: boolean;
  botActive: boolean;
  requireOwnApiKey: boolean;
  botName: string;
  autoReplyEnabled: boolean;
  autoReplyGroups: boolean;
  autoReplyContacts: boolean;
  replyToAllMessages: boolean;
  voiceRepliesEnabled: boolean;
  memoryEnabled: boolean;
  memoryLimit: number;
  memoryStoreLimit: number;
  personality: AIPersonality;
  hasTavilySearchKey: boolean;
  maskedTavilySearchKey: string;
  tavilySearchKeySource: 'custom' | 'env' | 'none';
  // Separate key status for each provider (so the correct key is shown when the provider changes).
  providerKeys: Record<AIProviderId, ProviderKeyStatus>;
}

export interface ProviderKeyStatus {
  hasKey: boolean;
  masked: string;
  source: 'custom' | 'env' | 'none';
}

export interface ChatMemoryMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  senderName?: string;
  timestamp: string;
}

export interface ContactItem {
  id: string;
  name: string;
  pushname?: string;
  phoneNumber: string;
  isMyContact?: boolean;
  source: 'whatsapp' | 'manual';
  whitelisted?: boolean;
}

export interface AuditLogEntry {
  id: string;
  timestamp: string;
  source: 'web' | 'self-chat' | 'system';
  provider: string;
  model: string;
  command: string;
  contactId?: string;
  contactName?: string;
  phoneNumber?: string;
  messageText?: string;
  status: 'approved_sent' | 'cancelled' | 'pending' | 'error' | 'info' | 'blocked';
  errorDetail?: string;
}

export type WhatsAppConnectionState =
  | 'disconnected'
  | 'initializing'
  | 'qr_ready'
  | 'pairing_code_ready'
  | 'authenticated'
  | 'connected'
  | 'error'
  | 'unavailable';

export interface WhatsAppStatusSnapshot {
  state: WhatsAppConnectionState;
  qrDataUrl: string | null;
  qrUpdatedAt: string | null;
  /** 8-character code shown when logging in with a phone number (ABCD-EFGH). */
  pairingCode: string | null;
  connectedNumber: string | null;
  connectedName: string | null;
  lastError: string | null;
  engineAvailable: boolean;
  engineNote: string | null;
  lastSyncAt: string | null;
}

export interface PendingAction {
  id: string;
  createdAt: string;
  source: 'web' | 'self-chat';
  contactId: string;
  contactName: string;
  phoneNumber: string;
  messageText: string;
  command: string;
  provider: string;
  model: string;
  status: 'pending' | 'sent' | 'cancelled' | 'failed';
  errorDetail?: string;
  resolvedAt?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  source?: 'web' | 'self-chat';
  pendingActionId?: string;
  toolTrace?: string[];
  isError?: boolean;
  attachments?: MediaFileItem[];
}

export interface AuthStateInfo {
  mode: 'env' | 'claimed' | 'setup_required';
  authenticated: boolean;
}
