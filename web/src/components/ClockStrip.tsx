import { useEffect, useState } from 'react';
import { get, onClockSync, serverNow, syncClock } from '../api';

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

interface Place { timeZone: string; label: string }

const shortTime = (d: Date, timeZone: string) => d.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });

/** Small box with the time in each main US time zone. Click the header to fold it to just the time in the project's city. */
export default function ClockStrip({ projectId }: { projectId: string | null }) {
  const now = useServerNow();
  const [place, setPlace] = useState<Place | null>(null);
  useEffect(() => {
    setPlace(null);
    if (!projectId) return;
    let live = true;
    const load = () => get<{ place: Place | null }>(`/api/projects/${projectId}/local-time`)
      .then((r) => { if (live) setPlace(r.place); })
      .catch(() => { /* keep the last one */ });
    load();
    // tries again if the lookup was down, and follows a new address
    const t = setInterval(load, 15 * 60_000);
    window.addEventListener('crm:project-info-changed', load);
    return () => { live = false; clearInterval(t); window.removeEventListener('crm:project-info-changed', load); };
  }, [projectId]);
  const [open, setOpen] = useState(() => localStorage.getItem('crm_clocks') !== 'closed');
  const toggle = () => { localStorage.setItem('crm_clocks', open ? 'closed' : 'open'); setOpen(!open); };
  return (
    <div className="clocks">
      <button className="clocks-head" onClick={toggle} aria-expanded={open} title={!open && place ? `Time in ${place.label}` : undefined}>
        <span>{open ? 'US time ▾' : place ? 'Local time ▸' : 'US time ▸'}</span>
        {!open && place && <span className="clocks-local">{shortTime(now, place.timeZone)}</span>}
      </button>
      {open && ZONES.map(([name, tz]) => (
        <div key={tz} className="clocks-row">
          <span>{name}</span>
          <span>{shortTime(now, tz)}</span>
        </div>
      ))}
    </div>
  );
}
