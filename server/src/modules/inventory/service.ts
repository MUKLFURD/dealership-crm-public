import { copyFile, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Sql } from '../../db.js';
import { badRequest, notFound } from '../../shared/errors.js';

export interface CarPhoto {
  id: string; car_id: string; project_id: string; file_name: string; stored_name: string; mime: string;
  size_bytes: number; width: number | null; height: number | null; position: number; library_photo_id: string | null;
}
export const MAX_PHOTOS_PER_CAR = 20;

export interface Car {
  id: string; project_id: string; year: number | null; make: string; model: string; trim: string;
  price: string | null; mileage: number | null; stock_number: string; vin: string; color: string;
  notes: string; available: boolean;
  listing_url: string; interior_color: string; engine: string; transmission: string; drivetrain: string;
  location: string; condition: string; history: string; details: string; warranty: string;
  power_steering: boolean; power_brakes: boolean; disc_brakes: boolean; air_conditioning: boolean;
  library_car_id: string | null;
}
export type CarInput = Partial<Omit<Car, 'id' | 'project_id' | 'library_car_id'>>;

/** A car saved in its workspace's library. Same details as a project car, not tied to a project. */
export type LibraryCar = Omit<Car, 'project_id' | 'library_car_id'> & { workspace_id: string; created_by: string | null; created_at: string; updated_at: string };
export interface LibraryPhoto {
  id: string; library_car_id: string; file_name: string; stored_name: string; mime: string;
  size_bytes: number; width: number | null; height: number | null; position: number;
}
/** One library car with its photos and the projects it's assigned to (only projects the viewer can see). */
export type LibraryEntry = LibraryCar & { photos: LibraryPhoto[]; projects: { project_id: string; project_name: string; car_id: string }[] };

const FIELDS = ['year', 'make', 'model', 'trim', 'price', 'mileage', 'stock_number', 'vin', 'color', 'notes', 'available',
  'listing_url', 'interior_color', 'engine', 'transmission', 'drivetrain', 'location', 'condition', 'history', 'details', 'warranty',
  'power_steering', 'power_brakes', 'disc_brakes', 'air_conditioning'] as const;

/** Equipment checkboxes on a car, with the names shown to people and the AI. */
export const EQUIPMENT: [keyof Car, string][] = [
  ['power_steering', 'Power steering'], ['power_brakes', 'Power brakes'], ['disc_brakes', 'Disc brakes'], ['air_conditioning', 'A/C'],
];

/** Inventory: the cars (and later products) a project sells. The AI uses these when drafting. */
export class InventoryService {
  constructor(private sql: Sql, private uploadDir: string = 'uploads') {}

  // ---- photos ----
  private dir(projectId: string) { return join(this.uploadDir, 'cars', projectId); }
  private libDir() { return join(this.uploadDir, 'library'); }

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
    return this.copyPhotoToLibrary(car, p);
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

  /**
   * Deletes a project photo. When someone removes a single photo, its library copy goes too, unless another project
   * still uses it. Deleting a whole car (fromLibrary false) leaves the library photos alone.
   */
  async deletePhoto(p: CarPhoto, fromLibrary = true) {
    await this.sql`delete from car_photos where id = ${p.id}`;
    for (const f of [`${p.stored_name}.jpg`, `${p.stored_name}_t.jpg`]) await unlink(join(this.dir(p.project_id), f)).catch(() => {});
    if (fromLibrary && p.library_photo_id) {
      const [{ n }] = await this.sql<{ n: number }[]>`select count(*)::int as n from car_photos where library_photo_id = ${p.library_photo_id}`;
      if (n === 0) {
        const lp = await this.getLibraryPhoto(p.library_photo_id);
        if (lp) await this.deleteLibraryPhoto(lp);
      }
    }
  }

  /**
   * The words of what the customer typed, lowercased. Neighbouring words are also joined, so "F 150" and "CR V"
   * can meet a car saved as F-150 or CR-V (which split into "f", "150").
   */
  static words(text: string): Set<string> {
    const list = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const words = new Set(list);
    for (let i = 1; i < list.length; i++) words.add(list[i - 1] + list[i]);
    return words;
  }

  /** True when every part of a car field (e.g. "Grand Cherokee", "F-150") is among the words, or written as one word ("f150"). */
  static named(words: Set<string>, v: string | number | null): boolean {
    if (v == null || v === '') return false;
    const parts = String(v).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    return parts.length > 0 && (parts.every((p) => words.has(p)) || words.has(parts.join('')));
  }

  /**
   * The available car that best matches what the customer typed (e.g. "2022 Honda Civic EX").
   * Needs make and model, or model and year, to match; otherwise null.
   */
  async matchCar(projectId: string, text: string): Promise<Car | null> {
    const words = InventoryService.words(text);
    if (!words.size) return null;
    const has = (v: string | number | null) => InventoryService.named(words, v);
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
   * 2. else the car whose whole model they named ("the civic", "F150"), with the most other words in common
   *    (make, year, trim), preferring cars still for sale. A car that only shares part of its model name
   *    (Grand Cherokee for "Cherokee", F-150 for "F-250", Model 3 for "Model Y") is not the car they asked about;
   * 3. else, only when they named no car at all, the project's only car for sale (or only car).
   * A car they named that the project doesn't have gets no photos: better none than another car's.
   */
  async carForPhotos(projectId: string, text: string): Promise<Car | null> {
    const match = await this.matchCar(projectId, text);
    if (match) return match;
    const cars = await this.list(projectId);
    const words = InventoryService.words(text);
    const has = (v: string | number | null) => InventoryService.named(words, v);
    let best: { car: Car; score: number } | null = null;
    let tie = false;
    for (const c of cars) {
      if (c.stock_number && words.has(c.stock_number.toLowerCase())) return c;
      if (!has(c.model)) continue;
      const score = (has(c.make) ? 1 : 0) + (has(c.year) ? 1 : 0) + (has(c.trim) ? 1 : 0) + (c.available ? 0.5 : 0);
      if (!best || score > best.score) { best = { car: c, score }; tie = false; } else if (score === best.score) tie = true;
    }
    if (best) return tie ? null : best.car;
    if (text.trim()) return null;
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

  private async workspaceOfProject(projectId: string): Promise<string> {
    const [p] = await this.sql<{ workspace_id: string }[]>`select workspace_id from projects where id = ${projectId}`;
    if (!p) throw notFound('Project not found');
    return p.workspace_id;
  }

  /** Adds a car to a project and saves it in its workspace's library too. */
  async create(projectId: string, input: CarInput, createdBy: string | null = null): Promise<Car> {
    const fields: Record<string, unknown> = {};
    for (const f of FIELDS) if (input[f] !== undefined) fields[f] = input[f];
    const [lib] = await this.sql<LibraryCar[]>`insert into library_cars ${this.sql({ ...fields, workspace_id: await this.workspaceOfProject(projectId), created_by: createdBy })} returning *`;
    const [c] = await this.sql<Car[]>`insert into cars ${this.sql({ ...fields, project_id: projectId, library_car_id: lib.id })} returning *`;
    return c;
  }

  /** Edits a project car. Its library entry gets the same changes, so the library keeps the latest details. */
  async update(id: string, input: CarInput): Promise<Car> {
    const row: Record<string, unknown> = { updated_at: new Date() };
    for (const f of FIELDS) if (input[f] !== undefined) row[f] = input[f];
    const [c] = await this.sql<Car[]>`update cars set ${this.sql(row)} where id = ${id} returning *`;
    if (!c) throw notFound('Car not found');
    if (c.library_car_id) await this.sql`update library_cars set ${this.sql(row)} where id = ${c.library_car_id}`;
    return c;
  }

  /** Removes a car from its project. It stays in the library, photos included. */
  async remove(id: string) {
    for (const p of await this.photos(id)) await this.deletePhoto(p, false);
    await this.sql`delete from cars where id = ${id}`;
  }

  // ---- library ----

  /** Copies a new project photo into the car's library entry and links the two. */
  private async copyPhotoToLibrary(car: Car, p: CarPhoto): Promise<CarPhoto> {
    if (!car.library_car_id) return p;
    const stored = randomUUID();
    await mkdir(this.libDir(), { recursive: true });
    await copyFile(join(this.dir(car.project_id), `${p.stored_name}.jpg`), join(this.libDir(), `${stored}.jpg`));
    await copyFile(join(this.dir(car.project_id), `${p.stored_name}_t.jpg`), join(this.libDir(), `${stored}_t.jpg`));
    const [{ n }] = await this.sql<{ n: number }[]>`select count(*)::int as n from library_car_photos where library_car_id = ${car.library_car_id}`;
    const [lp] = await this.sql<LibraryPhoto[]>`insert into library_car_photos (library_car_id, file_name, stored_name, mime, size_bytes, width, height, position)
      values (${car.library_car_id}, ${p.file_name}, ${stored}, ${p.mime}, ${p.size_bytes}, ${p.width}, ${p.height}, ${n}) returning *`;
    const [linked] = await this.sql<CarPhoto[]>`update car_photos set library_photo_id = ${lp.id} where id = ${p.id} returning *`;
    return linked;
  }

  /**
   * The workspace's library, newest first. projectIds limits which projects are shown on each car.
   * everyCar (admins) shows the whole library; otherwise only cars in those projects or saved by this user.
   */
  async library(workspaceId: string, projectIds: string[], userId: string, everyCar: boolean): Promise<LibraryEntry[]> {
    const inProjects = this.sql`c.project_id = any(${projectIds}::uuid[])`;
    const cars = await this.sql<LibraryCar[]>`select * from library_cars l
      where l.workspace_id = ${workspaceId} ${everyCar ? this.sql`` : this.sql`and (l.created_by = ${userId}
        or exists (select 1 from cars c where c.library_car_id = l.id and ${inProjects}))`}
      order by l.created_at desc`;
    if (!cars.length) return [];
    const libIds = cars.map((c) => c.id);
    const photos = await this.sql<LibraryPhoto[]>`select * from library_car_photos where library_car_id in ${this.sql(libIds)} order by position, created_at`;
    const links = await this.sql<{ library_car_id: string; project_id: string; project_name: string; car_id: string }[]>`
      select c.library_car_id, c.project_id, p.name as project_name, c.id as car_id from cars c join projects p on p.id = c.project_id
      where c.library_car_id in ${this.sql(libIds)} and ${inProjects}
      order by p.name`;
    return cars.map((c) => ({
      ...c,
      photos: photos.filter((p) => p.library_car_id === c.id),
      projects: links.filter((l) => l.library_car_id === c.id).map(({ library_car_id: _, ...l }) => l),
    }));
  }

  async getLibraryCar(id: string): Promise<LibraryCar | null> {
    const [c] = await this.sql<LibraryCar[]>`select * from library_cars where id = ${id}`;
    return c ?? null;
  }

  async getLibraryPhoto(id: string): Promise<LibraryPhoto | null> {
    const [p] = await this.sql<LibraryPhoto[]>`select * from library_car_photos where id = ${id}`;
    return p ?? null;
  }

  readLibraryPhoto(p: LibraryPhoto, thumb = false): Promise<Buffer> {
    return readFile(join(this.libDir(), `${p.stored_name}${thumb ? '_t' : ''}.jpg`));
  }

  private async deleteLibraryPhoto(p: LibraryPhoto) {
    await this.sql`delete from library_car_photos where id = ${p.id}`;
    for (const f of [`${p.stored_name}.jpg`, `${p.stored_name}_t.jpg`]) await unlink(join(this.libDir(), f)).catch(() => {});
  }

  /** Projects a library car is in (all of them, for access checks). */
  async libraryCarProjects(id: string): Promise<string[]> {
    return (await this.sql<{ project_id: string }[]>`select distinct project_id from cars where library_car_id = ${id}`).map((r) => r.project_id);
  }

  /** Takes a car out of the library. Project cars that came from it stay as they are. */
  async removeFromLibrary(id: string) {
    const photos = await this.sql<LibraryPhoto[]>`select * from library_car_photos where library_car_id = ${id}`;
    for (const p of photos) await this.deleteLibraryPhoto(p);
    await this.sql`delete from library_cars where id = ${id}`;
  }

  /**
   * Adds a library car, with all its details and photos, to a project. A car the project already has from the
   * library is skipped (returns null).
   */
  async assign(libraryCarId: string, projectId: string): Promise<Car | null> {
    const lib = await this.getLibraryCar(libraryCarId);
    if (!lib) throw notFound('Car not found in the library');
    const [dupe] = await this.sql`select 1 from cars where project_id = ${projectId} and library_car_id = ${libraryCarId}`;
    if (dupe) return null;
    const row: Record<string, unknown> = { project_id: projectId, library_car_id: lib.id };
    for (const f of FIELDS) row[f] = lib[f];
    const [car] = await this.sql<Car[]>`insert into cars ${this.sql(row)} returning *`;
    const photos = await this.sql<LibraryPhoto[]>`select * from library_car_photos where library_car_id = ${lib.id} order by position, created_at`;
    await mkdir(this.dir(projectId), { recursive: true });
    for (const [i, lp] of photos.entries()) {
      const stored = randomUUID();
      try {
        await copyFile(join(this.libDir(), `${lp.stored_name}.jpg`), join(this.dir(projectId), `${stored}.jpg`));
        await copyFile(join(this.libDir(), `${lp.stored_name}_t.jpg`), join(this.dir(projectId), `${stored}_t.jpg`));
      } catch { continue; }
      await this.sql`insert into car_photos (car_id, project_id, file_name, stored_name, mime, size_bytes, width, height, position, library_photo_id)
        values (${car.id}, ${projectId}, ${lp.file_name}, ${stored}, ${lp.mime}, ${lp.size_bytes}, ${lp.width}, ${lp.height}, ${i}, ${lp.id})`;
    }
    return car;
  }

  /** One time, on the first start after the library was added: saves every existing project car in the library. */
  async backfillLibrary(): Promise<number> {
    const [done] = await this.sql`select 1 from crm_settings where key = 'library_backfilled'`;
    if (done) return 0;
    const cars = await this.sql<Car[]>`select * from cars where library_car_id is null order by updated_at`;
    for (const car of cars) {
      const fields: Record<string, unknown> = { workspace_id: await this.workspaceOfProject(car.project_id) };
      for (const f of FIELDS) fields[f] = car[f];
      const [lib] = await this.sql<LibraryCar[]>`insert into library_cars ${this.sql(fields)} returning *`;
      const [linked] = await this.sql<Car[]>`update cars set library_car_id = ${lib.id} where id = ${car.id} returning *`;
      for (const p of await this.photos(car.id)) await this.copyPhotoToLibrary(linked, p).catch(() => p);
    }
    await this.sql`insert into crm_settings (key, value) values ('library_backfilled', 'true') on conflict (key) do nothing`;
    return cars.length;
  }

  /** Every known detail of one car, one per line, for the AI. */
  static fullDetails(c: Car): string {
    const rows: [string, unknown][] = [
      ['Car', [c.year, c.make, c.model, c.trim].filter(Boolean).join(' ')], ['Available', c.available ? 'yes' : 'no'],
      ['Price', c.price ? `$${Number(c.price).toLocaleString('en-US')}` : ''], ['Mileage', c.mileage != null ? `${c.mileage.toLocaleString('en-US')} miles` : ''],
      ['Exterior color', c.color], ['Interior color', c.interior_color], ['Engine', c.engine], ['Transmission', c.transmission],
      ['Drivetrain', c.drivetrain], ['Stock number', c.stock_number], ['VIN', c.vin], ['Listing', c.listing_url], ['Location', c.location],
      ['Condition', c.condition], ['History', c.history], ['Details', c.details], ['Warranty', c.warranty],
      ['Equipment', EQUIPMENT.filter(([k]) => c[k]).map(([, label]) => label).join(', ')], ['Notes', c.notes],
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
