import { useRef, useState } from 'react';

const KEY = 'crm_mail_split';
/** The smallest the top part gets (its title stays visible), and the room always left for the mailbox under it. The second is also in styles.css (.mail-firsts.set). */
const MIN_TOP = 34, MIN_REST = 210;

const read = () => { try { return Number(localStorage.getItem(KEY)) || null; } catch { return null; } };

/** How tall the new leads part of the mail list is, as you dragged it, kept in this browser. null: as tall as its content, up to a limit. */
export function useListSplit() {
  const top = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(read);
  const save = (h: number | null) => {
    setHeight(h);
    try { if (h === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, String(h)); } catch { /* private mode: kept until the page closes */ }
  };
  const resize = (h: number) => {
    const max = (top.current?.parentElement?.clientHeight ?? 0) - MIN_REST;
    save(Math.round(Math.max(MIN_TOP, Math.min(max, h))));
  };
  return { top, height, resize, reset: () => save(null) };
}

/** The line under the new leads. Drag it (or use the up and down keys) to give either part more room; double-click puts it back. */
export default function ListSplit({ split }: { split: ReturnType<typeof useListSplit> }) {
  const drag = useRef<number | null>(null);
  const now = () => split.top.current?.offsetHeight ?? 0;
  const stop = () => { drag.current = null; document.body.classList.remove('row-resizing'); };
  return (
    <div className="mail-split" role="separator" aria-orientation="horizontal" aria-label="Resize new leads" aria-valuenow={split.height ?? undefined}
      tabIndex={0} title="Drag to resize, double-click to reset"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        drag.current = e.clientY - now();
        e.currentTarget.setPointerCapture(e.pointerId);
        document.body.classList.add('row-resizing');
      }}
      onPointerMove={(e) => { if (drag.current !== null) split.resize(e.clientY - drag.current); }}
      onLostPointerCapture={stop}
      onDoubleClick={split.reset}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
        e.preventDefault();
        split.resize(now() + (e.key === 'ArrowDown' ? 20 : -20));
      }} />
  );
}
