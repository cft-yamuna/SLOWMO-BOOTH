import fs from 'node:fs';
import path from 'node:path';

export interface DeliveryInput {
  captureId?: string;
  phone?: string;
  city?: string;
  age?: number | null;
  registrationComplete?: boolean;
  readyForUpload?: boolean;
  filename: string;
  name: string;
  email: string;
  style: string | null;
  createdAt: number;
  shareUrl?: string;
}
interface Job extends DeliveryInput { attempts: number; nextAttemptAt: number; done: boolean; revision: number }
interface Effects {
  upload: (job: DeliveryInput) => Promise<string | null>;
  sync: (job: DeliveryInput) => Promise<boolean>;
  notify: (job: DeliveryInput) => void;
}

/** Uncapped disk queue, independent of the gallery's display limit. */
export class DeliveryQueue {
  private list: Job[];
  private running = false;

  constructor(private file: string, private effects: Effects) {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(parsed)) throw new Error('Invalid delivery queue; preserve the file for recovery.');
      this.list = parsed.map(job => ({ ...job, revision: job.revision ?? 0 }));
    } else this.list = [];
  }

  jobs(): readonly Job[] { return this.list; }

  replayReady(): void {
    for (const job of this.list) if (job.shareUrl) this.effects.notify(job);
  }

  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.list, null, 2));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }

  enqueue(input: DeliveryInput) {
    if (this.list.some(job => job.filename === input.filename)) return;
    this.list.push({ ...input, attempts: 0, nextAttemptAt: 0, done: false, revision: 0 });
    this.save();
  }

  update(filename: string, patch: Partial<Omit<DeliveryInput, 'filename'>>): void {
    const job = this.list.find(j => j.filename === filename);
    if (!job) throw new Error('Delivery job not found');
    if (!Object.entries(patch).some(([key, value]) => job[key as keyof DeliveryInput] !== value)) return;
    Object.assign(job, patch, { revision: job.revision + 1, done: false, nextAttemptAt: 0 });
    this.save();
  }

  retry(filename: string): boolean {
    const job = this.list.find(j => j.filename === filename);
    if (!job) return false;
    job.done = false;
    job.nextAttemptAt = 0;
    job.revision++;
    this.save();
    return true;
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.running) return;
    const job = this.list.find(j => !j.done && j.nextAttemptAt <= now);
    if (!job) return;
    this.running = true;
    try {
      // Register metadata before the upload, so the dashboard can show it pending.
      if (!job.shareUrl) {
        const revision = job.revision;
        const synced = await this.effects.sync({ ...job }).catch(() => false);
        if (job.readyForUpload === false) {
          if (!synced) throw new Error('Guest details are waiting to sync');
          job.done = revision === job.revision;
          this.save();
          return;
        }
        const url = await this.effects.upload({ ...job });
        if (!url) throw new Error('Upload is waiting for a connection');
        job.shareUrl = url;
        this.save();
      }
      this.effects.notify({ ...job });
      const revision = job.revision;
      if (!await this.effects.sync({ ...job })) throw new Error('Guest details are waiting to sync');
      job.done = revision === job.revision;
      this.save();
    } catch (error) {
      job.attempts++;
      job.nextAttemptAt = now + Math.min(300_000, 5000 * 2 ** Math.min(job.attempts, 6));
      this.save();
      console.warn(`[delivery] ${job.filename}: ${(error as Error).message}; will retry`);
    } finally {
      this.running = false;
    }
  }
}
