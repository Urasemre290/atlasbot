import { AppError, L, resolveLogText, st, type LogText } from './i18n.ts';
import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  useMultiFileAuthState,
  type WAMessage,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import {
  getConfig,
  getContactsWithWhitelist,
  getEffectiveCooldownMs,
  getStoredContacts,
  normalizePhone,
  saveStoredContacts,
} from './storageService.ts';
import type { ContactItem, WhatsAppStatusSnapshot } from './types.ts';

export interface IncomingWhatsAppMessage {
  kind: 'text' | 'audio' | 'image' | 'video' | 'document';
  remoteJid: string;
  chatName: string;
  senderPhone: string;
  senderName: string;
  isGroup: boolean;
  isFromMe: boolean;
  rawText: string;
  /** Message tags the bot's number (or its LID) or writes its number. */
  mentionsBot?: boolean;
  /** The bot's own number (and LID) as digits, for removing it from the text. */
  botDigits?: string[];
  mimeType?: string;
  fileName?: string;
  downloadAudio?: () => Promise<Buffer>;
  downloadMedia?: () => Promise<Buffer>;
  quotedMsg: WAMessage;
}

export interface WhatsAppServiceCallbacks {
  onStatusChange: (status: WhatsAppStatusSnapshot) => void;
  onContactsUpdated: (contacts: ContactItem[]) => void;
  onSelfChatCommand: (commandText: string, senderNumber: string) => void;
  onIncomingMessage: (event: IncomingWhatsAppMessage) => void;
  onSystemEvent: (message: string | LogText, level: 'info' | 'error') => void;
}

const AUTH_DIR = path.resolve(process.cwd(), '.wa_auth');

function extractStatusCode(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const obj = err as { output?: { statusCode?: number }; statusCode?: number };
  return obj.output?.statusCode ?? obj.statusCode;
}

// Including country code, 8-15 digits; cannot start with 0.
export function isValidPairingPhone(digits: string): boolean {
  return /^[1-9]\d{7,14}$/.test(digits);
}

export type WhatsAppConnectMethod = 'qr' | 'phone';

function toWaJid(contactIdOrPhone: string): string {
  const trimmed = contactIdOrPhone.trim();
  if (trimmed.endsWith('@s.whatsapp.net')) return trimmed;
  if (trimmed.endsWith('@c.us')) {
    return `${normalizePhone(trimmed.split('@')[0] || '')}@s.whatsapp.net`;
  }
  const digits = normalizePhone(trimmed);
  return `${digits}@s.whatsapp.net`;
}

type UnwrappedMessageContent = {
  conversation?: string | null;
  extendedTextMessage?: { text?: string | null } | null;
  imageMessage?: { caption?: string | null; mimetype?: string | null } | null;
  videoMessage?: { caption?: string | null; mimetype?: string | null; seconds?: number | null } | null;
  documentMessage?: { caption?: string | null; mimetype?: string | null; fileName?: string | null } | null;
  documentWithCaptionMessage?: {
    message?: {
      documentMessage?: { caption?: string | null; mimetype?: string | null; fileName?: string | null } | null;
    } | null;
  } | null;
  audioMessage?: { mimetype?: string | null; ptt?: boolean | null; seconds?: number | null } | null;
  ephemeralMessage?: { message?: UnwrappedMessageContent | null } | null;
  viewOnceMessage?: { message?: UnwrappedMessageContent | null } | null;
  viewOnceMessageV2?: { message?: UnwrappedMessageContent | null } | null;
  viewOnceMessageV2Extension?: { message?: UnwrappedMessageContent | null } | null;
};

function unwrapMessageContent(
  raw?: UnwrappedMessageContent | null,
): UnwrappedMessageContent | null {
  let current = raw || null;
  for (let i = 0; i < 4 && current; i++) {
    const inner =
      current.ephemeralMessage?.message ||
      current.viewOnceMessage?.message ||
      current.viewOnceMessageV2?.message ||
      current.viewOnceMessageV2Extension?.message ||
      null;
    if (!inner) break;
    current = inner;
  }
  return current;
}

// Returns the numbers of the @ mentions in the message (contextInfo.mentionedJid) as digits.
export function extractMentionedDigits(content: unknown): string[] {
  const digits = new Set<string>();
  if (!content || typeof content !== 'object') return [];
  for (const value of Object.values(content as Record<string, unknown>)) {
    const jids = (value as { contextInfo?: { mentionedJid?: unknown } } | null)?.contextInfo?.mentionedJid;
    if (!Array.isArray(jids)) continue;
    for (const jid of jids) {
      if (typeof jid !== 'string') continue;
      const d = normalizePhone(jidNormalizedUser(jid).split('@')[0] || '');
      if (d) digits.add(d);
    }
  }
  return [...digits];
}

// True if the bot number (or LID) is tagged or written as a number in the text.
// Spaces, dashes, dots and parentheses are ignored: "+90 532 123 45 67" is also detected.
export function mentionsBotDigits(params: { text: string; mentioned: string[]; botDigits: string[] }): boolean {
  const compact = params.text.replace(/[\s\-().]/g, '');
  return params.botDigits.some((digits) => {
    if (!digits) return false;
    if (params.mentioned.includes(digits)) return true;
    return new RegExp(`(^|\\D)\\+?${digits}(?!\\d)`).test(compact);
  });
}

function extractMessageText(content: UnwrappedMessageContent | null): string {
  if (!content) return '';
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.documentWithCaptionMessage?.message?.documentMessage?.caption ||
    ''
  ).trim();
}

// Adds a timeout to a Promise; if the network hangs, the connection flow does not wait forever.
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export class WhatsAppService {
  private sock: WASocket | null = null;
  private callbacks: WhatsAppServiceCallbacks;
  private initializing = false;
  private manualClosing = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  // Phone number login: if a number is entered, the connection produces a pairing code instead of a QR.
  private pairingPhone: string | null = null;
  private pairingRequested = false;
  // The earliest time the next send can start (for the wait-time ordering).
  private nextSendSlotAt = 0;
  private sentBotMessageIds = new Set<string>();
  private contactsMap = new Map<string, ContactItem>();
  private groupNameCache = new Map<string, string>();
  private status: WhatsAppStatusSnapshot = {
    state: 'disconnected',
    qrDataUrl: null,
    qrUpdatedAt: null,
    pairingCode: null,
    connectedNumber: null,
    connectedName: null,
    lastError: null,
    engineAvailable: true,
    engineNote: null,
    lastSyncAt: null,
  };

  constructor(callbacks: WhatsAppServiceCallbacks) {
    this.callbacks = callbacks;
    // Hydrate existing stored contacts
    for (const c of getStoredContacts()) {
      this.contactsMap.set(c.id, c);
    }
  }

  public getStatus(): WhatsAppStatusSnapshot {
    return { ...this.status };
  }

  public getContacts(): ContactItem[] {
    return getContactsWithWhitelist(getStoredContacts());
  }

  private setStatus(patch: Partial<WhatsAppStatusSnapshot>): void {
    const withCode: Partial<WhatsAppStatusSnapshot> =
      patch.state && patch.state !== 'pairing_code_ready' && patch.pairingCode === undefined
        ? { ...patch, pairingCode: null }
        : patch;
    this.status = { ...this.status, ...withCode };
    this.callbacks.onStatusChange(this.getStatus());
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleReconnect(delayMs: number): void {
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.manualClosing) {
        void this.initialize();
      }
    }, delayMs);
  }

  private mergeIncomingContacts(
    rawContacts: Array<{
      id?: string | null;
      name?: string | null;
      notify?: string | null;
      verifiedName?: string | null;
      phoneNumber?: string | null;
    }>,
  ): number {
    let changed = 0;

    // Keep manual contacts intact
    const existingStored = getStoredContacts();
    for (const c of existingStored) {
      if (!this.contactsMap.has(c.id)) {
        this.contactsMap.set(c.id, c);
      }
    }

    for (const rc of rawContacts) {
      const rawId = rc.id || '';
      const rawPhone =
        rc.phoneNumber ||
        (rawId.endsWith('@s.whatsapp.net') ? rawId.split('@')[0] : '');
      const phoneNumber = normalizePhone(rawPhone || '');
      if (phoneNumber.length < 7) continue;

      if (
        rawId.endsWith('@g.us') ||
        rawId.endsWith('@broadcast') ||
        rawId.endsWith('@newsletter') ||
        rawId === 'status@broadcast'
      ) {
        continue;
      }

      // Skip self contact
      const selfNum = normalizePhone(this.status.connectedNumber || '');
      if (selfNum && phoneNumber === selfNum) continue;

      const id = `${phoneNumber}@s.whatsapp.net`;
      const existing = this.contactsMap.get(id);
      if (existing && existing.source === 'manual') continue;

      const displayName = (rc.name || rc.verifiedName || rc.notify || existing?.name || '').trim();
      if (!displayName) continue;

      const updated: ContactItem = {
        id,
        name: displayName,
        pushname: rc.notify || existing?.pushname,
        phoneNumber,
        isMyContact: Boolean(rc.name),
        source: 'whatsapp',
      };

      if (!existing || existing.name !== updated.name || existing.pushname !== updated.pushname) {
        this.contactsMap.set(id, updated);
        changed++;
      }
    }

    if (changed > 0) {
      const sorted = Array.from(this.contactsMap.values()).sort((a, b) =>
        a.name.localeCompare(b.name, 'tr'),
      );
      saveStoredContacts(sorted);
      this.setStatus({ lastSyncAt: new Date().toISOString() });
      this.callbacks.onContactsUpdated(getContactsWithWhitelist(sorted));
    }

    return changed;
  }

  private wipeAuthDir(): void {
    const resolved = path.resolve(AUTH_DIR);
    const base = path.resolve(process.cwd());
    if (
      fs.existsSync(resolved) &&
      resolved.startsWith(base + path.sep) &&
      path.basename(resolved) === '.wa_auth'
    ) {
      // The folder itself may be a Docker volume mount point (cannot be deleted: EBUSY),
      // so only its contents are deleted.
      for (const entry of fs.readdirSync(resolved)) {
        fs.rmSync(path.join(resolved, entry), { recursive: true, force: true });
      }
    }
  }

  private async requestPhonePairingCode(sock: WASocket, phone: string): Promise<void> {
    try {
      const raw = await sock.requestPairingCode(phone);
      // Shows the 8-character code in an easy-to-read format: ABCD-EFGH
      const formatted = raw.length === 8 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
      this.setStatus({
        state: 'pairing_code_ready',
        pairingCode: formatted,
        qrDataUrl: null,
        qrUpdatedAt: null,
        lastError: null,
      });
      this.callbacks.onSystemEvent(L('waPairingCodeCreated'), 'info');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const friendlyLog = L('waPairingFailed', { msg: msg.slice(0, 240) });
      const friendly = resolveLogText(friendlyLog) ?? '';
      this.pairingPhone = null;
      // Close the socket; on the next attempt initialize() clears this socket's listeners.
      this.manualClosing = true;
      this.clearReconnectTimer();
      this.disposeSocket(sock);
      this.setStatus({ state: 'error', qrDataUrl: null, lastError: friendly });
      this.callbacks.onSystemEvent(friendlyLog, 'error');
    }
  }

  // Removes the socket's listeners and closes the connection. Late events from the old socket
  // (e.g. the 'close' that triggers the reconnect loop) are no longer processed.
  private disposeSocket(sock: WASocket): void {
    try {
      sock.ev.removeAllListeners('connection.update');
      sock.ev.removeAllListeners('creds.update');
      sock.ev.removeAllListeners('contacts.upsert');
      sock.ev.removeAllListeners('contacts.update');
      sock.ev.removeAllListeners('messaging-history.set');
      sock.ev.removeAllListeners('messages.upsert');
      sock.end(undefined);
    } catch {
      // ignore cleanup errors
    }
  }

  public async initialize(options?: { method?: WhatsAppConnectMethod; phone?: string }): Promise<void> {
    if (this.initializing) return;
    if (this.status.state === 'connected' && this.sock) return;

    // If no method is given (reconnect, server start), the current choice is kept.
    if (options?.method === 'qr') {
      this.pairingPhone = null;
    } else if (options?.method === 'phone') {
      const digits = normalizePhone(options.phone || '');
      if (!isValidPairingPhone(digits)) {
        this.pairingPhone = null;
        this.setStatus({ state: 'error', lastError: st('waPhoneInvalid') });
        return;
      }
      this.pairingPhone = digits;
    }
    this.pairingRequested = false;

    this.manualClosing = false;
    this.clearReconnectTimer();
    this.initializing = true;

    this.setStatus({
      state: 'initializing',
      engineAvailable: true,
      engineNote: null,
      lastError: null,
      qrDataUrl: null,
    });

    try {
      if (this.sock) {
        this.disposeSocket(this.sock);
        this.sock = null;
      }

      if (!fs.existsSync(AUTH_DIR)) {
        fs.mkdirSync(AUTH_DIR, { recursive: true });
      }

      const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);

      let waVersion: [number, number, number] | undefined;
      try {
        const latest = await withTimeout(fetchLatestBaileysVersion(), 8000);
        waVersion = latest.version;
      } catch {
        // Baileys falls back to bundled protocol version if version fetch fails
      }

      const logger = pino({ level: 'silent' });
      const sock = makeWASocket({
        version: waVersion,
        auth: state,
        logger,
        browser: Browsers.ubuntu('Chrome'),
        markOnlineOnConnect: false,
        syncFullHistory: false,
        generateHighQualityLinkPreview: false,
        connectTimeoutMs: 30000,
        defaultQueryTimeoutMs: 30000,
      });

      this.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        // If this socket is no longer active (restarted / stopped), ignore the event.
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        // The QR event shows the socket is open to WhatsApp; the pairing code is requested after this point.
        if (qr && this.pairingPhone && !sock.authState.creds.registered) {
          if (!this.pairingRequested) {
            this.pairingRequested = true;
            await this.requestPhonePairingCode(sock, this.pairingPhone);
          }
          return;
        }

        if (qr) {
          this.reconnectAttempts = 0;
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, {
              width: 360,
              margin: 4,
              errorCorrectionLevel: 'M',
              color: {
                dark: '#000000',
                light: '#FFFFFF',
              },
            });
            this.setStatus({
              state: 'qr_ready',
              qrDataUrl,
              qrUpdatedAt: new Date().toISOString(),
              lastError: null,
            });
            this.callbacks.onSystemEvent(
              L('waQrCreated'),
              'info',
            );
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.setStatus({
              state: 'error',
              qrDataUrl: null,
              qrUpdatedAt: null,
              lastError: st('waQrImageFailed', { msg }),
            });
          }
        }

        if (connection === 'open') {
          this.reconnectAttempts = 0;
          const rawUserId = sock.user?.id || '';
          const normalized = rawUserId ? jidNormalizedUser(rawUserId) : '';
          const number = normalizePhone(normalized.split('@')[0] || '');
          const name = sock.user?.name || sock.user?.verifiedName || st('waDefaultName');

          this.pairingPhone = null;
          this.pairingRequested = false;
          this.setStatus({
            state: 'connected',
            qrDataUrl: null,
            connectedNumber: number || null,
            connectedName: name,
            lastError: null,
            lastSyncAt: new Date().toISOString(),
          });
          this.callbacks.onSystemEvent(
            L('waConnected', { name: number ? `${name} (+${number})` : name }),
            'info',
          );
        }

        if (connection === 'close') {
          if (this.manualClosing) {
            return;
          }

          const code = extractStatusCode(lastDisconnect?.error);
          const errMessage =
            lastDisconnect?.error instanceof Error
              ? lastDisconnect.error.message
              : String(lastDisconnect?.error || '');

          if (code === DisconnectReason.loggedOut) {
            this.wipeAuthDir();
            this.setStatus({
              state: 'disconnected',
              qrDataUrl: null,
              connectedNumber: null,
              connectedName: null,
              lastError:
                st('waLoggedOutByPhone'),
            });
            this.callbacks.onSystemEvent(L('waLoggedOutEvent'), 'error');
            return;
          }

          // Code 515 (restartRequired) always happens right after first QR pairing!
          if (code === DisconnectReason.restartRequired) {
            this.setStatus({
              state: 'authenticated',
              qrDataUrl: null,
              lastError: null,
            });
            this.scheduleReconnect(600);
            return;
          }

          // Auto-reconnect on transient network drops with bounded backoff
          this.reconnectAttempts += 1;
          if (this.reconnectAttempts <= 5) {
            const delay = Math.min(2000 * this.reconnectAttempts, 10000);
            this.setStatus({
              state: 'initializing',
              qrDataUrl: null,
              lastError: st('waReconnecting', { n: this.reconnectAttempts }),
            });
            this.scheduleReconnect(delay);
          } else {
            const friendlyLog = L('waDisconnected', {
              code: code ? st('waCodePart', { code }) : '',
              msg: errMessage || st('waRetryHint'),
            });
            const friendly = resolveLogText(friendlyLog) ?? '';
            this.setStatus({
              state: 'error',
              qrDataUrl: null,
              connectedNumber: null,
              connectedName: null,
              lastError: friendly,
            });
            this.callbacks.onSystemEvent(friendlyLog, 'error');
          }
        }
      });

      sock.ev.on('messaging-history.set', ({ contacts }) => {
        if (Array.isArray(contacts) && contacts.length > 0) {
          this.mergeIncomingContacts(contacts);
        }
      });

      sock.ev.on('contacts.upsert', (contacts) => {
        if (Array.isArray(contacts) && contacts.length > 0) {
          this.mergeIncomingContacts(contacts);
        }
      });

      sock.ev.on('contacts.update', (updates) => {
        if (Array.isArray(updates) && updates.length > 0) {
          this.mergeIncomingContacts(updates);
        }
      });

      // Incoming message router: Self-Chat Owner Lock + full memory recording + voice & text wake-word routing
      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (this.sock !== sock) return;
        if (type !== 'notify') return;
        const config = getConfig();
        if (!config.botActive) return;

        const ownerDigits =
          normalizePhone(config.ownerNumber) || normalizePhone(this.status.connectedNumber || '');

        for (const msg of messages) {
          const msgId = msg.key?.id || '';
          if (msgId && this.sentBotMessageIds.has(msgId)) continue;

          const remoteJid = msg.key?.remoteJid || '';
          if (
            !remoteJid ||
            remoteJid === 'status@broadcast' ||
            remoteJid.endsWith('@broadcast') ||
            remoteJid.endsWith('@newsletter')
          ) {
            continue;
          }

          const content = unwrapMessageContent(
            (msg.message || null) as UnwrappedMessageContent | null,
          );
          if (!content) continue;

          const isGroup = remoteJid.endsWith('@g.us');
          const isFromMe = Boolean(msg.key?.fromMe);
          const remoteAlt = (msg.key as { remoteJidAlt?: string }).remoteJidAlt || '';
          const participant = (msg.key as { participant?: string }).participant || '';
          const participantAlt = (msg.key as { participantAlt?: string }).participantAlt || '';

          const remoteDigits = normalizePhone(jidNormalizedUser(remoteJid).split('@')[0] || '');
          const altDigits = remoteAlt
            ? normalizePhone(jidNormalizedUser(remoteAlt).split('@')[0] || '')
            : '';
          const senderDigits = isGroup
            ? normalizePhone(
                jidNormalizedUser(participantAlt || participant).split('@')[0] || '',
              )
            : altDigits || remoteDigits;

          const body = extractMessageText(content);
          const audioMsg = content.audioMessage || null;

          // Bot number (and LID): if tagged or its number is written, it counts as called.
          const botDigits = [sock.user?.id, (sock.user as { lid?: string } | undefined)?.lid]
            .filter((jid): jid is string => Boolean(jid))
            .map((jid) => normalizePhone(jidNormalizedUser(jid).split('@')[0] || ''))
            .filter(Boolean);
          const mentionsBot = mentionsBotDigits({
            text: body,
            mentioned: extractMentionedDigits(content),
            botDigits,
          });

          if (body && body.startsWith('[AI Komuta Merkezi]')) continue;

          // 1. Self-Chat Owner Lock (creates editable approval card for text commands)
          const isSelfChat =
            isFromMe &&
            !isGroup &&
            Boolean(ownerDigits) &&
            (remoteDigits === ownerDigits || altDigits === ownerDigits);
          if (body && isSelfChat && config.selfChatEnabled) {
            this.callbacks.onSelfChatCommand(body, ownerDigits);
            continue;
          }

          // Resolve friendly chat name (group subject cached, or contact/pushName)
          let chatName: string;
          if (isGroup) {
            chatName = await this.resolveGroupName(remoteJid);
          } else {
            const knownContact =
              (senderDigits ? this.contactsMap.get(`${senderDigits}@s.whatsapp.net`) : undefined) ||
              undefined;
            chatName =
              knownContact?.name ||
              (!isFromMe && msg.pushName ? msg.pushName : '') ||
              (senderDigits ? `+${senderDigits}` : st('waUnknownChat'));
          }

          const senderName = isFromMe
            ? st('waSelfSender')
            : msg.pushName ||
              (senderDigits
                ? this.contactsMap.get(`${senderDigits}@s.whatsapp.net`)?.name || `+${senderDigits}`
                : st('waUserFallback'));

          // 2. Audio / Voice Message (transcribed in memory on server)
          if (audioMsg) {
            const mimeType = audioMsg.mimetype || 'audio/ogg; codecs=opus';
            this.callbacks.onIncomingMessage({
              kind: 'audio',
              remoteJid,
              chatName,
              senderPhone: senderDigits || ownerDigits || '',
              senderName,
              isGroup,
              isFromMe,
              rawText: '',
              mimeType,
              downloadAudio: async () => {
                const downloaded = await downloadMediaMessage(
                  msg,
                  'buffer',
                  {},
                  {
                    logger,
                    reuploadRequest: sock.updateMediaMessage,
                  },
                );
                return Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded);
              },
              quotedMsg: msg,
            });
            continue;
          }

          // 3. Image / Video: downloaded and analyzed on the server only when the bot name is mentioned
          const imageMsg = content.imageMessage || null;
          const videoMsg = content.videoMessage || null;
          if (imageMsg || videoMsg) {
            const mediaKind: 'image' | 'video' = imageMsg ? 'image' : 'video';
            const mimeType =
              (imageMsg ? imageMsg.mimetype : videoMsg?.mimetype) ||
              (mediaKind === 'image' ? 'image/jpeg' : 'video/mp4');
            this.callbacks.onIncomingMessage({
              kind: mediaKind,
              remoteJid,
              chatName,
              senderPhone: senderDigits || ownerDigits || '',
              senderName,
              isGroup,
              isFromMe,
              rawText: body,
              mentionsBot,
              botDigits,
              mimeType,
              downloadMedia: async () => {
                const downloaded = await downloadMediaMessage(
                  msg,
                  'buffer',
                  {},
                  {
                    logger,
                    reuploadRequest: sock.updateMediaMessage,
                  },
                );
                return Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded);
              },
              quotedMsg: msg,
            });
            continue;
          }

          // 3b. Document (PDF, Word, ODT, Excel, CSV, TXT, JSON): downloaded; analyzed only when the bot name is mentioned
          const docMsg =
            content.documentMessage ||
            content.documentWithCaptionMessage?.message?.documentMessage ||
            null;
          if (docMsg) {
            this.callbacks.onIncomingMessage({
              kind: 'document',
              remoteJid,
              chatName,
              senderPhone: senderDigits || ownerDigits || '',
              senderName,
              isGroup,
              isFromMe,
              rawText: body,
              mentionsBot,
              botDigits,
              mimeType: docMsg.mimetype || 'application/octet-stream',
              fileName: docMsg.fileName || '',
              downloadMedia: async () => {
                const downloaded = await downloadMediaMessage(
                  msg,
                  'buffer',
                  {},
                  {
                    logger,
                    reuploadRequest: sock.updateMediaMessage,
                  },
                );
                return Buffer.isBuffer(downloaded) ? downloaded : Buffer.from(downloaded);
              },
              quotedMsg: msg,
            });
            continue;
          }

          // 4. Regular Text / Captioned Media Message
          if (!body) continue;

          this.callbacks.onIncomingMessage({
            kind: 'text',
            remoteJid,
            chatName,
            senderPhone: senderDigits || ownerDigits || '',
            senderName,
            isGroup,
            isFromMe,
            rawText: body,
            mentionsBot,
            botDigits,
            quotedMsg: msg,
          });
        }
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const friendlyLog = L('waStartFailed', { msg: msg.slice(0, 240) });
      const friendly = resolveLogText(friendlyLog) ?? '';
      this.setStatus({
        state: 'error',
        qrDataUrl: null,
        lastError: friendly,
      });
      this.callbacks.onSystemEvent(friendlyLog, 'error');
    } finally {
      this.initializing = false;
    }
  }

  public async syncContacts(): Promise<ContactItem[]> {
    const stored = Array.from(this.contactsMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'tr'),
    );
    // Also merge any newly added manual contacts from disk
    for (const c of getStoredContacts()) {
      if (c.source === 'manual') {
        this.contactsMap.set(c.id, c);
      }
    }
    const merged = Array.from(this.contactsMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'tr'),
    );
    saveStoredContacts(merged);
    if (this.status.state === 'connected') {
      this.setStatus({ lastSyncAt: new Date().toISOString() });
    }
    const withWhitelist = getContactsWithWhitelist(merged.length ? merged : stored);
    this.callbacks.onContactsUpdated(withWhitelist);
    return withWhitelist;
  }

  public async sendMessage(contactId: string, messageText: string): Promise<void> {
    if (!this.sock || this.status.state !== 'connected') {
      throw new AppError('waNotActive');
    }

    const config = getConfig();
    const cooldownMs = getEffectiveCooldownMs(config);
    if (cooldownMs > 0) {
      // When the wait time is on, messages are not rejected: they wait their turn, then are sent.
      const now = Date.now();
      const slotAt = Math.max(now, this.nextSendSlotAt);
      this.nextSendSlotAt = slotAt + cooldownMs;
      if (slotAt > now) {
        await new Promise<void>((resolve) => setTimeout(resolve, slotAt - now));
      }
      if (!this.sock || this.status.state !== 'connected') {
        throw new AppError('waNotActive');
      }
    }

    const jid = toWaJid(contactId);
    const digits = normalizePhone(jid.split('@')[0] || '');
    if (digits.length < 7) {
      throw new AppError('waInvalidRecipient');
    }

    const sent = await this.sock.sendMessage(jid, { text: messageText });
    if (sent?.key?.id) {
      this.rememberSentId(sent.key.id);
    }
  }

  public async replyToMessage(
    remoteJid: string,
    messageText: string,
    quotedMsg?: WAMessage,
  ): Promise<void> {
    if (!this.sock || this.status.state !== 'connected') throw new AppError('waNotActive');
    const sent = await this.sock.sendMessage(
      remoteJid,
      { text: messageText },
      quotedMsg ? { quoted: quotedMsg } : undefined,
    );
    if (sent?.key?.id) {
      this.rememberSentId(sent.key.id);
    }
  }

  public async sendDocumentReply(
    remoteJid: string,
    file: { buffer: Buffer; mimeType: string; fileName: string },
    caption: string,
    quotedMsg?: WAMessage,
  ): Promise<void> {
    if (!this.sock || this.status.state !== 'connected') throw new AppError('waNotActive');
    const sent = await this.sock.sendMessage(
      remoteJid,
      {
        document: file.buffer,
        mimetype: file.mimeType,
        fileName: file.fileName,
        caption: caption || undefined,
      },
      quotedMsg ? { quoted: quotedMsg } : undefined,
    );
    if (sent?.key?.id) {
      this.rememberSentId(sent.key.id);
    }
  }

  public async sendImageReply(
    remoteJid: string,
    image: { buffer: Buffer; mimeType: string },
    caption: string,
    quotedMsg?: WAMessage,
  ): Promise<void> {
    if (!this.sock || this.status.state !== 'connected') throw new AppError('waNotActive');
    const sent = await this.sock.sendMessage(
      remoteJid,
      { image: image.buffer, mimetype: image.mimeType, caption },
      quotedMsg ? { quoted: quotedMsg } : undefined,
    );
    if (sent?.key?.id) {
      this.rememberSentId(sent.key.id);
    }
  }

  private async resolveGroupName(remoteJid: string): Promise<string> {
    const cached = this.groupNameCache.get(remoteJid);
    if (cached) return cached;
    if (!this.sock) return 'WhatsApp Grubu';
    try {
      const meta = await this.sock.groupMetadata(remoteJid);
      const subject = meta?.subject?.trim();
      if (subject) {
        this.groupNameCache.set(remoteJid, subject);
        return subject;
      }
    } catch {
      // fallback if group metadata fetch is temporarily throttled
    }
    return 'WhatsApp Grubu';
  }

  private rememberSentId(id: string): void {
    this.sentBotMessageIds.add(id);
    if (this.sentBotMessageIds.size > 500) {
      const oldest = this.sentBotMessageIds.values().next().value;
      if (oldest) this.sentBotMessageIds.delete(oldest);
    }
  }

  public async logoutAndReset(): Promise<void> {
    this.manualClosing = true;
    this.clearReconnectTimer();
    this.reconnectAttempts = 0;
    this.pairingPhone = null;
    this.pairingRequested = false;

    if (this.sock) {
      try {
        await this.sock.logout();
      } catch {
        // continue wiping local session even if already disconnected
      }
      this.disposeSocket(this.sock);
      this.sock = null;
    }

    this.wipeAuthDir();
    this.setStatus({
      state: 'disconnected',
      qrDataUrl: null,
      connectedNumber: null,
      connectedName: null,
      lastError: null,
    });
    this.callbacks.onSystemEvent(
      L('waSessionReset'),
      'info',
    );
    // No automatic restart: the user chooses to connect with a QR or phone number.
    this.manualClosing = false;
  }

  public async pause(): Promise<void> {
    this.manualClosing = true;
    this.clearReconnectTimer();
    this.reconnectAttempts = 0;
    this.pairingPhone = null;
    this.pairingRequested = false;
    if (this.sock) {
      this.disposeSocket(this.sock);
      this.sock = null;
    }
    this.setStatus({
      state: 'disconnected',
      qrDataUrl: null,
      connectedNumber: null,
      connectedName: null,
      lastError: null,
    });
    this.callbacks.onSystemEvent(L('waBotPausedEvent'), 'info');
  }

  public async shutdown(): Promise<void> {
    this.manualClosing = true;
    this.clearReconnectTimer();
    if (this.sock) {
      this.disposeSocket(this.sock);
      this.sock = null;
    }
  }
}
