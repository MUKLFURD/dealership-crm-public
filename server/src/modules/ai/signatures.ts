import { VARIABLES, varKey } from './variables.js';
import { cleanSignatureHtml, htmlToText } from '../email/html.js';

/**
 * Four ready-made signatures, plus "custom". Each ready-made one is a look (fonts, colors, accent bar)
 * applied to editable lines of text with [variables]. A project can change the lines of any of them.
 */
export const SIGNATURE_STYLES = [
  { style: 'simple', label: 'Simple' },
  { style: 'accent', label: 'Accent bar' },
  { style: 'compact', label: 'Compact' },
  { style: 'formal', label: 'Formal' },
] as const;
export type ReadyStyle = (typeof SIGNATURE_STYLES)[number]['style'];
export type SignatureStyle = ReadyStyle | 'custom';
export const isStyle = (s: string): s is SignatureStyle => s === 'custom' || SIGNATURE_STYLES.some((x) => x.style === s);
export const isReady = (s: string): s is ReadyStyle => SIGNATURE_STYLES.some((x) => x.style === s);

const ADDRESS = '[dealership street address], [dealership city], [dealership state or region] [dealership postal code]';
/** The starting lines of each ready-made signature. "---" is a divider line. */
export const DEFAULT_LINES: Record<ReadyStyle, string> = {
  simple: ['[salesperson name]', '[salesperson title], [dealership name]', '[dealership phone] · [salesperson email]', '[dealership website]'].join('\n'),
  accent: ['[salesperson name]', '[salesperson title]', '[dealership name]', '[dealership phone] | [salesperson email]', '[dealership website]', ADDRESS].join('\n'),
  compact: ['[salesperson name] · [salesperson title] · [dealership name]', '[dealership phone] · [salesperson email] · [dealership website]'].join('\n'),
  formal: ['[salesperson name]', '[salesperson title]', '---', '[dealership name]', ADDRESS, 'Phone: [dealership phone]', 'Email: [salesperson email]', '[dealership website]'].join('\n'),
};

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const FONT = 'font-family:Arial,Helvetica,sans-serif;';
const GREY = '#6b7280';
const BLUE = '#1d4ed8';
const KNOWN = new Set(VARIABLES.map((v) => varKey(v.name)));
const SEP = /^[\s,|·•\-–—:;/]+|[\s,|·•\-–—:;/]+$/g;

/**
 * Fills one line. A line whose [variables] are all empty is dropped (null), so "Phone: [dealership phone]"
 * disappears when there is no phone. Separators left dangling by an empty variable are tidied away.
 */
function fillLine(line: string, values: Record<string, string>): string | null {
  let vars = 0, filled = 0;
  const out = line.replace(/\[([^\]\n]{1,60})\]/g, (all, name: string) => {
    const key = varKey(name);
    if (!KNOWN.has(key)) return all;
    vars++;
    const v = (values[key] ?? '').trim();
    if (v) filled++;
    return v;
  });
  if (vars === 0) return out.trim() || null; // plain text is kept exactly as typed
  if (filled === 0) return null;
  const tidy = out.replace(/\s*([,|·•])\s*(?:[,|·•]\s*)+/g, ' $1 ').replace(/\s+,/g, ',').replace(/ {2,}/g, ' ').replace(SEP, '').trim();
  // keep a leading label like "Phone:" only if something follows it
  if (/^[^:]{1,20}:$/.test(tidy)) return null;
  return tidy || null;
}

/** Turns the phone, email and website inside a line into links; escapes everything else. */
function linkify(line: string, links: { text: string; href: string; color?: string }[]) {
  const parts: { s: string; link?: { href: string; color?: string } }[] = [{ s: line }];
  for (const l of links.filter((x) => x.text)) {
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.link) continue;
      const at = p.s.indexOf(l.text);
      if (at < 0) continue;
      parts.splice(i, 1, { s: p.s.slice(0, at) }, { s: l.text, link: l }, { s: p.s.slice(at + l.text.length) });
      i++;
    }
  }
  return parts.map((p) => p.link
    ? `<a href="${esc(p.link.href)}" style="color:${p.link.color ?? 'inherit'};text-decoration:none">${esc(p.s)}</a>` : esc(p.s)).join('');
}

/**
 * values are keyed by lower-case variable name, e.g. 'salesperson name'.
 * lines: the project's edited lines for this style ('' = the default ones). For 'custom' they are the whole signature.
 */
export function renderSignature(style: SignatureStyle, valuesIn: Record<string, string>, lines = ''): { text: string; html: string } {
  const values = { ...valuesIn };
  const v = (k: string) => (values[k] ?? '').trim();
  // the mailbox sender name is often the dealership's own name; don't show it twice
  if (v('salesperson name').toLowerCase() === v('dealership name').toLowerCase()) values['salesperson name'] = '';
  const site = v('dealership website');
  const siteLabel = site.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  values['dealership website'] = siteLabel;
  const href = site && !/^https?:\/\//i.test(site) ? `https://${site}` : site;
  const phone = v('dealership phone'), email = v('salesperson email');
  const links = [
    { text: siteLabel, href, color: BLUE },
    { text: phone, href: `tel:${phone.replace(/[^\d+]/g, '')}` },
    { text: email, href: `mailto:${email}` },
  ];
  const disclaimer = v('email disclaimer');
  const disclaimerHtml = disclaimer
    ? `<div style="${FONT}font-size:11px;line-height:1.4;color:#9ca3af;margin-top:12px;max-width:560px">${esc(disclaimer).replace(/\r?\n/g, '<br>')}</div>` : '';

  const source = (lines.trim() ? lines : style === 'custom' ? '' : DEFAULT_LINES[style]).replace(/\r/g, '');
  // a line's look comes from what it holds, not where it is: the name line is bold, the title line grey, the dealership line stands out
  const roleOf = (tpl: string) => {
    const k = (tpl.match(/\[([^\]\n]{1,60})\]/g) ?? []).map((m) => varKey(m.slice(1, -1)));
    if (k.includes('salesperson name')) return 'name';
    if (k.length === 1 && k[0] === 'salesperson title') return 'title';
    if (k.length === 1 && k[0] === 'dealership name') return 'dealer';
    return '';
  };
  const filledRows = source.split('\n').map((l) => (l.trim() === '---'
    ? { t: '---', role: '' } : { t: fillLine(l, values), role: roleOf(l) })).filter((r): r is { t: string; role: string } => r.t !== null);
  // no divider at the start or end, and never two in a row
  const kept = filledRows.filter((r, i, a) => r.t !== '---' || (i > 0 && i < a.length - 1 && a[i - 1].t !== '---'));
  const rows = kept.map((r) => r.t);
  if (!rows.length) return { text: '', html: '' };

  const text = [...rows.map((l) => (l === '---' ? '—' : l)), ...(disclaimer && style !== 'custom' ? ['', disclaimer] : [])].join('\n');
  const row = (l: string, i: number) => {
    if (l === '---') return `<div style="border-top:1px solid #e5e7eb;margin:8px 0;width:240px"></div>`;
    const role = kept[i].role;
    const html = linkify(l, links);
    if (style === 'custom') return `<div>${html}</div>`;
    if (style === 'compact') {
      if (role !== 'name') return `<span style="color:${GREY}">${html}</span>`;
      const cut = l.indexOf(' · ');
      return cut > 0 ? `<b>${linkify(l.slice(0, cut), links)}</b>${linkify(l.slice(cut), links)}` : `<b>${html}</b>`;
    }
    if (role === 'name') return `<div style="font-weight:bold;color:#111827${style === 'simple' ? '' : ';font-size:15px'}">${html}</div>`;
    if (role === 'title' && (style === 'accent' || style === 'formal')) return `<div style="color:${GREY}">${html}</div>`;
    if (role === 'dealer' && style === 'accent') return `<div style="font-weight:bold;color:${BLUE};margin-top:4px">${html}</div>`;
    if (role === 'dealer' && style === 'formal') return `<div style="font-weight:bold;color:#111827">${html}</div>`;
    return `<div>${html}</div>`;
  };
  const body = style === 'compact' ? rows.map(row).join('<br>') : rows.map(row).join('');

  if (style === 'custom') return { text, html: `<div style="${FONT}font-size:14px;line-height:1.5;color:#111827">${body}</div>` };
  if (style === 'compact') return { text, html: `<div style="${FONT}font-size:13px;line-height:1.5;color:#111827">${body}</div>${disclaimerHtml}` };
  if (style === 'accent') {
    return { text, html: `<table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr><td style="border-left:3px solid ${BLUE};padding:2px 0 2px 12px;${FONT}font-size:13px;line-height:1.5;color:#374151">${body}</td></tr></table>${disclaimerHtml}` };
  }
  return { text, html: `<div style="${FONT}font-size:13px;line-height:1.5;color:#374151">${body}</div>${disclaimerHtml}` };
}

/**
 * A custom signature written as HTML. [variables] are filled with escaped values (inside href="..." the website gets
 * its https:// so the link works), then the result is cleaned so nothing in it can run scripts or load anything unsafe.
 * The plain-text part of the email is made from the cleaned HTML.
 */
export function renderHtmlSignature(values: Record<string, string>, source: string): { text: string; html: string } {
  if (!source.trim()) return { text: '', html: '' };
  const v = (k: string) => (values[k] ?? '').trim();
  const site = v('dealership website');
  const fillVar = (all: string, name: string, inHref: boolean, tel = false) => {
    const key = varKey(name);
    if (!KNOWN.has(key)) return all;
    if (tel) return esc(v(key).replace(/[^\d+]/g, ''));
    if (key === 'dealership website') {
      return esc(inHref ? (site && !/^https?:\/\//i.test(site) ? `https://${site}` : site) : site.replace(/^https?:\/\//i, '').replace(/\/$/, ''));
    }
    return inHref ? esc(v(key).replace(/\s+/g, ' ')) : esc(v(key)).replace(/\r?\n/g, '<br>');
  };
  const VAR = /\[([^\]\n<>]{1,60})\]/g;
  // one pass, so a value that itself holds "[something]" is never filled again
  const filled = source.replace(/(\b(?:href|src)\s*=\s*)(["'])([^"']*)\2|\[([^\]\n<>]{1,60})\]/gi,
    (all, pre: string | undefined, q: string, val: string, name: string | undefined) => (pre !== undefined
      ? `${pre}${q}${val.replace(VAR, (a, n: string) => fillVar(a, n, true, /^\s*tel:/i.test(val)))}${q}` : fillVar(all, name!, false)));
  const html = cleanSignatureHtml(filled);
  if (!html) return { text: '', html: '' };
  // cells side by side get a space, and every block starts its own line (a signature has no blank lines)
  const text = htmlToText(html.replace(/<\/t[dh]>/gi, ' $&').replace(/<\/?(?:div|p|table|tr|h[1-6]|ul|ol|blockquote)\b|<hr\b[^>]*>/gi, '<br>$&'))
    .replace(/ +\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
  return { text, html: `<div style="${FONT}font-size:14px;line-height:1.5;color:#111827">${html}</div>` };
}
