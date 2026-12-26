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

// Panelde ve WhatsApp'tan kaydedilen dosyaların özeti (indirme ve silme için kimlik içerir).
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
  /** Etkin sağlayıcının anahtarı (apiKeys'ten türetilir). */
  apiKey: string;
  /** Her sağlayıcının kendi anahtarı. */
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
  /** Etkin çağrı ismi: kullanıcı adı varsa o, yoksa seçili modelden türetilir. */
  botName: string;
  /** true ise çağrı ismi kullanıcı tarafından verilmiştir ve model değişince değişmez. */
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
  /** Panelden girilen Tavily Search anahtarı (boşsa TAVILY_API_KEY ortam değişkeni kullanılır). */
  tavilySearchApiKey: string;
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
  // Her sağlayıcı için ayrı anahtar durumu (sağlayıcı değişince doğru anahtar gösterilsin diye).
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
  /** Telefon numarasıyla girişte gösterilen 8 karakterli kod (ABCD-EFGH). */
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
