import { z } from 'zod';
import type { Sql } from '../db.js';

/**
 * The one date filter every page uses ("Today", "Last 24 hours", ... "All time").
 * The web app has the same list in web/src/lib/period.ts: change both together.
 */
export const PERIODS = ['today', '1', '3', '7', '30', '90', 'all'] as const;
export type Period = (typeof PERIODS)[number];
export const periodSchema = z.enum(PERIODS);

/** What a metrics query groups by. Per project there is also a row for all projects together, with project_id null. */
export type MetricsBy = 'project' | 'user';

/** "Today" starts at midnight US Eastern. */
export const BUSINESS_TZ = 'America/New_York';

/**
 * When the period starts. 'all' is the beginning of time; a number of days counts back from now (1 = last 24 hours).
 * Any number of days is allowed here for the AI helper, which can ask for "the last 14 days".
 */
export async function periodSince(sql: Sql, period: Period | number): Promise<Date> {
  if (period === 'all') return new Date(0);
  if (period === 'today') {
    const [{ t }] = await sql<{ t: Date }[]>`select ((now() at time zone ${BUSINESS_TZ})::date::timestamp at time zone ${BUSINESS_TZ}) as t`;
    return t;
  }
  return new Date(Date.now() - Number(period) * 86_400_000);
}
