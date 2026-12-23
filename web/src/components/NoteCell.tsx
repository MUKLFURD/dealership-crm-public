import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Text typed straight into a leads-list cell, like a spreadsheet.
 * Saves when the cell loses focus; Enter saves, Shift+Enter adds a line, Escape undoes the edit.
 */
export default function NoteCell({ value, label, placeholder, save, className = '', autoFocus, keepOnEmpty }: {
  value: string; label: string; placeholder: string; save: (value: string) => Promise<void>; className?: string; autoFocus?: boolean;
  /** Clearing the cell puts the text back instead of saving an empty value. */
  keepOnEmpty?: boolean;
}) {
  const [text, setText] = useState(value);
  const [state, setState] = useState<'idle' | 'saving' | 'error'>('idle');
  const [err, setErr] = useState('');
  const focused = useRef(false);
  const cancelled = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);

  // Grow to fit the whole text (for browsers without CSS field-sizing).
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);

  useEffect(() => { if (!focused.current) setText(value); }, [value]);
  useEffect(() => { if (autoFocus) requestAnimationFrame(() => box.current?.focus()); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const commit = async () => {
    focused.current = false;
    if (cancelled.current) { cancelled.current = false; setText(value); return; }
    const next = text.trim() === '' ? '' : text;
    if (next === value || (keepOnEmpty && next === '')) { setText(value); setState('idle'); return; }
    setState('saving');
    try {
      await save(next);
      setState('idle');
    } catch (e) {
      setErr((e as Error).message);
      setState('error');
    }
  };

  return (
    <textarea
      ref={box}
      className={`note-in ${className}${state === 'error' ? ' bad' : ''}`}
      rows={1}
      value={text}
      placeholder={placeholder}
      aria-label={label}
      title={state === 'error' ? `Not saved: ${err}` : undefined}
      disabled={state === 'saving'}
      onClick={(e) => e.stopPropagation()}
      onFocus={() => { focused.current = true; }}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur(); }
        if (e.key === 'Escape') { cancelled.current = true; setState('idle'); e.currentTarget.blur(); }
      }}
    />
  );
}
