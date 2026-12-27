import { Fragment, useEffect, useState, type FormEvent } from 'react';
import {
  Save,
  ChevronDown,
  ChevronUp,
  Search,
  FlaskConical,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  KeyRound,
  Lock,
  ExternalLink,
  MessageSquareText,
  Brain,
  Trash2,
  Mic,
  Users,
  User,
  Download,
} from 'lucide-react';
import type {
  AIPersonality,
  AIProviderId,
  ChatMemoryMessage,
  MediaFileItem,
  MemoryChatSummary,
  MemoryStats,
  ProviderPreset,
  SafeAppConfig,
} from '../types';
import { useRichT, useT } from '../LanguageContext';
import type { TranslationKey } from '../i18n';

interface SettingsTabProps {
  config: SafeAppConfig;
  presets: Record<AIProviderId, ProviderPreset>;
  onSaveConfig: (patch: Record<string, unknown>) => Promise<string | null>;
  onTestConnection: (override?: {
    provider?: AIProviderId;
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    allowLocalEndpoint?: boolean;
  }) => Promise<{
    ok: boolean;
    latencyMs: number;
    model: string;
    provider: string;
    reply?: string;
    error?: string;
  }>;
  memoryStats: MemoryStats;
  memoryChats: MemoryChatSummary[];
  onClearMemory: () => Promise<string | null>;
  onDeleteChatMemory: (chatId: string) => Promise<string | null>;
  onLoadChatMessages: (chatId: string) => Promise<{ messages: ChatMemoryMessage[]; error?: string }>;
  onDeleteChatMessages: (chatId: string, ids: string[]) => Promise<string | null>;
  memoryFiles: MediaFileItem[];
  onDeleteFile: (id: string) => Promise<string | null>;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const PERSONALITY_IDS: Array<{
  id: AIPersonality;
  labelKey: TranslationKey;
  descKey: TranslationKey;
}> = [
  { id: 'friendly', labelKey: 'settingsPersonalityFriendly', descKey: 'setPersFriendlyDesc' },
  { id: 'professional', labelKey: 'settingsPersonalityPro', descKey: 'setPersProDesc' },
  { id: 'concise', labelKey: 'settingsPersonalityConcise', descKey: 'setPersConciseDesc' },
  { id: 'witty', labelKey: 'settingsPersonalityWitty', descKey: 'setPersWittyDesc' },
];

export function SettingsTab({
  config,
  presets,
  onSaveConfig,
  onTestConnection,
  memoryStats,
  memoryChats,
  onClearMemory,
  onDeleteChatMemory,
  onLoadChatMessages,
  onDeleteChatMessages,
  memoryFiles,
  onDeleteFile,
}: SettingsTabProps) {
  const t = useT();
  const tr = useRichT();
  const [provider, setProvider] = useState<AIProviderId>(config.provider);
  const [baseUrl, setBaseUrl] = useState(config.baseUrl);
  const [model, setModel] = useState(config.model);
  const [imageModel, setImageModel] = useState(config.imageModel);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [systemPrompt, setSystemPrompt] = useState(config.systemPrompt);
  const [selfChatEnabled, setSelfChatEnabled] = useState(config.selfChatEnabled);
  const [ownerNumber, setOwnerNumber] = useState(config.ownerNumber);
  const [sendCooldownSec, setSendCooldownSec] = useState(
    Math.round(config.sendCooldownMs / 1000),
  );
  const [allowLocalEndpoint, setAllowLocalEndpoint] = useState(config.allowLocalEndpoint);
  const [requireOwnApiKey, setRequireOwnApiKey] = useState(config.requireOwnApiKey);
  // Call name: not saved unless the user touches the field, so the automatic name updates when the model changes.
  const [botName, setBotName] = useState(config.botName);
  const [botNameEdited, setBotNameEdited] = useState(false);
  const [autoReplyEnabled, setAutoReplyEnabled] = useState(config.autoReplyEnabled);
  const [autoReplyGroups, setAutoReplyGroups] = useState(config.autoReplyGroups);
  const [autoReplyContacts, setAutoReplyContacts] = useState(config.autoReplyContacts);
  const [voiceRepliesEnabled, setVoiceRepliesEnabled] = useState(config.voiceRepliesEnabled);
  const [memoryEnabled, setMemoryEnabled] = useState(config.memoryEnabled);
  const [memoryLimit, setMemoryLimit] = useState(config.memoryLimit);
  const [personality, setPersonality] = useState<AIPersonality>(config.personality);
  const [clearingMemory, setClearingMemory] = useState(false);
  const [deletingChatId, setDeletingChatId] = useState<string | null>(null);
  const [memoryFeedback, setMemoryFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [memoryStoreLimit, setMemoryStoreLimit] = useState(config.memoryStoreLimit);
  const [selectedChatIds, setSelectedChatIds] = useState<string[]>([]);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const visibleSelectedIds = selectedChatIds.filter((id) => memoryChats.some((c) => c.chatId === id));
  const [tavilyKeyInput, setTavilyKeyInput] = useState('');
  const [expandedChatId, setExpandedChatId] = useState<string | null>(null);
  const [messagesByChat, setMessagesByChat] = useState<Record<string, ChatMemoryMessage[]>>({});
  const [messagesLoadingId, setMessagesLoadingId] = useState<string | null>(null);
  const [selectedMsgIds, setSelectedMsgIds] = useState<string[]>([]);
  const [msgBusy, setMsgBusy] = useState(false);
  const [deletingFileId, setDeletingFileId] = useState<string | null>(null);

  const handleDeleteFile = async (id: string) => {
    if (!window.confirm(t('setFileDeleteConfirm'))) return;
    setDeletingFileId(id);
    setMemoryFeedback(null);
    try {
      const err = await onDeleteFile(id);
      if (err) setMemoryFeedback({ ok: false, text: err });
    } finally {
      setDeletingFileId(null);
    }
  };

  const displayBotName = botName.trim() || config.botName;

  // Key status is shown based on the provider selected in the form (not the active provider).
  const savedKey = config.providerKeys?.[provider] ?? { hasKey: false, masked: '', source: 'none' as const };

  const toggleChatSelected = (chatId: string) => {
    setSelectedChatIds((cur) =>
      cur.includes(chatId) ? cur.filter((id) => id !== chatId) : [...cur, chatId],
    );
  };

  const handleBulkDelete = async () => {
    if (visibleSelectedIds.length === 0) return;
    if (!window.confirm(t('setConfirmBulk', { count: visibleSelectedIds.length }))) {
      return;
    }
    setBulkDeleting(true);
    setMemoryFeedback(null);
    let failed = 0;
    try {
      for (const chatId of visibleSelectedIds) {
        const err = await onDeleteChatMemory(chatId);
        if (err) failed += 1;
      }
    } finally {
      setSelectedChatIds([]);
      setBulkDeleting(false);
    }
    if (failed > 0) {
      setMemoryFeedback({ ok: false, text: t('setBulkFailed', { count: failed }) });
    }
  };

  const [saving, setSaving] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latencyMs: number;
    text: string;
  } | null>(null);

  useEffect(() => {
    setProvider(config.provider);
    setBaseUrl(config.baseUrl);
    setModel(config.model);
    setImageModel(config.imageModel);
    setSystemPrompt(config.systemPrompt);
    setSelfChatEnabled(config.selfChatEnabled);
    setOwnerNumber(config.ownerNumber);
    setSendCooldownSec(Math.round(config.sendCooldownMs / 1000));
    setAllowLocalEndpoint(config.allowLocalEndpoint);
    setRequireOwnApiKey(config.requireOwnApiKey);
    setBotName(config.botName);
    setBotNameEdited(false);
    setAutoReplyEnabled(config.autoReplyEnabled);
    setAutoReplyGroups(config.autoReplyGroups);
    setAutoReplyContacts(config.autoReplyContacts);
    setVoiceRepliesEnabled(config.voiceRepliesEnabled);
    setMemoryEnabled(config.memoryEnabled);
    setMemoryLimit(config.memoryLimit);
    setMemoryStoreLimit(config.memoryStoreLimit);
    setPersonality(config.personality);
  }, [config]);

  const handleProviderSelect = (next: AIProviderId) => {
    setProvider(next);
    const preset = presets[next];
    if (preset) {
      setBaseUrl(preset.baseUrl);
      setModel(preset.defaultModel);
      if (preset.isLocal) {
        setAllowLocalEndpoint(true);
      }
    }
    setTestResult(null);
  };

  const handleSave = async (e?: FormEvent) => {
    e?.preventDefault();
    setSaving(true);
    setSaveFeedback(null);
    try {
      const patch: Record<string, unknown> = {
        provider,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        imageModel: imageModel.trim(),
        systemPrompt: systemPrompt.trim(),
        selfChatEnabled,
        ownerNumber: ownerNumber.trim(),
        sendCooldownMs: Math.max(1, Math.min(sendCooldownSec, 60)) * 1000,
        allowLocalEndpoint,
        requireOwnApiKey,
        // Sent only if the user changed it. If empty, it reverts to the automatic (model-derived) name.
        ...(botNameEdited ? { botName: botName.trim() } : {}),
        autoReplyEnabled,
        autoReplyGroups,
        autoReplyContacts,
        voiceRepliesEnabled,
        memoryEnabled,
        memoryLimit: Math.max(0, Math.min(Math.round(memoryLimit) || 0, 100000)),
        memoryStoreLimit: Math.max(0, Math.min(Math.round(memoryStoreLimit) || 0, 1000000)),
        personality,
      };
      if (apiKeyInput.trim()) {
        patch.apiKey = apiKeyInput.trim();
      }
      if (tavilyKeyInput.trim()) {
        patch.tavilySearchApiKey = tavilyKeyInput.trim();
      }
      const err = await onSaveConfig(patch);
      if (err) {
        setSaveFeedback({ ok: false, text: err });
      } else {
        setApiKeyInput('');
        setTavilyKeyInput('');
        setSaveFeedback({ ok: true, text: t('setSaved') });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleClearTavilyKey = async () => {
    setSaving(true);
    try {
      const err = await onSaveConfig({ clearTavilySearchKey: true });
      if (err) {
        setSaveFeedback({ ok: false, text: err });
      } else {
        setTavilyKeyInput('');
        setSaveFeedback({ ok: true, text: t('setSaved') });
      }
    } finally {
      setSaving(false);
    }
  };

  const loadChatMessages = async (chatId: string) => {
    setMessagesLoadingId(chatId);
    setMemoryFeedback(null);
    try {
      const res = await onLoadChatMessages(chatId);
      if (res.error) {
        setMemoryFeedback({ ok: false, text: res.error });
      } else {
        setMessagesByChat((cur) => ({ ...cur, [chatId]: res.messages }));
      }
    } finally {
      setMessagesLoadingId(null);
    }
  };

  const toggleExpanded = async (chatId: string) => {
    if (expandedChatId === chatId) {
      setExpandedChatId(null);
      return;
    }
    setExpandedChatId(chatId);
    setSelectedMsgIds([]);
    await loadChatMessages(chatId);
  };

  const toggleMsgSelected = (id: string) => {
    setSelectedMsgIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };

  const handleDeleteSelectedMessages = async (chatId: string) => {
    if (!window.confirm(t('setMsgDeleteConfirm', { count: selectedMsgIds.length }))) return;
    setMsgBusy(true);
    setMemoryFeedback(null);
    try {
      const err = await onDeleteChatMessages(chatId, selectedMsgIds);
      if (err) {
        setMemoryFeedback({ ok: false, text: err });
        return;
      }
      setSelectedMsgIds([]);
      await loadChatMessages(chatId);
    } finally {
      setMsgBusy(false);
    }
  };

  const handleDeleteWholeChat = async (chatId: string) => {
    if (!window.confirm(t('setConfirmBulk', { count: 1 }))) return;
    setMsgBusy(true);
    setMemoryFeedback(null);
    try {
      const err = await onDeleteChatMemory(chatId);
      if (err) {
        setMemoryFeedback({ ok: false, text: err });
      } else {
        setExpandedChatId(null);
        setSelectedMsgIds([]);
      }
    } finally {
      setMsgBusy(false);
    }
  };

  const handleClearKey = async () => {
    setSaving(true);
    try {
      const err = await onSaveConfig({ clearApiKey: true, clearApiKeyFor: provider });
      if (err) {
        setSaveFeedback({ ok: false, text: err });
      } else {
        setApiKeyInput('');
        setSaveFeedback({ ok: true, text: t('setKeyCleared') });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await onTestConnection({
        provider,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        apiKey: apiKeyInput.trim() || undefined,
        allowLocalEndpoint,
      });
      setTestResult({
        ok: res.ok,
        latencyMs: res.latencyMs,
        text: res.ok
          ? t('setTestReply', { model: res.model, reply: res.reply || t('setReady') })
          : res.error || t('setTestFailDefault'),
      });
    } finally {
      setTesting(false);
    }
  };

  const providerEntries = Object.entries(presets) as Array<[AIProviderId, ProviderPreset]>;

  const exampleName = (
    <span className="text-slate-200">&quot;{t('setExample', { name: displayBotName })}&quot;</span>
  );
  const exampleAny = (
    <span className="text-slate-200">&quot;{displayBotName} ...&quot;</span>
  );

  return (
    <form onSubmit={handleSave} className="max-w-4xl mx-auto space-y-6 pb-8">
      {/* Web Search (Tavily) */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-6 space-y-4">
        <div>
          <h3 className="text-base font-semibold text-slate-100 flex items-center gap-2">
            <Search className="w-4 h-4 text-emerald-400" />
            <span>{t('setWebSearchTitle')}</span>
          </h3>
          <p className="text-sm text-slate-400 mt-1 leading-relaxed">{t('setWebSearchDesc')}</p>
        </div>
        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label htmlFor="cfg-tavily-key" className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-slate-400" />
              <span>{t('setTavilyLabel')}</span>
            </label>
            <div className="flex items-center gap-3">
              <a
                href="https://app.tavily.com"
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 whitespace-nowrap"
              >
                <span>{t('setTavilyKeyPage')}</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              {config.tavilySearchKeySource === 'custom' && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleClearTavilyKey}
                  className="text-xs text-red-300 hover:text-red-200 cursor-pointer whitespace-nowrap"
                >
                  {t('setTavilyClear')}
                </button>
              )}
            </div>
          </div>
          <input
            id="cfg-tavily-key"
            type="password"
            autoComplete="off"
            value={tavilyKeyInput}
            onChange={(e) => setTavilyKeyInput(e.target.value)}
            placeholder={
              config.hasTavilySearchKey
                ? t('setTavilySaved', {
                    masked: config.maskedTavilySearchKey,
                    source:
                      config.tavilySearchKeySource === 'env' ? t('setSourceEnv') : t('setSourceCustom'),
                  })
                : t('setTavilyPh')
            }
            className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-sm font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
          />
        </div>
      </section>

      {/* Universal AI Provider Config */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-6 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-800/80">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">{t('setAiTitle')}</h2>
            <p className="text-sm text-slate-400 mt-0.5">{t('setAiDesc')}</p>
          </div>
          <button
            type="button"
            onClick={handleTest}
            disabled={testing}
            className="h-10 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-medium inline-flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            {testing ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FlaskConical className="w-4 h-4 text-emerald-400" />
            )}
            <span>{t('setTestBtn')}</span>
          </button>
        </div>

        {/* Provider Selector Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
          {providerEntries.map(([id, preset]) => {
            const active = provider === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => handleProviderSelect(id)}
                className={`h-11 px-3 rounded-xl border text-sm font-medium transition-colors cursor-pointer whitespace-nowrap truncate ${
                  active
                    ? 'bg-emerald-600/15 border-emerald-500/50 text-emerald-300'
                    : 'bg-[#0B0F17] border-slate-800 hover:border-slate-700 text-slate-300'
                }`}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label htmlFor="cfg-baseurl" className="text-xs font-medium text-slate-300">
                {t('setBaseUrl')}
              </label>
              {provider !== 'custom' && presets[provider] && baseUrl.trim() !== presets[provider].baseUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setBaseUrl(presets[provider].baseUrl);
                    setTestResult(null);
                  }}
                  className="text-xs text-emerald-400 hover:text-emerald-300 cursor-pointer whitespace-nowrap"
                >
                  {t('setUseCorrectUrl')}
                </button>
              )}
            </div>
            <input
              id="cfg-baseurl"
              type="url"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-sm font-mono text-slate-100 focus:outline-none focus:border-emerald-500"
            />
            {/^https?:\/\/(aistudio\.google\.com|makersuite\.google\.com|platform\.openai\.com|console\.groq\.com|platform\.deepseek\.com|platform\.claude\.com|openrouter\.ai\/(keys|settings|models))/i.test(
              baseUrl.trim(),
            ) && (
              <p className="text-xs text-amber-300 mt-1.5 leading-relaxed">
                {t('setKeyPageWarn')}{' '}
                {tr('setKeyPageUse', {
                  provider: presets[provider]?.label || t('setThisProvider'),
                  url: (
                    <span className="font-mono text-amber-200">
                      {presets[provider]?.baseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai/'}
                    </span>
                  ),
                })}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="cfg-model" className="block text-xs font-medium text-slate-300 mb-1.5">
              {t('setModelLabel')}
            </label>
            <input
              id="cfg-model"
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-sm font-mono text-slate-100 focus:outline-none focus:border-emerald-500"
            />
          </div>
        </div>

        {/* Optional image model: when set (OpenAI or Gemini), the bot can create images on WhatsApp */}
        <div>
          <label htmlFor="cfg-image-model" className="block text-xs font-medium text-slate-300 mb-1.5">
            {t('setImageModelLabel')}
          </label>
          <input
            id="cfg-image-model"
            type="text"
            value={imageModel}
            onChange={(e) => setImageModel(e.target.value)}
            className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-sm font-mono text-slate-100 focus:outline-none focus:border-emerald-500"
          />
          <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">{t('setImageModelDesc')}</p>
        </div>

        {/* Masked API Key Field */}
        <div>
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <label htmlFor="cfg-apikey" className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-slate-400" />
              <span>{t('setApiKeyLabel')}</span>
            </label>
            <div className="flex items-center gap-3">
              {presets[provider]?.keyUrl && (
                <a
                  href={presets[provider].keyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>{t('setOfficialKeyPage')}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              {savedKey.source === 'custom' && (
                <button
                  type="button"
                  onClick={handleClearKey}
                  className="text-xs text-red-300 hover:text-red-200 cursor-pointer whitespace-nowrap"
                >
                  {t('setClearKey')}
                </button>
              )}
            </div>
          </div>
          <input
            id="cfg-apikey"
            type="password"
            value={apiKeyInput}
            onChange={(e) => setApiKeyInput(e.target.value)}
            placeholder={
              savedKey.hasKey
                ? t('setKeySaved', {
                    masked: savedKey.masked,
                    source: savedKey.source === 'env' ? t('setSourceEnv') : t('setSourceCustom'),
                  })
                : t('setKeyPh')
            }
            className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-sm font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
          />
        </div>

        <label className="flex items-center justify-between gap-4 pt-2 cursor-pointer">
          <div>
            <div className="text-sm font-medium text-slate-200">{t('setOwnKeyTitle')}</div>
            <div className="text-xs text-slate-400">{t('setOwnKeyDesc')}</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={requireOwnApiKey}
            onClick={() => setRequireOwnApiKey((v) => !v)}
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer ${
              requireOwnApiKey ? 'bg-emerald-600' : 'bg-slate-700'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                requireOwnApiKey ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>

        <label className="flex items-center justify-between gap-4 pt-2 cursor-pointer">
          <div>
            <div className="text-sm font-medium text-slate-200">{t('setLocalTitle')}</div>
            <div className="text-xs text-slate-400">{t('setLocalDesc')}</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={allowLocalEndpoint}
            onClick={() => setAllowLocalEndpoint((v) => !v)}
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer ${
              allowLocalEndpoint ? 'bg-emerald-600' : 'bg-slate-700'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                allowLocalEndpoint ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>

        {testResult && (
          <div
            role="status"
            className={`rounded-xl p-3.5 text-sm flex items-start gap-2.5 border ${
              testResult.ok
                ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-200'
                : 'bg-red-500/10 border-red-500/25 text-red-200'
            }`}
          >
            {testResult.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-400" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
            )}
            <div className="min-w-0">
              <div className="font-medium tabular-nums">
                {testResult.ok
                  ? t('setTestOk', { ms: testResult.latencyMs })
                  : t('setTestFail')}
              </div>
              <div className="text-xs mt-0.5 opacity-90 break-words">{testResult.text}</div>
            </div>
          </div>
        )}
      </section>

      {/* Wake-Word Bot Name & Auto-Reply */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-6 space-y-5">
        <div className="flex items-center gap-2.5">
          <MessageSquareText className="w-4 h-4 text-emerald-400" />
          <div>
            <h3 className="text-base font-semibold text-slate-100">
              {t('setBotNameTitle', { name: displayBotName })}
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {tr('setBotNameDesc', { example: exampleName })}
            </p>
          </div>
        </div>

        <div>
          <label htmlFor="cfg-botname" className="block text-xs font-medium text-slate-300 mb-1.5">
            {t('setBotNameLabel')}
          </label>
          <input
            id="cfg-botname"
            type="text"
            value={botName}
            onChange={(e) => {
              setBotName(e.target.value);
              setBotNameEdited(true);
            }}
            placeholder={config.botName}
            maxLength={32}
            className="w-full md:w-72 h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
          />
        </div>

        <div className="space-y-4 pt-2 border-t border-slate-800/80">
          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-slate-200">{t('setAutoReplyTitle')}</div>
              <div className="text-xs text-slate-400">{t('setAutoReplyDesc')}</div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoReplyEnabled}
              onClick={() => setAutoReplyEnabled((v) => !v)}
              className={`relative w-12 h-7 rounded-full transition-colors shrink-0 cursor-pointer ${
                autoReplyEnabled ? 'bg-emerald-600' : 'bg-slate-700'
              }`}
            >
              <span
                className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white transition-transform ${
                  autoReplyEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </label>

          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-slate-200">{t('setGroupsTitle')}</div>
              <div className="text-xs text-slate-400">
                {tr('setGroupsDesc', { example: exampleAny })}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoReplyGroups}
              onClick={() => setAutoReplyGroups((v) => !v)}
              className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer ${
                autoReplyGroups ? 'bg-emerald-600' : 'bg-slate-700'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                  autoReplyGroups ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </label>

          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-slate-200">{t('setContactsTitle')}</div>
              <div className="text-xs text-slate-400">
                {tr('setContactsDesc', { example: exampleAny })}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoReplyContacts}
              onClick={() => setAutoReplyContacts((v) => !v)}
              className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer ${
                autoReplyContacts ? 'bg-emerald-600' : 'bg-slate-700'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                  autoReplyContacts ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </label>

          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="text-sm font-medium text-slate-200 flex items-center gap-2">
                <Mic className="w-4 h-4 text-emerald-400" />
                <span>{t('setVoiceTitle')}</span>
              </div>
              <div className="text-xs text-slate-400 mt-0.5">
                {t('setVoiceDesc', { name: displayBotName })}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={voiceRepliesEnabled}
              onClick={() => setVoiceRepliesEnabled((v) => !v)}
              className={`relative w-11 h-6 rounded-full transition-colors shrink-0 cursor-pointer ${
                voiceRepliesEnabled ? 'bg-emerald-600' : 'bg-slate-700'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                  voiceRepliesEnabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </label>
        </div>
      </section>

      {/* System Prompt */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-6 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-100">{t('setSysPromptTitle')}</h3>
            <p className="text-xs text-slate-400 mt-0.5">{t('setSysPromptDesc')}</p>
          </div>
        </div>
        <textarea
          rows={5}
          value={systemPrompt}
          onChange={(e) => setSystemPrompt(e.target.value)}
          className="w-full rounded-xl bg-[#0B0F17] border border-slate-800 px-3.5 py-3 text-sm text-slate-100 leading-relaxed focus:outline-none focus:border-emerald-500 resize-y"
        />
      </section>

      {/* Conversation Memory & Personality */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-6 space-y-5">
        <div className="flex items-center gap-2.5">
          <Brain className="w-4 h-4 text-emerald-400" />
          <div>
            <h3 className="text-base font-semibold text-slate-100">{t('setMemTitle')}</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {t('setMemDesc', { name: displayBotName })}
            </p>
          </div>
        </div>

        <label className="flex items-center justify-between gap-4 cursor-pointer">
          <div>
            <div className="text-sm font-medium text-slate-200">{t('setMemToggleTitle')}</div>
            <div className="text-xs text-slate-400 mt-0.5">{t('setMemToggleDesc')}</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={memoryEnabled}
            onClick={() => setMemoryEnabled((v) => !v)}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 cursor-pointer ${
              memoryEnabled ? 'bg-emerald-600' : 'bg-slate-700'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white transition-transform ${
                memoryEnabled ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>

        <div className="pt-4 border-t border-slate-800/80 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="cfg-memory-limit" className="text-xs font-medium text-slate-300">
              {t('setMemLimitLabel')}
            </label>
            <span className="text-xs font-mono tabular-nums text-emerald-400">
              {memoryLimit > 0 ? t('setMsgCount', { count: memoryLimit }) : t('commonAll')}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <input
              id="cfg-memory-limit"
              type="range"
              min={0}
              max={100}
              step={2}
              disabled={!memoryEnabled}
              value={memoryLimit}
              onChange={(e) => setMemoryLimit(Number(e.target.value))}
              className="flex-1 accent-emerald-500 disabled:opacity-40 cursor-pointer"
            />
            <input
              type="number"
              min={0}
              max={100000}
              disabled={!memoryEnabled}
              value={memoryLimit}
              onChange={(e) =>
                setMemoryLimit(Math.max(0, Math.min(Number(e.target.value) || 0, 100000)))
              }
              aria-label={t('setMemLimitAria')}
              className="w-20 h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-sm font-mono tabular-nums text-slate-100 text-center focus:outline-none focus:border-emerald-500 disabled:opacity-40"
            />
          </div>
        </div>

        <div className="pt-4 border-t border-slate-800/80 space-y-2">
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="cfg-memory-store-limit" className="text-xs font-medium text-slate-300">
              {t('setStoreLimitLabel')}
            </label>
            <span className="text-xs font-mono tabular-nums text-emerald-400">
              {memoryStoreLimit > 0 ? t('setMsgCount', { count: memoryStoreLimit }) : t('setUnlimited')}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <input
              id="cfg-memory-store-limit"
              type="number"
              min={0}
              max={1000000}
              disabled={!memoryEnabled}
              value={memoryStoreLimit}
              onChange={(e) =>
                setMemoryStoreLimit(Math.max(0, Math.min(Number(e.target.value) || 0, 1000000)))
              }
              aria-label={t('setStoreLimitAria')}
              className="w-32 h-9 px-2.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-sm font-mono tabular-nums text-slate-100 text-center focus:outline-none focus:border-emerald-500 disabled:opacity-40"
            />
            <p className="text-xs text-slate-500">{t('setStoreHint')}</p>
          </div>
        </div>

        <div className="pt-4 border-t border-slate-800/80 space-y-2.5">
          <div className="text-xs font-medium text-slate-300">{t('setPersonalityLabel')}</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {PERSONALITY_IDS.map((opt) => {
              const active = personality === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setPersonality(opt.id)}
                  className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                    active
                      ? 'bg-emerald-600/15 border-emerald-500/50 text-emerald-200'
                      : 'bg-[#0B0F17] border-slate-800 hover:border-slate-700 text-slate-300'
                  }`}
                >
                  <div className="text-sm font-medium">{t(opt.labelKey)}</div>
                  <div className="text-xs text-slate-400 mt-0.5">{t(opt.descKey)}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="pt-4 border-t border-slate-800/80 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-slate-400 tabular-nums space-y-1">
              <div>
                {t('setStatsLabel')}{' '}
                <span className="text-slate-200">{t('setChatsCount', { count: memoryStats.chatCount })}</span>
                <span aria-hidden="true"> · </span>
                <span className="text-slate-200">{t('setMsgCount', { count: memoryStats.messageCount })}</span>
                {memoryStats.fileCount > 0 && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span className="text-slate-200">{t('setFilesCount', { count: memoryStats.fileCount })}</span>
                  </>
                )}
              </div>
              {memoryFeedback && (
                <div className={memoryFeedback.ok ? 'text-emerald-400' : 'text-red-400'}>
                  {memoryFeedback.text}
                </div>
              )}
            </div>
            <button
              type="button"
              disabled={clearingMemory || memoryStats.messageCount === 0}
              onClick={async () => {
                setClearingMemory(true);
                setMemoryFeedback(null);
                try {
                  const err = await onClearMemory();
                  if (err) {
                    setMemoryFeedback({ ok: false, text: err });
                  } else {
                    setMemoryFeedback({
                      ok: true,
                      text: t('toastMemoryCleared'),
                    });
                  }
                } finally {
                  setClearingMemory(false);
                }
              }}
              className="h-9 px-3.5 rounded-lg border border-slate-700 hover:border-red-500/50 text-slate-300 hover:text-red-300 text-xs font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
            >
              {clearingMemory ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Trash2 className="w-3.5 h-3.5" />
              )}
              <span>{t('setClearAllMem')}</span>
            </button>
          </div>

          {memoryFiles.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-300">{t('setFilesTitle')}</div>
              <ul className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-[#0B0F17] max-h-72 overflow-y-auto">
                {memoryFiles.map((file) => (
                  <li key={file.id} className="flex items-center gap-3 px-3.5 py-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="text-sm text-slate-200 truncate">{file.name}</div>
                      <div className="text-xs text-slate-500 tabular-nums truncate">
                        {file.chatName} · {formatFileSize(file.sizeBytes)} · {new Date(file.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <a
                      href={`/api/media/${encodeURIComponent(file.id)}/download`}
                      aria-label={t('setFileDownload')}
                      title={t('setFileDownload')}
                      className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-300 hover:text-emerald-300 hover:bg-slate-800 cursor-pointer shrink-0"
                    >
                      <Download className="w-4 h-4" />
                    </a>
                    <button
                      type="button"
                      disabled={deletingFileId === file.id}
                      onClick={() => handleDeleteFile(file.id)}
                      aria-label={t('setFileDelete')}
                      title={t('setFileDelete')}
                      className="h-8 w-8 rounded-lg flex items-center justify-center text-slate-300 hover:text-red-300 hover:bg-slate-800 cursor-pointer disabled:opacity-40 shrink-0"
                    >
                      {deletingFileId === file.id ? (
                        <Loader2 className="w-4 h-4 animate-spin" />
                      ) : (
                        <Trash2 className="w-4 h-4" />
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {memoryChats.length > 0 && (
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <button
                type="button"
                onClick={() =>
                  setSelectedChatIds(
                    visibleSelectedIds.length === memoryChats.length
                      ? []
                      : memoryChats.map((c) => c.chatId),
                  )
                }
                className="h-8 px-3 rounded-lg border border-slate-700/80 hover:border-slate-600 text-slate-300 text-xs font-medium cursor-pointer transition-colors"
              >
                {visibleSelectedIds.length === memoryChats.length ? t('setUnselect') : t('setSelectAll')}
              </button>
              <button
                type="button"
                disabled={visibleSelectedIds.length === 0 || bulkDeleting}
                onClick={handleBulkDelete}
                className="h-8 px-3 rounded-lg border border-red-500/40 hover:bg-red-500/10 text-red-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors"
              >
                {bulkDeleting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Trash2 className="w-3.5 h-3.5" />
                )}
                <span>{t('setDeleteSelected', { count: visibleSelectedIds.length })}</span>
              </button>
            </div>
          )}
          {memoryChats.length > 0 ? (
            <div className="divide-y divide-slate-800/80 border border-slate-800/80 rounded-xl bg-[#0B0F17] max-h-72 overflow-y-auto">
              {memoryChats.map((chat) => {
                const isDeleting = deletingChatId === chat.chatId;
                const isOpen = expandedChatId === chat.chatId;
                const chatMessages = messagesByChat[chat.chatId] ?? [];
                return (
                  <Fragment key={chat.chatId}>
                  <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                    <input
                      type="checkbox"
                      checked={selectedChatIds.includes(chat.chatId)}
                      onChange={() => toggleChatSelected(chat.chatId)}
                      aria-label={t('setSelectChatAria', { name: chat.name })}
                      className="w-4 h-4 accent-emerald-500 shrink-0 cursor-pointer"
                    />
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-slate-800/80 text-slate-300 flex items-center justify-center shrink-0">
                        {chat.isGroup ? (
                          <Users className="w-4 h-4" />
                        ) : (
                          <User className="w-4 h-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-slate-100 truncate">
                          {chat.name}
                        </div>
                        <div className="text-xs text-slate-400 truncate tabular-nums">
                          <span>{chat.isGroup ? t('setGroup') : t('setPerson')}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{t('setMsgCount', { count: chat.messageCount })}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{chat.lastMessagePreview}</span>
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleExpanded(chat.chatId)}
                      aria-expanded={isOpen}
                      aria-label={isOpen ? t('setMsgsClose') : t('setMsgsOpen')}
                      title={isOpen ? t('setMsgsClose') : t('setMsgsOpen')}
                      className="h-8 w-8 rounded-lg border border-slate-700/80 hover:border-slate-600 text-slate-300 inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                    >
                      {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      disabled={isDeleting}
                      onClick={async () => {
                        setDeletingChatId(chat.chatId);
                        setMemoryFeedback(null);
                        try {
                          const err = await onDeleteChatMemory(chat.chatId);
                          if (err) {
                            setMemoryFeedback({ ok: false, text: err });
                          }
                        } finally {
                          setDeletingChatId(null);
                        }
                      }}
                      className="h-8 px-2.5 rounded-lg border border-slate-700/80 hover:border-red-500/50 text-slate-300 hover:text-red-300 text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 transition-colors"
                    >
                      {isDeleting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                      <span>{t('setDelete')}</span>
                    </button>
                  </div>
                  {isOpen && (
                    <div className="px-3.5 pb-3 pt-1 bg-[#0A0E15] space-y-2.5">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <button
                          type="button"
                          disabled={selectedMsgIds.length === 0 || msgBusy}
                          onClick={() => handleDeleteSelectedMessages(chat.chatId)}
                          className="h-8 px-3 rounded-lg border border-red-500/40 hover:bg-red-500/10 text-red-300 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40 transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{t('setDeleteSelectedMsgs', { count: selectedMsgIds.length })}</span>
                        </button>
                        <button
                          type="button"
                          disabled={msgBusy}
                          onClick={() => handleDeleteWholeChat(chat.chatId)}
                          className="h-8 px-3 rounded-lg border border-slate-700/80 hover:border-red-500/50 text-slate-300 hover:text-red-300 text-xs font-medium cursor-pointer disabled:opacity-40 transition-colors"
                        >
                          {t('setDeleteAllInChat')}
                        </button>
                      </div>
                      {messagesLoadingId === chat.chatId ? (
                        <div className="text-xs text-slate-400">{t('setMsgsLoading')}</div>
                      ) : chatMessages.length === 0 ? (
                        <div className="text-xs text-slate-500">{t('setMsgsEmpty')}</div>
                      ) : (
                        <div className="max-h-64 overflow-y-auto space-y-1">
                          {chatMessages.map((msg) => (
                            <label
                              key={msg.id}
                              className="flex items-start gap-3 rounded-lg px-2.5 py-2 hover:bg-slate-800/40 cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={selectedMsgIds.includes(msg.id)}
                                onChange={() => toggleMsgSelected(msg.id)}
                                aria-label={t('setMsgSelectAria')}
                                className="mt-0.5 w-4 h-4 accent-emerald-500 shrink-0 cursor-pointer"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="text-[11px] text-slate-400 tabular-nums">
                                  <span className={msg.role === 'assistant' ? 'text-emerald-300' : 'text-slate-300'}>
                                    {msg.role === 'assistant'
                                      ? t('setMsgFromBot')
                                      : msg.senderName || t('setMsgFromUser')}
                                  </span>
                                  <span aria-hidden="true"> · </span>
                                  <span>{new Date(msg.timestamp).toLocaleString()}</span>
                                </div>
                                <div className="text-sm text-slate-200 whitespace-pre-wrap break-words">
                                  {msg.content}
                                </div>
                              </div>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                  </Fragment>
                );
              })}
            </div>
          ) : (
            <div className="text-xs text-slate-500">{t('setMemEmpty')}</div>
          )}
        </div>
      </section>

      {/* Owner Lock & Spam Protection */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-6 space-y-5">
        <div className="flex items-center gap-2.5">
          <Lock className="w-4 h-4 text-emerald-400" />
          <h3 className="text-base font-semibold text-slate-100">{t('setOwnerTitle')}</h3>
        </div>

        <label className="flex items-center justify-between gap-4 cursor-pointer">
          <div>
            <div className="text-sm font-medium text-slate-200">{t('setSelfChatTitle')}</div>
            <div className="text-xs text-slate-400 mt-0.5">{t('setSelfChatDesc')}</div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={selfChatEnabled}
            onClick={() => setSelfChatEnabled((v) => !v)}
            className={`relative w-12 h-7 rounded-full transition-colors shrink-0 cursor-pointer ${
              selfChatEnabled ? 'bg-emerald-600' : 'bg-slate-700'
            }`}
          >
            <span
              className={`absolute top-1 left-1 w-5 h-5 rounded-full bg-white transition-transform ${
                selfChatEnabled ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </button>
        </label>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800/80">
          <div>
            <label htmlFor="cfg-owner" className="block text-xs font-medium text-slate-300 mb-1.5">
              {t('setOwnerLabel')}
            </label>
            <input
              id="cfg-owner"
              type="tel"
              autoComplete="off"
              value={ownerNumber}
              onChange={(e) => setOwnerNumber(e.target.value)}
              className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-sm font-mono tabular-nums text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
          </div>

          <div>
            <label htmlFor="cfg-cooldown" className="block text-xs font-medium text-slate-300 mb-1.5">
              {t('setCooldownLabel')}
            </label>
            <input
              id="cfg-cooldown"
              type="number"
              min={1}
              max={60}
              value={sendCooldownSec}
              disabled={!selfChatEnabled}
              onChange={(e) => setSendCooldownSec(Number(e.target.value) || 4)}
              className="w-full h-11 px-3.5 rounded-lg bg-[#0B0F17] border border-slate-800 text-sm font-mono tabular-nums text-slate-100 focus:outline-none focus:border-emerald-500 disabled:opacity-40 disabled:cursor-not-allowed"
            />
          </div>
        </div>
      </section>

      {/* Sticky Save Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
        <div className="text-sm">
          {saveFeedback && (
            <span className={saveFeedback.ok ? 'text-emerald-400' : 'text-red-400'}>
              {saveFeedback.text}
            </span>
          )}
        </div>
        <button
          type="submit"
          disabled={saving}
          className="h-11 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 text-white text-sm font-medium inline-flex items-center justify-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          <span>{t('setSave')}</span>
        </button>
      </div>

      {/* Direct Access Notice */}
      <section className="bg-[#111827] border border-slate-800/80 rounded-2xl p-6 space-y-2">
        <h3 className="text-base font-semibold text-slate-100">{t('setAccessTitle')}</h3>
        <p className="text-xs text-slate-400 leading-relaxed">{t('setAccessDesc')}</p>
      </section>
    </form>
  );
}
