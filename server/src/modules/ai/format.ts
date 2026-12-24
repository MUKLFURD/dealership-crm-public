import { cleanEmailHtml, htmlToText } from '../email/html.js';

/**
 * The AI writes drafts as text with three simple marks: **bold**, "## Heading" and "- item" (or "1. item") lists.
 * draftToHtml() turns them into the HTML that the editor shows and the customer gets; htmlToDraft() turns an email
 * from the editor back into marks, so the AI sees the formatting when it is asked to change it.
 */
const HEADING_STYLE = 'font-size:16px;font-weight:bold;color:#1e3a8a';
const LIST_STYLE = 'margin:4px 0;padding-left:24px';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Pairs of ** around words. Runs of stars, as in a masked number (****1234), are left alone. */
const BOLD = /(?<!\*)\*\*(?=[^\s*])(.+?)(?<=[^\s*])\*\*(?!\*)/g;
const HEADING = /^#{1,4}\s+(.+?)\s*#*$/;
const BULLET = /^\s*[-*•]\s+(.+)$/;
const NUMBER = /^\s*(\d{1,2})[.)]\s+(.+)$/;
const unbold = (s: string) => s.replace(BOLD, '$1');
const inline = (s: string) => esc(s).replace(BOLD, '<b>$1</b>');

export function draftToHtml(body: string): string {
  const lines = body.replace(/\r/g, '').trim().split('\n');
  const out: string[] = [];
  const blank = '<div><br></div>';
  /** The next line with text on it, from i on. */
  const nextText = (i: number) => { while (i < lines.length && !lines[i].trim()) i++; return i; };
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    const heading = line.match(HEADING);
    const type = BULLET.test(line) ? 'ul' : line.match(NUMBER)?.[1] === '1' ? 'ol' : null;
    if (!line.trim()) {
      if (out.at(-1) !== blank) out.push(blank);
      i++;
    } else if (heading) {
      if (out.length && out.at(-1) !== blank) out.push(blank);
      out.push(`<div style="${HEADING_STYLE}">${esc(unbold(heading[1]))}</div>`);
      i = nextText(i + 1); // the text follows right under its heading
    } else if (type) {
      const items: string[] = [];
      // items may have empty lines between them; it is still one list
      for (let j = i; j < lines.length; j = nextText(i)) {
        const item = type === 'ul' ? lines[j].match(BULLET)?.[1] : lines[j].match(NUMBER)?.[2];
        if (item === undefined) break;
        items.push(`<li>${inline(item.trim())}</li>`);
        i = j + 1;
      }
      out.push(`<${type} style="${LIST_STYLE}">${items.join('')}</${type}>`);
    } else {
      out.push(`<div>${inline(line)}</div>`);
      i++;
    }
  }
  return out.join('');
}

/** The draft as the customer reads it in plain text, without the marks. */
export const draftToText = (body: string) => htmlToText(draftToHtml(body));

/** True when the draft uses any of the marks, so it has to go out as formatted HTML. */
export const isFormatted = (body: string) => /<(b|ul|ol)\b|<div style/.test(draftToHtml(body));

/** Bold text as marks, line by line, with the spaces kept outside the marks. */
const mark = (inner: string) => inner.split(/(<[^>]+>)/).map((t) => (t.startsWith('<') ? t
  : t.replace(/^((?:\s|&nbsp;)*)([\s\S]*?)((?:\s|&nbsp;)*)$/, (_, a, t2, b) => (t2 ? `${a}**${t2}**${b}` : a + b)))).join('');

export function htmlToDraft(html: string): string {
  const marked = cleanEmailHtml(html)
    .replace(/<(div|p)\b[^>]*font-weight:\s*(?:bold|[6-9]00)[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, inner: string) => {
      const text = inner.replace(/<[^>]+>/g, '').trim();
      return `<div>${text ? `## ${text}` : '<br>'}</div>`;
    })
    .replace(/<(b|strong)>([\s\S]*?)<\/\1>/gi, (_, _t, inner: string) => mark(inner))
    .replace(/<span\b[^>]*font-weight:\s*(?:bold|[6-9]00)[^>]*>([\s\S]*?)<\/span>/gi, (_, inner: string) => mark(inner))
    .replace(/\*\*\*\*/g, '')
    .replace(/(<\/(?:div|p|ul|ol)>|<br \/>|^)?<ol\b[^>]*>([\s\S]*?)<\/ol>/gi, (_, before: string | undefined, inner: string) => {
      let n = 0;
      return `${before ?? '<br>'}${inner.replace(/<li\b[^>]*>/gi, () => `${++n}. `).replace(/<\/li>/gi, '<br>')}`;
    });
  return htmlToText(marked).replace(/^• /gm, '- ');
}
