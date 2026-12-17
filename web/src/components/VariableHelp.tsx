import { useEffect, useState } from 'react';
import { get } from '../api';

let cache: { name: string; description: string }[] | null = null;

/** Fold-out list of the {{variables}} the CRM fills in by itself. Click one to copy it. */
export default function VariableHelp() {
  const [open, setOpen] = useState(false);
  const [vars, setVars] = useState(cache ?? []);
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (open && !cache) get('/api/ai/variables').then((r) => { cache = r.variables; setVars(r.variables); });
  }, [open]);
  const copy = (name: string) => { navigator.clipboard.writeText(`{{${name}}}`); setCopied(name); setTimeout(() => setCopied(''), 1200); };
  return (
    <div className="var-help">
      <button className="link" onClick={() => setOpen(!open)}>{open ? '▾' : '▸'} Variables you can use</button>
      {open && (
        <>
          <div className="muted" style={{ margin: '4px 0 8px' }}>
            These fill in by themselves from the lead, the car they asked about, the salesperson, this project and its mailbox.
            Anything else, like {'{{phone}}'} or {'{{hours}}'}, the AI fills from these instructions and the project's guide.
          </div>
          <div className="var-chips">
            {vars.map((v) => (
              <button key={v.name} className="var-chip" title={v.description} onClick={() => copy(v.name)}>
                {copied === v.name ? 'Copied' : `{{${v.name}}}`}<span>{v.description}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
