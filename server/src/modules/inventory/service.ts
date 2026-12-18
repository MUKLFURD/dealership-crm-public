import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Sql } from '../../db.js';
import { badRequest, notFound } from '../../shared/errors.js';

export interface CarPhoto {
  id: string; car_id: string; project_id: string; file_name: string; stored_name: string; mime: string;
  size_bytes: number; width: number | null; height: number | null; position: number;
}
export const MAX_PHOTOS_PER_CAR = 20;

export interface Car {
  id: string; project_id: string; year: number | null; make: string; model: string; trim: string;
  price: string | null; mileage: number | null; stock_number: string; vin: string; color: string;
  notes: string; available: boolean;
  listing_url: string; interior_color: string; engine: string; transmission: string; drivetrain: string;
  location: string; condition: string; history: string; details: string; warranty: string;
}
export type CarInput = Partial<Omit<Car, 'id' | 'project_id'>>;

const FIELDS = ['year', 'make', 'model', 'trim', 'price', 'mileage', 'stock_number', 'vin', 'color', 'notes', 'available',
  'listing_url', 'interior_color', 'engine', 'transmission', 'drivetrain', 'location', 'condition', 'history', 'details', 'warranty'] as const;

/** Inventory: the cars (and later products) a project sells. The AI uses these when drafting. */
export class InventoryService {
  constructor(private sql: Sql, private uploadDir: string = 'uploads') {}

  // ---- photos ----
  private dir(projectId: string) { return join(this.uploadDir, 'cars', projectId); }

  /** Saves a photo shrunk to email size (max 1600px, JPEG), plus a small preview. */
  async addPhoto(car: Car, fileName: string, data: Buffer): Promise<CarPhoto> {
    const [{ n }] = await this.sql<{ n: number }[]>`select count(*)::int as n from car_photos where car_id = ${car.id}`;
    if (n >= MAX_PHOTOS_PER_CAR) throw badRequest(`A car can have up to ${MAX_PHOTOS_PER_CAR} photos`);
    let full: { data: Buffer; info: { width: number; height: number } };
    let thumb: Buffer;
    try {
      const img = sharp(data, { failOn: 'error' }).rotate();
      full = await img.clone().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80, mozjpeg: true }).toBuffer({ resolveWithObject: true });
      thumb = await img.clone().resize({ width: 320, height: 240, fit: 'cover' }).jpeg({ quality: 75 }).toBuffer();
    } catch {
      throw badRequest(`${fileName} is not a picture we can read (use JPG, PNG, WebP or HEIC)`);
    }
    const stored = randomUUID();
    await mkdir(this.dir(car.project_id), { recursive: true });
    await writeFile(join(this.dir(car.project_id), `${stored}.jpg`), full.data);
    await writeFile(join(this.dir(car.project_id), `${stored}_t.jpg`), thumb);
    const base = fileName.replace(/\.[^.]+$/, '').replace(/[^\w\- ]+/g, '').trim().slice(0, 80) || 'photo';
    const [p] = await this.sql<CarPhoto[]>`insert into car_photos (car_id, project_id, file_name, stored_name, mime, size_bytes, width, height, position)
      values (${car.id}, ${car.project_id}, ${base + '.jpg'}, ${stored}, 'image/jpeg', ${full.data.length}, ${full.info.width}, ${full.info.height}, ${n})
      returning *`;
    return p;
  }

  photos(carId: string): Promise<CarPhoto[]> {
    return this.sql<CarPhoto[]>`select * from car_photos where car_id = ${carId} order by position, created_at`;
  }

  photosForProject(projectId: string): Promise<CarPhoto[]> {
    return this.sql<CarPhoto[]>`select * from car_photos where project_id = ${projectId} order by car_id, position, created_at`;
  }

  async getPhoto(id: string): Promise<CarPhoto | null> {
    const [p] = await this.sql<CarPhoto[]>`select * from car_photos where id = ${id}`;
    return p ?? null;
  }

  async getPhotos(ids: string[]): Promise<CarPhoto[]> {
    if (!ids.length) return [];
    return this.sql<CarPhoto[]>`select * from car_photos where id in ${this.sql(ids)}`;
  }

  /** Photos ready to attach to an email. Only photos from this project; others are ignored. */
  async attachments(projectId: string, ids: string[]) {
    const photos = (await this.getPhotos(ids)).filter((p) => p.project_id === projectId);
    const byId = new Map(photos.map((p) => [p.id, p]));
    const seen = new Map<string, number>();
    const out: { filename: string; content: Buffer; contentType: string; photoId: string }[] = [];
    for (const id of ids) {
      const p = byId.get(id);
      if (!p) continue;
      const n = (seen.get(p.file_name) ?? 0) + 1;
      seen.set(p.file_name, n);
      const filename = n === 1 ? p.file_name : p.file_name.replace(/\.jpg$/, `-${n}.jpg`);
      out.push({ filename, content: await this.readPhoto(p), contentType: p.mime, photoId: p.id });
    }
    return out;
  }

  readPhoto(p: CarPhoto, thumb = false): Promise<Buffer> {
    return readFile(join(this.dir(p.project_id), `${p.stored_name}${thumb ? '_t' : ''}.jpg`));
  }

  async deletePhoto(p: CarPhoto) {
    await this.sql`delete from car_photos where id = ${p.id}`;
    for (const f of [`${p.stored_name}.jpg`, `${p.stored_name}_t.jpg`]) await unlink(join(this.dir(p.project_id), f)).catch(() => {});
  }

  /**
   * The available car that best matches what the customer typed (e.g. "2022 Honda Civic EX").
   * Needs make and model, or model and year, to match; otherwise null.
   */
  async matchCar(projectId: string, text: string): Promise<Car | null> {
    const words = new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
    if (!words.size) return null;
    const has = (v: string | number | null) => {
      if (v == null || v === '') return false;
      const parts = String(v).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      return parts.length > 0 && parts.every((p) => words.has(p));
    };
    let best: { car: Car; score: number } | null = null;
    for (const c of await this.list(projectId, true)) {
      if (c.stock_number && words.has(c.stock_number.toLowerCase())) return c;
      const make = has(c.make), model = has(c.model), year = has(c.year);
      if (!model || !(make || year)) continue;
      const score = 2 + (make ? 1 : 0) + (year ? 1 : 0) + (has(c.trim) ? 1 : 0) + (has(c.color) ? 1 : 0);
      if (!best || score > best.score) best = { car: c, score };
    }
    return best?.car ?? null;
  }

  /**
   * The car whose photos go with a first email. Looser than matchCar (which also feeds the AI facts):
   * 1. the car the lead asked about (matchCar);
   * 2. else the car whose model they named that shares the most words (make, year, trim) with what they wrote,
   *    preferring cars still for sale;
   * 3. else the project's only car.
   */
  async carForPhotos(projectId: string, text: string): Promise<Car | null> {
    const match = await this.matchCar(projectId, text);
    if (match) return match;
    const cars = await this.list(projectId);
    const words = new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
    const toks = (v: string | number | null) => (v == null ? [] : String(v).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
    let best: { car: Car; score: number } | null = null;
    let tie = false;
    for (const c of cars) {
      const model = toks(c.model);
      if (!model.length || !model.some((w) => words.has(w))) continue;
      const score = [...model, ...toks(c.make), ...toks(c.year), ...toks(c.trim)].filter((w) => words.has(w)).length + (c.available ? 0.5 : 0);
      if (!best || score > best.score) { best = { car: c, score }; tie = false; } else if (score === best.score) tie = true;
    }
    if (best && !tie) return best.car;
    const forSale = cars.filter((c) => c.available);
    if (forSale.length === 1) return forSale[0];
    return cars.length === 1 ? cars[0] : null;
  }

  list(projectId: string, onlyAvailable = false): Promise<Car[]> {
    return this.sql<Car[]>`select * from cars where project_id = ${projectId}
      ${onlyAvailable ? this.sql`and available` : this.sql``} order by make, model, year desc`;
  }

  async get(id: string): Promise<Car | null> {
    const [c] = await this.sql<Car[]>`select * from cars where id = ${id}`;
    return c ?? null;
  }

  async create(projectId: string, input: CarInput): Promise<Car> {
    const row: Record<string, unknown> = { project_id: projectId };
    for (const f of FIELDS) if (input[f] !== undefined) row[f] = input[f];
    const [c] = await this.sql<Car[]>`insert into cars ${this.sql(row)} returning *`;
    return c;
  }

  async update(id: string, input: CarInput): Promise<Car> {
    const row: Record<string, unknown> = { updated_at: new Date() };
    for (const f of FIELDS) if (input[f] !== undefined) row[f] = input[f];
    const [c] = await this.sql<Car[]>`update cars set ${this.sql(row)} where id = ${id} returning *`;
    if (!c) throw notFound('Car not found');
    return c;
  }

  async remove(id: string) {
    for (const p of await this.photos(id)) await this.deletePhoto(p);
    await this.sql`delete from cars where id = ${id}`;
  }

  /** Every known detail of one car, one per line, for the AI. */
  static fullDetails(c: Car): string {
    const rows: [string, unknown][] = [
      ['Car', [c.year, c.make, c.model, c.trim].filter(Boolean).join(' ')], ['Available', c.available ? 'yes' : 'no'],
      ['Price', c.price ? `$${Number(c.price).toLocaleString('en-US')}` : ''], ['Mileage', c.mileage != null ? `${c.mileage.toLocaleString('en-US')} miles` : ''],
      ['Exterior color', c.color], ['Interior color', c.interior_color], ['Engine', c.engine], ['Transmission', c.transmission],
      ['Drivetrain', c.drivetrain], ['Stock number', c.stock_number], ['VIN', c.vin], ['Listing', c.listing_url], ['Location', c.location],
      ['Condition', c.condition], ['History', c.history], ['Details', c.details], ['Warranty', c.warranty], ['Notes', c.notes],
    ];
    return rows.filter(([, v]) => v != null && String(v).trim() !== '').map(([k, v]) => `${k}: ${v}`).join('\n');
  }

  static describe(c: Car): string {
    const name = [c.year, c.make, c.model, c.trim].filter(Boolean).join(' ');
    const bits = [
      c.price ? `$${Number(c.price).toLocaleString('en-US')}` : '',
      c.mileage != null ? `${c.mileage.toLocaleString('en-US')} miles` : '',
      c.color, c.stock_number ? `stock ${c.stock_number}` : '', c.notes,
    ].filter(Boolean);
    return bits.length ? `${name} (${bits.join(', ')})` : name;
  }
}
