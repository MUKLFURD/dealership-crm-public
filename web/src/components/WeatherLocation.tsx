import { useEffect, useState } from 'react';
import { api, get } from '../api';
import { WEATHER_CHANGED } from './WeatherWidget';

/** Project setting: the city (or ZIP) whose weather shows in the sidebar. */
export default function WeatherLocation({ projectId }: { projectId: string }) {
  const [q, setQ] = useState('');
  const [label, setLabel] = useState('');
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => {
    get(`/api/projects/${projectId}/weather-location`).then((r) => { setQ(r.location?.query ?? ''); setLabel(r.location?.label ?? ''); });
  }, [projectId]);
  const save = async () => {
    setMsg(''); setErr('');
    try {
      const r = await api('PUT', `/api/projects/${projectId}/weather-location`, { query: q });
      setLabel(r.location?.label ?? '');
      setMsg(r.location ? `Saved: ${r.location.label}` : 'Cleared');
      window.dispatchEvent(new Event(WEATHER_CHANGED));
    } catch (e) { setErr((e as Error).message); }
  };
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h2 style={{ margin: 0 }}>Weather location</h2>
      <div className="muted">The sidebar shows the weather here. Type a city and state, like "Dallas, TX", or a ZIP code.</div>
      <div className="row">
        <input value={q} placeholder="City, ST or ZIP" onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }}
          onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
        <button className="btn primary" onClick={save}>Save</button>
      </div>
      {(msg || err) ? <div className={err ? 'err' : 'muted'}>{err || msg}</div> : label && <div className="muted">Now showing: {label}</div>}
    </div>
  );
}
