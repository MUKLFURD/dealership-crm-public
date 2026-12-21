import { useState, type ReactNode } from 'react';

/** Copies text to the clipboard. Falls back to a hidden textarea when the page is not on https. */
export async function copyToClipboard(text: string) {
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return; }
  } catch { /* fall through */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); } finally { document.body.removeChild(ta); }
}

/** A value (email, phone) that copies itself when clicked and briefly reads "✓ Copied" in its place. Does not trigger the row's own click. */
export default function CopyText({ text, children, className = '' }: { text: string; children?: ReactNode; className?: string }) {
  const [done, setDone] = useState(false);
  if (!text) return <span className={className}>{children ?? '-'}</span>;
  return (
    <span className={`copy-text${done ? ' copied' : ''}${className ? ` ${className}` : ''}`} role="button" tabIndex={0} title="Click to copy"
      onClick={async (e) => { e.stopPropagation(); await copyToClipboard(text); setDone(true); setTimeout(() => setDone(false), 1200); }}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); (e.currentTarget as HTMLElement).click(); } }}>
      {done ? '✓ Copied' : children ?? text}
    </span>
  );
}
