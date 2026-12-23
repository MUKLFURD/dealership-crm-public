/**
 * Finds the copy of earlier emails that mail programs put under a reply, so only the new text shows.
 * Careful on purpose: when it is not clear what is new (answers typed between the quoted lines, a forwarded email,
 * nothing above the quote), nothing is hidden.
 */
const isForward = (subject: string) => /^\s*(fwd?|fw)\s*:/i.test(subject);
const QUOTED = /^\s*>/;

/** The line where the earlier email starts: "On <date>, <name> wrote:" (often wrapped over lines), or Outlook's From/Sent/To block. */
function headerAt(lines: string[]): { at: number; end: number } | null {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (QUOTED.test(l)) continue;
    if (/^-{2,}\s*(original message|mensaje original)/i.test(l)) return { at: i, end: i + 1 };
    if (/^(On|El)\b/.test(l)) {
      for (let n = 1; n <= 4 && i + n <= lines.length; n++) {
        const joined = lines.slice(i, i + n).map((x) => x.trim()).join(' ');
        if (/(wrote|escribió):$/.test(joined)) { if (/\d/.test(joined) && joined.length < 400) return { at: i, end: i + n }; break; }
        if (!lines[i + n]?.trim()) break; // the header never has an empty line in it
      }
    }
    if (/^\*?(From|De):/.test(l)) {
      const next = lines.slice(i + 1, i + 7).map((x) => x.trim());
      if (next.some((x) => /^\*?(Sent|Date|Enviado|Fecha):/.test(x)) && next.some((x) => /^\*?(To|Subject|Para|Asunto):/.test(x))) {
        // the line drawn above it goes too
        let at = i;
        while (at > 0 && /^[_\s-]*$/.test(lines[at - 1])) at--;
        return { at, end: i + 1 };
      }
    }
  }
  return null;
}

/** Splits an email's plain text into what was newly written and the earlier emails under it. */
export function splitQuoted(text: string, subject = ''): { body: string; quoted: string } {
  const all = { body: text, quoted: '' };
  if (isForward(subject)) return all;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const h = headerAt(lines);
  const from = h ? h.at : lines.findIndex((l) => QUOTED.test(l));
  if (from < 0) return all;
  let to = lines.length;
  const first = lines.slice(h ? h.end : from).find((l) => l.trim());
  if (first && QUOTED.test(first)) {
    let last = to - 1;
    while (!QUOTED.test(lines[last])) last--;
    // text between the quoted lines is probably an answer to them: keep everything in view
    if (lines.slice(h ? h.end : from, last).some((l) => l.trim() && !QUOTED.test(l))) return all;
    to = last + 1;
  }
  const after = lines.slice(to).join('\n').trim();
  const body = [lines.slice(0, from).join('\n').trimEnd(), after].filter((x) => x.trim()).join('\n\n');
  return body.trim() ? { body, quoted: lines.slice(from, to).join('\n').trim() } : all;
}

/** One line of the new text, for lists. Also works on text that is already on one line. */
export function snippetOf(text: string, subject = ''): string {
  const { body } = splitQuoted(text, subject);
  const line = body.replace(/\s+/g, ' ').trim();
  return (isForward(subject) ? line : line.replace(/(\S) (On|El) [^>]{0,40}\d[^>]{0,200}?(<[^>]*>)? ?(wrote|escribió):.*$/, '$1')).slice(0, 300);
}

/** Marks the earlier emails inside an email's HTML with data-quoted. Returns whether there is anything to hide. */
export function markQuoted(doc: Document, subject = ''): boolean {
  if (isForward(subject)) return false;
  const marked: Element[] = [];
  const mark = (e: Element | null | undefined) => { if (e && e !== doc.body) { e.setAttribute('data-quoted', ''); marked.push(e); } };
  const withRest = (e: Element) => {
    if (e.previousElementSibling?.tagName === 'HR') mark(e.previousElementSibling);
    for (let x: Element | null = e; x; x = x.nextElementSibling) mark(x);
  };
  const text = (e: Element) => (e.textContent ?? '').trim();

  // Gmail, Yahoo, Proton: one box with the header line and the quote
  doc.querySelectorAll('.gmail_quote, .yahoo_quoted, .protonmail_quote').forEach((e) => {
    if (e.parentElement?.closest('[data-quoted]') || /^-+\s*Forwarded message/i.test(text(e))) return;
    const rest = e.cloneNode(true) as Element;
    rest.querySelectorAll('blockquote, .gmail_attr').forEach((x) => x.remove());
    // answers typed between the quotes are inside the box too
    if (e.matches('.gmail_quote') && !e.matches('blockquote') && text(rest) && !/(wrote|escribió):$/.test(text(rest))) return;
    mark(e);
  });
  // Outlook: a From/Sent/To block, and everything after it
  const outlook = doc.querySelector('#divRplyFwdMsg')
    ?? [...doc.querySelectorAll('div[style*="border-top"]')].find((d) => /^(From|De):/.test(text(d)) && /(Sent|Date|Enviado|Fecha):/.test(text(d)));
  if (outlook && !outlook.closest('[data-quoted]')) {
    let e: Element = outlook;
    while (e.parentElement && e.parentElement !== doc.body && text(e.parentElement).startsWith(text(e).slice(0, 80))) e = e.parentElement;
    withRest(e);
  }
  // Apple Mail, Thunderbird
  doc.querySelectorAll('blockquote[type="cite"]').forEach((e) => {
    if (e.closest('[data-quoted]')) return;
    const before = e.previousElementSibling;
    if (before && /(wrote|escribió):$/.test(text(before)) && text(before).length < 400) mark(before);
    mark(e);
  });
  if (!marked.length) return false;
  // nothing left to read: it was all quote, so show it
  const left = doc.body.cloneNode(true) as Element;
  left.querySelectorAll('[data-quoted], style, title').forEach((x) => x.remove());
  if (text(left)) return true;
  marked.forEach((e) => e.removeAttribute('data-quoted'));
  return false;
}
