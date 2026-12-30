import { workspaceHeader } from '../api';
import { useRef, useState } from 'react';
import { useFileDrop } from '../lib/fileDrop';

export interface Photo { id: string; car_id: string; file_name: string; size_bytes: number }

export const thumbUrl = (id: string) => `/api/car-photos/${id}?size=thumb`;
export const photoUrl = (id: string) => `/api/car-photos/${id}`;

/** Photo previews for one car, with upload (button, or drag pictures here) and delete. */
export default function CarPhotos({ carId, photos, onChange }: { carId: string; photos: Photo[]; onChange: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const upload = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true); setErr('');
    const form = new FormData();
    for (const f of files) form.append('file', f, f.name);
    try {
      const res = await fetch(`/api/cars/${carId}/photos`, { method: 'POST', body: form, credentials: 'same-origin', headers: workspaceHeader() });
      if (!res.ok) setErr((await res.json().catch(() => null))?.error ?? 'Upload failed');
      onChange();
    } finally { setBusy(false); if (input.current) input.current.value = ''; }
  };
  const remove = async (p: Photo) => {
    if (!confirm('Delete this photo?')) return;
    await fetch(`/api/car-photos/${p.id}`, { method: 'DELETE', credentials: 'same-origin', headers: workspaceHeader() });
    onChange();
  };
  const drop = useFileDrop({ label: 'Drop photos of this car', accept: 'image/*', disabled: busy, onFiles: upload, onError: setErr });
  return (
    <div {...drop}>
      <div className="photos">
        {photos.map((p) => (
          <div key={p.id} className="photo">
            <a href={photoUrl(p.id)} target="_blank" rel="noreferrer"><img src={thumbUrl(p.id)} alt={p.file_name} loading="lazy" /></a>
            <button className="photo-x" onClick={() => remove(p)} aria-label="Delete photo" title="Delete photo">×</button>
          </div>
        ))}
        <button className="photo add" onClick={() => input.current?.click()} disabled={busy} title="Pick photos, or drag them here">{busy ? 'Uploading…' : '+ Photos'}</button>
      </div>
      <input ref={input} type="file" accept="image/*" multiple hidden onChange={(e) => upload([...(e.target.files ?? [])])} />
      {err && <div className="err">{err}</div>}
    </div>
  );
}
