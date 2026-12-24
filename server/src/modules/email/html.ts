import sanitizeHtml from 'sanitize-html';

/**
 * Cleans the HTML from the email editor: keeps basic formatting (bold, italic, underline, lists, links,
 * font size and colour) and drops everything else, so nothing unsafe or broken goes out.
 */
export function cleanEmailHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ['b', 'strong', 'i', 'em', 'u', 's', 'br', 'p', 'div', 'span', 'font', 'ul', 'ol', 'li', 'a', 'blockquote'],
    allowedAttributes: { a: ['href', 'target', 'rel'], span: ['style'], div: ['style'], p: ['style'], ul: ['style'], ol: ['style'], font: ['color', 'size'] },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedStyles: {
      '*': {
        color: [/^#[0-9a-f]{3,8}$/i, /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i],
        'font-size': [/^\d{1,2}(px|pt)$/, /^(x-small|small|medium|large|x-large|xx-large)$/],
        'font-weight': [/^(bold|normal|\d{3})$/], 'font-style': [/^(italic|normal)$/],
        'text-decoration': [/^(underline|line-through|none)$/],
        'text-align': [/^(left|right|center)$/],
      },
      ul: { margin: [/^\d{1,2}(px)?( \d{1,2}(px)?){0,3}$/], 'padding-left': [/^\d{1,2}px$/] },
      ol: { margin: [/^\d{1,2}(px)?( \d{1,2}(px)?){0,3}$/], 'padding-left': [/^\d{1,2}px$/] },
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

// A CSS value with no url(), expression() or other way to load or run anything.
const SAFE_CSS = /^(?!.*(?:url|expression|image-set|var)\s*\()(?!.*(?:javascript|vbscript|behavior|@import|\\))[#\w\s.,%()'"+\-!/]{0,200}$/i;
const SIG_STYLES = ['color', 'background-color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height',
  'letter-spacing', 'text-align', 'text-decoration', 'text-transform', 'vertical-align', 'white-space', 'display',
  'width', 'max-width', 'min-width', 'height', 'max-height', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'border', 'border-top', 'border-right', 'border-bottom',
  'border-left', 'border-color', 'border-width', 'border-style', 'border-radius', 'border-collapse', 'border-spacing'];

/**
 * Cleans a custom HTML signature: keeps the layout tags signatures are made of (tables, images, links, text styling)
 * and drops scripts, event handlers, forms, iframes, javascript: links and CSS that could load or run anything.
 */
export function cleanSignatureHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: ['b', 'strong', 'i', 'em', 'u', 's', 'small', 'sup', 'sub', 'br', 'hr', 'p', 'div', 'span', 'font', 'a', 'img',
      'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
      'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'colgroup', 'col', 'center'],
    allowedAttributes: {
      '*': ['style', 'align', 'valign', 'width', 'height', 'bgcolor', 'title', 'dir'],
      a: ['href', 'target', 'rel'], img: ['src', 'alt', 'border'], font: ['color', 'size', 'face'],
      table: ['cellpadding', 'cellspacing', 'border', 'role'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'], col: ['span'],
    },
    allowedSchemes: ['http', 'https', 'mailto', 'tel'],
    allowedSchemesByTag: { img: ['https', 'http', 'cid'] },
    allowProtocolRelative: false,
    allowedStyles: { '*': Object.fromEntries(SIG_STYLES.map((p) => [p, [SAFE_CSS]])) },
    exclusiveFilter: (f) => f.tag === 'img' && !f.attribs.src,
    transformTags: { a: sanitizeHtml.simpleTransform('a', { target: '_blank', rel: 'noopener' }) },
  }).trim();
}
