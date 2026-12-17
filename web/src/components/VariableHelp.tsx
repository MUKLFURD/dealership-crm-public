import { useEffect, useState } from 'react';
import { get } from '../api';

interface Var { name: string; group: string; description: string }
let cache: Var[] | null = null;
export const loadVariables = async () => (cache ??= (await get<{ variables: Var[] }>('/api/ai/variables')).variables);

/** Fold-out list of the [variables] the CRM fills in by itself. Click one to copy it. */
export default function VariableHelp() {
  const [open, setOpen] = useState(false);
  const [vars, setVars] = useState<Var[]>(cache ?? []);
  const [copied, setCopied] = useState('');
  useEffect(() => { if (open) loadVariables().then(setVars); }, [open]);
  const copy = (name: string) => { navigator.clipboard.writeText(`[${name}]`); setCopied(name); setTimeout(() => setCopied(''), 1200); };
  const groups = [...new Set(vars.map((v) => v.group))];
  return (
    <div className="var-help">
      <button className="link" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} Variables you can use</button>
      {open && (
        <>
          <div className="muted" style={{ margin: '4px 0 8px' }}>
            Write them in square brackets, like [customer first name]. They fill in by themselves from the lead, the car they asked about,
            the salesperson and this project. If one has no value, the AI rewrites that part so the email reads naturally without it.
          </div>
          {groups.map((g) => (
            <div key={g} style={{ marginBottom: 8 }}>
              <div style={{ fontWeight: 600, fontSize: 13, margin: '6px 0 4px' }}>{g}</div>
              <div className="var-chips">
                {vars.filter((v) => v.group === g).map((v) => (
                  <button key={v.name} className="var-chip" title={v.description} onClick={() => copy(v.name)}>
                    {copied === v.name ? 'Copied' : `[${v.name}]`}<span>{v.description}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
