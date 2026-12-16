import { useEffect, useState } from 'react';

const ZONES: [string, string][] = [
  ['Eastern', 'America/New_York'], ['Central', 'America/Chicago'], ['Mountain', 'America/Denver'], ['Pacific', 'America/Los_Angeles'],
];

/** Small box with the time in every US time zone. Click the header to fold it. */
export default function ClockStrip() {
  const [now, setNow] = useState(new Date());
  const [open, setOpen] = useState(() => localStorage.getItem('crm_clocks') !== 'closed');
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 15_000); return () => clearInterval(t); }, []);
  const toggle = () => { localStorage.setItem('crm_clocks', open ? 'closed' : 'open'); setOpen(!open); };
  return (
    <div className="clocks">
      <button className="clocks-head" onClick={toggle} aria-expanded={open}>US time {open ? '▾' : '▸'}</button>
      {open && ZONES.map(([name, tz]) => (
        <div key={tz} className="clocks-row">
          <span>{name}</span>
          <span>{now.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' })}</span>
        </div>
      ))}
    </div>
  );
}
