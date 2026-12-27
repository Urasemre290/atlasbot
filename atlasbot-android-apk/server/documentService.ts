import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import fontkit from '@pdf-lib/fontkit';
import fs from 'node:fs';
import { PDFDocument, rgb, type PDFFont } from 'pdf-lib';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { extractText } from 'unpdf';

// Document reading and generation. No file is written to or extracted from disk; everything is processed in memory.

export type DocumentFormat = 'pdf' | 'docx' | 'odt' | 'xlsx' | 'csv' | 'txt' | 'md' | 'json';
export type GeneratedFormat = 'pdf' | 'docx' | 'xlsx' | 'csv' | 'txt' | 'md' | 'json';

export interface GeneratedFile {
  buffer: Buffer;
  mimeType: string;
  fileName: string;
}

export const DOCUMENT_MIME: Record<DocumentFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
};

const EXTENSION_FORMAT: Record<string, DocumentFormat> = {
  pdf: 'pdf',
  docx: 'docx',
  odt: 'odt',
  xlsx: 'xlsx',
  csv: 'csv',
  txt: 'txt',
  md: 'md',
  markdown: 'md',
  json: 'json',
};

export const SUPPORTED_DOCUMENT_EXTENSIONS = Object.keys(EXTENSION_FORMAT);

// Upper size limit (bytes) for documents to extract text from. Shared by files from the panel and WhatsApp.
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
// Maximum text sent to the model (characters). If longer, only the beginning is used and this is noted.
export const MAX_DOCUMENT_TEXT_CHARS = 60_000;

const GENERATED_MIME: Record<GeneratedFormat, string> = {
  pdf: DOCUMENT_MIME.pdf,
  docx: DOCUMENT_MIME.docx,
  xlsx: DOCUMENT_MIME.xlsx,
  csv: 'text/csv',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
};

export const GENERATED_FORMATS = Object.keys(GENERATED_MIME) as GeneratedFormat[];

function extensionOf(fileName: string): string {
  const match = /\.([a-z0-9]+)$/i.exec(fileName.trim());
  return match ? match[1].toLowerCase() : '';
}

/** Determines the document format from the file name (extension first, otherwise MIME type). Returns null if unsupported. */
export function documentFormatFromName(fileName: string, mimeType: string): DocumentFormat | null {
  const byExt = EXTENSION_FORMAT[extensionOf(fileName)];
  if (byExt) return byExt;
  const mime = mimeType.split(';')[0]?.trim().toLowerCase() || '';
  const byMime = Object.entries(DOCUMENT_MIME).find(([, value]) => value === mime);
  return byMime ? (byMime[0] as DocumentFormat) : null;
}

export function sanitizeFileName(raw: string, fallbackBase: string, ext: string): string {
  const base = (raw || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .slice(0, 80);
  return `${base || fallbackBase}.${ext}`;
}

function normalizeText(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, '&');
}

// ---------------------------------------------------------------------------
// CSV: both reading (also to write xlsx cells) and generating.
// ---------------------------------------------------------------------------

export function parseCsv(text: string): string[][] {
  const delimiter = detectCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

function detectCsvDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const commas = (firstLine.match(/,/g) || []).length;
  const semicolons = (firstLine.match(/;/g) || []).length;
  return semicolons > commas ? ';' : ',';
}

function toCsv(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((value) => (/[",;\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value))
        .join(','),
    )
    .join('\n');
}

// ---------------------------------------------------------------------------
// XLSX read/write (ZIP + XML; uses JSZip, no extra dependencies).
// ---------------------------------------------------------------------------

function columnIndex(ref: string): number {
  const letters = (/^[A-Z]+/i.exec(ref) || [''])[0].toUpperCase();
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

async function readXlsxSheets(buffer: Buffer): Promise<Array<{ name: string; rows: string[][] }>> {
  const zip = await JSZip.loadAsync(buffer);
  const workbook = await zip.file('xl/workbook.xml')?.async('string');
  if (!workbook) throw new Error('xlsx');
  const relsXml = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) || '';
  const sharedXml = (await zip.file('xl/sharedStrings.xml')?.async('string')) || '';

  const shared: string[] = [];
  for (const si of sharedXml.match(/<si\b[\s\S]*?<\/si>/g) || []) {
    const parts = (si.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || []).map((t) =>
      decodeXmlEntities(t.replace(/^<t\b[^>]*>|<\/t>$/g, '')),
    );
    shared.push(parts.join(''));
  }

  const relTargets = new Map<string, string>();
  for (const rel of relsXml.match(/<Relationship\b[^>]*\/>/g) || []) {
    const id = /Id="([^"]+)"/.exec(rel)?.[1];
    const target = /Target="([^"]+)"/.exec(rel)?.[1];
    if (id && target) relTargets.set(id, target.replace(/^\//, '').replace(/^xl\//, ''));
  }

  const sheets: Array<{ name: string; rows: string[][] }> = [];
  for (const tag of workbook.match(/<sheet\b[^>]*\/>/g) || []) {
    const name = decodeXmlEntities(/name="([^"]*)"/.exec(tag)?.[1] || `Sayfa${sheets.length + 1}`);
    const rid = /r:id="([^"]+)"/.exec(tag)?.[1] || '';
    const target = relTargets.get(rid) || `worksheets/sheet${sheets.length + 1}.xml`;
    const xml = (await zip.file(`xl/${target}`)?.async('string')) || '';
    const rows: string[][] = [];
    for (const rowXml of xml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || []) {
      const row: string[] = [];
      for (const cellMatch of rowXml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cellMatch[1] || '';
        const inner = cellMatch[2] || '';
        const ref = /r="([^"]+)"/.exec(attrs)?.[1] || '';
        const type = /t="([^"]+)"/.exec(attrs)?.[1] || '';
        let value = '';
        if (type === 'inlineStr') {
          value = (inner.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || [])
            .map((t) => decodeXmlEntities(t.replace(/^<t\b[^>]*>|<\/t>$/g, '')))
            .join('');
        } else {
          const raw = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '';
          value = type === 's' ? shared[Number(raw)] ?? '' : decodeXmlEntities(raw);
        }
        const index = ref ? columnIndex(ref) : row.length;
        while (row.length < index) row.push('');
        row[index] = value;
      }
      rows.push(row);
    }
    sheets.push({ name, rows });
  }
  return sheets;
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function columnLetters(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

async function buildXlsx(rows: string[][]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '</Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
  );
  zip.file(
    'xl/workbook.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="Sayfa1" sheetId="1" r:id="rId1"/></sheets></workbook>',
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '</Relationships>',
  );

  const sheetRows = rows
    .map((row, r) => {
      const cells = row
        .map((value, c) => {
          const ref = `${columnLetters(c)}${r + 1}`;
          if (/^-?\d+(\.\d+)?$/.test(value.trim())) {
            return `<c r="${ref}"><v>${value.trim()}</v></c>`;
          }
          return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  zip.file(
    'xl/worksheets/sheet1.xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      `<sheetData>${sheetRows}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ---------------------------------------------------------------------------
// Text extraction (for analysis).
// ---------------------------------------------------------------------------

export async function extractDocumentText(
  buffer: Buffer,
  format: DocumentFormat,
): Promise<{ text: string; truncated: boolean }> {
  let text = '';
  switch (format) {
    case 'pdf': {
      const result = await extractText(new Uint8Array(buffer), { mergePages: true });
      text = Array.isArray(result.text) ? result.text.join('\n') : String(result.text ?? '');
      break;
    }
    case 'docx': {
      text = (await mammoth.extractRawText({ buffer })).value;
      break;
    }
    case 'odt': {
      const zip = await JSZip.loadAsync(buffer);
      const xml = (await zip.file('content.xml')?.async('string')) || '';
      const withBreaks = xml.replace(/<\/text:(p|h)>/g, '\n').replace(/<text:tab\/>/g, '\t').replace(/<text:s\/>/g, ' ');
      text = decodeXmlEntities(withBreaks.replace(/<[^>]+>/g, ''));
      break;
    }
    case 'xlsx': {
      const sheets = await readXlsxSheets(buffer);
      text = sheets.map((s) => `## Sayfa: ${s.name}\n${toCsv(s.rows)}`).join('\n\n');
      break;
    }
    case 'json': {
      const raw = buffer.toString('utf8');
      try {
        text = JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        text = raw;
      }
      break;
    }
    default:
      text = buffer.toString('utf8');
  }
  const cleaned = normalizeText(text);
  const truncated = cleaned.length > MAX_DOCUMENT_TEXT_CHARS;
  return { text: truncated ? cleaned.slice(0, MAX_DOCUMENT_TEXT_CHARS) : cleaned, truncated };
}

// ---------------------------------------------------------------------------
// File generation.
// ---------------------------------------------------------------------------

function markdownLikeToDocxParagraphs(content: string): Paragraph[] {
  return content.replace(/\r\n/g, '\n').split('\n').map((line) => {
    if (/^###\s+/.test(line)) return new Paragraph({ text: line.replace(/^###\s+/, ''), heading: HeadingLevel.HEADING_3 });
    if (/^##\s+/.test(line)) return new Paragraph({ text: line.replace(/^##\s+/, ''), heading: HeadingLevel.HEADING_2 });
    if (/^#\s+/.test(line)) return new Paragraph({ text: line.replace(/^#\s+/, ''), heading: HeadingLevel.HEADING_1 });
    if (/^\s*[-*]\s+/.test(line)) return new Paragraph({ children: [new TextRun(`• ${line.replace(/^\s*[-*]\s+/, '')}`)] });
    return new Paragraph({ children: [new TextRun(line)] });
  });
}

// ---------------------------------------------------------------------------
// PDF generation (pdf-lib). The embedded Noto Sans font is used for Turkish characters
// (standard PDF fonts do not support ş, ğ, İ, ı).
// ---------------------------------------------------------------------------

const PDF_PAGE_WIDTH = 595.28; // A4
const PDF_PAGE_HEIGHT = 841.89;
const PDF_MARGIN = 56;
const PDF_TEXT_COLOR = rgb(0.1, 0.1, 0.12);

const FONT_FILE_REGULAR = new URL('./assets/fonts/NotoSans-Regular.ttf', import.meta.url);
const FONT_FILE_BOLD = new URL('./assets/fonts/NotoSans-Bold.ttf', import.meta.url);

let pdfFontCache: {
  regular: Buffer;
  bold: Buffer;
  probe: { hasGlyphForCodePoint(codePoint: number): boolean };
} | null = null;

function loadPdfFonts() {
  if (!pdfFontCache) {
    const regular = fs.readFileSync(FONT_FILE_REGULAR);
    pdfFontCache = {
      regular,
      bold: fs.readFileSync(FONT_FILE_BOLD),
      probe: fontkit.create(regular) as unknown as { hasGlyphForCodePoint(codePoint: number): boolean },
    };
  }
  return pdfFontCache;
}

// Characters with no glyph in the font (e.g. emoji) "?" are replaced; the PDF is not broken.
function sanitizePdfText(text: string, probe: { hasGlyphForCodePoint(codePoint: number): boolean }): string {
  return Array.from(text.replace(/\t/g, '    '))
    .map((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      if (cp === 10) return '\n';
      if (cp < 32) return ' ';
      return cp < 127 || probe.hasGlyphForCodePoint(cp) ? ch : '?';
    })
    .join('');
}

function stripInlineMarkdown(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/`([^`]+)`/g, '$1');
}

// Splits text into lines that fit the given width. Long words that do not fit are split character by character.
function wrapPdfText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const measure = (value: string) => font.widthOfTextAtSize(value, size);
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line) lines.push(line);
    let chunk = '';
    for (const ch of word) {
      if (chunk && measure(chunk + ch) > maxWidth) {
        lines.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    line = chunk;
  }
  lines.push(line);
  return lines;
}

// Lays out Markdown-like text (# heading, - bullet, blank line) onto A4 pages.
async function buildPdf(content: string): Promise<Buffer> {
  const fonts = loadPdfFonts();
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const regular = await pdf.embedFont(fonts.regular, { subset: false });
  const bold = await pdf.embedFont(fonts.bold, { subset: false });

  const cleaned = sanitizePdfText(content.replace(/\r\n?/g, '\n'), fonts.probe);
  const maxWidth = PDF_PAGE_WIDTH - PDF_MARGIN * 2;
  let page = pdf.addPage([PDF_PAGE_WIDTH, PDF_PAGE_HEIGHT]);
  let y = PDF_PAGE_HEIGHT - PDF_MARGIN;

  const ensureSpace = (height: number) => {
    if (y - height < PDF_MARGIN) {
      page = pdf.addPage([PDF_PAGE_WIDTH, PDF_PAGE_HEIGHT]);
      y = PDF_PAGE_HEIGHT - PDF_MARGIN;
    }
  };

  const writeBlock = (
    text: string,
    font: PDFFont,
    size: number,
    options: { indent?: number; bullet?: boolean } = {},
  ) => {
    const indent = options.indent ?? 0;
    const bulletWidth = options.bullet ? 14 : 0;
    const lineHeight = size * 1.45;
    const lines = wrapPdfText(text, font, size, maxWidth - indent - bulletWidth);
    lines.forEach((line, index) => {
      ensureSpace(lineHeight);
      y -= lineHeight;
      if (options.bullet && index === 0) {
        page.drawText('•', { x: PDF_MARGIN + indent, y, font: regular, size, color: PDF_TEXT_COLOR });
      }
      page.drawText(line, { x: PDF_MARGIN + indent + bulletWidth, y, font, size, color: PDF_TEXT_COLOR });
    });
  };

  for (const raw of cleaned.split('\n')) {
    const line = raw.trim();
    if (!line) {
      ensureSpace(8);
      y -= 8;
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      const size = level === 1 ? 20 : level === 2 ? 15 : 12.5;
      y -= 6;
      writeBlock(stripInlineMarkdown(heading[2]), bold, size);
      y -= 2;
      continue;
    }
    const bullet = /^[-*•]\s+(.*)$/.exec(line);
    if (bullet) {
      writeBlock(stripInlineMarkdown(bullet[1]), regular, 11, { bullet: true, indent: 8 });
      continue;
    }
    writeBlock(stripInlineMarkdown(line), regular, 11);
  }

  pdf.setCreator('AtlasBot');
  return Buffer.from(await pdf.save());
}

/**
 * Creates the file to send to the chat from the model's generated content.
 * For xlsx and csv the content is CSV text; for json it must be valid JSON.
 */
export async function buildGeneratedFile(
  format: string,
  content: string,
  requestedName: string,
): Promise<GeneratedFile> {
  if (!(GENERATED_FORMATS as string[]).includes(format)) {
    throw new Error(`Unsupported file format: ${format}`);
  }
  const fmt = format as GeneratedFormat;
  const text = content.slice(0, 500_000);
  const fileName = sanitizeFileName(requestedName, 'generated-file', fmt);
  let buffer: Buffer;

  switch (fmt) {
    case 'pdf':
      buffer = await buildPdf(text);
      break;
    case 'docx': {
      const doc = new Document({ sections: [{ children: markdownLikeToDocxParagraphs(text) }] });
      buffer = Buffer.from(await Packer.toBuffer(doc));
      break;
    }
    case 'xlsx':
      buffer = await buildXlsx(parseCsv(text));
      break;
    case 'csv':
      // A UTF-8 BOM is added so Excel reads Turkish characters correctly.
      buffer = Buffer.from(`\uFEFF${text}`, 'utf8');
      break;
    case 'json': {
      let pretty: string;
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        throw new Error('Content is not valid JSON.');
      }
      buffer = Buffer.from(pretty, 'utf8');
      break;
    }
    default:
      buffer = Buffer.from(text, 'utf8');
  }

  return { buffer, mimeType: GENERATED_MIME[fmt], fileName };
}
