import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export interface Registration {
  name: string;
  email: string;
  phone: string;
  city: string;
  age: number;
}
export interface CaptureRecord {
  source?: 'camera' | 'tablet';
  id: string;
  filename: string;
  style: string;
  createdAt: number;
  recorded: boolean;
  registrationComplete: boolean;
  name: string;
  email: string;
  phone: string;
  city: string;
  age: number | null;
  rawPath?: string;
  renderStatus: 'waiting' | 'pending' | 'rendering' | 'ready' | 'failed';
}

export function validateRegistration(input: Record<string, unknown>): Registration {
  const name = String(input.name ?? '').trim();
  const email = String(input.email ?? '').trim();
  const phone = String(input.phone ?? '').trim();
  const city = String(input.city ?? '').trim();
  const age = Number(input.age);
  if (!name || name.length > 60) throw new Error('Please enter your name (up to 60 characters).');
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw new Error('Please enter a valid email address.');
  const digits = phone.replace(/\D/g, '');
  if (!/^\+?[\d\s().-]+$/.test(phone) || digits.length < 7 || digits.length > 15 || phone.length > 32) throw new Error('Please enter a valid phone number.');
  if (!city || city.length > 80) throw new Error('Please enter your city (up to 80 characters).');
  if (!Number.isInteger(age) || age < 1 || age > 120) throw new Error('Please enter an age between 1 and 120.');
  return { name, email, phone, city, age };
}

/** Durable link between one recording, its registration, and its output file. */
export class CaptureStore {
  private records: CaptureRecord[];
  constructor(private file: string) {
    this.records = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    if (!Array.isArray(this.records)) throw new Error('Invalid capture registry; preserve it for recovery.');
  }
  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.records, null, 2));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }
  get(id: string): CaptureRecord | undefined { return this.records.find(record => record.id === id); }
  all(): readonly CaptureRecord[] { return this.records; }
  create(style: string, source?: 'camera' | 'tablet'): CaptureRecord {
    const id = randomUUID();
    const record: CaptureRecord = { id, filename: `capture_${id}.mp4`, style, source, createdAt: Date.now(), recorded: false, registrationComplete: false, name: '', email: '', phone: '', city: '', age: null, renderStatus: 'waiting' };
    this.records.push(record); this.save(); return record;
  }
  private require(id: string): CaptureRecord {
    const record = this.get(id);
    if (!record) throw new Error('This recording was not found.');
    return record;
  }
  captured(id: string, rawPath: string): CaptureRecord {
    const record = this.require(id);
    Object.assign(record, { recorded: true, rawPath, renderStatus: 'pending' }); this.save(); return record;
  }
  register(id: string, details: Registration): CaptureRecord {
    const record = this.require(id);
    if (!record.recorded) throw new Error('Please finish recording before registering.');
    if (!record.registrationComplete) { Object.assign(record, details, { registrationComplete: true }); this.save(); }
    return record;
  }
  rendering(id: string) { this.require(id).renderStatus = 'rendering'; this.save(); }
  rendered(id: string) { this.require(id).renderStatus = 'ready'; this.save(); }
  failed(id: string) { this.require(id).renderStatus = 'failed'; this.save(); }
}
