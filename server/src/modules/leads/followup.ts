import { BUSINESS_TZ } from '../../shared/period.js';

/** The rules of the Follow-up list (Leads > stage filter > Follow-up): who is due today, and how urgent. Plain functions, no database. */

/** Followed up this many times: leave the lead alone. */
export const MAX_FOLLOWUPS = 3;
/** A lead nobody planned anything for drops off this many days after its latest inquiry (potential leads stay). */
export const FRESH_DAYS = 14;
/** A lead without a phone number gets a follow-up email this many days after our last email. */
export const EMAIL_EVERY_DAYS = 2;

const DAY = 86_400_000;
const dayFormat = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
/** The US Eastern day of a moment, 'YYYY-MM-DD'. */
export const dayOf = (d: Date) => dayFormat.format(d);
const addDays = (day: string, n: number) => new Date(Date.parse(day) + n * DAY).toISOString().slice(0, 10);

const plain = (text: string) => text.toLowerCase().replace(/[’`]/g, "'");
const NOT_BEFORE = /(?:\b(?:not|never|dont|doesnt|didnt|cant|wont|without)\b|n't\b)(?:\s+\w+)?\s*$|\bno\s+(?:a\s+)?$/;
const LEAVE_OUT = [
  /(?<![\d$,]|\$ |\d\.|\d{3}\)?[\s.-])407(?!\d|,\d{3}|\.\d{1,2}(?!\d))/g, // the number itself or a 407 phone, not $407 or 1407
  /\b(?:wanna(?:\s+to)?|want(?:s|ed|ing)?\s*(?:to|2)|like\s+to)\s+come\b/g,
  /\bfull[\s-]*loans?\b/g,
];

const OTHER_PLACE = '(?:elsewhere|somewhere else|(?:from |at |with )?(?:another|a different|other) (?:dealer(?:ship)?|place|seller))';
const NOT_BUYING = [
  // "not interested in financing" is about the financing, not the car
  /\b(?:not|no longer|isn't|isnt|wasn't|wasnt|ain't) (?:really |very |that )?interested\b(?! in (?:a |an |the |our |any )?(?:trad|financ|loan|leas|warrant|deliver|shipp))/g,
  /\blost interest\b/g,
  new RegExp(`\\b(?:bought|purchased|got|found)(?: (?:a|an|the|his|her|their|another|one|it|car|truck|suv|vehicle)){0,2} ${OTHER_PLACE}\\b`, 'g'),
  /\balready (?:bought|purchased)\b(?!.*\bfrom us\b)/g,
  /\bwrong (?:number|phone|person)\b/g,
];

const says = (text: string, phrases: RegExp[]) => plain(text).split(/[,;.!?\n]+(?!\d)/).some((part) => phrases.some((re) =>
  [...part.matchAll(re)].some((m) => !NOT_BEFORE.test(part.slice(0, m.index)))));
/** A comment says 407, wanna come or full loan ("doesn't want to come" and "no full loan" don't count). */
export const leaveOut = (text: string) => says(text, LEAVE_OUT);
/** A comment says they are not interested, bought elsewhere, or the number is wrong. */
export const notBuying = (text: string) => says(text, NOT_BUYING);

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const PAST = /\b(?:called|spoke|talked|texted|emailed|sent|left|tried|last|yesterday|was|came|visited)\b/;
const AHEAD = /\b(?:call|text|email|follow|wants?|will|until|till|after|next|try|ready|available|free|off|said|says|asked)\b/;

/** The day a comment asks for ("call back Friday", "tomorrow", "in 3 days", "1/15"), counted from the day it was written; null if none. */
export function dayAsked(text: string, written: Date): string | null {
  const from = dayOf(written);
  for (const part of plain(text).split(/[,;.!?\n]+/)) {
    // "Called Monday" tells what happened; "called, wants Monday" and "said call Monday" ask for something
    if (PAST.test(part) && !AHEAD.test(part)) continue;
    if (/\b(?:today|tonight|this (?:afternoon|evening))\b/.test(part)) { if (AHEAD.test(part)) return from; continue; } // not "no answer today"
    if (/\b(?:tomorrow|tmrw|tmr|tomorow)\b/.test(part)) return addDays(from, 1);
    const within = /\bin (?:(\d{1,2})|a|an|one|two|three|a couple(?: of)?) (day|week|month)s?\b/.exec(part);
    if (within) {
      const word = within[0].split(' ')[1];
      const n = within[1] ? Number(within[1]) : word === 'two' || / couple/.test(within[0]) ? 2 : word === 'three' ? 3 : 1;
      return addDays(from, n * { day: 1, week: 7, month: 30 }[within[2] as 'day' | 'week' | 'month']);
    }
    const date = /(?<![\d/$])(\d{1,2})\/(\d{1,2})(?:\/(?:20)?\d{2})?(?![\d/])/.exec(part);
    if (date && +date[1] >= 1 && +date[1] <= 12 && +date[2] >= 1 && +date[2] <= 31) {
      const day = (year: number) => `${year}-${date[1].padStart(2, '0')}-${date[2].padStart(2, '0')}`;
      const year = Number(from.slice(0, 4)), next = day(year) >= from ? day(year) : day(year + 1);
      // further away than this it is more likely something else, like a date already past
      if (!Number.isNaN(Date.parse(next)) && Date.parse(next) - Date.parse(from) <= 90 * DAY) return next;
    }
    const name = /(?<!last )\b(sun|mon|tue|wed|thu|fri|sat)(?:day|s|sday|nesday|r|rs|rsday|urday)?\b/.exec(part);
    const today = new Date(from).getUTCDay();
    if (name) return addDays(from, (WEEKDAYS.indexOf(name[1]) - today + 7) % 7 || 7);
    if (/\bnext week\b/.test(part)) return addDays(from, (8 - today) % 7 || 7);
  }
  return null;
}

const URGENT = /\b(?:asap|urgent(?:ly)?|hot|ready|call (?:me )?back|callback|(?:very|really) interested|wants? (?:a |the )?(?:price|quote|numbers|call|offer|deal|to buy))\b/g;
/** A comment that makes a lead more urgent: "ready to buy", "call back", "wants a quote", "ASAP"... */
export function soundsUrgent(text: string): boolean {
  const t = plain(text);
  return [...t.matchAll(URGENT)].some((m) => !NOT_BEFORE.test(t.slice(0, m.index)));
}

export interface FollowUpFacts {
  email: string | null; phone: string | null;
  status: string; created_at: Date; returned_at: Date | null; followup_off_on: string | null;
  /** Soonest open to-do. */ next_due: string | null;
  /** Latest inquiry. */ asked_at: Date | null;
  /** Every comment and filled day note. */ notes: { text: string; at: Date | null; day: boolean }[];
  /** Emails and texts sent, and calls made. */ out: Date[]; /** Latest call from them that we answered. */ spoke_at: Date | null;
  /** Latest email, text or missed call from the customer. */ in_at: Date | null;
}
export interface FollowUp { /** 0 is most urgent */ level: 0 | 1 | 2 | 3; reason: string; /** follow-ups done */ done: number }

/** We can only email this lead, and our last email is too fresh for another one. */
const emailTooSoon = (last: number, today: string) => addDays(dayOf(new Date(last)), EMAIL_EVERY_DAYS) > today;

const shortDay = (day: string) => new Date(day).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

/** Whether a lead needs a follow-up today, and why; null if not. */
export function followUp(l: FollowUpFacts, now = new Date()): (FollowUp & { sort: number }) | null {
  const today = dayOf(now);
  const back = !!l.returned_at;
  if (l.followup_off_on === today || l.status === 'lost' || (l.status === 'sold' && !back)) return null;
  if (l.notes.some((n) => leaveOut(n.text))) return null;

  // Follow-ups since the latest inquiry: filled day notes, or days we wrote or called after the first contact, whichever is more.
  const since = Math.max(+l.created_at, +(l.asked_at ?? 0));
  // A new request after "not interested" or "bought elsewhere" means they are buying again.
  if (l.notes.some((n) => (!n.at || +n.at >= since) && notBuying(n.text))) return null;
  const out = l.out.filter((d) => +d >= since);
  const dayNotes = l.notes.filter((n) => n.day && (!n.at || +n.at >= since));
  const done = Math.max(dayNotes.length, new Set(out.map(dayOf)).size - 1, 0);
  if (done >= MAX_FOLLOWUPS) return null;

  const dated = l.notes.filter((n) => n.at).sort((a, b) => +b.at! - +a.at!);
  const lastNote = dated[0], lastOut = Math.max(0, ...l.out.map(Number));
  const touched = Math.max(lastOut, +(lastNote?.at ?? 0), +(l.spoke_at ?? 0));
  // Something nobody picked up for this long is no longer about today.
  const recent = (at: number) => l.status === 'potential' || Date.parse(today) - Date.parse(dayOf(new Date(at))) <= FRESH_DAYS * DAY;

  const wrote = Math.max(+(l.in_at ?? 0), back ? +l.returned_at! : 0);
  if (wrote > touched && recent(wrote)) return { level: 0, reason: back && wrote === +l.returned_at! ? 'Asked again' : 'Waiting for your answer', done, sort: wrote };

  if (l.next_due && l.next_due <= today) {
    return { level: 1, reason: l.next_due < today ? `To-do overdue since ${shortDay(l.next_due)}` : 'To-do due today', done, sort: Date.parse(l.next_due) };
  }
  const asked = lastNote ? dayAsked(lastNote.text, lastNote.at!) : null;
  if (asked) {
    if (asked > today) return null; // comes back on that day
    if (recent(Date.parse(`${asked}T12:00Z`)) && (lastOut < +lastNote.at! || dayOf(new Date(lastOut)) < asked)) {
      return { level: 1, reason: asked < today ? `Comment said ${shortDay(asked)}` : 'Comment says today', done, sort: Date.parse(asked) };
    }
  }

  if (l.status === 'deal' || l.status === 'sold') return null; // in progress: only when something is due
  if (dayOf(new Date(since)) === today || dayOf(new Date(touched)) === today) return null; // came in, or was worked on, today
  if (!recent(since)) return null;
  if (!l.phone && l.email && lastOut && emailTooSoon(lastOut, today)) return null;
  const next = `Follow-up ${done + 1} of ${MAX_FOLLOWUPS}`;
  if (lastNote && soundsUrgent(lastNote.text)) return { level: 2, reason: `${next}, urgent comment`, done, sort: +lastNote.at! };
  return { level: 3, reason: next, done, sort: done * 1e14 - since };
}

/**
 * Whether a lead we can only email (no phone number) is due a follow-up email: 2 days (US Eastern dates) after our last
 * email, while they have not answered. The same comments that keep a lead off the Follow-up list stop it, and so do 3
 * follow-ups since the customer last wrote.
 */
export function emailFollowUpDue(l: FollowUpFacts, now = new Date()): boolean {
  const today = dayOf(now);
  if (!l.email || l.phone || !['new', 'working', 'potential'].includes(l.status) || l.returned_at || l.followup_off_on === today) return false;
  const lastOut = Math.max(0, ...l.out.map(Number));
  const asked = Math.max(+l.created_at, +(l.asked_at ?? 0)), wrote = Math.max(asked, +(l.in_at ?? 0));
  if (lastOut <= wrote || emailTooSoon(lastOut, today)) return false; // never emailed, waiting for our answer, or too soon
  if (l.status !== 'potential' && Date.parse(today) - Date.parse(dayOf(new Date(lastOut))) > FRESH_DAYS * DAY) return false;
  if (l.notes.some((n) => leaveOut(n.text) || ((!n.at || +n.at >= asked) && notBuying(n.text)))) return false;
  const days = new Set(l.out.filter((d) => +d >= wrote).map(dayOf)).size;
  const dayNotes = l.notes.filter((n) => n.day && (!n.at || +n.at >= wrote)).length;
  if (Math.max(days - 1, dayNotes) >= MAX_FOLLOWUPS) return false;
  const newest = l.notes.filter((n) => n.at).sort((a, b) => +b.at! - +a.at!)[0];
  const day = newest ? dayAsked(newest.text, newest.at!) : null;
  return !day || day <= today; // a comment that names a later day waits for it
}
