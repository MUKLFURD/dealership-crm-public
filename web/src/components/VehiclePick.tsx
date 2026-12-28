import { useEffect, useRef, useState } from 'react';
import { get } from '../api';

interface Car { id: string; year: number | null; make: string; model: string; trim: string; color: string; stock_number: string; available: boolean }
const OTHER = 'other';
const CURRENT = 'current';
const carName = (c: Car) => [c.year, c.make, c.model, c.trim].filter(Boolean).join(' ');

/** The car as saved on the lead. Cars with the same name also get their color, or stock number when the color is the same too. */
function carLabel(c: Car, cars: Car[]): string {
  const same = cars.filter((x) => x.id !== c.id && carName(x) === carName(c));
  if (!same.length) return carName(c);
  const extra = c.color && !same.some((x) => x.color.toLowerCase() === c.color.toLowerCase()) ? c.color : c.stock_number || c.color;
  return extra ? `${carName(c)} (${extra})` : carName(c);
}

/**
 * Picks one of the project's available cars, or "Other" to type one that isn't on the list. A vehicle the lead already
 * has stays as a choice when it isn't an available car. showSold also lists sold cars. Without cars it's a plain text box.
 */
export default function VehiclePick({ projectId, value, onChange, showSold = false }: {
  projectId: string; value: string; onChange: (v: string) => void; showSold?: boolean;
}) {
  const [cars, setCars] = useState<Car[] | null>(null);
  const [picked, setPicked] = useState(value ? CURRENT : '');
  const [current, setCurrent] = useState(value);
  const project = useRef(projectId);
  useEffect(() => {
    let live = true;
    let start = value;
    if (project.current !== projectId) {
      project.current = projectId;
      start = '';
      setCars(null); setPicked(''); setCurrent(''); onChange('');
    }
    get<{ cars: Car[] }>(`/api/projects/${projectId}/cars`).then((r) => {
      if (!live) return;
      const all = r.cars.filter(carName);
      const match = all.find((c) => (showSold || c.available) && carLabel(c, all).toLowerCase() === start.trim().toLowerCase());
      if (match) { setPicked(match.id); setCurrent(''); }
      setCars(all);
    }, () => live && setCars([]));
    return () => { live = false; };
  }, [projectId]);

  const typed = <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="2021 Toyota RAV4" aria-label="Vehicle" autoFocus={picked === OTHER} />;
  const available = cars?.filter((c) => c.available) ?? [];
  const sold = showSold ? cars?.filter((c) => !c.available) ?? [] : [];
  if (cars && !available.length && !sold.length) return <label className="f">Vehicle{typed}</label>;
  const options = (list: Car[]) => list.map((c) => <option key={c.id} value={c.id}>{carLabel(c, cars!)}</option>);
  const pick = (id: string) => {
    const car = cars?.find((c) => c.id === id);
    setPicked(id);
    if (car) onChange(carLabel(car, cars!));
    else onChange(id === CURRENT || (id === OTHER && picked === CURRENT) ? current : '');
  };
  return (
    <div className="vehicle-pick">
      <label className="f">Vehicle
        <select value={picked} disabled={!cars} onChange={(e) => pick(e.target.value)}>
          <option value="">{cars ? 'Choose a car' : 'Loading cars…'}</option>
          {current && <option value={CURRENT}>{current}</option>}
          {options(available)}
          {sold.length > 0 && <optgroup label="Sold">{options(sold)}</optgroup>}
          <option value={OTHER}>Other (type it in)</option>
        </select></label>
      {picked === OTHER && typed}
    </div>
  );
}
