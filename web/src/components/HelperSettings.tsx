import { useEffect, useState } from 'react';
import { api, get } from '../api';

type Backend = 'duckduckgo' | 'brave' | 'tavily' | 'off';
const NAMES: Record<Backend, string> = {
  duckduckgo: 'DuckDuckGo (free, no key)', brave: 'Brave Search API (needs a key)', tavily: 'Tavily (needs a key)', off: 'Off (no web search)',
};

/** Admin: where the AI helper searches the web. The AI itself uses the provider from AI settings. */
export default function HelperSettings() {
  const [s, setS] = useState<{ backend: Backend; has_api_key: boolean } | null>(null);
  const [saved, setSaved] = useState<Backend | null>(null);
  const [key, setKey] = useState('');
  const [err, setErr] = useState(''); const [msg, setMsg] = useState(''); const [test, setTest] = useState('');
  useEffect(() => { get('/api/admin/assistant').then((r) => { setS(r.settings); setSaved(r.settings.backend); }); }, []);
  if (!s) return null;
  const needsKey = s.backend === 'brave' || s.backend === 'tavily';
  const save = async () => {
    setErr(''); setMsg(''); setTest('');
    try {
      const r = await api('PUT', '/api/admin/assistant', { backend: s.backend, apiKey: key || undefined });
      setS(r.settings); setSaved(r.settings.backend); setKey(''); setMsg('Saved');
    } catch (e) { setErr((e as Error).message); }
  };
  const runTest = async () => {
    setErr(''); setTest('Searching…');
    try {
      const r = await api('POST', '/api/admin/assistant/test', {});
      if (r.ok) setTest(`It works. First results: ${r.results.slice(0, 3).map((x: { title: string }) => x.title).join(' · ')}`);
      else { setTest(''); setErr(`Search failed: ${r.error}`); }
    } catch (e) { setTest(''); setErr((e as Error).message); }
  };
  return (
    <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 680 }}>
      <div>
        <h2 style={{ margin: 0 }}>AI helper</h2>
        <div className="muted">Every member has a private AI chat under "AI helper". It uses the provider, model and key from AI settings, and can search the web with the service below. Members' helpers can't see any CRM data. Admins' helpers can read (never change) leads, emails, notes, metrics and Needs attention; like the email drafts, what it reads goes to your AI provider.</div>
      </div>
      <label className="f">Web search<select value={s.backend} onChange={(e) => setS({ ...s, backend: e.target.value as Backend })}>
        {(Object.keys(NAMES) as Backend[]).map((b) => <option key={b} value={b}>{NAMES[b]}</option>)}
      </select></label>
      {needsKey && (
        <label className="f">Search API key<input type="password" value={key} onChange={(e) => setKey(e.target.value)}
          placeholder={s.backend === saved && s.has_api_key ? 'Saved. Paste a new key to replace it.' : 'Paste the API key'} />
          <span className="muted">{s.backend === 'brave' ? 'Get one at api-dashboard.search.brave.com.' : 'Get one at app.tavily.com.'} Stored encrypted.</span></label>
      )}
      {s.backend === 'duckduckgo' && <div className="muted">Free, but DuckDuckGo sometimes blocks servers. If searches fail, switch to Brave or Tavily.</div>}
      <div className="row">
        <button className="btn primary" onClick={save}>Save</button>
        {saved && saved !== 'off' && s.backend === saved && <button className="btn" onClick={runTest}>Test search</button>}
        {err && <span className="err">{err}</span>}{msg && <span className="ok">{msg}</span>}
      </div>
      {test && <div className="ok">{test}</div>}
    </div>
  );
}
