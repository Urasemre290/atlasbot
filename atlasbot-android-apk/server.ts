import './server/env.ts';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { Server as SocketIOServer } from 'socket.io';
import {
  aiErrorLog,
  formatAiError,
  generateMediaWakeWordReply,
  generateWakeWordReply,
  MediaError,
  matchesWakeWord,
  matchesWakeWordAtStart,
  runAiCommand,
  supportsVoiceTranscription,
  testAiConnection,
  transcribeAudioMessage,
} from './server/aiService.ts';
import {
  analyzeChatMedia,
  loadChatDocumentContext,
  type ChatDocumentContext,
  type MediaListItem,
  type MediaTools,
} from './server/aiService.ts';
import { documentFormatFromName, DOCUMENT_MIME, type GeneratedFile } from './server/documentService.ts';
import {
  deleteChatMediaFiles,
  getChatMediaMeta,
  listAllChatMedia,
  listChatMedia,
  MEDIA_SAVE_MAX_FILE_BYTES,
  readChatMedia,
  saveChatMedia,
  type ChatMediaKind,
  type ChatMediaMeta,
} from './server/mediaStore.ts';
import {
  addManualContact,
  appendChatMemory,
  appendLog,
  deleteChatMemory,
  deleteChatMemoryMessages,
  getChatMemoryMessages,
  getConfig,
  getContactsWithWhitelist,
  getEffectiveCooldownMs,
  getLogs,
  getMemoryChatSummaries,
  getMemoryStats,
  getSafeConfig,
  getStoredContacts,
  getWhitelist,
  initStorage,
  normalizePhone,
  PROVIDER_PRESETS,
  removeManualContact,
  saveWhitelist,
  toggleWhitelistId,
  updateConfig,
  clearAllChatMemory,
  getChatMemory,
  type AuditLogInput,
} from './server/storageService.ts';
import type {
  AIPersonality,
  AIProviderId,
  AuditLogEntry,
  ChatMessage,
  ContactItem,
  MediaFileItem,
  PendingAction,
} from './server/types.ts';
import {
  isValidPairingPhone,
  WhatsAppService,
  type IncomingWhatsAppMessage,
} from './server/whatsappService.ts';
import { AppError, L, normalizeLanguage, onUiLanguageChange, setUiLanguage, st, type LogText } from './server/i18n.ts';

initStorage();

const PORT = Number(process.env.PORT || 3000);
// The panel has no admin password, so it listens only on this computer;
// 0.0.0.0 is used so the container can be reached from outside Docker (compose binds only to 127.0.0.1).
const HOST = process.env.IN_DOCKER === 'true' ? '0.0.0.0' : '127.0.0.1';
// Only requests from local host names are accepted (protection against DNS rebinding attacks).
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLocalHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.trim().toLowerCase();
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return LOCAL_HOSTNAMES.has(name);
}
// Default: production mode (serves the compiled dist/ UI). For development, `npm run dev` (--dev).
const isDev = process.argv.includes('--dev') || process.env.NODE_ENV === 'development';

// In-memory authoritative state for pending actions & chat transcript
const pendingActions = new Map<string, PendingAction>();
const chatMessages: ChatMessage[] = [
  {
    id: 'msg_welcome',
    role: 'assistant',
    content:
      st('welcomeMessage'),
    timestamp: new Date().toISOString(),
    source: 'web',
  },
];

// If the welcome message has not been changed yet, it is also updated when the UI language changes.
onUiLanguageChange(() => {
  const welcome = chatMessages[0];
  if (welcome?.id === 'msg_welcome') {
    welcome.content = st('welcomeMessage');
    io.to('authenticated').emit('chat:welcome', welcome);
  }
  // Logs are re-translated into the selected language and sent to open panels.
  io.to('authenticated').emit('logs:updated', getLogs().slice(0, 300));
});

// Per-chat cooldown map for wake-word auto-replies
const wakeWordLastReplyAt = new Map<string, number>();

// A gap equal to the wait time is kept between self-chat commands.
// A command that arrives before the gap ends is not rejected; it is processed when its turn comes.
let nextSelfChatSlotAt = 0;
async function runPacedSelfChatCommand(commandText: string): Promise<void> {
  const cooldownMs = getEffectiveCooldownMs(getConfig());
  if (cooldownMs > 0) {
    const now = Date.now();
    const slotAt = Math.max(now, nextSelfChatSlotAt);
    nextSelfChatSlotAt = slotAt + cooldownMs;
    if (slotAt > now) {
      await new Promise<void>((resolve) => setTimeout(resolve, slotAt - now));
    }
  }
  await processIncomingCommand(commandText, 'self-chat');
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '512kb' }));
app.use((req: Request, res: Response, next: NextFunction) => {
  if (!isLocalHostHeader(req.headers.host)) {
    res.status(403).json({ error: 'Forbidden host' });
    return;
  }
  next();
});

// Express 4 does not catch rejected Promises in async handlers. This wrapper
// passes errors to the error middleware; otherwise the request can hang or the process can crash.
type RouteHandler = (req: Request, res: Response) => unknown;
function asyncRoute(handler: RouteHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(handler(req, res)).catch(next);
  };
}
// The UI language is sent in a header with every request; server messages are generated in that language.
app.use((req: Request, _res: Response, next: NextFunction) => {
  const header = req.headers['x-ui-language'];
  if (typeof header === 'string') setUiLanguage(header);
  next();
});

const httpServer = http.createServer(app);
const io = new SocketIOServer(httpServer, {
  cors: {
    origin: false,
  },
});
io.use((socket, next) => {
  if (!isLocalHostHeader(socket.handshake.headers.host)) {
    next(new Error('forbidden'));
    return;
  }
  next();
});

function getSearchableContacts(): ContactItem[] {
  const config = getConfig();
  const all = getContactsWithWhitelist(getStoredContacts());
  if (config.whitelistMode) {
    return all.filter((c) => c.whitelisted);
  }
  return all;
}

function isContactAllowed(contactId: string): boolean {
  const config = getConfig();
  if (!config.whitelistMode) return true;
  return getWhitelist().includes(contactId);
}

function recordAndEmitLog(entry: AuditLogInput): AuditLogEntry {
  const created = appendLog(entry);
  io.to('authenticated').emit('log:created', created);
  return created;
}

function createPendingAction(params: {
  source: 'web' | 'self-chat';
  contactId: string;
  contactName: string;
  phoneNumber: string;
  messageText: string;
  command: string;
  provider: string;
  model: string;
}): PendingAction {
  const action: PendingAction = {
    id: `act_${crypto.randomUUID().slice(0, 8)}`,
    createdAt: new Date().toISOString(),
    source: params.source,
    contactId: params.contactId,
    contactName: params.contactName,
    phoneNumber: params.phoneNumber,
    messageText: params.messageText,
    command: params.command,
    provider: params.provider,
    model: params.model,
    status: 'pending',
  };
  pendingActions.set(action.id, action);
  io.to('authenticated').emit('action:created', action);
  recordAndEmitLog({
    source: params.source,
    provider: params.provider,
    model: params.model,
    command: params.command,
    contactId: params.contactId,
    contactName: params.contactName,
    phoneNumber: params.phoneNumber,
    messageText: params.messageText,
    status: 'pending',
  });
  return action;
}

const whatsapp = new WhatsAppService({
  onStatusChange: (status) => {
    io.to('authenticated').emit('whatsapp:status', status);
  },
  onContactsUpdated: (contacts) => {
    io.to('authenticated').emit('contacts:updated', contacts);
  },
  onSystemEvent: (message, level) => {
    const cfg = getConfig();
    recordAndEmitLog({
      source: 'system',
      provider: cfg.provider,
      model: cfg.model,
      command: message,
      status: level === 'error' ? 'error' : 'info',
      errorDetail: level === 'error' ? message : undefined,
    });
  },
  onSelfChatCommand: (commandText) => {
    void runPacedSelfChatCommand(commandText);
  },
  onIncomingMessage: (event) => {
    void handleIncomingWhatsAppMessage(event);
  },
});

// Files uploaded from the panel are stored under this fixed ID (kept separate from WhatsApp chats).
const WEB_CHAT_ID = 'web-panel';

function mediaItemFor(meta: ChatMediaMeta, chatNames?: Map<string, string>): MediaFileItem {
  const chatName =
    meta.chatId === WEB_CHAT_ID
      ? st('webPanelChatName')
      : (chatNames?.get(meta.chatId) ?? getMemoryChatSummaries().find((c) => c.chatId === meta.chatId)?.name) ||
        meta.chatId;
  return {
    id: meta.id,
    name: meta.fileName,
    kind: meta.kind,
    mimeType: meta.mimeType,
    sizeBytes: meta.sizeBytes,
    createdAt: meta.createdAt,
    chatId: meta.chatId,
    chatName,
  };
}

function listMediaFiles(): MediaFileItem[] {
  const chatNames = new Map(getMemoryChatSummaries().map((c) => [c.chatId, c.name] as const));
  return listAllChatMedia().map((meta) => mediaItemFor(meta, chatNames));
}

function emitMemoryUpdated(): {
  stats: ReturnType<typeof getMemoryStats>;
  chats: ReturnType<typeof getMemoryChatSummaries>;
  files: MediaFileItem[];
} {
  const payload = {
    stats: getMemoryStats(),
    chats: getMemoryChatSummaries(),
    files: listMediaFiles(),
  };
  io.to('authenticated').emit('memory:updated', payload);
  return payload;
}

// Saves files created by the AI and sends them to the WhatsApp chat.
async function sendGeneratedFiles(
  remoteJid: string,
  files: GeneratedFile[],
  quotedMsg: IncomingWhatsAppMessage['quotedMsg'],
  chatMeta: { name: string; isGroup: boolean },
  memoryEnabled: boolean,
): Promise<void> {
  for (const file of files) {
    const saved = saveChatMedia({
      chatId: remoteJid,
      kind: 'document',
      mimeType: file.mimeType,
      fileName: file.fileName,
      buffer: file.buffer,
    });
    if (memoryEnabled) {
      appendChatMemory(
        remoteJid,
        'assistant',
        `${st('docMsgTag')} ${file.fileName}`,
        undefined,
        chatMeta,
        saved ? { id: saved.id, kind: saved.kind, name: saved.fileName } : undefined,
      );
      emitMemoryUpdated();
    }
    try {
      await whatsapp.sendDocumentReply(remoteJid, file, '', quotedMsg);
    } catch (err) {
      recordAndEmitLog({
        source: 'system',
        provider: getSafeConfig().provider,
        model: getSafeConfig().model,
        command: file.fileName,
        contactName: chatMeta.name,
        status: 'error',
        errorDetail: err instanceof Error ? err.message : st('messageSendFailed'),
      });
    }
  }
}

// The most recently uploaded (active) document in the panel. Later messages use this document's text as context.
let activeWebDocumentId: string | null = null;

// Chat using the file selected in the panel: the file is saved, its text extracted, and a reply generated.
async function processWebAttachmentChat(
  message: string,
  mediaId: string,
): Promise<{ userMsg: ChatMessage; assistantMsg: ChatMessage; actions: PendingAction[] } | null> {
  const meta = getChatMediaMeta(mediaId);
  if (!meta || meta.chatId !== WEB_CHAT_ID || meta.kind !== 'document') return null;
  activeWebDocumentId = mediaId;

  const prompt = message || 'Briefly describe this document.';
  const userMsg: ChatMessage = {
    id: `msg_${crypto.randomUUID().slice(0, 8)}`,
    role: 'user',
    content: message || meta.fileName,
    timestamp: new Date().toISOString(),
    source: 'web',
    attachments: [mediaItemFor(meta)],
  };
  chatMessages.push(userMsg);
  io.to('authenticated').emit('chat:message', userMsg);

  const history = chatMessages
    .slice(0, -1)
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.isError)
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

  let assistantMsg: ChatMessage;
  const safeCfg = getSafeConfig();
  if (!safeCfg.botActive) {
    assistantMsg = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: st('botPausedReply'),
      timestamp: new Date().toISOString(),
      source: 'web',
      isError: true,
    };
  } else {
    try {
      const result = await generateMediaWakeWordReply({
        kind: 'document',
        mimeType: meta.mimeType,
        fileName: meta.fileName,
        loadMedia: async () => {
          const stored = readChatMedia(mediaId);
          if (!stored) throw new MediaError(st('mediaNotFound'));
          return stored.buffer;
        },
        prompt,
        senderName: 'Panel',
        isGroup: false,
        history,
      });
      const createdFiles = result.files
        .map((file) =>
          saveChatMedia({
            chatId: WEB_CHAT_ID,
            kind: 'document',
            mimeType: file.mimeType,
            fileName: file.fileName,
            buffer: file.buffer,
          }),
        )
        .filter((item): item is ChatMediaMeta => item !== null);
      assistantMsg = {
        id: `msg_${crypto.randomUUID().slice(0, 8)}`,
        role: 'assistant',
        content: result.reply,
        timestamp: new Date().toISOString(),
        source: 'web',
        attachments: createdFiles.map((item) => mediaItemFor(item)),
      };
      recordAndEmitLog({
        source: 'web',
        provider: result.provider,
        model: result.model,
        command: `${meta.fileName}: ${prompt}`,
        status: 'approved_sent',
        messageText: result.reply,
      });
    } catch (err) {
      const friendly = err instanceof MediaError ? err.message : formatAiError(err);
      assistantMsg = {
        id: `msg_${crypto.randomUUID().slice(0, 8)}`,
        role: 'assistant',
        content: friendly,
        timestamp: new Date().toISOString(),
        source: 'web',
        isError: true,
      };
      recordAndEmitLog({
        source: 'web',
        provider: safeCfg.provider,
        model: safeCfg.model,
        command: `${meta.fileName}: ${prompt}`,
        status: 'error',
        errorDetail: friendly,
      });
    }
  }

  chatMessages.push(assistantMsg);
  if (chatMessages.length > 100) chatMessages.splice(0, chatMessages.length - 100);
  io.to('authenticated').emit('chat:message', assistantMsg);
  emitMemoryUpdated();
  return { userMsg, assistantMsg, actions: [] };
}

// Tags and the bot number are removed from the text; the remaining text becomes the prompt (if empty, "Hello").
function stripBotMention(text: string, botDigits: string[]): string {
  let out = text.replace(/@\d{5,}/g, ' ');
  for (const digits of botDigits) {
    // A space or dash may be placed between digits; it will not match as part of a longer number.
    if (digits) out = out.replace(new RegExp(`\\+?${digits.split('').join('[\\s\\-().]*')}(?!\\d)`, 'g'), ' ');
  }
  return out.replace(/\s+/g, ' ').trim() || 'Hello';
}

async function handleIncomingWhatsAppMessage(event: IncomingWhatsAppMessage): Promise<void> {
  const cfg = getConfig();
  const safeCfg = getSafeConfig();
  if (!cfg.botActive) return;

  const chatMeta = { name: event.chatName, isGroup: event.isGroup };
  let messageText = event.rawText.trim();
  const isVoice = event.kind === 'audio';
  const mediaKind: ChatMediaKind | null =
    event.kind === 'image' || event.kind === 'video' || event.kind === 'document'
      ? event.kind
      : null;
  const mediaTag = mediaKind
    ? st(
        mediaKind === 'image'
          ? 'imageMsgTag'
          : mediaKind === 'video'
            ? 'videoMsgTag'
            : mediaKind === 'document'
              ? 'docMsgTag'
              : 'musicMsgTag',
      )
    : '';

  // Helper for the audio flow to show the reason for silent exits in the log panel.
  const logVoiceSkip = (reason: LogText): void => {
    recordAndEmitLog({
      source: 'system',
      provider: safeCfg.provider,
      model: safeCfg.model,
      command: L('voiceSkippedCommand', { prefix: L(event.isGroup ? 'cmdGroupVoice' : 'cmdPersonVoice') }),
      contactName: event.senderName,
      phoneNumber: event.senderPhone,
      status: 'info',
      errorDetail: reason,
    });
  };

  if (isVoice) {
    if (!event.downloadAudio) return;
    const preset = PROVIDER_PRESETS[safeCfg.provider];
    if (!cfg.voiceRepliesEnabled) {
      logVoiceSkip(L('voiceSkipDisabled'));
      return;
    }
    if (preset.requiresKey && !safeCfg.hasApiKey) {
      logVoiceSkip(L('voiceSkipNoKey'));
      return;
    }
    if (!supportsVoiceTranscription(safeCfg.provider)) {
      recordAndEmitLog({
        source: 'system',
        provider: safeCfg.provider,
        model: safeCfg.model,
        command: L('voiceSkippedCommand', { prefix: L(event.isGroup ? 'cmdGroupVoice' : 'cmdPersonVoice') }),
        contactName: event.senderName,
        phoneNumber: event.senderPhone,
        status: 'info',
        errorDetail: L('voiceSkippedDetail', { label: preset.label }),
      });
      return;
    }

    try {
      const audioBuffer = await event.downloadAudio();
      const transcribed = await transcribeAudioMessage({
        audioBuffer,
        mimeType: event.mimeType || 'audio/ogg; codecs=opus',
      });
      messageText = transcribed.text.trim();
      if (!messageText) {
        logVoiceSkip(L('voiceSkipEmpty'));
        return;
      }
    } catch (err) {
      const friendly = aiErrorLog(err);
      recordAndEmitLog({
        source: 'system',
        provider: safeCfg.provider,
        model: safeCfg.model,
        command: L('voiceTranscribeFailed', {
          prefix: L(event.isGroup ? 'cmdGroupVoice' : 'cmdPersonVoice'),
        }),
        contactName: event.senderName,
        phoneNumber: event.senderPhone,
        status: 'error',
        errorDetail: friendly,
      });
      return;
    }
  }

  if (!messageText && !mediaKind) return;

  // Read prior history BEFORE appending current message so it isn't duplicated in the prompt
  const priorHistory = cfg.memoryEnabled ? getChatMemory(event.remoteJid, cfg.memoryLimit) : [];
  const storedContent = isVoice
    ? `${st('voiceMsgTag')} ${messageText}`
    : mediaKind
      ? `${mediaTag}${event.fileName ? ` ${event.fileName}` : ''} ${messageText}`
      : messageText;
  const kindLogTag: string | LogText = isVoice
    ? L('cmdVoiceTag')
    : mediaKind
      ? L('logMediaSuffix', {
          tag: L(
            mediaKind === 'image'
              ? 'imageMsgTag'
              : mediaKind === 'video'
                ? 'videoMsgTag'
                : mediaKind === 'document'
                  ? 'docMsgTag'
                  : 'musicMsgTag',
          ),
        })
      : '';
  const senderLabel = event.isGroup ? event.senderName : event.isFromMe ? 'Ben' : undefined;

  // If media memory is on, media is saved to disk; a reply reuses the same downloaded data if needed.
  let mediaLoad: Promise<Buffer> | null = null;
  const loadEventMedia = (): Promise<Buffer> => {
    if (!event.downloadMedia) return Promise.reject(new MediaError(st('mediaDownloadFailed')));
    if (!mediaLoad) mediaLoad = event.downloadMedia();
    return mediaLoad;
  };
  let savedMedia: ChatMediaMeta | null = null;
  if (mediaKind && cfg.memoryEnabled && event.downloadMedia) {
    try {
      savedMedia = saveChatMedia({
        chatId: event.remoteJid,
        kind: mediaKind,
        mimeType: event.mimeType || '',
        fileName: event.fileName || mediaKind,
        buffer: await loadEventMedia(),
      });
    } catch {
      // A download or save error does not stop the chat flow.
      savedMedia = null;
    }
  }

  // Always remember EVERY text & transcribed voice message in groups and private chats when memory is enabled
  if (cfg.memoryEnabled) {
    appendChatMemory(
      event.remoteJid,
      'user',
      storedContent,
      senderLabel,
      chatMeta,
      savedMedia ? { id: savedMedia.id, kind: savedMedia.kind, name: savedMedia.fileName } : undefined,
    );
    emitMemoryUpdated();
  }

  // Check whether auto-reply is enabled for this context
  if (!cfg.autoReplyEnabled) return;
  if (event.isGroup && !cfg.autoReplyGroups) return;
  if (!event.isGroup && !cfg.autoReplyContacts) return;

  // Voice messages MUST start with botName; text messages match botName anywhere as a whole word
  const wakeMatch = isVoice
    ? matchesWakeWordAtStart(messageText, cfg.botName)
    : matchesWakeWord(messageText, cfg.botName);
  // Risky mode: reply to incoming plain text messages even if the name is not mentioned. The bot's own messages and audio/media are excluded.
  const riskyMatch =
    !wakeMatch.matched && cfg.replyToAllMessages && !isVoice && !mediaKind && !event.isFromMe && messageText.trim()
      ? { matched: true, cleanedPrompt: messageText.trim() }
      : null;
  // Tagging: if the bot is mentioned with @ or by writing its number, it counts as called even if the name is not used.
  const mentionMatch =
    !wakeMatch.matched && !isVoice && event.mentionsBot
      ? { matched: true, cleanedPrompt: stripBotMention(messageText, event.botDigits ?? []) }
      : null;
  const effectiveMatch = wakeMatch.matched ? wakeMatch : (mentionMatch ?? riskyMatch);
  if (!effectiveMatch) {
    if (isVoice) logVoiceSkip(L('voiceSkipNoName', { text: messageText.slice(0, 200) }));
    return;
  }

  // Respect Whitelist Mode for incoming direct messages from other people
  if (!event.isGroup && !event.isFromMe && cfg.whitelistMode) {
    const allowedIds = getWhitelist();
    const senderJid = `${event.senderPhone}@s.whatsapp.net`;
    const legacyJid = `${event.senderPhone}@c.us`;
    const allowed =
      Boolean(event.senderPhone) &&
      (allowedIds.includes(senderJid) ||
        allowedIds.includes(legacyJid) ||
        allowedIds.some((id) => id.startsWith(`${event.senderPhone}@`)));
    if (!allowed) {
      recordAndEmitLog({
        source: 'system',
        provider: safeCfg.provider,
        model: safeCfg.model,
        command: L('whitelistBlockedCommand', { bot: cfg.botName, text: storedContent }),
        contactName: event.senderName,
        phoneNumber: event.senderPhone,
        status: 'blocked',
        errorDetail: L('whitelistBlockedDetail'),
      });
      return;
    }
  }

  // Spam protection: a per-person wait within the chat, equal to the "Consecutive message wait time" setting.
  // This way one person's fast messages do not block other people's replies.
  const cooldownKey = `${event.remoteJid}|${event.senderPhone || event.senderName}`;
  const now = Date.now();
  const lastAt = wakeWordLastReplyAt.get(cooldownKey) || 0;
  const cooldownMs = getEffectiveCooldownMs(cfg);
  if (cooldownMs > 0 && now - lastAt < cooldownMs) return;

  // Require real API key (unless local Ollama)
  const preset = PROVIDER_PRESETS[safeCfg.provider];
  if (preset.requiresKey && !safeCfg.hasApiKey) {
    recordAndEmitLog({
      source: 'system',
      provider: safeCfg.provider,
      model: safeCfg.model,
      command: L('noApiKeyCommand', { bot: cfg.botName, text: storedContent }),
      contactName: event.senderName,
      phoneNumber: event.senderPhone,
      status: 'error',
      errorDetail: L('noActiveKeyForProvider', { label: preset.label }),
    });
    return;
  }

  wakeWordLastReplyAt.set(cooldownKey, now);

  // The chat's media tools: listing and analysis work only with this chat's records.
  const toMediaItem = (m: ChatMediaMeta): MediaListItem => ({
    id: m.id,
    kind: m.kind,
    name: m.fileName,
    createdAt: m.createdAt,
  });
  const chatId = event.remoteJid;
  const recentMedia = cfg.memoryEnabled && !mediaKind ? listChatMedia(chatId, 3).map(toMediaItem) : [];
  const mediaTools: MediaTools | undefined =
    recentMedia.length > 0
      ? {
          list: (kind, query) => {
            const needle = query?.trim().toLowerCase();
            return listChatMedia(chatId, Number.POSITIVE_INFINITY)
              .filter((m) => (!kind || m.kind === kind) && (!needle || m.fileName.toLowerCase().includes(needle)))
              .map(toMediaItem);
          },
          analyze: (mediaId, question) => {
            const meta = getChatMediaMeta(mediaId);
            if (!meta || meta.chatId !== chatId) throw new MediaError(st('mediaNotFound'));
            return analyzeChatMedia({ mediaId, question });
          },
          // Only files saved in this same chat can be sent again, and only to this chat.
          send: async (mediaId) => {
            const stored = readChatMedia(mediaId);
            if (!stored || stored.meta.chatId !== chatId) throw new MediaError(st('mediaNotFound'));
            await whatsapp.sendDocumentReply(
              chatId,
              { buffer: stored.buffer, mimeType: stored.meta.mimeType, fileName: stored.meta.fileName },
              '',
              event.quotedMsg,
            );
            return { fileName: stored.meta.fileName };
          },
        }
      : undefined;

  try {
    const result = mediaKind
      ? await generateMediaWakeWordReply({
          kind: mediaKind,
          mimeType: event.mimeType || '',
          fileName: event.fileName || '',
          loadMedia: loadEventMedia,
          prompt: effectiveMatch.cleanedPrompt,
          senderName: event.senderName,
          isGroup: event.isGroup,
          history: priorHistory,
        })
      : await generateWakeWordReply({
          prompt: effectiveMatch.cleanedPrompt,
          senderName: event.senderName,
          isGroup: event.isGroup,
          history: priorHistory,
          recentMedia,
          mediaTools,
        });
    const generatedImages = result.images;
    if (generatedImages.length > 0) {
      // Generated images are sent to WhatsApp; the reply text is added as a caption on the first image.
      for (const [index, image] of generatedImages.entries()) {
        await whatsapp.sendImageReply(
          event.remoteJid,
          image,
          index === 0 ? result.reply : '',
          event.quotedMsg,
        );
      }
    } else {
      await whatsapp.replyToMessage(event.remoteJid, result.reply, event.quotedMsg);
    }
    if (result.files.length > 0) {
      await sendGeneratedFiles(event.remoteJid, result.files, event.quotedMsg, chatMeta, cfg.memoryEnabled);
    }
    if (cfg.memoryEnabled) {
      appendChatMemory(event.remoteJid, 'assistant', result.reply, undefined, chatMeta);
      emitMemoryUpdated();
    }
    recordAndEmitLog({
      source: 'system',
      provider: result.provider,
      model: result.model,
      command: L('logCmdLine', {
        origin: L(event.isGroup ? 'cmdGroup' : 'cmdPerson'),
        kind: kindLogTag,
        text: messageText,
      }),
      contactName: event.senderName,
      phoneNumber: event.senderPhone,
      messageText: result.reply,
      status: 'approved_sent',
    });
  } catch (err) {
    const friendly = err instanceof MediaError ? err.message : aiErrorLog(err);
    recordAndEmitLog({
      source: 'system',
      provider: safeCfg.provider,
      model: safeCfg.model,
      command: L('logCmdLine', {
        origin: L(event.isGroup ? 'cmdGroup' : 'cmdPerson'),
        kind: kindLogTag,
        text: messageText,
      }),
      contactName: event.senderName,
      phoneNumber: event.senderPhone,
      status: 'error',
      errorDetail: friendly,
    });
  }
}

async function processIncomingCommand(
  commandText: string,
  source: 'web' | 'self-chat',
  activeDocumentId?: string | null,
): Promise<{ userMsg: ChatMessage; assistantMsg: ChatMessage; actions: PendingAction[] }> {
  const userMsg: ChatMessage = {
    id: `msg_${crypto.randomUUID().slice(0, 8)}`,
    role: 'user',
    content: commandText,
    timestamp: new Date().toISOString(),
    source,
  };
  chatMessages.push(userMsg);
  if (chatMessages.length > 100) chatMessages.splice(0, chatMessages.length - 100);
  io.to('authenticated').emit('chat:message', userMsg);

  const safeCfg = getSafeConfig();
  if (!safeCfg.botActive) {
    const pausedMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content:
        st('botPausedReply'),
      timestamp: new Date().toISOString(),
      source,
      isError: true,
    };
    chatMessages.push(pausedMsg);
    io.to('authenticated').emit('chat:message', pausedMsg);
    recordAndEmitLog({
      source,
      provider: safeCfg.provider,
      model: safeCfg.model,
      command: commandText,
      status: 'blocked',
      errorDetail: L('botPausedDetail'),
    });
    return { userMsg, assistantMsg: pausedMsg, actions: [] };
  }

  const preset = PROVIDER_PRESETS[safeCfg.provider];
  if (preset.requiresKey && !safeCfg.hasApiKey) {
    const missingKeyMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: st('missingKeyReply', { label: preset.label }),
      timestamp: new Date().toISOString(),
      source,
      isError: true,
    };
    chatMessages.push(missingKeyMsg);
    io.to('authenticated').emit('chat:message', missingKeyMsg);
    recordAndEmitLog({
      source,
      provider: safeCfg.provider,
      model: safeCfg.model,
      command: commandText,
      status: 'blocked',
      errorDetail: L('noApiKeyDetail'),
    });
    return { userMsg, assistantMsg: missingKeyMsg, actions: [] };
  }

  const history = chatMessages
    .slice(0, -1)
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.isError)
    .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));

  try {
    // If there is an active document in the panel, its text is given as context; files produced by the model are added to the chat.
    let documentContext: ChatDocumentContext | undefined;
    if (source === 'web' && activeDocumentId) {
      try {
        documentContext = await loadChatDocumentContext(activeDocumentId);
      } catch {
        documentContext = undefined;
      }
    }
    const generatedFiles: GeneratedFile[] = [];
    const result = await runAiCommand(commandText, history, source, {
      getSearchableContacts,
      getStatus: () => whatsapp.getStatus(),
      createPendingAction,
      isContactAllowed,
      document: documentContext,
      files: source === 'web' ? generatedFiles : undefined,
    });
    const savedFiles = generatedFiles
      .map((file) =>
        saveChatMedia({
          chatId: WEB_CHAT_ID,
          kind: 'document',
          mimeType: file.mimeType,
          fileName: file.fileName,
          buffer: file.buffer,
        }),
      )
      .filter((item): item is ChatMediaMeta => item !== null);

    const assistantMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: result.reply,
      timestamp: new Date().toISOString(),
      source,
      pendingActionId: result.pendingActions[0]?.id,
      attachments: savedFiles.length > 0 ? savedFiles.map((item) => mediaItemFor(item)) : undefined,
      toolTrace: result.toolTrace,
    };
    chatMessages.push(assistantMsg);
    io.to('authenticated').emit('chat:message', assistantMsg);

    if (result.pendingActions.length === 0) {
      recordAndEmitLog({
        source,
        provider: result.provider,
        model: result.model,
        command: commandText,
        status: 'info',
      });
    }

    return { userMsg, assistantMsg, actions: result.pendingActions };
  } catch (err) {
    const friendly = formatAiError(err);
    const friendlyLog = aiErrorLog(err);
    const cfg = getConfig();
    const errorMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: friendly,
      timestamp: new Date().toISOString(),
      source,
      isError: true,
    };
    chatMessages.push(errorMsg);
    io.to('authenticated').emit('chat:message', errorMsg);

    recordAndEmitLog({
      source,
      provider: cfg.provider,
      model: cfg.model,
      command: commandText,
      status: 'error',
      errorDetail: friendlyLog,
    });

    return { userMsg, assistantMsg: errorMsg, actions: [] };
  }
}

// ---------- Socket.io (Direct Access — No Password Gate) ----------
// The saved UI language is applied at startup: welcome and server messages stay in the selected language after a restart.
const savedUiLanguage = normalizeLanguage(getConfig().uiLanguage);
if (savedUiLanguage) setUiLanguage(savedUiLanguage);

io.on('connection', (socket) => {
  socket.join('authenticated');
  setUiLanguage(socket.handshake.auth?.language);
  socket.on('ui:language', (value: unknown) => setUiLanguage(value));
  socket.emit('init:state', {
    whatsapp: whatsapp.getStatus(),
    config: getSafeConfig(),
    contacts: whatsapp.getContacts(),
    pendingActions: Array.from(pendingActions.values()).reverse(),
    chatMessages,
    logs: getLogs().slice(0, 200),
    memoryStats: getMemoryStats(),
    memoryChats: getMemoryChatSummaries(),
    memoryFiles: listMediaFiles(),
    networkUrls: getNetworkInfo(),
  });
});

function getNetworkInfo() {
  // The panel is accessible only from this computer; no network address is shown.
  return {
    port: PORT,
    localhostUrl: `http://localhost:${PORT}`,
    lanUrls: [] as string[],
  };
}

// ---------- API Routes ----------
// The UI language is stored on the server (data/config.json): the choice is kept even if the browser changes or Docker restarts.
app.get('/api/ui-language', (_req: Request, res: Response) => {
  res.json({ language: normalizeLanguage(getConfig().uiLanguage) });
});

app.put('/api/ui-language', (req: Request, res: Response) => {
  const language = normalizeLanguage(req.body?.language);
  if (!language) {
    res.status(400).json({ error: 'invalid language' });
    return;
  }
  try {
    updateConfig({ uiLanguage: language });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'save failed' });
    return;
  }
  setUiLanguage(language);
  res.json({ ok: true, language });
});

app.get('/api/state', (_req: Request, res: Response) => {
  res.json({
    whatsapp: whatsapp.getStatus(),
    config: getSafeConfig(),
    contacts: whatsapp.getContacts(),
    pendingActions: Array.from(pendingActions.values()).reverse(),
    chatMessages,
    logs: getLogs().slice(0, 200),
    presets: PROVIDER_PRESETS,
    memoryStats: getMemoryStats(),
    memoryChats: getMemoryChatSummaries(),
    memoryFiles: listMediaFiles(),
    networkUrls: getNetworkInfo(),
  });
});

app.get('/api/presets', (_req: Request, res: Response) => {
  res.json({ presets: PROVIDER_PRESETS });
});

app.put('/api/config', (req: Request, res: Response) => {
  try {
    const body = req.body as Record<string, unknown>;
    const updated = updateConfig({
      provider: typeof body.provider === 'string' ? (body.provider as AIProviderId) : undefined,
      baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
      apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
      clearApiKey: body.clearApiKey === true,
      clearApiKeyFor:
        typeof body.clearApiKeyFor === 'string' ? (body.clearApiKeyFor as AIProviderId) : undefined,
      model: typeof body.model === 'string' ? body.model : undefined,
      imageModel: typeof body.imageModel === 'string' ? body.imageModel : undefined,
      systemPrompt: typeof body.systemPrompt === 'string' ? body.systemPrompt : undefined,
      whitelistMode: typeof body.whitelistMode === 'boolean' ? body.whitelistMode : undefined,
      selfChatEnabled: typeof body.selfChatEnabled === 'boolean' ? body.selfChatEnabled : undefined,
      ownerNumber: typeof body.ownerNumber === 'string' ? body.ownerNumber : undefined,
      sendCooldownMs: typeof body.sendCooldownMs === 'number' ? body.sendCooldownMs : undefined,
      allowLocalEndpoint:
        typeof body.allowLocalEndpoint === 'boolean' ? body.allowLocalEndpoint : undefined,
      botActive: typeof body.botActive === 'boolean' ? body.botActive : undefined,
      requireOwnApiKey:
        typeof body.requireOwnApiKey === 'boolean' ? body.requireOwnApiKey : undefined,
      botName: typeof body.botName === 'string' ? body.botName : undefined,
      autoReplyEnabled:
        typeof body.autoReplyEnabled === 'boolean' ? body.autoReplyEnabled : undefined,
      autoReplyGroups:
        typeof body.autoReplyGroups === 'boolean' ? body.autoReplyGroups : undefined,
      autoReplyContacts:
        typeof body.autoReplyContacts === 'boolean' ? body.autoReplyContacts : undefined,
      replyToAllMessages:
        typeof body.replyToAllMessages === 'boolean' ? body.replyToAllMessages : undefined,
      voiceRepliesEnabled:
        typeof body.voiceRepliesEnabled === 'boolean' ? body.voiceRepliesEnabled : undefined,
      memoryEnabled: typeof body.memoryEnabled === 'boolean' ? body.memoryEnabled : undefined,
      memoryLimit: typeof body.memoryLimit === 'number' ? body.memoryLimit : undefined,
      memoryStoreLimit:
        typeof body.memoryStoreLimit === 'number' ? body.memoryStoreLimit : undefined,
      personality: typeof body.personality === 'string' ? (body.personality as AIPersonality) : undefined,
      tavilySearchApiKey:
        typeof body.tavilySearchApiKey === 'string' ? body.tavilySearchApiKey : undefined,
      clearTavilySearchKey: body.clearTavilySearchKey === true,
    });
    io.to('authenticated').emit('config:updated', updated);
    recordAndEmitLog({
      source: 'system',
      provider: updated.provider,
      model: updated.model,
      command: L('configSaved'),
      status: 'info',
    });
    res.json({ ok: true, config: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : st('configSaveFailed') });
  }
});

app.post('/api/bot/toggle', asyncRoute(async (req: Request, res: Response) => {
  const active = Boolean(req.body?.active);
  const updated = updateConfig({ botActive: active });
  io.to('authenticated').emit('config:updated', updated);
  if (active) {
    void whatsapp.initialize();
  } else {
    await whatsapp.pause();
  }
  recordAndEmitLog({
    source: 'system',
    provider: updated.provider,
    model: updated.model,
    command: active
      ? L('botStarted')
      : L('botPaused'),
    status: 'info',
  });
  res.json({ ok: true, config: updated, whatsapp: whatsapp.getStatus() });
}));

app.post('/api/ai/test', asyncRoute(async (req: Request, res: Response) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const result = await testAiConnection({
    provider: typeof body.provider === 'string' ? body.provider : undefined,
    baseUrl: typeof body.baseUrl === 'string' ? body.baseUrl : undefined,
    apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
    model: typeof body.model === 'string' ? body.model : undefined,
    allowLocalEndpoint:
      typeof body.allowLocalEndpoint === 'boolean' ? body.allowLocalEndpoint : undefined,
  });
  recordAndEmitLog({
    source: 'system',
    provider: result.provider,
    model: result.model,
    command: L('aiTestCommand'),
    status: result.ok ? 'info' : 'error',
    errorDetail: 'errorLog' in result ? result.errorLog : result.error,
  });
  res.status(result.ok ? 200 : 400).json(result);
}));

app.post('/api/chat', asyncRoute(async (req: Request, res: Response) => {
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  const attachmentId = typeof req.body?.attachmentId === 'string' ? req.body.attachmentId.trim() : '';
  if (!message && !attachmentId) {
    res.status(400).json({ error: st('emptyCommand') });
    return;
  }
  if (message.length > 2000) {
    res.status(400).json({ error: st('commandTooLong') });
    return;
  }
  if (attachmentId) {
    const result = await processWebAttachmentChat(message, attachmentId);
    if (!result) {
      res.status(404).json({ error: st('mediaNotFound') });
      return;
    }
    res.json({ ok: true, ...result });
    return;
  }
  const result = await processIncomingCommand(message, 'web', activeWebDocumentId);
  res.json({ ok: true, ...result });
}));

// File upload: raw body (application/octet-stream), file name in the X-File-Name header (URL-encoded).
function decodeHeaderName(value: unknown): string {
  if (typeof value !== 'string') return '';
  try {
    return decodeURIComponent(value).slice(0, 200);
  } catch {
    return value.slice(0, 200);
  }
}

app.post(
  '/api/chat/attachment',
  express.raw({ type: () => true, limit: MEDIA_SAVE_MAX_FILE_BYTES }),
  (req: Request, res: Response) => {
    const buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const fileName = path.basename(decodeHeaderName(req.headers['x-file-name']));
    const mimeType = typeof req.headers['x-file-type'] === 'string' ? req.headers['x-file-type'] : '';
    const format = documentFormatFromName(fileName, mimeType);
    if (!format) {
      res.status(400).json({ error: st('mediaUnsupportedDoc') });
      return;
    }
    if (buffer.length === 0) {
      res.status(400).json({ error: st('mediaDownloadFailed') });
      return;
    }
    const meta = saveChatMedia({
      chatId: WEB_CHAT_ID,
      kind: 'document',
      mimeType: DOCUMENT_MIME[format],
      fileName,
      buffer,
    });
    if (!meta) {
      res.status(400).json({ error: st('mediaDownloadFailed') });
      return;
    }
    emitMemoryUpdated();
    res.json({ ok: true, file: mediaItemFor(meta) });
  },
);

app.get('/api/media', (_req: Request, res: Response) => {
  res.json({ files: listMediaFiles() });
});

app.get('/api/media/:id/download', (req: Request, res: Response) => {
  const stored = readChatMedia(String(req.params.id || ''));
  if (!stored) {
    res.status(404).json({ error: st('mediaNotFound') });
    return;
  }
  res.setHeader('Content-Type', stored.meta.mimeType || 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(stored.meta.fileName)}`,
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(stored.buffer);
});

app.delete('/api/media/:id', (req: Request, res: Response) => {
  const removedId = String(req.params.id || '');
  if (removedId === activeWebDocumentId) activeWebDocumentId = null;
  const removed = deleteChatMediaFiles([removedId]);
  if (removed === 0) {
    res.status(404).json({ error: st('mediaNotFound') });
    return;
  }
  emitMemoryUpdated();
  res.json({ ok: true });
});

app.post('/api/chat/clear', (_req: Request, res: Response) => {
  chatMessages.length = 0;
  activeWebDocumentId = null;
  chatMessages.push({
    id: `msg_${crypto.randomUUID().slice(0, 8)}`,
    role: 'assistant',
    content: st('chatClearedMessage'),
    timestamp: new Date().toISOString(),
    source: 'web',
  });
  io.to('authenticated').emit('chat:cleared', chatMessages);
  res.json({ ok: true, chatMessages });
});

app.get('/api/memory', (_req: Request, res: Response) => {
  res.json({
    memoryStats: getMemoryStats(),
    memoryChats: getMemoryChatSummaries(),
    memoryFiles: listMediaFiles(),
  });
});

app.delete('/api/memory/:chatId', (req: Request, res: Response) => {
  // Express already decodes route parameters; they are not decoded a second time here.
  const chatId = (req.params.chatId || '').trim();
  if (!chatId || chatId.length > 160 || !chatId.includes('@')) {
    res.status(400).json({ error: st('chatIdInvalid') });
    return;
  }
  const deleted = deleteChatMemory(chatId);
  const { stats, chats } = emitMemoryUpdated();
  if (deleted) {
    const cfg = getConfig();
    recordAndEmitLog({
      source: 'system',
      provider: cfg.provider,
      model: cfg.model,
      command: L('memoryDeleted', { chatId }),
      status: 'info',
    });
  }
  res.json({ ok: true, deleted, memoryStats: stats, memoryChats: chats });
});

// Lists the individual messages in the chat (opened by clicking a row in the panel).
app.get('/api/memory/:chatId/messages', (req: Request, res: Response) => {
  const chatId = (req.params.chatId || '').trim();
  if (!chatId || chatId.length > 160 || !chatId.includes('@')) {
    res.status(400).json({ error: st('chatIdInvalid') });
    return;
  }
  res.json({ ok: true, messages: getChatMemoryMessages(chatId) });
});

// Deletes the selected messages. If the IDs do not match the server's records, nothing is deleted.
app.post('/api/memory/:chatId/messages/delete', (req: Request, res: Response) => {
  const chatId = (req.params.chatId || '').trim();
  if (!chatId || chatId.length > 160 || !chatId.includes('@')) {
    res.status(400).json({ error: st('chatIdInvalid') });
    return;
  }
  const rawIds = (req.body as { ids?: unknown } | undefined)?.ids;
  const ids = Array.isArray(rawIds)
    ? rawIds
        .filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 80)
        .slice(0, 500)
    : [];
  if (ids.length === 0) {
    res.status(400).json({ error: st('memoryMessageIdsInvalid') });
    return;
  }
  const removed = deleteChatMemoryMessages(chatId, ids);
  const { stats, chats } = emitMemoryUpdated();
  if (removed > 0) {
    const cfg = getConfig();
    recordAndEmitLog({
      source: 'system',
      provider: cfg.provider,
      model: cfg.model,
      command: L('memoryMessagesDeleted', { count: removed, chatId }),
      status: 'info',
    });
  }
  res.json({
    ok: true,
    removed,
    messages: getChatMemoryMessages(chatId),
    memoryStats: stats,
    memoryChats: chats,
  });
});

app.post('/api/memory/clear', (_req: Request, res: Response) => {
  clearAllChatMemory();
  const { stats, chats } = emitMemoryUpdated();
  const cfg = getConfig();
  recordAndEmitLog({
    source: 'system',
    provider: cfg.provider,
    model: cfg.model,
    command: L('memoryAllCleared'),
    status: 'info',
  });
  res.json({ ok: true, memoryStats: stats, memoryChats: chats });
});

// ---------- Human-in-the-Loop Action Confirmation Routes ----------
app.post('/api/actions/:id/confirm', asyncRoute(async (req: Request, res: Response) => {
  const action = pendingActions.get(req.params.id);
  if (!action) {
    res.status(404).json({ error: st('actionNotFound') });
    return;
  }
  if (action.status !== 'pending') {
    res.status(409).json({ error: st('actionAlreadyResolved') });
    return;
  }

  if (!getConfig().botActive) {
    res.status(400).json({
      error: st('actionBotPaused'),
    });
    return;
  }

  const editedText =
    typeof req.body?.messageText === 'string' && req.body.messageText.trim()
      ? req.body.messageText.trim().slice(0, 4000)
      : action.messageText;

  // Enforce Whitelist Mode server-side at final send time too
  if (!isContactAllowed(action.contactId)) {
    action.status = 'failed';
    action.errorDetail = st('actionNoLongerAllowed');
    action.resolvedAt = new Date().toISOString();
    io.to('authenticated').emit('action:updated', action);
    recordAndEmitLog({
      source: action.source,
      provider: action.provider,
      model: action.model,
      command: action.command,
      contactId: action.contactId,
      contactName: action.contactName,
      phoneNumber: action.phoneNumber,
      messageText: editedText,
      status: 'blocked',
      errorDetail: L('actionNoLongerAllowed'),
    });
    res.status(403).json({ error: action.errorDetail, action });
    return;
  }

  try {
    await whatsapp.sendMessage(action.contactId, editedText);
    action.messageText = editedText;
    action.status = 'sent';
    action.resolvedAt = new Date().toISOString();
    io.to('authenticated').emit('action:updated', action);
    recordAndEmitLog({
      source: action.source,
      provider: action.provider,
      model: action.model,
      command: action.command,
      contactId: action.contactId,
      contactName: action.contactName,
      phoneNumber: action.phoneNumber,
      messageText: editedText,
      status: 'approved_sent',
    });
    res.json({ ok: true, action });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : st('messageSendFailed');
    const sendErrorLog: string | LogText =
      err instanceof AppError ? L(err.code, err.vars) : err instanceof Error ? err.message : L('messageSendFailed');
    action.messageText = editedText;
    action.errorDetail = errMsg;
    // Keep status pending only for cooldown or disconnected so user can retry!
    const isRetryable =
      err instanceof AppError && (err.code === 'waCooldown' || err.code === 'waNotActive');
    if (!isRetryable) {
      action.status = 'failed';
      action.resolvedAt = new Date().toISOString();
    }
    io.to('authenticated').emit('action:updated', action);
    recordAndEmitLog({
      source: action.source,
      provider: action.provider,
      model: action.model,
      command: action.command,
      contactId: action.contactId,
      contactName: action.contactName,
      phoneNumber: action.phoneNumber,
      messageText: editedText,
      status: 'error',
      errorDetail: sendErrorLog,
    });
    res.status(400).json({ error: errMsg, action });
  }
}));

app.post('/api/actions/:id/cancel', (req: Request, res: Response) => {
  const action = pendingActions.get(req.params.id);
  if (!action) {
    res.status(404).json({ error: st('actionNotFound') });
    return;
  }
  if (action.status !== 'pending') {
    res.status(409).json({ error: st('actionAlreadyResolved') });
    return;
  }
  action.status = 'cancelled';
  action.resolvedAt = new Date().toISOString();
  io.to('authenticated').emit('action:updated', action);
  recordAndEmitLog({
    source: action.source,
    provider: action.provider,
    model: action.model,
    command: action.command,
    contactId: action.contactId,
    contactName: action.contactName,
    phoneNumber: action.phoneNumber,
    messageText: action.messageText,
    status: 'cancelled',
  });
  res.json({ ok: true, action });
});

// ---------- WhatsApp Control Routes ----------
app.post('/api/whatsapp/reconnect', asyncRoute(async (_req: Request, res: Response) => {
  void whatsapp.initialize();
  res.json({ ok: true, status: whatsapp.getStatus() });
}));

// Connection method: 'qr' or 'phone' (phone number, with country code)
app.post('/api/whatsapp/connect', asyncRoute(async (req: Request, res: Response) => {
  const method = req.body?.method === 'phone' ? 'phone' : 'qr';
  if (method === 'phone') {
    const digits = normalizePhone(typeof req.body?.phone === 'string' ? req.body.phone : '');
    if (!isValidPairingPhone(digits)) {
      res.status(400).json({ error: st('waPhoneInvalid') });
      return;
    }
    void whatsapp.initialize({ method: 'phone', phone: digits });
  } else {
    void whatsapp.initialize({ method: 'qr' });
  }
  res.json({ ok: true, status: whatsapp.getStatus() });
}));

app.post('/api/whatsapp/logout', asyncRoute(async (_req: Request, res: Response) => {
  await whatsapp.logoutAndReset();
  res.json({ ok: true, status: whatsapp.getStatus() });
}));

// ---------- Contacts & Whitelist Routes ----------
app.get('/api/contacts', (_req: Request, res: Response) => {
  res.json({
    contacts: whatsapp.getContacts(),
    whitelistMode: getConfig().whitelistMode,
  });
});

app.post('/api/contacts/refresh', asyncRoute(async (_req: Request, res: Response) => {
  try {
    const contacts = await whatsapp.syncContacts();
    res.json({ ok: true, contacts });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : st('contactsRefreshFailed') });
  }
}));

app.post('/api/contacts/manual', (req: Request, res: Response) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name : '';
    const phone = typeof req.body?.phone === 'string' ? req.body.phone : '';
    const whitelist = req.body?.whitelist !== false;
    const contact = addManualContact(name, phone, whitelist);
    const updated = whatsapp.getContacts();
    io.to('authenticated').emit('contacts:updated', updated);
    res.json({ ok: true, contact, contacts: updated });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : st('contactAddFailed') });
  }
});

app.delete('/api/contacts/manual/:id', (req: Request, res: Response) => {
  removeManualContact(req.params.id);
  const updated = whatsapp.getContacts();
  io.to('authenticated').emit('contacts:updated', updated);
  res.json({ ok: true, contacts: updated });
});

app.put('/api/whitelist/:id', (req: Request, res: Response) => {
  const allowed = Boolean(req.body?.allowed);
  toggleWhitelistId(req.params.id, allowed);
  const updated = whatsapp.getContacts();
  io.to('authenticated').emit('contacts:updated', updated);
  res.json({ ok: true, contacts: updated });
});

app.post('/api/whitelist/bulk', (req: Request, res: Response) => {
  const mode = req.body?.mode;
  if (mode === 'allow_all') {
    const allIds = getStoredContacts().map((c) => c.id);
    saveWhitelist(allIds);
    const safeCfg = updateConfig({ whitelistMode: false });
    io.to('authenticated').emit('config:updated', safeCfg);
  } else if (mode === 'selected_only') {
    const safeCfg = updateConfig({ whitelistMode: true });
    io.to('authenticated').emit('config:updated', safeCfg);
  } else if (mode === 'clear_all') {
    saveWhitelist([]);
    const safeCfg = updateConfig({ whitelistMode: true });
    io.to('authenticated').emit('config:updated', safeCfg);
  }
  const updated = whatsapp.getContacts();
  io.to('authenticated').emit('contacts:updated', updated);
  res.json({ ok: true, contacts: updated, config: getSafeConfig() });
});

// ---------- Audit Logs Route ----------
app.get('/api/logs', (_req: Request, res: Response) => {
  res.json({ logs: getLogs().slice(0, 300) });
});

// ---------- Frontend Serving (Vite Dev Middleware or Static dist/) ----------
async function mountFrontend(): Promise<void> {
  if (isDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(path.join(distDir, 'index.html'))) {
      app.use(express.static(distDir));
      app.get('*', (req, res) => {
        if (req.path.startsWith('/api/')) {
          res.status(404).json({ error: 'Not found' });
          return;
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      console.error('\n[ERROR] dist/index.html not found. Run "npm run build" first (npm start does this automatically).\n');
    }
  }
}

await mountFrontend();

// Global error middleware: uncaught errors are returned as JSON and the process does not crash.
app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const status =
    typeof (err as { status?: unknown })?.status === 'number' &&
    (err as { status: number }).status >= 400 &&
    (err as { status: number }).status < 500
      ? (err as { status: number }).status
      : 500;
  if (status === 500) console.error('[HTTP] Unexpected error:', err);
  res.status(status).json({ error: status === 500 ? st('serverError') : 'Invalid request' });
});

httpServer.listen(PORT, HOST, () => {
  const info = getNetworkInfo();
  console.log('\n============================================================');
  console.log('  Atlas Bot Control Center is running');
  console.log('============================================================');
  console.log(`  Local          : ${info.localhostUrl}`);
  console.log('  Network (LAN)  : Off (this computer only)');
  console.log('  Panel access   : No password (this computer only)');
  console.log('============================================================\n');

  // Auto-start WhatsApp engine only when user keeps botActive enabled
  if (getConfig().botActive) {
    void whatsapp.initialize();
  } else {
    console.log('  Bot status     : Paused (start it from the panel)');
  }
});

let shuttingDown = false;
const handleShutdown = async () => {
  if (shuttingDown) return;
  shuttingDown = true;
  await whatsapp.shutdown();
  // io.close() also closes open panel connections and stops the HTTP server.
  io.close(() => process.exit(0));
};

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);
