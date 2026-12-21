import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

/**
 * A box that scrolls sideways, for wide tables:
 * - its horizontal scrollbar floats at the bottom of the screen while the box is taller than the window;
 * - Ctrl + mouse wheel (and Shift + wheel, as browsers already do) scrolls it sideways.
 */
export default function HScroll({ children, className = '', style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  const box = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ scroll: 0, client: 0 });

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setSize({ scroll: el.scrollWidth, client: el.clientWidth });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, [children]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault(); // otherwise Ctrl + wheel zooms the page
      el.scrollLeft += e.deltaY || e.deltaX;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const wide = size.scroll > size.client + 1;
  const follow = (from: HTMLDivElement | null, to: HTMLDivElement | null) => {
    if (from && to && Math.abs(to.scrollLeft - from.scrollLeft) > 0.5) to.scrollLeft = from.scrollLeft;
  };

  return (
    <div className="hscroll">
      <div ref={box} className={`hscroll-box${wide ? ' has-bar' : ''} ${className}`} style={style} onScroll={() => follow(box.current, bar.current)}>
        {children}
      </div>
      {wide && (
        <div ref={bar} className="hscroll-bar" aria-hidden="true" onScroll={() => follow(bar.current, box.current)}>
          <div style={{ width: size.scroll, height: 1 }} />
        </div>
      )}
    </div>
  );
}
