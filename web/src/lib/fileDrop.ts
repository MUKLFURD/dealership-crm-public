import { useState, type DragEvent } from 'react';

/** A drag that began on this page (a lead card, a picture that is shown here), not files from the computer. */
let ownDrag = false;
const hasFiles = (t: DataTransfer | null) => !ownDrag && !!t?.types.includes('Files');

/** Call once at the start. A file dropped beside a drop spot does nothing; the browser would open it and leave the CRM. */
export function guardFileDrops() {
  window.addEventListener('dragstart', () => { ownDrag = true; }, true);
  for (const end of ['dragend', 'drop']) window.addEventListener(end, () => { setTimeout(() => { ownDrag = false; }); }, true);
  for (const type of ['dragover', 'drop'] as const) window.addEventListener(type, (e) => {
    if (e.defaultPrevented || !hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = 'none';
  });
}

/** Some computers give no type for these. */
const NO_TYPE: Record<string, string> = { heic: 'image/heic', heif: 'image/heif' };

/** The same rules as the accept of a file input: "image/*", "application/pdf", ".docx". No accept takes everything. */
export function accepts(file: { name: string; type: string }, accept?: string): boolean {
  if (!accept) return true;
  const name = file.name.toLowerCase();
  const type = file.type || NO_TYPE[name.split('.').pop() ?? ''] || '';
  return accept.split(',').map((a) => a.trim().toLowerCase())
    .some((a) => (a.startsWith('.') ? name.endsWith(a) : a.endsWith('/*') ? type.startsWith(a.slice(0, -1)) : type === a));
}

/**
 * Makes an element take files dragged from the computer: spread the result on it.
 * While files are over it, it shows `label` (styles.css, .file-drop).
 */
export function useFileDrop({ label, accept, disabled, className = '', onFiles, onError }: {
  label: string; accept?: string; disabled?: boolean; className?: string;
  onFiles: (files: File[]) => void;
  /** Tells the user which files were left out. Called with '' when all were fine. */
  onError?: (message: string) => void;
}) {
  const [over, setOver] = useState(false);
  return {
    className: `${className} file-drop${over && !disabled ? ' over' : ''}`.trim(),
    'data-drop': label,
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (disabled || !hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setOver(true);
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); },
    onDrop: (e: DragEvent<HTMLElement>) => {
      setOver(false);
      if (disabled || !hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      const folders = new Set([...e.dataTransfer.items].filter((i) => i.kind === 'file').map((i) => i.webkitGetAsEntry?.())
        .filter((x) => x?.isDirectory).map((x) => x!.name));
      const files = [...e.dataTransfer.files];
      const good = files.filter((f) => !folders.has(f.name) && accepts(f, accept));
      const left = files.filter((f) => !good.includes(f)).map((f) => f.name);
      if (good.length) onFiles(good);
      // after onFiles, which clears the last message
      onError?.(!left.length ? '' : folders.size ? `Folders can't be added. Open the folder and drag the files.` : `Can't be added here: ${left.join(', ')}`);
    },
  };
}
