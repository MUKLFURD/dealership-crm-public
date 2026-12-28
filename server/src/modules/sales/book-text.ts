import { strFromU8, unzipSync } from 'fflate';
import { extractText, getDocumentProxy } from 'unpdf';
import { badRequest } from '../../shared/errors.js';
import { htmlToText } from '../email/html.js';

/** Longest book we take, in characters (about 1,000 pages). */
export const BOOK_CHARS = 3_000_000;
/** Largest a zipped book may become when unpacked, so a prepared file cannot fill the memory. */
const UNPACKED_BYTES = 60 * 1024 * 1024;

/** The words of an uploaded book: PDF, EPUB, Word (.docx) or plain text. */
export async function bookText(fileName: string, data: Buffer): Promise<string> {
  const kind = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? '';
  let text: string;
  if (['pdf', 'epub', 'docx'].includes(kind)) {
    try {
      text = kind === 'pdf' ? await pdf(data) : kind === 'epub' ? epub(data) : docx(data);
    } catch (e) {
      if ((e as Error).name === 'PasswordException') throw badRequest(`${fileName} is locked with a password`);
      throw badRequest(`${fileName} could not be opened. It may be damaged or copy-protected`);
    }
  } else if (kind === 'txt' || kind === 'md') text = data.toString('utf8');
  else throw badRequest('Upload a PDF, EPUB, Word (.docx) or text file');
  text = text.replace(/\0/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length < 200) throw badRequest(`${fileName} has no readable text. If it is a scan (pictures of pages), use a version with real text`);
  if (text.length > BOOK_CHARS) throw badRequest(`${fileName} is too long. Split it into smaller files`);
  return text;
}

async function pdf(data: Buffer): Promise<string> {
  const doc = await getDocumentProxy(new Uint8Array(data));
  try { return (await extractText(doc, { mergePages: true })).text; } finally { await doc.loadingTask.destroy(); }
}

function unzip(data: Buffer, want: RegExp): Record<string, Uint8Array> {
  let size = 0;
  return unzipSync(new Uint8Array(data), { filter: (f) => {
    if (!want.test(f.name)) return false;
    if ((size += f.originalSize) > UNPACKED_BYTES) throw new Error('Too big');
    return true;
  } });
}

function part(files: Record<string, Uint8Array>, name: string): string {
  if (!files[name]) throw new Error(`No ${name} in this file`);
  return strFromU8(files[name]);
}

function docx(data: Buffer): string {
  const xml = part(unzip(data, /^word\/document\.xml$/), 'word/document.xml');
  return htmlToText(xml.replace(/<w:(tab|br)\b[^>]*>/g, ' ').replace(/<\/w:p>/g, '<br>'));
}

function epub(data: Buffer): string {
  const files = unzip(data, /\.(xhtml|html|htm|opf|xml)$/i);
  // bought books are often locked to one reading app: their pages are scrambled (fonts alone may be too, which is harmless)
  if (files['META-INF/encryption.xml'] && /URI\s*=\s*["'][^"']*\.x?html?["']/i.test(part(files, 'META-INF/encryption.xml'))) throw new Error('Copy-protected');
  const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1] ?? '';
  const opfPath = attr(/<rootfile\b[^>]*>/.exec(part(files, 'META-INF/container.xml'))?.[0] ?? '', 'full-path');
  const opf = part(files, opfPath);
  const hrefs = new Map((opf.match(/<(?:\w+:)?item\b[^>]*>/g) ?? []).map((t) => [attr(t, 'id'), attr(t, 'href')]));
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  // the spine lists the chapters in reading order
  return (opf.match(/<(?:\w+:)?itemref\b[^>]*>/g) ?? []).map((t) => {
    const page = files[base + decodeURIComponent(hrefs.get(attr(t, 'idref')) ?? '')];
    return page ? htmlToText(strFromU8(page).replace(/<head\b[\s\S]*?<\/head>/i, '').replace(/<\/h[1-6]>/gi, '<br><br>')) : '';
  }).filter(Boolean).join('\n\n');
}

/** Cuts a book into parts the AI reads one by one, between paragraphs where it can. */
export function splitBook(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let at = 0; at < text.length;) {
    let end = Math.min(at + size, text.length);
    if (end < text.length) {
      const cut = Math.max(text.lastIndexOf('\n\n', end), text.lastIndexOf('. ', end));
      if (cut > at + size / 2) end = cut + 1;
    }
    parts.push(text.slice(at, end).trim());
    at = end;
  }
  return parts.filter(Boolean);
}
