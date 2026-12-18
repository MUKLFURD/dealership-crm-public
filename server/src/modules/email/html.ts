import sanitizeHtml from 'sanitize-html';

/**
 * Cleans the HTML from the email editor: keeps basic formatting (bold, italic, underline, lists, links,
 * font size and colour) and drops everything else, so nothing unsafe or broken goes out.
 */
export function cleanEmailHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ['b', 'strong', 'i', 'em', 'u', 's', 'br', 'p', 'div', 'span', 'font', 'ul', 'ol', 'li', 'a', 'blockquote'],
    allowedAttributes: { a: ['href', 'target', 'rel'], span: ['style'], div: ['style'], p: ['style'], font: ['color', 'size'] },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedStyles: {
      '*': {
        color: [/^#[0-9a-f]{3,8}$/i, /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i],
        'font-size': [/^\d{1,2}(px|pt)$/, /^(x-small|small|medium|large|x-large|xx-large)$/],
        'font-weight': [/^(bold|normal|\d{3})$/], 'font-style': [/^(italic|normal)$/],
        'text-decoration': [/^(underline|line-through|none)$/],
        'text-align': [/^(left|right|center)$/],
      },
    },
    transformTags: { a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener' }) },
  }).trim();
}

/** Readable plain text from the editor's HTML, for the text part of the email and the CRM's own records. */
export function htmlToText(html: string): string {
  return sanitizeHtml(
    html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|blockquote)>/gi, '\n').replace(/<li[^>]*>/gi, '• '),
    { allowedTags: [], allowedAttributes: {} },
  ).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
