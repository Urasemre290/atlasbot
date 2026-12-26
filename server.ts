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
  addManualContact,
  appendChatMemory,
  appendLog,
  deleteChatMemory,
  deleteChatMemoryMessages,
  getChatMemoryMessages,
  getConfig,
  getContactsWithWhitelist,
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
  PendingAction,
} from './server/types.ts';
import {
  isValidPairingPhone,
  WhatsAppService,
  type IncomingWhatsAppMessage,
} from './server/whatsappService.ts';
import { AppError, L, onUiLanguageChange, setUiLanguage, st, type LogText } from './server/i18n.ts';

initStorage();

const PORT = Number(process.env.PORT || 3000);
// Panelin yönetici şifresi yoktur. Bu yüzden yalnızca bu bilgisayarda dinler;
// Docker içinde konteyner dışarıdan erişilebilsin diye 0.0.0.0 kullanılır (compose yalnızca 127.0.0.1'e bağlar).
const HOST = process.env.IN_DOCKER === 'true' ? '0.0.0.0' : '127.0.0.1';
// Yalnızca yerel ana makine adlarından gelen istekler kabul edilir (DNS yeniden bağlama saldırısına karşı).
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLocalHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.trim().toLowerCase();
  const name = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
  return LOCAL_HOSTNAMES.has(name);
}
// Varsayılan: üretim modu (derlenmiş dist/ arayüzü sunulur). Geliştirme için `npm run dev` (--dev).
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

// Karşılama mesajı henüz değiştirilmemişse arayüz dili değiştiğinde onu da günceller.
onUiLanguageChange(() => {
  const welcome = chatMessages[0];
  if (welcome?.id === 'msg_welcome') {
    welcome.content = st('welcomeMessage');
    io.to('authenticated').emit('chat:welcome', welcome);
  }
  // Günlükler seçili dile göre yeniden çevrilip açık panellere gönderilir.
  io.to('authenticated').emit('logs:updated', getLogs().slice(0, 300));
});

// Per-chat cooldown map for wake-word auto-replies
const wakeWordLastReplyAt = new Map<string, number>();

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

// Express 4, async işleyicilerdeki reddedilen Promise'leri yakalamaz. Bu sarmalayıcı
// hataları hata ara katmanına iletir; aksi halde istek askıda kalabilir veya süreç çökebilir.
type RouteHandler = (req: Request, res: Response) => unknown;
function asyncRoute(handler: RouteHandler) {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(handler(req, res)).catch(next);
  };
}
// Arayüz dili her istekte başlıkla bildirilir; sunucu mesajları bu dile göre üretilir.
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
    void processIncomingCommand(commandText, 'self-chat');
  },
  onIncomingMessage: (event) => {
    void handleIncomingWhatsAppMessage(event);
  },
});

function emitMemoryUpdated(): { stats: ReturnType<typeof getMemoryStats>; chats: ReturnType<typeof getMemoryChatSummaries> } {
  const payload = {
    stats: getMemoryStats(),
    chats: getMemoryChatSummaries(),
  };
  io.to('authenticated').emit('memory:updated', payload);
  return payload;
}

async function handleIncomingWhatsAppMessage(event: IncomingWhatsAppMessage): Promise<void> {
  const cfg = getConfig();
  const safeCfg = getSafeConfig();
  if (!cfg.botActive) return;

  const chatMeta = { name: event.chatName, isGroup: event.isGroup };
  let messageText = event.rawText.trim();
  const isVoice = event.kind === 'audio';
  const mediaKind = event.kind === 'image' || event.kind === 'video' ? event.kind : null;
  const mediaTag = mediaKind === 'image' ? st('imageMsgTag') : mediaKind === 'video' ? st('videoMsgTag') : '';

  if (isVoice) {
    if (!cfg.voiceRepliesEnabled || !event.downloadAudio) return;
    const preset = PROVIDER_PRESETS[safeCfg.provider];
    if (preset.requiresKey && !safeCfg.hasApiKey) return;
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
      if (!messageText) return;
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

  if (!messageText) return;

  // Read prior history BEFORE appending current message so it isn't duplicated in the prompt
  const priorHistory = cfg.memoryEnabled ? getChatMemory(event.remoteJid, cfg.memoryLimit) : [];
  const storedContent = isVoice
    ? `${st('voiceMsgTag')} ${messageText}`
    : mediaKind
      ? `${mediaTag} ${messageText}`
      : messageText;
  const kindLogTag: string | LogText = isVoice
    ? L('cmdVoiceTag')
    : mediaKind
      ? L('logMediaSuffix', { tag: L(mediaKind === 'image' ? 'imageMsgTag' : 'videoMsgTag') })
      : '';
  const senderLabel = event.isGroup ? event.senderName : event.isFromMe ? 'Ben' : undefined;

  // Always remember EVERY text & transcribed voice message in groups and private chats when memory is enabled
  if (cfg.memoryEnabled) {
    appendChatMemory(event.remoteJid, 'user', storedContent, senderLabel, chatMeta);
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
  if (!wakeMatch.matched) return;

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

  // Per-chat cooldown (2.5s) to prevent rapid spam loops in busy groups
  const now = Date.now();
  const lastAt = wakeWordLastReplyAt.get(event.remoteJid) || 0;
  if (now - lastAt < 2500) return;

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

  wakeWordLastReplyAt.set(event.remoteJid, now);

  try {
    const result = mediaKind
      ? await generateMediaWakeWordReply({
          kind: mediaKind,
          mimeType: event.mimeType || '',
          loadMedia: () => {
            if (!event.downloadMedia) throw new MediaError(st('mediaDownloadFailed'));
            return event.downloadMedia();
          },
          prompt: wakeMatch.cleanedPrompt,
          senderName: event.senderName,
          isGroup: event.isGroup,
          history: priorHistory,
        })
      : await generateWakeWordReply({
          prompt: wakeMatch.cleanedPrompt,
          senderName: event.senderName,
          isGroup: event.isGroup,
          history: priorHistory,
        });
    const generatedImages = result.images;
    if (generatedImages.length > 0) {
      // Üretilen görseller WhatsApp'a gönderilir; ilk görsele yanıt metni yazı olarak eklenir.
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
    const result = await runAiCommand(commandText, history, source, {
      getSearchableContacts,
      getStatus: () => whatsapp.getStatus(),
      createPendingAction,
      isContactAllowed,
    });

    const assistantMsg: ChatMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 8)}`,
      role: 'assistant',
      content: result.reply,
      timestamp: new Date().toISOString(),
      source,
      pendingActionId: result.pendingActions[0]?.id,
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
    networkUrls: getNetworkInfo(),
  });
});

function getNetworkInfo() {
  // Panel yalnızca bu bilgisayardan erişilebilir; ağ adresi gösterilmez.
  return {
    port: PORT,
    localhostUrl: `http://localhost:${PORT}`,
    lanUrls: [] as string[],
  };
}

// ---------- API Routes ----------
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
  if (!message) {
    res.status(400).json({ error: st('emptyCommand') });
    return;
  }
  if (message.length > 2000) {
    res.status(400).json({ error: st('commandTooLong') });
    return;
  }
  const result = await processIncomingCommand(message, 'web');
  res.json({ ok: true, ...result });
}));

app.post('/api/chat/clear', (_req: Request, res: Response) => {
  chatMessages.length = 0;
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
  });
});

app.delete('/api/memory/:chatId', (req: Request, res: Response) => {
  // Express route parametrelerini zaten çözer; burada ikinci kez çözülmez.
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

// Sohbetteki tek tek mesajları listeler (panelde satıra tıklanınca açılır).
app.get('/api/memory/:chatId/messages', (req: Request, res: Response) => {
  const chatId = (req.params.chatId || '').trim();
  if (!chatId || chatId.length > 160 || !chatId.includes('@')) {
    res.status(400).json({ error: st('chatIdInvalid') });
    return;
  }
  res.json({ ok: true, messages: getChatMemoryMessages(chatId) });
});

// Seçili mesajları siler. Kimlikler sunucudaki kayıtla eşleşmezse hiçbir şey silinmez.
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

// Bağlantı yöntemi: 'qr' veya 'phone' (telefon numarası, ülke koduyla, örn. 905551234567)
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

// Genel hata ara katmanı: yakalanmamış hatalar JSON olarak döner ve süreç çökmez.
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
  // io.close() açık panel bağlantılarını da kapatır ve HTTP sunucusunu durdurur.
  io.close(() => process.exit(0));
};

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);
