import { useEffect, useState } from 'react';
import { clockSkewMs, onClockSync, serverNow, syncClock } from '../api';

const ZONES: [string, string][] = [
  ['Eastern', 'America/New_York'], ['Central', 'America/Chicago'], ['Mountain', 'America/Denver'], ['Pacific', 'America/Los_Angeles'],
];

/** Ticks on every minute change and catches up as soon as the tab is shown again. */
export function useServerNow(): Date {
  const [now, setNow] = useState(serverNow());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const n = serverNow();
      setNow(n);
      clearTimeout(timer);
      timer = setTimeout(tick, 60_000 - (n.getTime() % 60_000) + 50);
    };
    const wake = () => { if (document.visibilityState === 'visible') { tick(); syncClock(); } };
    tick();
    const off = onClockSync(tick);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    return () => { clearTimeout(timer); off(); document.removeEventListener('visibilitychange', wake); window.removeEventListener('focus', wake); };
  }, []);
  return now;
}

/** Small box with the time in each main US time zone. Click the header to fold it. */
export default function ClockStrip() {
  const now = useServerNow();
  const [open, setOpen] = useState(() => localStorage.getItem('crm_clocks') !== 'closed');
  const toggle = () => { localStorage.setItem('crm_clocks', open ? 'closed' : 'open'); setOpen(!open); };
  const off = Math.round(clockSkewMs() / 60_000);
  return (
    <div className="clocks">
      <button className="clocks-head" onClick={toggle} aria-expanded={open}>US time {open ? '▾' : '▸'}</button>
      {open && ZONES.map(([name, tz]) => (
        <div key={tz} className="clocks-row">
          <span>{name}</span>
          <span>{now.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' })}</span>
        </div>
      ))}
      {open && Math.abs(off) >= 2 && (
        <div className="muted" style={{ fontSize: 11, marginTop: 4, maxWidth: 170 }}>
          Your computer's clock is off by {Math.abs(off) >= 60 ? `${Math.round(Math.abs(off) / 6) / 10} h` : `${Math.abs(off)} min`}. These times use the server's clock.
        </div>
      )}
    </div>
  );
}
