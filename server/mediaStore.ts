import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Sohbetlerde gelen medyanın (fotoğraf, video, belge, müzik) diskte saklandığı yer.
// Bellek mesajları yalnızca bu kayıtlara kimlik ile bağlanır; dosya içeriği belleğe yazılmaz.

export type ChatMediaKind = 'image' | 'video' | 'document' | 'music';

export interface ChatMediaMeta {
  id: string;
  chatId: string;
  kind: ChatMediaKind;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  createdAt: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const INDEX_FILE = path.join(DATA_DIR, 'media_index.json');

// Tek dosya için kaydetme sınırı. Analiz sırasında daha sıkı sınırlar ayrıca uygulanır.
export const MEDIA_SAVE_MAX_FILE_BYTES = 25 * 1024 * 1024;
// Tüm kayıtlı medyanın toplam sınırı. Aşılırsa en eski dosyalar silinir.
export const MEDIA_STORE_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type MediaIndex = Record<string, ChatMediaMeta>;

let indexCache: { mtimeMs: number; size: number; index: MediaIndex } | null = null;

function readIndex(): MediaIndex {
  try {
    const stat = fs.statSync(INDEX_FILE);
    if (indexCache && indexCache.mtimeMs === stat.mtimeMs && indexCache.size === stat.size) {
      return indexCache.index;
    }
    const raw = JSON.parse(fs.readFileSync(INDEX_FILE, 'utf8')) as unknown;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      indexCache = { mtimeMs: stat.mtimeMs, size: stat.size, index: raw as MediaIndex };
      return raw as MediaIndex;
    }
  } catch {
    // Dosya henüz yoksa boş indeks kullanılır.
  }
  return {};
}

function writeIndex(index: MediaIndex): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${INDEX_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(index));
  fs.renameSync(tmp, INDEX_FILE);
  indexCache = null;
}

function blobPath(id: string): string {
  return path.join(MEDIA_DIR, `${id}.bin`);
}

// Dizindeki kayıtları ve dosyalarını siler. Silinen indeks kaydı sayısını döndürür.
function removeEntries(index: MediaIndex, ids: string[]): number {
  let removed = 0;
  for (const id of ids) {
    if (!ID_PATTERN.test(id)) continue;
    fs.rmSync(blobPath(id), { force: true });
    if (index[id]) {
      delete index[id];
      removed++;
    }
  }
  return removed;
}

export function saveChatMedia(params: {
  chatId: string;
  kind: ChatMediaKind;
  mimeType: string;
  fileName: string;
  buffer: Buffer;
}): ChatMediaMeta | null {
  if (params.buffer.length === 0 || params.buffer.length > MEDIA_SAVE_MAX_FILE_BYTES) return null;

  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const id = crypto.randomUUID();
  fs.writeFileSync(blobPath(id), params.buffer);

  const meta: ChatMediaMeta = {
    id,
    chatId: params.chatId,
    kind: params.kind,
    mimeType: params.mimeType.slice(0, 100),
    fileName: path.basename(params.fileName || '').slice(0, 120) || params.kind,
    sizeBytes: params.buffer.length,
    createdAt: new Date().toISOString(),
  };

  const index = readIndex();
  index[id] = meta;

  // Toplam sınır aşılırsa en eski kayıtlar silinir; yeni kayıt korunur.
  let total = Object.values(index).reduce((sum, item) => sum + item.sizeBytes, 0);
  if (total > MEDIA_STORE_MAX_TOTAL_BYTES) {
    const victims: string[] = [];
    const oldest = Object.values(index)
      .filter((item) => item.id !== id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const item of oldest) {
      if (total <= MEDIA_STORE_MAX_TOTAL_BYTES) break;
      victims.push(item.id);
      total -= item.sizeBytes;
    }
    removeEntries(index, victims);
  }

  writeIndex(index);
  return meta;
}

export function getChatMediaMeta(id: string): ChatMediaMeta | null {
  if (!ID_PATTERN.test(id)) return null;
  return readIndex()[id] ?? null;
}

export function readChatMedia(id: string): { meta: ChatMediaMeta; buffer: Buffer } | null {
  if (!ID_PATTERN.test(id)) return null;
  const meta = readIndex()[id];
  if (!meta) return null;
  try {
    return { meta, buffer: fs.readFileSync(blobPath(id)) };
  } catch {
    return null;
  }
}

// Bir sohbetin en yeni medya kayıtlarını döndürür (fotoğraf, video, belge, müzik).
export function listChatMedia(chatId: string, limit: number): ChatMediaMeta[] {
  const key = chatId.trim();
  if (!key) return [];
  return Object.values(readIndex())
    .filter((item) => item.chatId === key)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, Math.max(0, limit));
}

// Tüm kayıtlı dosyaları (en yeni önce) döndürür; panelde dosya listesi için kullanılır.
export function listAllChatMedia(): ChatMediaMeta[] {
  return Object.values(readIndex()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function deleteChatMediaFiles(ids: string[]): number {
  if (ids.length === 0) return 0;
  const index = readIndex();
  const removed = removeEntries(index, ids);
  if (removed > 0) writeIndex(index);
  return removed;
}

export function deleteChatMediaForChat(chatId: string): number {
  const key = chatId.trim();
  if (!key) return 0;
  const ids = Object.values(readIndex())
    .filter((item) => item.chatId === key)
    .map((item) => item.id);
  return deleteChatMediaFiles(ids);
}

export function deleteAllChatMedia(): void {
  const index = readIndex();
  removeEntries(index, Object.keys(index));
  writeIndex({});
}
