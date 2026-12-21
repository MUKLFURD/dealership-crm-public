import { useCallback, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError, get, syncClock, type ProjectRef, type User } from './api';
import { SessionContext } from './session';
import Login from './pages/Login';
import Leads from './pages/Leads';
import LeadDetail from './pages/LeadDetail';
import Projects from './pages/Projects';
import ProjectSettings from './pages/ProjectSettings';
import Admin from './pages/Admin';
import ClockStrip from './components/ClockStrip';
import WeatherWidget from './components/WeatherWidget';
import MiniCalendar from './components/MiniCalendar';
import Attention, { attentionCount } from './pages/Attention';
import Potential from './pages/Potential';
import SendQueue from './pages/SendQueue';
import Helper from './pages/Helper';
import CarLibrary from './pages/CarLibrary';
import NotInLeads, { notInLeadsCount } from './pages/NotInLeads';
import Contacts from './pages/Contacts';

export default function App() {
  const [state, setState] = useState<{ user: User; projects: ProjectRef[] } | null | 'loading'>('loading');

  const reload = useCallback(async () => {
    try {
      setState(await get('/api/me'));
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setState(null);
      else throw e;
    }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => { syncClock(); const t = setInterval(syncClock, 10 * 60_000); return () => clearInterval(t); }, []);
  const [chosen, setChosen] = useState<string | null>(() => localStorage.getItem('crm_project'));
  const setProjectId = (id: string) => { localStorage.setItem('crm_project', id); setChosen(id); };
  const navigate = useNavigate();
  const location = useLocation();
  const [attention, setAttention] = useState(0);
  const [potential, setPotential] = useState(0);
  const [queued, setQueued] = useState(0);
  const [notInLeads, setNotInLeads] = useState(0);
  const [sideHidden, setSideHidden] = useState(() => localStorage.getItem('crm_side_hidden') === '1');
  const toggleSide = () => setSideHidden((h) => { localStorage.setItem('crm_side_hidden', h ? '0' : '1'); return !h; });
  const signedIn = state !== 'loading' && !!state?.user;
  const pid = state && state !== 'loading' ? state.projects.find((p) => p.id === chosen)?.id ?? state.projects[0]?.id ?? null : null;
  useEffect(() => {
    if (!signedIn) return;
    get('/api/leads?status=potential&limit=1').then((r) => setPotential(r.total)).catch(() => {});
    const q = () => (pid ? get(`/api/drafts/queue?projectId=${pid}`).then((r) => setQueued(r.total)).catch(() => {}) : setQueued(0));
    q();
    window.addEventListener('crm:queue-changed', q);
    return () => window.removeEventListener('crm:queue-changed', q);
  }, [signedIn, location.pathname, pid]);
  // inquiries and emails that reached the CRM but are not a lead
  useEffect(() => {
    if (!signedIn || !pid) { setNotInLeads(0); return; }
    const load = () => notInLeadsCount(pid).then(setNotInLeads).catch(() => {});
    load();
    const t = setInterval(load, 5 * 60_000);
    window.addEventListener('crm:review-changed', load);
    return () => { clearInterval(t); window.removeEventListener('crm:review-changed', load); };
  }, [signedIn, pid, location.pathname]);
  const isAdmin = state !== 'loading' && state?.user.role === 'admin';
  useEffect(() => {
    if (!isAdmin) return;
    const load = () => get('/api/admin/attention').then((d) => setAttention(attentionCount(d))).catch(() => {});
    load();
    const t = setInterval(load, 5 * 60_000);
    window.addEventListener('crm:attention-changed', load);
    return () => { clearInterval(t); window.removeEventListener('crm:attention-changed', load); };
  }, [isAdmin, location.pathname]);
  /** Picking a project in the sidebar shows that project's version of the page you're on. */
  const switchProject = (id: string) => {
    setProjectId(id);
    if (location.pathname.startsWith('/projects/')) navigate(`/projects/${id}`);
    else if (location.pathname.startsWith('/leads/')) navigate('/leads');
  };

  if (state === 'loading') return null;
  if (!state) return <Login onDone={reload} />;
  const { user, projects } = state;
  const projectId = projects.find((p) => p.id === chosen)?.id ?? projects[0]?.id ?? null;

  const logout = async () => { await api('POST', '/api/auth/logout'); setState(null); };

  return (
    <SessionContext.Provider value={{ ...state, reload, projectId, setProjectId }}>
      <div className={`shell${sideHidden ? ' side-hidden' : ''}`}>
        {sideHidden && <button className="side-open" onClick={toggleSide} title="Show menu" aria-label="Show menu">☰</button>}
        <aside className="side">
          <div className="brand"><div className="logo">D</div>Dealership CRM<div className="grow" />
            <button className="side-close" onClick={toggleSide} title="Hide menu" aria-label="Hide menu">«</button></div>
          {projects.length > 0 && (
            <label className="f" style={{ padding: '0 6px', fontSize: 12 }}>Project
              <select value={projectId ?? ''} onChange={(e) => switchProject(e.target.value)}>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </label>
          )}
          <nav className="nav">
            <NavLink to="/leads">Leads</NavLink>
            <NavLink to="/send">Send queue{queued > 0 && <span className="nav-badge nav-badge-blue">{queued}</span>}</NavLink>
            <NavLink to="/not-in-leads">Not in leads{notInLeads > 0 && <span className="nav-badge">{notInLeads}</span>}</NavLink>
            <NavLink to="/contacts">Contacts</NavLink>
            <NavLink to="/potential">Potential{potential > 0 && <span className="nav-badge nav-badge-soft">{potential}</span>}</NavLink>
            {projectId && <NavLink to={`/projects/${projectId}`}>Project settings</NavLink>}
            <NavLink to="/library">Car library</NavLink>
            <NavLink to="/projects" end>All projects</NavLink>
            <NavLink to="/helper">AI helper</NavLink>
            {user.role === 'admin' && <NavLink to="/attention">Needs attention{attention > 0 && <span className="nav-badge">{attention}</span>}</NavLink>}
            {user.role === 'admin' && <NavLink to="/admin">Admin</NavLink>}
          </nav>
          <div className="widgets">
            <MiniCalendar />
            {projectId && <WeatherWidget projectId={projectId} />}
            <ClockStrip />
          </div>
          <div className="me">
            <div className="avatar">{user.name[0]?.toUpperCase()}</div>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{user.name}</span>
              <span className="muted" style={{ fontSize: 12 }}>{user.role === 'admin' ? 'Admin' : 'User'}</span>
            </div>
            <button className="btn small" onClick={logout}>Log out</button>
          </div>
        </aside>
        <main className="main">
          <Routes>
            <Route path="/" element={<Navigate to="/leads" replace />} />
            <Route path="/leads" element={<Leads />} />
            <Route path="/leads/:id" element={<LeadDetail />} />
            <Route path="/potential" element={<Potential />} />
            <Route path="/contacts" element={<Contacts />} />
            <Route path="/not-in-leads" element={<NotInLeads />} />
            <Route path="/send" element={<SendQueue />} />
            <Route path="/projects" element={<Projects />} />
            <Route path="/projects/:id" element={<ProjectSettings />} />
            <Route path="/library" element={<CarLibrary />} />
            <Route path="/helper" element={<Helper />} />
            <Route path="/helper/:chatId" element={<Helper />} />
            {user.role === 'admin' && <Route path="/admin" element={<Admin />} />}
            {user.role === 'admin' && <Route path="/attention" element={<Attention />} />}
            <Route path="*" element={<div className="empty">Page not found</div>} />
          </Routes>
        </main>
      </div>
    </SessionContext.Provider>
  );
}
