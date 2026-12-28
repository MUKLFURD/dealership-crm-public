import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { get } from '../api';
import CopyText from './CopyText';

interface Project { name: string; dealership: string; phone: string; address: string; ceo_name: string; airport: string }
interface Info { project: Project; agent: string; email: string }
export interface Airport { code: string; name: string; miles: number }
export const airportLabel = (a: Airport) => `${a.name} (${a.code})`;
const milesLabel = (n: number) => (n < 1 ? 'under 1 mile' : n === 1 ? '1 mile' : `${n} miles`);

/** The chosen project's details, on top of every page. The agent and email are the ones its emails go out with (Mailbox tab). */
export default function ProjectBar({ projectId }: { projectId: string }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [closest, setClosest] = useState<Airport | null>(null);
  const [miles, setMiles] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    const load = () => {
      Promise.all([get(`/api/projects/${projectId}`), get(`/api/projects/${projectId}/mailbox`)])
        .then(([p, m]) => { if (live) { setInfo({ project: p.project, agent: m.mailbox?.from_name ?? '', email: m.mailbox?.email ?? '' }); setFailed(false); } })
        .catch(() => { if (live) setFailed(true); });
      // on its own: the first time, it looks the address up online
      get(`/api/projects/${projectId}/closest-airport`).then((r) => { if (live) { setClosest(r.airport); setMiles(r.miles); } }).catch(() => {});
    };
    load();
    window.addEventListener('crm:project-info-changed', load);
    return () => { live = false; window.removeEventListener('crm:project-info-changed', load); };
  }, [projectId]);

  // pages that fill the screen, and bars that stick to its top, make room for this one
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    const ro = new ResizeObserver(() => root.setProperty('--bar-h', `${bar.current?.offsetHeight ?? 0}px`));
    ro.observe(bar.current!);
    return () => { ro.disconnect(); root.removeProperty('--bar-h'); };
  }, []);

  const p = info?.project;
  const airport = p?.airport || (closest ? airportLabel(closest) : '');
  const item = (label: string, value: string, tab: 'general' | 'mailbox', show?: ReactNode, note?: string) => (
    <div className="pb-item">
      <span className="pb-label">{label}{note && <> <b>{note}</b></>}</span>
      {value ? show ?? <span className="pb-value" title={value}>{value}</span>
        : <Link className="pb-add" to={`/projects/${projectId}?tab=${tab}`} aria-label={`Add ${label.toLowerCase()}`}>Add</Link>}
    </div>
  );
  const copy = (value: string) => <CopyText text={value} className="pb-value" />;
  return (
    <div className="project-bar" ref={bar} role="region" aria-label="Project info">
      {failed && !info ? <span className="muted">Project info could not be loaded</span> : p && (
        <>
          <div className="pb-item"><span className="pb-label">Project</span><b className="pb-value" title={p.name}>{p.name}</b></div>
          {item('Agent', info.agent, 'mailbox')}
          {item('Phone', p.phone, 'general', copy(p.phone))}
          {item('Address', p.address, 'general', copy(p.address))}
          {item('Email', info.email, 'mailbox', copy(info.email))}
          {item('CEO', p.ceo_name, 'general')}
          {item('Closest airport', airport, 'general', undefined, miles === null ? undefined : milesLabel(miles))}
        </>
      )}
    </div>
  );
}
