import { Inject, Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { config } from '../config';
import { DB, type Db } from '../db/db.module';
import { systemSettings } from '../db/schema';

const KEY = 'demo_clock_offset_ms';

/**
 * Business "now". In demo mode an offset stored in the database lets a
 * presenter jump forward (to make a reminder or due date arrive) without
 * touching the machine clock. Both the API and the worker read the same
 * offset, so they agree on what time it is. In production the offset is
 * always zero.
 */
@Injectable()
export class ClockService {
  private offsetMs = 0;
  private loadedAt = 0;

  constructor(@Inject(DB) private readonly db: Db) {}

  /** Synchronous now using the last loaded offset. Call `refresh()` at request/job boundaries. */
  now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }

  get offset(): number {
    return this.offsetMs;
  }

  async refresh(force = false): Promise<Date> {
    if (!config().demoMode) {
      this.offsetMs = 0;
      return this.now();
    }
    if (force || Date.now() - this.loadedAt > 1000) {
      const [row] = await this.db.select().from(systemSettings).where(eq(systemSettings.key, KEY));
      this.offsetMs = typeof row?.value === 'number' ? row.value : 0;
      this.loadedAt = Date.now();
    }
    return this.now();
  }

  async setOffset(ms: number): Promise<void> {
    if (!config().demoMode) throw new Error('Demo clock is only available in demo mode');
    await this.db
      .insert(systemSettings)
      .values({ key: KEY, value: ms })
      .onConflictDoUpdate({ target: systemSettings.key, set: { value: ms, updatedAt: new Date() } });
    this.offsetMs = ms;
    this.loadedAt = Date.now();
  }
}
