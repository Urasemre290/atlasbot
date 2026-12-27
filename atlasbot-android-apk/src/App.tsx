import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  MessageSquare,
  QrCode,
  Users,
  SlidersHorizontal,
  ClipboardList,
  Loader2,
  Power,
  Globe,
} from 'lucide-react';
import { ChatTab } from './components/ChatTab';
import { LanguageScreen } from './components/LanguageScreen';
import {
  SUPPORTED_LANGUAGES,
  LANG_STORAGE_KEY,
  LANG_SELECTED_KEY,
  getInitialLanguage,
  hasSelectedLanguage,
  t as translate,
  type AppLanguage,
  type TranslationKey,
} from './i18n';
import { LanguageProvider, useLanguage, useT } from './LanguageContext';
import { ConnectionTab } from './components/ConnectionTab';
import { ContactsTab } from './components/ContactsTab';
import { SettingsTab } from './components/SettingsTab';
import { AuditLogTab } from './components/AuditLogTab';
import type {
  AIProviderId,
  AuditLogEntry,
  ChatMessage,
  ChatMemoryMessage,
  ContactItem,
  MemoryChatSummary,
  MemoryStats,
  NavTab,
  NetworkInfo,
  PendingAction,
  ProviderPreset,
  SafeAppConfig,
  WhatsAppStatusSnapshot,
  MediaFileItem,
} from './types';

const WHATSAPP_STATE_META: Record<
  WhatsAppStatusSnapshot['state'],
  { labelKey: TranslationKey; tone: string }
> = {
  connected: { labelKey: 'waConnected', tone: 'text-emerald-400' },
  authenticated: { labelKey: 'waAuthenticated', tone: 'text-emerald-400' },
  qr_ready: { labelKey: 'waQrReady', tone: 'text-amber-400' },
  pairing_code_ready: { labelKey: 'waPairingReady', tone: 'text-amber-400' },
  initializing: { labelKey: 'waInitializing', tone: 'text-amber-400' },
  disconnected: { labelKey: 'waDisconnected', tone: 'text-slate-400' },
  error: { labelKey: 'waError', tone: 'text-red-400' },
  unavailable: { labelKey: 'waUnavailable', tone: 'text-amber-400' },
};

const EMPTY_STATUS: WhatsAppStatusSnapshot = {
  state: 'disconnected',
  qrDataUrl: null,
  qrUpdatedAt: null,
  pairingCode: null,
  connectedNumber: null,
  connectedName: null,
  lastError: null,
  engineAvailable: false,
  engineNote: null,
  lastSyncAt: null,
};

// No admin password: the panel is accessible only from this computer (the server listens on localhost).
export default function App() {
  const [language, setLanguage] = useState<AppLanguage>(() => getInitialLanguage());
  const [languageConfirmed, setLanguageConfirmed] = useState<boolean>(() => hasSelectedLanguage());
  const [languageModalOpen, setLanguageModalOpen] = useState(false);
  // Language when the modal was opened; if closed with X, it reverts to this.
  const languageBeforeModalRef = useRef<AppLanguage>('en');

  const openLanguageModal = () => {
    languageBeforeModalRef.current = language;
    setLanguageModalOpen(true);
  };

  const closeLanguageModal = () => {
    handleLanguageChange(languageBeforeModalRef.current);
    setLanguageModalOpen(false);
  };

  const handleLanguageChange = (nextLang: AppLanguage) => {
    setLanguage(nextLang);
    try {
      localStorage.setItem(LANG_STORAGE_KEY, nextLang);
    } catch {
      // ignore
    }
  };

  const handleLanguageConfirm = (nextLang: AppLanguage) => {
    handleLanguageChange(nextLang);
    try {
      localStorage.setItem(LANG_SELECTED_KEY, '1');
    } catch {
      // ignore
    }
    setLanguageConfirmed(true);
    setLanguageModalOpen(false);
  };

  // <html lang> and the page title should follow the selected language.
  useEffect(() => {
    document.documentElement.lang = language;
    document.title = translate(language, 'appDocTitle');
  }, [language]);

  let content: ReactNode;
  if (!languageConfirmed) {
    content = (
      <LanguageScreen
        value={language}
        onChange={handleLanguageChange}
        onConfirm={handleLanguageConfirm}
        mode="onboarding"
      />
    );
  } else {
    content = (
      <>
        <Dashboard onOpenLanguage={openLanguageModal} />
        {languageModalOpen && (
          <LanguageScreen
            value={language}
            onChange={handleLanguageChange}
            onConfirm={handleLanguageConfirm}
            mode="modal"
            onClose={closeLanguageModal}
          />
        )}
      </>
    );
  }

  return <LanguageProvider value={language}>{content}</LanguageProvider>;
}

function Dashboard({ onOpenLanguage }: { onOpenLanguage: () => void }) {
  const t = useT();
  const language = useLanguage();
  const [activeTab, setActiveTab] = useState<NavTab>('chat');

  const NAV_ITEMS: Array<{
    id: NavTab;
    label: string;
    shortLabel: string;
    icon: typeof MessageSquare;
  }> = [
    { id: 'chat', label: t('navChatLabel'), shortLabel: t('navChatShort'), icon: MessageSquare },
    { id: 'connection', label: t('navConnectionLabel'), shortLabel: t('navConnectionShort'), icon: QrCode },
    { id: 'contacts', label: t('navContactsLabel'), shortLabel: t('navContactsShort'), icon: Users },
    { id: 'settings', label: t('navSettingsLabel'), shortLabel: t('navSettingsShort'), icon: SlidersHorizontal },
    { id: 'logs', label: t('navLogsLabel'), shortLabel: t('navLogsShort'), icon: ClipboardList },
  ];

  const [loadingState, setLoadingState] = useState(true);
  const [whatsappStatus, setWhatsappStatus] = useState<WhatsAppStatusSnapshot>(EMPTY_STATUS);
  const [config, setConfig] = useState<SafeAppConfig | null>(null);
  const [presets, setPresets] = useState<Record<AIProviderId, ProviderPreset> | null>(null);
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [pendingActions, setPendingActions] = useState<PendingAction[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [logs, setLogs] = useState<AuditLogEntry[]>([]);
  const [memoryStats, setMemoryStats] = useState<MemoryStats>({ chatCount: 0, messageCount: 0, fileCount: 0 });
  const [memoryChats, setMemoryChats] = useState<MemoryChatSummary[]>([]);
  const [memoryFiles, setMemoryFiles] = useState<MediaFileItem[]>([]);
  const [networkInfo, setNetworkInfo] = useState<NetworkInfo | null>(null);
  const [sendingChat, setSendingChat] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const socketRef = useRef<Socket | null>(null);
  // The language is sent with every request and on the socket so server messages are generated in the selected UI language.
  const languageRef = useRef(language);
  useEffect(() => {
    languageRef.current = language;
    socketRef.current?.emit('ui:language', language);
  }, [language]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 3200);
  }, []);

  const authFetch = useCallback(async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (init?.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    headers.set('X-UI-Language', languageRef.current);
    return fetch(url, { ...init, headers });
  }, []);

  // Load initial state & open direct Socket.io connection on mount
  useEffect(() => {
    let cancelled = false;
    setLoadingState(true);

    authFetch('/api/state')
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as {
          whatsapp: WhatsAppStatusSnapshot;
          config: SafeAppConfig;
          contacts: ContactItem[];
          pendingActions: PendingAction[];
          chatMessages: ChatMessage[];
          logs: AuditLogEntry[];
          presets: Record<AIProviderId, ProviderPreset>;
          memoryStats?: MemoryStats;
          memoryChats?: MemoryChatSummary[];
          memoryFiles?: MediaFileItem[];
          networkUrls: NetworkInfo;
        };
        if (cancelled) return;
        setWhatsappStatus(data.whatsapp);
        setConfig(data.config);
        setContacts(data.contacts);
        setPendingActions(data.pendingActions);
        setChatMessages(data.chatMessages);
        setLogs(data.logs);
        setPresets(data.presets);
        if (data.memoryStats) setMemoryStats(data.memoryStats);
        if (data.memoryChats) setMemoryChats(data.memoryChats);
        if (data.memoryFiles) setMemoryFiles(data.memoryFiles);
        setNetworkInfo(data.networkUrls);
      })
      .finally(() => {
        if (!cancelled) setLoadingState(false);
      });

    const socket = io({
      transports: ['websocket', 'polling'],
      auth: { language: languageRef.current },
    });
    socketRef.current = socket;

    socket.on(
      'init:state',
      (payload: {
        whatsapp: WhatsAppStatusSnapshot;
        config: SafeAppConfig;
        contacts: ContactItem[];
        pendingActions: PendingAction[];
        chatMessages: ChatMessage[];
        logs: AuditLogEntry[];
        memoryStats?: MemoryStats;
        memoryChats?: MemoryChatSummary[];
        networkUrls: NetworkInfo;
      }) => {
        setWhatsappStatus(payload.whatsapp);
        setConfig(payload.config);
        setContacts(payload.contacts);
        setPendingActions(payload.pendingActions);
        setChatMessages(payload.chatMessages);
        setLogs(payload.logs);
        if (payload.memoryStats) setMemoryStats(payload.memoryStats);
        if (payload.memoryChats) setMemoryChats(payload.memoryChats);
        setNetworkInfo(payload.networkUrls);
      },
    );

    socket.on('whatsapp:status', (status: WhatsAppStatusSnapshot) => {
      setWhatsappStatus(status);
    });

    socket.on('config:updated', (next: SafeAppConfig) => {
      setConfig(next);
    });

    socket.on('contacts:updated', (next: ContactItem[]) => {
      setContacts(next);
    });

    socket.on('chat:message', (msg: ChatMessage) => {
      setChatMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
    });

    // When the language changes, the server regenerates the welcome message; the open panel is updated too.
    socket.on('chat:welcome', (msg: ChatMessage) => {
      setChatMessages((prev) => prev.map((m) => (m.id === msg.id ? msg : m)));
    });

    socket.on('chat:cleared', (next: ChatMessage[]) => {
      setChatMessages(next);
    });

    socket.on('action:created', (act: PendingAction) => {
      setPendingActions((prev) => (prev.some((a) => a.id === act.id) ? prev : [act, ...prev]));
    });

    socket.on('action:updated', (act: PendingAction) => {
      setPendingActions((prev) => prev.map((a) => (a.id === act.id ? act : a)));
    });

    socket.on('logs:updated', (list: AuditLogEntry[]) => setLogs(list));
    socket.on('log:created', (entry: AuditLogEntry) => {
      setLogs((prev) => (prev.some((l) => l.id === entry.id) ? prev : [entry, ...prev].slice(0, 300)));
    });

    socket.on(
      'memory:updated',
      (
        payload:
          | MemoryStats
          | { stats: MemoryStats; chats: MemoryChatSummary[]; files?: MediaFileItem[] },
      ) => {
        if ('stats' in payload) {
          setMemoryStats(payload.stats);
          setMemoryChats(payload.chats);
          if (payload.files) setMemoryFiles(payload.files);
        } else {
          setMemoryStats(payload);
        }
      },
    );

    return () => {
      cancelled = true;
      socket.disconnect();
      socketRef.current = null;
    };
  }, [authFetch]);

  // ---------- Handlers ----------

  const handleSendChat = async (text: string, attachmentId?: string) => {
    setSendingChat(true);
    try {
      const res = await authFetch('/api/chat', {
        method: 'POST',
        body: JSON.stringify({ message: text, ...(attachmentId ? { attachmentId } : {}) }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        showToast(data.error || t('toastCommandFailed'));
      }
    } catch {
      // Network error: notify the user and do not leave an unhandled promise rejection.
      showToast(t('toastCommandFailed'));
    } finally {
      setSendingChat(false);
    }
  };

  // File upload: sent as a raw body; name and type are passed in headers.
  const handleUploadFile = async (file: File): Promise<MediaFileItem | null> => {
    try {
      const res = await authFetch('/api/chat/attachment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
          'X-File-Type': file.type || '',
        },
        body: file,
      });
      const data = (await res.json().catch(() => ({}))) as { file?: MediaFileItem; error?: string };
      if (!res.ok || !data.file) {
        showToast(data.error || t('toastCommandFailed'));
        return null;
      }
      const uploaded = data.file;
      setMemoryFiles((prev) => [uploaded, ...prev.filter((f) => f.id !== uploaded.id)]);
      return uploaded;
    } catch {
      showToast(t('toastCommandFailed'));
      return null;
    }
  };

  const handleDeleteFile = async (id: string): Promise<string | null> => {
    const res = await authFetch(`/api/media/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return data.error || t('toastCommandFailed');
    }
    setMemoryFiles((prev) => prev.filter((f) => f.id !== id));
    return null;
  };

  const handleClearChat = async () => {
    await authFetch('/api/chat/clear', { method: 'POST' });
  };

  const handleConfirmAction = async (
    actionId: string,
    messageText: string,
  ): Promise<string | null> => {
    const res = await authFetch(`/api/actions/${encodeURIComponent(actionId)}/confirm`, {
      method: 'POST',
      body: JSON.stringify({ messageText }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    if (!res.ok) {
      return data.error || t('toastMessageFailed');
    }
    showToast(t('toastMessageSent'));
    return null;
  };

  const handleCancelAction = async (actionId: string) => {
    const res = await authFetch(`/api/actions/${encodeURIComponent(actionId)}/cancel`, {
      method: 'POST',
    });
    if (res.ok) {
      showToast(t('toastCardCancelled'));
    }
  };

  const handleReconnect = async () => {
    await authFetch('/api/whatsapp/reconnect', { method: 'POST' });
  };

  /** Starts a connection via QR (method: 'qr') or phone number (method: 'phone'). */
  const handleConnect = async (method: 'qr' | 'phone', phone?: string): Promise<string | null> => {
    const res = await authFetch('/api/whatsapp/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method, phone }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      return data.error || t('connPhoneInvalid');
    }
    return null;
  };

  const handleWhatsappLogout = async () => {
    await authFetch('/api/whatsapp/logout', { method: 'POST' });
    showToast(t('toastSessionReset'));
  };

  const handleRefreshContacts = async () => {
    const res = await authFetch('/api/contacts/refresh', { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as { contacts: ContactItem[] };
      setContacts(data.contacts);
      showToast(t('toastContactsRefreshed'));
    }
  };

  const handleToggleWhitelist = async (contactId: string, allowed: boolean) => {
    const res = await authFetch(`/api/whitelist/${encodeURIComponent(contactId)}`, {
      method: 'PUT',
      body: JSON.stringify({ allowed }),
    });
    if (res.ok) {
      const data = (await res.json()) as { contacts: ContactItem[] };
      setContacts(data.contacts);
    }
  };

  const handleBulkWhitelist = async (mode: 'allow_all' | 'selected_only' | 'clear_all') => {
    const res = await authFetch('/api/whitelist/bulk', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    });
    if (res.ok) {
      const data = (await res.json()) as { contacts: ContactItem[]; config: SafeAppConfig };
      setContacts(data.contacts);
      setConfig(data.config);
      showToast(mode === 'allow_all' ? t('toastAllowAll') : t('toastSelectedOnly'));
    }
  };

  const handleSaveConfig = async (patch: Record<string, unknown>): Promise<string | null> => {
    const res = await authFetch('/api/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    const data = (await res.json().catch(() => ({}))) as { config?: SafeAppConfig; error?: string };
    if (!res.ok) {
      return data.error || t('errSaveSettings');
    }
    if (data.config) setConfig(data.config);
    return null;
  };

  const handleTestAi = async (override?: {
    provider?: AIProviderId;
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    allowLocalEndpoint?: boolean;
  }) => {
    const res = await authFetch('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify(override || {}),
    });
    return (await res.json()) as {
      ok: boolean;
      latencyMs: number;
      model: string;
      provider: string;
      reply?: string;
      error?: string;
    };
  };

  const handleAddManualContact = async (
    name: string,
    phone: string,
    whitelist: boolean,
  ): Promise<string | null> => {
    const res = await authFetch('/api/contacts/manual', {
      method: 'POST',
      body: JSON.stringify({ name, phone, whitelist }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      contacts?: ContactItem[];
      error?: string;
    };
    if (!res.ok) {
      return data.error || t('errAddContact');
    }
    if (data.contacts) setContacts(data.contacts);
    showToast(t('toastContactAdded'));
    return null;
  };

  const handleRemoveManualContact = async (contactId: string) => {
    const res = await authFetch(`/api/contacts/manual/${encodeURIComponent(contactId)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      const data = (await res.json()) as { contacts: ContactItem[] };
      setContacts(data.contacts);
      showToast(t('toastManualDeleted'));
    }
  };

  const handleToggleBot = async (active: boolean) => {
    const res = await authFetch('/api/bot/toggle', {
      method: 'POST',
      body: JSON.stringify({ active }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      config?: SafeAppConfig;
      whatsapp?: WhatsAppStatusSnapshot;
    };
    if (res.ok) {
      if (data.config) setConfig(data.config);
      if (data.whatsapp) setWhatsappStatus(data.whatsapp);
      showToast(active ? t('toastBotStarted') : t('toastBotPaused'));
    }
  };

  const handleClearMemory = async (): Promise<string | null> => {
    const res = await authFetch('/api/memory/clear', { method: 'POST' });
    const data = (await res.json().catch(() => ({}))) as {
      memoryStats?: MemoryStats;
      memoryChats?: MemoryChatSummary[];
      error?: string;
    };
    if (!res.ok) {
      return data.error || t('errClearMemory');
    }
    if (data.memoryStats) setMemoryStats(data.memoryStats);
    if (data.memoryChats) setMemoryChats(data.memoryChats);
    showToast(t('toastMemoryCleared'));
    return null;
  };

  const handleDeleteChatMemory = async (chatId: string): Promise<string | null> => {
    const res = await authFetch(`/api/memory/${encodeURIComponent(chatId)}`, {
      method: 'DELETE',
    });
    const data = (await res.json().catch(() => ({}))) as {
      memoryStats?: MemoryStats;
      memoryChats?: MemoryChatSummary[];
      error?: string;
    };
    if (!res.ok) {
      return data.error || t('errDeleteChatMemory');
    }
    if (data.memoryStats) setMemoryStats(data.memoryStats);
    if (data.memoryChats) setMemoryChats(data.memoryChats);
    showToast(t('toastChatMemoryDeleted'));
    return null;
  };

  const handleLoadChatMessages = async (
    chatId: string,
  ): Promise<{ messages: ChatMemoryMessage[]; error?: string }> => {
    const res = await authFetch(`/api/memory/${encodeURIComponent(chatId)}/messages`);
    const data = (await res.json().catch(() => ({}))) as {
      messages?: ChatMemoryMessage[];
      error?: string;
    };
    if (!res.ok) {
      return { messages: [], error: data.error || t('errLoadMessages') };
    }
    return { messages: data.messages ?? [] };
  };

  const handleDeleteChatMessages = async (chatId: string, ids: string[]): Promise<string | null> => {
    const res = await authFetch(`/api/memory/${encodeURIComponent(chatId)}/messages/delete`, {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      memoryStats?: MemoryStats;
      memoryChats?: MemoryChatSummary[];
      error?: string;
    };
    if (!res.ok) {
      return data.error || t('errDeleteMessages');
    }
    if (data.memoryStats) setMemoryStats(data.memoryStats);
    if (data.memoryChats) setMemoryChats(data.memoryChats);
    showToast(t('toastMessagesDeleted'));
    return null;
  };

  const activeNav = NAV_ITEMS.find((i) => i.id === activeTab) || NAV_ITEMS[0];
  const waMeta = WHATSAPP_STATE_META[whatsappStatus.state];
  const waText = t(waMeta.labelKey);
  const pendingCount = pendingActions.filter((a) => a.status === 'pending').length;
  const currentLang = SUPPORTED_LANGUAGES.find((l) => l.code === language);

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex">
      {/* Desktop Left Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-[#111827] border-r border-slate-800/80">
        <div className="h-16 px-6 flex items-center border-b border-slate-800/80">
          <span className="text-base font-semibold tracking-tight text-slate-100 whitespace-nowrap">
            {t('appTitleShort')}
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between gap-3 text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-emerald-600/15 text-emerald-300'
                    : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'chat' && pendingCount > 0 && (
                  <span className="text-xs font-mono tabular-nums text-amber-400 shrink-0">
                    {pendingCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-slate-800/80">
          <div className="px-3 py-2 text-xs text-slate-400 space-y-1">
            <div>
              WhatsApp: <span className={waMeta.tone}>{waText}</span>
            </div>
            {config && (
              <div className="truncate text-slate-500">
                {config.provider} / {config.model}
              </div>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col lg:pl-64 min-w-0">
        {/* Top Header */}
        <header className="sticky top-0 z-20 h-14 lg:h-16 px-4 sm:px-6 bg-[#0B0F17]/95 backdrop-blur-sm border-b border-slate-800/80 flex items-center justify-between gap-4">
          <h1 className="text-sm sm:text-base font-semibold text-slate-100 whitespace-nowrap truncate">
            {activeNav.label}
          </h1>

          <div className="flex items-center gap-3 shrink-0">
            <div className="hidden md:flex items-center gap-2 text-xs text-slate-400 whitespace-nowrap">
              <span className={waMeta.tone}>
                {t('hdrWhatsapp', { status: waText })}
              </span>
              {config && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{config.model}</span>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={onOpenLanguage}
              title={t('langChangeLabel')}
              aria-label={t('langChangeLabel')}
              className="h-9 px-3 rounded-lg border border-slate-700 hover:border-emerald-500/50 text-slate-300 hover:text-emerald-300 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
            >
              <Globe className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{currentLang?.nativeName ?? language}</span>
            </button>

            {config && (
              <button
                type="button"
                onClick={() => handleToggleBot(!config.botActive)}
                className={`h-9 px-3 rounded-lg text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  config.botActive
                    ? 'border border-amber-500/35 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                }`}
              >
                <Power className="w-3.5 h-3.5" />
                <span>{config.botActive ? t('botActiveBtn') : t('botStartBtn')}</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 px-4 sm:px-6 py-5 sm:py-6 pb-24 lg:pb-8">
          {loadingState || !config || !presets ? (
            <div className="flex items-center justify-center py-20 text-sm text-slate-400 gap-2">
              <Loader2 className="w-5 h-5 animate-spin text-emerald-500" />
              <span>{t('dashLoading')}</span>
            </div>
          ) : activeTab === 'chat' ? (
            <ChatTab
              messages={chatMessages}
              pendingActions={pendingActions}
              config={config}
              whatsappStatus={whatsappStatus}
              sending={sendingChat}
              onSendMessage={handleSendChat}
              onUploadFile={handleUploadFile}
              onClearChat={handleClearChat}
              onConfirmAction={handleConfirmAction}
              onCancelAction={handleCancelAction}
              onOpenSettings={() => setActiveTab('settings')}
              onToggleBot={handleToggleBot}
            />
          ) : activeTab === 'connection' ? (
            <ConnectionTab
              status={whatsappStatus}
              config={config}
              networkInfo={networkInfo}
              onReconnect={handleReconnect}
              onConnect={handleConnect}
              onLogout={handleWhatsappLogout}
              onToggleBot={handleToggleBot}
            />
          ) : activeTab === 'contacts' ? (
            <ContactsTab
              contacts={contacts}
              config={config}
              whatsappConnected={whatsappStatus.state === 'connected'}
              onRefreshContacts={handleRefreshContacts}
              onToggleWhitelist={handleToggleWhitelist}
              onBulkAction={handleBulkWhitelist}
              onToggleWhitelistMode={async (enabled) => {
                await handleSaveConfig({ whitelistMode: enabled });
              }}
              onAddManualContact={handleAddManualContact}
              onRemoveManualContact={handleRemoveManualContact}
            />
          ) : activeTab === 'settings' ? (
            <SettingsTab
              config={config}
              presets={presets}
              memoryFiles={memoryFiles}
              onDeleteFile={handleDeleteFile}
              onSaveConfig={handleSaveConfig}
              onTestConnection={handleTestAi}
              memoryStats={memoryStats}
              memoryChats={memoryChats}
              onClearMemory={handleClearMemory}
              onDeleteChatMemory={handleDeleteChatMemory}
              onLoadChatMessages={handleLoadChatMessages}
              onDeleteChatMessages={handleDeleteChatMessages}
            />
          ) : (
            <AuditLogTab logs={logs} />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation (compact ≤ 60px) */}
      <nav
        aria-label={t('navMobileAria')}
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-[60px] bg-[#111827]/95 backdrop-blur-sm border-t border-slate-800/80 grid grid-cols-5"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                active ? 'text-emerald-400' : 'text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span className="truncate">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Subtle Toast */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-20 lg:bottom-6 right-4 lg:right-6 z-40 bg-slate-900 border border-slate-700 text-slate-100 text-xs font-medium px-4 py-3 rounded-xl shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
