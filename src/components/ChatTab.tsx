import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Send,
  Mic,
  MicOff,
  Check,
  X,
  Trash2,
  ChevronDown,
  ChevronUp,
  AlertCircle,
  Loader2,
  User,
  Paperclip,
  Download,
} from 'lucide-react';
import type {
  ChatMessage,
  MediaFileItem,
  PendingAction,
  SafeAppConfig,
  WhatsAppStatusSnapshot,
} from '../types';
import { useLocale, useSpeechLang, useT } from '../LanguageContext';

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

// Dosya yükleme kabul edilen biçimler (sunucudaki belge okuyucusuyla aynı).
const ATTACH_ACCEPT = '.pdf,.docx,.odt,.xlsx,.csv,.txt,.md,.json';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function AttachmentChip({ file, downloadable }: { file: MediaFileItem; downloadable: boolean }) {
  const content = (
    <>
      <Paperclip className="w-3.5 h-3.5 text-slate-400 shrink-0" />
      <span className="truncate max-w-[220px]">{file.name}</span>
      <span className="text-slate-500 shrink-0">{formatBytes(file.sizeBytes)}</span>
      {downloadable && <Download className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
    </>
  );
  const className =
    'inline-flex items-center gap-2 px-3 py-2 rounded-xl bg-[#0B0F17] border border-slate-800 text-xs text-slate-200 max-w-full';
  return downloadable ? (
    <a
      href={`/api/media/${encodeURIComponent(file.id)}/download`}
      className={`${className} hover:border-emerald-500/50 transition-colors`}
    >
      {content}
    </a>
  ) : (
    <div className={className}>{content}</div>
  );
}

interface ChatTabProps {
  messages: ChatMessage[];
  pendingActions: PendingAction[];
  config: SafeAppConfig;
  whatsappStatus: WhatsAppStatusSnapshot;
  sending: boolean;
  onSendMessage: (text: string, attachmentId?: string) => Promise<void>;
  onUploadFile: (file: File) => Promise<MediaFileItem | null>;
  onClearChat: () => Promise<void>;
  onConfirmAction: (actionId: string, messageText: string) => Promise<string | null>;
  onCancelAction: (actionId: string) => Promise<void>;
  onOpenSettings: () => void;
  onToggleBot: (active: boolean) => Promise<void>;
}

function ActionConfirmationCard({
  action,
  onConfirm,
  onCancel,
}: {
  action: PendingAction;
  onConfirm: (actionId: string, messageText: string) => Promise<string | null>;
  onCancel: (actionId: string) => Promise<void>;
}) {
  const t = useT();
  const locale = useLocale();
  const [draft, setDraft] = useState(action.messageText);
  const [busy, setBusy] = useState<'confirm' | 'cancel' | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(action.errorDetail || null);

  useEffect(() => {
    setDraft(action.messageText);
  }, [action.messageText]);

  useEffect(() => {
    if (action.errorDetail) {
      setInlineError(action.errorDetail);
    }
  }, [action.errorDetail]);

  const isPending = action.status === 'pending';

  const handleConfirm = async () => {
    setInlineError(null);
    setBusy('confirm');
    try {
      const err = await onConfirm(action.id, draft);
      if (err) setInlineError(err);
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    setInlineError(null);
    setBusy('cancel');
    try {
      await onCancel(action.id);
    } finally {
      setBusy(null);
    }
  };

  const statusText =
    action.status === 'sent'
      ? t('commonSent')
      : action.status === 'cancelled'
        ? t('commonCancelled')
        : action.status === 'failed'
          ? t('chatStatusFailed')
          : t('chatStatusPending');

  const statusTone =
    action.status === 'sent'
      ? 'text-emerald-400'
      : action.status === 'cancelled'
        ? 'text-slate-400'
        : action.status === 'failed'
          ? 'text-red-400'
          : 'text-amber-400';

  return (
    <div className="bg-[#111827] border border-slate-700/80 rounded-2xl p-4 sm:p-5 space-y-4 max-w-xl">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center text-slate-200 shrink-0">
            <User className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-semibold text-slate-100 truncate">
              {action.contactName}
            </div>
            <div className="text-xs font-mono tabular-nums text-slate-400">
              +{action.phoneNumber}
            </div>
          </div>
        </div>
        <span className={`text-xs font-medium whitespace-nowrap shrink-0 ${statusTone}`}>
          {statusText}
        </span>
      </div>

      <div>
        <label
          htmlFor={`action-text-${action.id}`}
          className="block text-xs text-slate-400 mb-1.5"
        >
          {t('chatMessageLabel')} {isPending && t('chatEditHint')}
        </label>
        <textarea
          id={`action-text-${action.id}`}
          rows={3}
          value={draft}
          disabled={!isPending || busy !== null}
          onChange={(e) => setDraft(e.target.value)}
          className="w-full rounded-xl bg-[#0B0F17] border border-slate-800 px-3.5 py-2.5 text-sm text-slate-100 leading-relaxed focus:outline-none focus:border-emerald-500 disabled:opacity-75 resize-y transition-colors"
        />
      </div>

      {inlineError && (
        <div
          role="alert"
          className="text-xs text-red-300 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2 flex items-start gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{inlineError}</span>
        </div>
      )}

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
        <div className="text-xs text-slate-500 tabular-nums">
          {new Date(action.createdAt).toLocaleTimeString(locale, {
            hour: '2-digit',
            minute: '2-digit',
          })}
          <span aria-hidden="true"> · </span>
          <span>{action.source === 'self-chat' ? t('sourceSelfChat') : t('sourceWebPanel')}</span>
        </div>

        {isPending && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCancel}
              disabled={busy !== null}
              className="flex-1 sm:flex-none min-h-[42px] px-4 rounded-lg border border-slate-700 hover:border-red-500/50 text-slate-300 hover:text-red-300 text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              <X className="w-4 h-4" />
              <span>{t('chatCancelAction')}</span>
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={busy !== null || !draft.trim()}
              className="flex-1 sm:flex-none min-h-[42px] px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
            >
              {busy === 'confirm' ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Check className="w-4 h-4" />
              )}
              <span>{t('chatConfirmAction')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function ChatTab({
  messages,
  pendingActions,
  config,
  whatsappStatus,
  sending,
  onSendMessage,
  onUploadFile,
  onClearChat,
  onConfirmAction,
  onCancelAction,
  onOpenSettings,
  onToggleBot,
}: ChatTabProps) {
  const t = useT();
  const locale = useLocale();
  const speechLang = useSpeechLang();
  const samplePrompts = [t('chatSample1'), t('chatSample2'), t('chatSample3')];
  // Özel (custom) sağlayıcı anahtarsız da çalışabilir; yalnızca diğer sağlayıcılar anahtar ister.
  const needsApiKey = config.provider !== 'ollama' && config.provider !== 'custom' && !config.hasApiKey;
  const isBlocked = !config.botActive || needsApiKey;
  const [input, setInput] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [pendingFile, setPendingFile] = useState<MediaFileItem | null>(null);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [expandedTraceId, setExpandedTraceId] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, pendingActions.length, sending]);

  useEffect(() => {
    return () => {
      recognitionRef.current?.stop();
    };
  }, []);

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = input.trim();
    if ((!trimmed && !pendingFile) || sending || uploading) return;
    const attachmentId = pendingFile?.id;
    setInput('');
    setPendingFile(null);
    await onSendMessage(trimmed, attachmentId);
  };

  const handleFilePick = async (file: File | undefined) => {
    if (!file) return;
    setUploading(true);
    try {
      const uploaded = await onUploadFile(file);
      if (uploaded) setPendingFile(uploaded);
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const toggleVoice = () => {
    setVoiceNote(null);
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setVoiceNote(t('voiceUnsupported'));
      return;
    }

    try {
      const rec = new SpeechRec();
      rec.lang = speechLang;
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (event) => {
        const transcript = event.results[0]?.[0]?.transcript || '';
        if (transcript) {
          setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
        }
      };
      rec.onerror = (ev) => {
        setVoiceNote(ev.error === 'not-allowed' ? t('voiceDenied') : t('voiceNotDetected'));
        setListening(false);
      };
      rec.onend = () => {
        setListening(false);
      };
      recognitionRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setVoiceNote(t('voiceStartFail'));
      setListening(false);
    }
  };

  const actionsById = new Map<string, PendingAction>();
  for (const act of pendingActions) {
    actionsById.set(act.id, act);
  }
  const linkedActionIds = new Set(
    messages.map((m) => m.pendingActionId).filter((id): id is string => Boolean(id)),
  );
  const orphanPendingActions = pendingActions.filter(
    (a) => !linkedActionIds.has(a.id) && a.status === 'pending',
  );

  const memoryState = config.memoryEnabled
    ? t('chatMemoryOn', {
        limit: config.memoryLimit > 0 ? config.memoryLimit : t('commonAll'),
      })
    : t('commonOff');

  return (
    <div className="max-w-4xl mx-auto h-full flex flex-col min-h-[calc(100vh-11rem)]">
      {/* Compact Context Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-4 border-b border-slate-800/80 text-xs text-slate-400">
        <div className="flex flex-wrap items-center gap-2">
          <span>{t('chatCtxModel', { model: config.model })}</span>
          <span aria-hidden="true">·</span>
          <span>{t('chatCtxName', { name: config.botName })}</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{t('chatCtxMemory', { state: memoryState })}</span>
          <span aria-hidden="true">·</span>
          <span>
            {t('chatCtxWhitelist', {
              state: config.whitelistMode ? t('commonOn') : t('commonOff'),
            })}
          </span>
          {whatsappStatus.state !== 'connected' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-amber-400">{t('chatCtxWaOff')}</span>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={onClearChat}
          className="inline-flex items-center gap-1.5 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>{t('chatClear')}</span>
        </button>
      </div>

      {/* Transcript Stream */}
      <div className="flex-1 space-y-5 overflow-y-auto pr-1 pb-6">
        {messages.length <= 1 && (
          <div className="flex flex-wrap gap-2 pb-2">
            {samplePrompts.map((prompt) => (
              <button
                key={prompt}
                type="button"
                onClick={() => setInput(prompt)}
                className="text-xs px-3 py-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-800 text-slate-300 transition-colors cursor-pointer"
              >
                {prompt}
              </button>
            ))}
          </div>
        )}

        {messages.map((msg) => {
          const isUser = msg.role === 'user';
          const linkedAction = msg.pendingActionId ? actionsById.get(msg.pendingActionId) : undefined;
          const isExpanded = expandedTraceId === msg.id;

          return (
            <div key={msg.id} className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} gap-2`}>
              <div
                className={`max-w-[88%] sm:max-w-[78%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                  isUser
                    ? 'bg-emerald-600/20 border border-emerald-500/30 text-slate-100'
                    : msg.isError
                      ? 'bg-red-500/10 border border-red-500/25 text-red-200'
                      : 'bg-[#111827] border border-slate-800/80 text-slate-200'
                }`}
              >
                <div className="whitespace-pre-wrap break-words">{msg.content}</div>
              </div>

              {msg.attachments && msg.attachments.length > 0 && (
                <div className="flex flex-wrap gap-2 max-w-[88%] sm:max-w-[78%]">
                  {msg.attachments.map((file) => (
                    <AttachmentChip key={file.id} file={file} downloadable />
                  ))}
                </div>
              )}

              <div className="flex items-center gap-2 text-xs text-slate-500 px-1 tabular-nums">
                <span>
                  {isUser
                    ? msg.source === 'self-chat'
                      ? t('chatYouSelf')
                      : t('chatYou')
                    : t('chatAssistant')}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {new Date(msg.timestamp).toLocaleTimeString(locale, {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
                {msg.toolTrace && msg.toolTrace.length > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => setExpandedTraceId(isExpanded ? null : msg.id)}
                      className="inline-flex items-center gap-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                    >
                      <span>{t('chatToolCalls', { count: msg.toolTrace.length })}</span>
                      {isExpanded ? (
                        <ChevronUp className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>
                  </>
                )}
              </div>

              {isExpanded && msg.toolTrace && (
                <div className="max-w-xl bg-[#0B0F17] border border-slate-800 rounded-xl px-3.5 py-2.5 text-xs font-mono text-slate-400 space-y-1">
                  {msg.toolTrace.map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                </div>
              )}

              {linkedAction && (
                <div className="w-full pt-1">
                  <ActionConfirmationCard
                    action={linkedAction}
                    onConfirm={onConfirmAction}
                    onCancel={onCancelAction}
                  />
                </div>
              )}
            </div>
          );
        })}

        {orphanPendingActions.map((act) => (
          <div key={act.id} className="space-y-2">
            <div className="text-xs text-amber-400">{t('chatPendingLabel')}</div>
            <ActionConfirmationCard
              action={act}
              onConfirm={onConfirmAction}
              onCancel={onCancelAction}
            />
          </div>
        ))}

        {sending && (
          <div className="flex items-center gap-2 text-sm text-slate-400 px-1">
            <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
            <span>{t('chatProcessing')}</span>
          </div>
        )}

        <div ref={endRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={handleSubmit}
        className="sticky bottom-0 bg-[#0B0F17]/95 backdrop-blur-sm pt-3 pb-1 border-t border-slate-800/80 space-y-2"
      >
        {!config.botActive && (
          <div className="flex items-center justify-between gap-3 bg-amber-500/10 border border-amber-500/25 rounded-xl px-3.5 py-2.5 text-xs text-amber-200">
            <span>{t('chatBotPausedNotice')}</span>
            <button
              type="button"
              onClick={() => onToggleBot(true)}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t('botStartBtn')}
            </button>
          </div>
        )}
        {config.botActive && needsApiKey && (
          <div className="flex items-center justify-between gap-3 bg-amber-500/10 border border-amber-500/25 rounded-xl px-3.5 py-2.5 text-xs text-amber-200">
            <span>{t('chatNeedKeyNotice')}</span>
            <button
              type="button"
              onClick={onOpenSettings}
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              {t('chatEnterKey')}
            </button>
          </div>
        )}
        {voiceNote && (
          <div className="text-xs text-amber-300 px-1">{voiceNote}</div>
        )}
        {(pendingFile || uploading) && (
          <div className="flex items-center gap-2 px-1">
            {uploading ? (
              <span className="inline-flex items-center gap-2 text-xs text-slate-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                {t('chatFileUploading')}
              </span>
            ) : (
              pendingFile && (
                <>
                  <AttachmentChip file={pendingFile} downloadable={false} />
                  <button
                    type="button"
                    onClick={() => setPendingFile(null)}
                    aria-label={t('chatFileRemove')}
                    className="h-7 w-7 rounded-lg flex items-center justify-center text-slate-400 hover:text-slate-200 hover:bg-slate-800 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </>
              )
            )}
          </div>
        )}
        <div className="flex items-end gap-2">
          <input
            ref={fileInputRef}
            type="file"
            accept={ATTACH_ACCEPT}
            className="hidden"
            onChange={(e) => void handleFilePick(e.target.files?.[0])}
          />
          <button
            type="button"
            disabled={isBlocked || uploading || sending}
            onClick={() => fileInputRef.current?.click()}
            aria-label={t('chatAttachAria')}
            title={t('chatAttachAria')}
            className="h-11 w-11 rounded-xl flex items-center justify-center shrink-0 border bg-[#111827] border-slate-800 hover:border-slate-700 text-slate-300 transition-colors cursor-pointer disabled:opacity-40"
          >
            <Paperclip className="w-5 h-5" />
          </button>
          <button
            type="button"
            disabled={isBlocked}
            onClick={toggleVoice}
            aria-label={listening ? t('chatStopVoice') : t('chatStartVoice')}
            className={`h-11 w-11 rounded-xl flex items-center justify-center shrink-0 border transition-colors cursor-pointer disabled:opacity-40 ${
              listening
                ? 'bg-red-500/20 border-red-500/40 text-red-300'
                : 'bg-[#111827] border-slate-800 hover:border-slate-700 text-slate-300'
            }`}
          >
            {listening ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>

          <textarea
            rows={1}
            value={input}
            disabled={isBlocked}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void handleSubmit();
              }
            }}
            placeholder={
              !config.botActive
                ? t('chatPhPaused')
                : needsApiKey
                  ? t('chatPhNeedKey')
                  : listening
                    ? t('chatPhListening')
                    : t('chatPhExample')
            }
            className="flex-1 min-h-[44px] max-h-32 rounded-xl bg-[#111827] border border-slate-800 px-4 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500 disabled:opacity-50 resize-none transition-colors"
          />

          <button
            type="submit"
            disabled={sending || uploading || (!input.trim() && !pendingFile) || isBlocked}
            aria-label={t('chatSendAria')}
            className="h-11 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2 shrink-0 transition-colors cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">{t('chatSend')}</span>
          </button>
        </div>
      </form>
    </div>
  );
}
