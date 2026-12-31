import { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError, get, setShownWorkspace, syncClock, type ProjectRef, type User, type WorkspaceRef } from './api';
import { SessionContext } from './session';
import Login from './pages/Login';
import Leads from './pages/Leads';
import LeadDetail from './pages/LeadDetail';
import Projects from './pages/Projects';
import ProjectSettings from './pages/ProjectSettings';
import Admin from './pages/Admin';
import ProjectBar from './components/ProjectBar';
import ProjectPicker from './components/ProjectPicker';
import { clearAiJobs } from './lib/aiJobs';
import ClockStrip from './components/ClockStrip';
import WeatherWidget from './components/WeatherWidget';
import MiniCalendar from './components/MiniCalendar';
import Attention, { attentionCount } from './pages/Attention';
import Mail from './pages/Mail';
import Helper from './pages/Helper';
import CarLibrary from './pages/CarLibrary';
import NotInLeads, { notInLeadsCount } from './pages/NotInLeads';
import Contacts from './pages/Contacts';
import Calls, { callsWaiting } from './pages/Calls';
import { PhoneProvider } from './phone/PhoneProvider';
import { pageName } from './lib/pageName';
import { useSmallScreen } from './lib/smallScreen';

interface Me { user: User; projects: ProjectRef[]; workspace: WorkspaceRef; workspaces: WorkspaceRef[];
  /** The project this person was in last, kept on the server. */
  lastProjectId: string | null;
}

/** Links to the old addresses (such as "Add from library" in Project settings) land on the Admin tab. */
function ToAdminTab({ tab }: { tab: string }) {
  const { search } = useLocation();
  return <Navigate to={`/admin/${tab}${search}`} replace />;
}

export default function App() {
  const [state, setState] = useState<Me | null | 'loading'>('loading');

  const [chosen, setChosen] = useState<string | null>(null);
  /** The project the server remembers for this person. */
  const remembered = useRef<string | null>(null);
  const reload = useCallback(async () => {
    try {
      const me = await get<Me>('/api/me');
      setShownWorkspace(me.workspace.id);
      remembered.current ??= me.lastProjectId;
      // loading again (after a project was renamed, say) stays in the project on screen
      setChosen((c) => (me.projects.some((p) => p.id === c) ? c : me.lastProjectId));
      setState(me);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) { setShownWorkspace(null); setChosen(null); remembered.current = null; setState(null); }
      else if (e instanceof ApiError && e.status === 409) return; // the "opened in another tab" message is showing
      else throw e;
    }
  }, []);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => { syncClock(); const t = setInterval(syncClock, 10 * 60_000); return () => clearInterval(t); }, []);
  const setProjectId = setChosen;
  const [movedAway, setMovedAway] = useState(false);
  useEffect(() => {
    const on = () => setMovedAway(true);
    window.addEventListener('crm:workspace-changed', on);
    return () => window.removeEventListener('crm:workspace-changed', on);
  }, []);
  const navigate = useNavigate();
  const location = useLocation();
  const [attention, setAttention] = useState(0);
  const [queued, setQueued] = useState(0);
  const [notInLeads, setNotInLeads] = useState(0);
  const [toCallBack, setToCallBack] = useState(0);
  const [sideHidden, setSideHidden] = useState(() => localStorage.getItem('crm_side_hidden') === '1');
  const toggleSide = () => setSideHidden((h) => { localStorage.setItem('crm_side_hidden', h ? '0' : '1'); return !h; });
  // On a phone the menu slides over the page and the project info opens under the top bar; both start closed.
  const small = useSmallScreen();
  const [menuOpen, setMenuOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  useEffect(() => { setMenuOpen(false); }, [location.pathname, small]);
  useEffect(() => {
    if (!menuOpen) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [menuOpen]);
  const signedIn = state !== 'loading' && !!state?.user;
  // the browser tab says which page is open; signed out, it says the app's name
  useEffect(() => { document.title = pageName(signedIn ? location.pathname : ''); }, [signedIn, location.pathname]);
  const pid = state && state !== 'loading' ? state.projects.find((p) => p.id === chosen)?.id ?? state.projects[0]?.id ?? null : null;
  // the server remembers the project on screen, so the next login opens it, on any computer
  useEffect(() => {
    if (!pid || pid === remembered.current) return;
    remembered.current = pid;
    api('PUT', '/api/me/last-project', { projectId: pid }).catch(() => { if (remembered.current === pid) remembered.current = null; });
  }, [pid]);
  useEffect(() => {
    if (!signedIn) return;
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
  useEffect(() => {
    if (!signedIn) return;
    const load = () => get('/api/attention').then((d) => setAttention(attentionCount(d))).catch(() => {});
    load();
    const t = setInterval(load, 5 * 60_000);
    window.addEventListener('crm:attention-changed', load);
    return () => { clearInterval(t); window.removeEventListener('crm:attention-changed', load); };
  }, [signedIn, location.pathname]);
  // people waiting for a call back, or with a text nobody read yet
  useEffect(() => {
    if (!signedIn || !pid) { setToCallBack(0); return; }
    const load = () => callsWaiting(pid).then(setToCallBack).catch(() => {});
    load();
    window.addEventListener('crm:phone-changed', load);
    return () => window.removeEventListener('crm:phone-changed', load);
  }, [signedIn, pid, location.pathname]);
  /** Picking a project in the sidebar shows that project's version of the page you're on. */
  const switchProject = (id: string) => {
    setProjectId(id); setMenuOpen(false);
    if (location.pathname.startsWith('/projects/')) navigate(`/projects/${id}`);
    else if (location.pathname.startsWith('/leads/')) navigate('/leads');
    else if (location.pathname.startsWith('/calls/')) navigate('/calls');
  };

  if (state === 'loading') return null;
  if (!state) return <Login onDone={reload} />;
  const { user, projects, workspace, workspaces } = state;
  const isAdmin = user.role === 'admin';
  const projectId = projects.find((p) => p.id === chosen)?.id ?? projects[0]?.id ?? null;

  const logout = async () => { await api('POST', '/api/auth/logout'); setShownWorkspace(null); clearAiJobs(); setChosen(null); remembered.current = null; setState(null); };
  /** Starts the app fresh in the other workspace, so nothing from this one stays on screen. */
  const openWorkspace = async (id: string, withProject?: string) => {
    await api('POST', `/api/workspaces/${id}/open`, { projectId: withProject });
    window.location.assign('/leads');
  };
  const stayHere = async () => { await api('POST', `/api/workspaces/${workspace.id}/open`); setMovedAway(false); };

  const waiting = attention + queued + notInLeads + toCallBack;
  return (
    <SessionContext.Provider value={{ ...state, reload, openWorkspace, projectId, setProjectId }}>
      {movedAway && (
        <div className="moved" role="alertdialog" aria-label="Another workspace is open">
          <div className="card">
            <h2>Another workspace is open</h2>
            <div className="muted">You opened a different workspace in another tab. This tab still shows <b>{workspace.name}</b>.</div>
            <div className="row"><button className="btn primary" onClick={stayHere}>Go back to {workspace.name}</button>
              <button className="btn" onClick={() => window.location.assign('/leads')}>Show the other one here</button></div>
          </div>
        </div>
      )}
      <PhoneProvider>
      <div className={`shell${sideHidden && !small ? ' side-hidden' : ''}${projectId ? ' with-bar' : ''}${menuOpen ? ' menu-open' : ''}${infoOpen ? ' info-open' : ''}`}>
        {small && (
          <header className="topbar">
            <button className="topbar-btn" onClick={() => setMenuOpen(true)} aria-label={waiting ? `Open menu, ${waiting} waiting` : 'Open menu'} aria-expanded={menuOpen}>☰{waiting > 0 && <span className="topbar-dot" />}</button>
            <div className="topbar-t"><b>{pageName(location.pathname)}</b><span>{projects.find((p) => p.id === projectId)?.name ?? workspace.name}</span></div>
            {projectId && <button className="topbar-btn info" onClick={() => setInfoOpen((o) => !o)} aria-expanded={infoOpen}>Info {infoOpen ? '▴' : '▾'}</button>}
          </header>
        )}
        {small && menuOpen && <div className="side-shade" onClick={() => setMenuOpen(false)} />}
        {sideHidden && !small && <button className="side-open" onClick={toggleSide} title="Show menu" aria-label="Show menu">☰</button>}
        <aside className="side">
          <div className="brand"><div className="logo">D</div>Dealership CRM<div className="grow" />
            <button className="side-close" onClick={small ? () => setMenuOpen(false) : toggleSide} title="Hide menu" aria-label="Hide menu">«</button></div>
          <ProjectPicker workspaces={workspaces} onProject={switchProject} />
          <nav className="nav">
            <NavLink to="/leads">Leads</NavLink>
            <NavLink to="/mail">Mail{queued > 0 && <span className="nav-badge nav-badge-blue">{queued}</span>}</NavLink>
            <NavLink to="/calls">Calls{toCallBack > 0 && <span className="nav-badge">{toCallBack}</span>}</NavLink>
            {projectId && <NavLink to={`/projects/${projectId}`}>Project settings</NavLink>}
            <NavLink to="/helper">AI helper</NavLink>
            <NavLink to="/not-in-leads">Not in leads{notInLeads > 0 && <span className="nav-badge">{notInLeads}</span>}</NavLink>
            <NavLink to="/projects" end>All projects</NavLink>
            <NavLink to="/attention">Needs attention{attention > 0 && <span className="nav-badge">{attention}</span>}</NavLink>
            {/* admins have these two as tabs in Admin; users have no Admin page, so they keep the links */}
            {!isAdmin && <NavLink to="/contacts">Contacts</NavLink>}
            {!isAdmin && <NavLink to="/library">Car library</NavLink>}
            {isAdmin && <NavLink to="/admin">Admin</NavLink>}
          </nav>
          <div className="widgets">
            <MiniCalendar />
            {projectId && <WeatherWidget projectId={projectId} />}
            <ClockStrip projectId={projectId} />
          </div>
          <div className="me">
            <div className="avatar">{user.name[0]?.toUpperCase()}</div>
            <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: 14, fontWeight: 600 }}>{user.name}</span>
              <span className="muted" style={{ fontSize: 12 }}>{user.general ? 'General admin' : user.role === 'admin' ? 'Admin' : 'User'}</span>
            </div>
            <button className="btn small" onClick={logout}>Log out</button>
          </div>
        </aside>
        <div className="content">
        {projectId && <ProjectBar key={projectId} projectId={projectId} />}
        <main className="main">
          <Routes>
            <Route path="/" element={<Navigate to="/leads" replace />} />
            <Route path="/leads" element={<Leads />} />
            <Route path="/leads/:id" element={<LeadDetail />} />
            {/* Potential is a button on the leads page now */}
            <Route path="/potential" element={<Navigate to="/leads?show=potential" replace />} />
            <Route path="/contacts" element={isAdmin ? <ToAdminTab tab="contacts" /> : <Contacts />} />
            <Route path="/not-in-leads" element={<NotInLeads />} />
            <Route path="/mail" element={<Mail key={projectId} />} />
            <Route path="/calls/:threadId?" element={<Calls key={projectId} />} />
            <Route path="/send" element={<Navigate to="/mail" replace />} />
            <Route path="/projects" element={<Projects />} />
            <Route path="/projects/:id" element={<ProjectSettings />} />
            <Route path="/library" element={isAdmin ? <ToAdminTab tab="library" /> : <CarLibrary />} />
            <Route path="/helper" element={<Helper />} />
            <Route path="/helper/:chatId" element={<Helper />} />
            {isAdmin && <Route path="/admin/:tab?" element={<Admin />} />}
            {user.general && <Route path="/workspaces" element={<ToAdminTab tab="workspaces" />} />}
            <Route path="/attention" element={<Attention />} />
            <Route path="*" element={<div className="empty">Page not found</div>} />
          </Routes>
        </main>
        </div>
      </div>
      </PhoneProvider>
    </SessionContext.Provider>
  );
}
