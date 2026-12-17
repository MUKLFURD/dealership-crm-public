import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api';

export interface Weather { tempF: number; condition: string; icon: string; label: string; state: string }

/** Fired after a project's weather place is saved, so the sidebar updates right away. */
export const WEATHER_CHANGED = 'crm-weather-changed';

/** Current weather where the selected project is. Refreshes every 15 minutes and on project switch. */
export default function WeatherWidget({ projectId }: { projectId: string }) {
  const [w, setW] = useState<Weather | null | 'loading'>('loading');
  const [err, setErr] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => get(`/api/projects/${projectId}/weather`)
      .then((r) => { if (live) { setW(r.weather); setErr(false); } })
      .catch(() => { if (live) setErr(true); });
    setW('loading');
    load();
    const t = setInterval(load, 15 * 60_000);
    window.addEventListener(WEATHER_CHANGED, load);
    return () => { live = false; clearInterval(t); window.removeEventListener(WEATHER_CHANGED, load); };
  }, [projectId]);

  return (
    <div className="widget weather">
      <div className="widget-head">Weather</div>
      {err ? <div className="muted">Weather not available right now</div>
        : w === 'loading' ? <div className="muted">…</div>
        : !w ? <Link to={`/projects/${projectId}?tab=general`} className="muted">Set this project's location</Link>
        : (
          <>
            <div className="weather-now"><span className="weather-icon">{w.icon}</span><b>{w.tempF}°F</b><span>{w.condition}</span></div>
            <div className="muted">{w.label}</div>
          </>
        )}
    </div>
  );
}
