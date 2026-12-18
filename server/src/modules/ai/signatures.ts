import { fillVariables } from './variables.js';

/** Four ready-made signatures built from the project's details and mailbox (sender name and email), plus "custom". */
export const SIGNATURE_STYLES = [
  { style: 'simple', label: 'Simple' },
  { style: 'accent', label: 'Accent bar' },
  { style: 'compact', label: 'Compact' },
  { style: 'formal', label: 'Formal' },
] as const;
export type SignatureStyle = (typeof SIGNATURE_STYLES)[number]['style'] | 'custom';
export const isStyle = (s: string): s is SignatureStyle => s === 'custom' || SIGNATURE_STYLES.some((x) => x.style === s);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const FONT = 'font-family:Arial,Helvetica,sans-serif;';
const GREY = '#6b7280';

/** values are keyed by lower-case variable name, e.g. 'salesperson name'. */
export function renderSignature(style: SignatureStyle, values: Record<string, string>, custom = ''): { text: string; html: string } {
  const v = (k: string) => (values[k] ?? '').trim();
  const dealer = v('dealership name'), phone = v('dealership phone'), site = v('dealership website');
  // the mailbox sender name is often the dealership's own name; don't show it twice
  const rawName = v('salesperson name'), name = rawName.toLowerCase() === dealer.toLowerCase() ? '' : rawName;
  const title = v('salesperson title'), email = v('salesperson email');
  const cityLine = [v('dealership city'), [v('dealership state or region'), v('dealership postal code')].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const address = [v('dealership street address'), cityLine].filter(Boolean).join(', ');
  const disclaimer = v('email disclaimer');
  const href = site && !/^https?:\/\//i.test(site) ? `https://${site}` : site;
  const siteLabel = site.replace(/^https?:\/\//i, '').replace(/\/$/, '');
  const link = (url: string, label: string, color = '#1d4ed8') => `<a href="${esc(url)}" style="color:${color};text-decoration:none">${esc(label)}</a>`;
  const phoneLink = phone ? link(`tel:${phone.replace(/[^\d+]/g, '')}`, phone, 'inherit') : '';
  const emailLink = email ? link(`mailto:${email}`, email, 'inherit') : '';
  const siteLink = site ? link(href, siteLabel) : '';
  const disclaimerHtml = disclaimer
    ? `<div style="${FONT}font-size:11px;line-height:1.4;color:#9ca3af;margin-top:12px;max-width:560px">${esc(disclaimer).replace(/\r?\n/g, '<br>')}</div>` : '';
  const join = (parts: string[], sep: string) => parts.filter(Boolean).join(sep);
  const textLines = (lines: string[]) => [...lines.filter(Boolean), ...(disclaimer ? ['', disclaimer] : [])].join('\n');

  if (style === 'custom') {
    const text = fillVariables(custom, values).replace(/\[[^\]\n]{1,60}\]/g, '').trim();
    return { text, html: text ? `<div style="${FONT}font-size:14px;line-height:1.5;color:#111827">${esc(text).replace(/\r?\n/g, '<br>')}</div>` : '' };
  }
  if (style === 'compact') {
    const top = join([name && `<b>${esc(name)}</b>`, esc(title), esc(dealer)], ' · ');
    const bottom = join([phoneLink, emailLink, siteLink], ' · ');
    return {
      text: textLines([join([name, title, dealer], ' · '), join([phone, email, siteLabel], ' · ')]),
      html: `<div style="${FONT}font-size:13px;line-height:1.5;color:#111827">${top}${bottom ? `<br><span style="color:${GREY}">${bottom}</span>` : ''}</div>${disclaimerHtml}`,
    };
  }
  if (style === 'accent') {
    const rows = [
      name && `<div style="font-size:15px;font-weight:bold;color:#111827">${esc(name)}</div>`,
      title && `<div style="color:${GREY}">${esc(title)}</div>`,
      dealer && `<div style="font-weight:bold;color:#1d4ed8;margin-top:4px">${esc(dealer)}</div>`,
      (phone || email) && `<div>${join([phoneLink, emailLink], ' &nbsp;|&nbsp; ')}</div>`,
      siteLink && `<div>${siteLink}</div>`,
      address && `<div style="color:${GREY}">${esc(address)}</div>`,
    ].filter(Boolean).join('');
    return {
      text: textLines([name, title, dealer, join([phone, email], ' | '), siteLabel, address]),
      html: `<table cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr><td style="border-left:3px solid #1d4ed8;padding:2px 0 2px 12px;${FONT}font-size:13px;line-height:1.5;color:#374151">${rows}</td></tr></table>${disclaimerHtml}`,
    };
  }
  if (style === 'formal') {
    const rows = [
      name && `<div style="font-size:15px;font-weight:bold;color:#111827">${esc(name)}</div>`,
      title && `<div style="color:${GREY}">${esc(title)}</div>`,
      `<div style="border-top:1px solid #e5e7eb;margin:8px 0;width:240px"></div>`,
      dealer && `<div style="font-weight:bold;color:#111827">${esc(dealer)}</div>`,
      address && `<div style="color:${GREY}">${esc(address)}</div>`,
      phone && `<div>Phone: ${phoneLink}</div>`,
      email && `<div>Email: ${emailLink}</div>`,
      siteLink && `<div>${siteLink}</div>`,
    ].filter(Boolean).join('');
    return {
      text: textLines([name, title, '—', dealer, address, phone && `Phone: ${phone}`, email && `Email: ${email}`, siteLabel]),
      html: `<div style="${FONT}font-size:13px;line-height:1.5;color:#374151">${rows}</div>${disclaimerHtml}`,
    };
  }
  // simple
  const rows = [
    name && `<div style="font-weight:bold;color:#111827">${esc(name)}</div>`,
    (title || dealer) && `<div>${join([esc(title), esc(dealer)], ', ')}</div>`,
    (phone || email) && `<div>${join([phoneLink, emailLink], ' · ')}</div>`,
    siteLink && `<div>${siteLink}</div>`,
  ].filter(Boolean).join('');
  return {
    text: textLines([name, join([title, dealer], ', '), join([phone, email], ' · '), siteLabel]),
    html: `<div style="${FONT}font-size:13px;line-height:1.5;color:#374151">${rows}</div>${disclaimerHtml}`,
  };
}
