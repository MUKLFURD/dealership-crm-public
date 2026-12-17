import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api';

export interface Weather { tempF: number; condition: string; icon: string; label: string; state: string }
type Result = { weather: Weather | null; problem: 'no_address' | 'not_found' | null };

/** Current weather at the selected project's address. Refreshes every 15 minutes and on project switch. */
export default function WeatherWidget({ projectId }: { projectId: string }) {
  const [r, setR] = useState<Result | 'loading' | 'error'>('loading');
  useEffect(() => {
    let live = true;
    const load = () => get<Result>(`/api/projects/${projectId}/weather`)
      .then((x) => { if (live) setR(x); })
      .catch(() => { if (live) setR('error'); });
    setR('loading');
    load();
    const t = setInterval(load, 15 * 60_000);
    return () => { live = false; clearInterval(t); };
  }, [projectId]);

  const settings = `/projects/${projectId}?tab=general`;
  return (
    <div className="widget weather">
      <div className="widget-head">Weather</div>
      {r === 'error' ? <div className="muted">Weather not available right now</div>
        : r === 'loading' ? <div className="muted">…</div>
        : r.weather ? (
          <>
            <div className="weather-now"><span className="weather-icon">{r.weather.icon}</span><b>{r.weather.tempF}°F</b><span>{r.weather.condition}</span></div>
            <div className="muted">{r.weather.label}</div>
          </>
        )
        : r.problem === 'no_address' ? <Link to={settings} className="muted">Add the dealership address in Project settings</Link>
        : <Link to={settings} className="muted">Couldn't find the address. Add the city and state to it.</Link>}
    </div>
  );
}
