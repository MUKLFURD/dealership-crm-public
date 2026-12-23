import type { Sql } from '../../db.js';
import type { SecretBox } from '../../shared/crypto.js';
import type { CoreService, User } from '../core/service.js';
import { workspaceOf } from '../core/service.js';
import { badRequest, forbidden, notFound } from '../../shared/errors.js';
import { areaInfo } from '../../shared/areaCodes.js';
import { normalizePhone, toE164, formatPhone } from '../../shared/phone.js';
import { Twilio, TwilioError, voiceToken, type PhoneFetch } from './twilio.js';

export type ConnectionKind = 'twilio' | 'sip';
export interface Connection {
  id: string; workspace_id: string; kind: ConnectionKind; label: string;
  account_sid: string | null; auth_token_enc: string | null; api_key_sid: string | null; api_key_secret_enc: string | null; app_sid: string | null;
  texts_checked_at: Date | null; created_at: Date;
  sip_server: string | null; sip_domain: string | null; sip_proxy: string; sip_username: string; sip_login: string; sip_password_enc: string | null;
  sip_transport: 'udp' | 'tcp' | 'tls'; sip_dial_as: '1' | '+1' | '10'; sip_prefix: string;
}
/** A SIP account, with the same fields as in MicroSIP. */
export interface SipAccount {
  server: string; proxy: string; username: string; domain: string; login: string; password: string;
  transport: Connection['sip_transport']; dialAs: Connection['sip_dial_as']; prefix: string;
}
export interface OpenHours { on: boolean; from: string; to: string }
export interface PhoneNumber {
  id: string; connection_id: string; project_id: string | null; phone: string; label: string; provider_sid: string | null;
  previous: Record<string, string> | null;
  record: boolean; notice: boolean; ring_rule: 'owner' | 'all'; ring_seconds: number; hours: OpenHours[] | null; time_zone: string;
  /** joined in */
  kind: ConnectionKind; users: string[];
}
export interface NumberSettings {
  label?: string; record?: boolean; notice?: boolean; ring_rule?: 'owner' | 'all'; ring_seconds?: number; hours?: OpenHours[] | null; time_zone?: string;
}
export interface NewNumber { projectId: string; label: string; userIds: string[] }

/** +15551234567 for US numbers typed any way, or an international number typed with a +. */
export function parsePhone(input: string): string | null {
  const us = normalizePhone(input);
  if (us && !/^\s*\+(?!1)/.test(input)) return toE164(us);
  const digits = input.replace(/\D/g, '');
  return input.trim().startsWith('+') && digits.length >= 8 && digits.length <= 15 ? `+${digits}` : null;
}
/** (555) 123-4567 for US numbers, anything else as it is. */
export const showPhone = (e164: string) => (/^\+1\d{10}$/.test(e164) ? formatPhone(e164.slice(2)) : e164);

/** What a number is set to at Twilio, as Twilio's API spells it when reading and when writing. */
const SETUP: [string, string][] = [
  ['voice_url', 'VoiceUrl'], ['voice_method', 'VoiceMethod'], ['voice_fallback_url', 'VoiceFallbackUrl'], ['voice_application_sid', 'VoiceApplicationSid'],
  ['trunk_sid', 'TrunkSid'], ['sms_url', 'SmsUrl'], ['sms_method', 'SmsMethod'], ['sms_fallback_url', 'SmsFallbackUrl'], ['sms_application_sid', 'SmsApplicationSid'],
  ['status_callback', 'StatusCallback'], ['status_callback_method', 'StatusCallbackMethod'],
];

/** The phone accounts of each workspace and the numbers on them. */
export class PhoneAccounts {
  constructor(private sql: Sql, private box: SecretBox, private core: CoreService, private fetch: PhoneFetch, private publicUrl: string) {}

  hook(name: string, query: Record<string, string | number> = {}) {
    const q = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
    return `${this.publicUrl}/api/phone/hooks/${name}${q.size ? `?${q}` : ''}`;
  }

  // ---- connections ----
  async connections(workspaceId: string): Promise<Connection[]> {
    return this.sql<Connection[]>`select * from phone_connections where workspace_id = ${workspaceId} order by created_at`;
  }
  async connection(id: string): Promise<Connection> {
    const [c] = await this.sql<Connection[]>`select * from phone_connections where id = ${id}`;
    if (!c) throw notFound('Phone connection not found');
    return c;
  }
  async managedConnection(admin: User, id: string): Promise<Connection> {
    const c = await this.connection(id);
    if (c.workspace_id !== workspaceOf(admin)) throw notFound('Phone connection not found');
    return c;
  }
  async twilioConnections(): Promise<Connection[]> { return this.sql<Connection[]>`select * from phone_connections where kind = 'twilio'`; }
  /** The auth token webhooks from this Twilio account are signed with. */
  async tokensFor(accountSid: string): Promise<string[]> {
    const rows = await this.sql<{ auth_token_enc: string }[]>`select auth_token_enc from phone_connections where account_sid = ${accountSid}`;
    return [...new Set(rows.map((r) => this.box.decrypt(r.auth_token_enc)))];
  }

  client(c: Connection): Twilio {
    if (c.kind !== 'twilio') throw badRequest('This only works with a Twilio connection');
    return new Twilio({ accountSid: c.account_sid!, authToken: this.box.decrypt(c.auth_token_enc!) }, this.fetch);
  }

  /** Checks the login, then sets up in Twilio what the CRM needs for calls in the browser: an API key and a TwiML app. */
  async connectTwilio(admin: User, input: { label: string; accountSid: string; authToken: string }): Promise<Connection> {
    const api = new Twilio({ accountSid: input.accountSid, authToken: input.authToken }, this.fetch);
    const account = await api.request('GET', '.json').catch((e) => {
      if (e instanceof TwilioError && (e.status === 401 || e.status === 404)) throw badRequest('Twilio did not accept the Account SID and Auth Token. Copy both again from the Twilio Console home page.');
      throw e;
    });
    if (account.status && account.status !== 'active') throw badRequest(`This Twilio account is ${account.status}. Open Twilio to fix that first.`);
    const key = await api.request('POST', '/Keys.json', { FriendlyName: 'Dealership CRM' });
    const app = await api.request('POST', '/Applications.json', { FriendlyName: 'Dealership CRM', VoiceUrl: this.hook('voice/browser'), VoiceMethod: 'POST' });
    const [c] = await this.sql<Connection[]>`insert into phone_connections
      (workspace_id, kind, label, account_sid, auth_token_enc, api_key_sid, api_key_secret_enc, app_sid, created_by)
      values (${workspaceOf(admin)}, 'twilio', ${input.label.trim() || account.friendly_name || 'Twilio'}, ${input.accountSid}, ${this.box.encrypt(input.authToken)},
        ${key.sid}, ${this.box.encrypt(key.secret)}, ${app.sid}, ${admin.id}) returning *`;
    return c;
  }

  async connectSip(admin: User, i: SipAccount & { label: string }): Promise<Connection> {
    const [c] = await this.sql<Connection[]>`insert into phone_connections
      (workspace_id, kind, label, sip_server, sip_proxy, sip_username, sip_domain, sip_login, sip_password_enc, sip_transport, sip_dial_as, sip_prefix, created_by)
      values (${workspaceOf(admin)}, 'sip', ${i.label.trim() || i.server}, ${i.server}, ${i.proxy}, ${i.username}, ${i.domain || i.server}, ${i.login}, ${this.box.encrypt(i.password)},
        ${i.transport}, ${i.dialAs}, ${i.prefix}, ${admin.id}) returning *`;
    return c;
  }

  async updateConnection(admin: User, id: string, p: { label?: string; authToken?: string; sip?: Partial<SipAccount> }): Promise<Connection> {
    const c = await this.managedConnection(admin, id);
    if (p.authToken) {
      if (c.kind !== 'twilio') throw badRequest('Only Twilio connections have an Auth Token');
      await new Twilio({ accountSid: c.account_sid!, authToken: p.authToken }, this.fetch).request('GET', '.json');
      await this.sql`update phone_connections set auth_token_enc = ${this.box.encrypt(p.authToken)} where id = ${id}`;
    }
    if (p.sip && c.kind === 'sip') {
      const i = p.sip, server = i.server ?? c.sip_server!;
      await this.sql`update phone_connections set sip_server = ${server}, sip_proxy = ${i.proxy ?? c.sip_proxy}, sip_username = ${i.username ?? c.sip_username},
        sip_domain = ${(i.domain ?? c.sip_domain) || server}, sip_login = ${i.login ?? c.sip_login}, sip_password_enc = ${i.password ? this.box.encrypt(i.password) : c.sip_password_enc},
        sip_transport = ${i.transport ?? c.sip_transport}, sip_dial_as = ${i.dialAs ?? c.sip_dial_as}, sip_prefix = ${i.prefix ?? c.sip_prefix} where id = ${id}`;
    }
    await this.sql`update phone_connections set label = ${p.label?.trim() || c.label} where id = ${id}`;
    return this.connection(id);
  }

  /** Puts every number back to how it was set up before, and takes the CRM's key and app out of Twilio. */
  async disconnect(admin: User, id: string) {
    const c = await this.managedConnection(admin, id);
    for (const n of await this.numbersOf(id)) await this.giveBack(c, n);
    if (c.kind === 'twilio') {
      const api = this.client(c);
      await api.request('DELETE', `/Applications/${c.app_sid}.json`).catch(() => {});
      await api.request('DELETE', `/Keys/${c.api_key_sid}.json`).catch(() => {});
    }
    await this.sql`delete from phone_connections where id = ${id}`;
  }

  /** A pass for one person's browser to make and answer calls on this connection. */
  browserPass(c: Connection, userId: string): string {
    return voiceToken({ accountSid: c.account_sid!, keySid: c.api_key_sid!, keySecret: this.box.decrypt(c.api_key_secret_enc!), appSid: c.app_sid!, identity: identityOf(userId) });
  }

  // ---- numbers ----
  private get select() {
    return this.sql`select n.*, c.kind, coalesce((select array_agg(u.user_id) from phone_number_users u where u.number_id = n.id), '{}') as users
      from phone_numbers n join phone_connections c on c.id = n.connection_id`;
  }
  async numbersOf(connectionId: string): Promise<PhoneNumber[]> {
    return this.sql<PhoneNumber[]>`${this.select} where n.connection_id = ${connectionId} order by n.created_at`;
  }
  async numbersInWorkspace(workspaceId: string): Promise<PhoneNumber[]> {
    return this.sql<PhoneNumber[]>`${this.select} where c.workspace_id = ${workspaceId} order by n.created_at`;
  }
  async numbersInProject(projectId: string): Promise<PhoneNumber[]> {
    return this.sql<PhoneNumber[]>`${this.select} where n.project_id = ${projectId} order by n.created_at`;
  }
  async number(id: string): Promise<PhoneNumber | null> {
    const [n] = await this.sql<PhoneNumber[]>`${this.select} where n.id = ${id}`;
    return n ?? null;
  }
  /** Our number that this Twilio account was called or texted on. */
  async numberAt(accountSid: string, phone: string): Promise<PhoneNumber | null> {
    const [n] = await this.sql<PhoneNumber[]>`${this.select} where c.account_sid = ${accountSid} and n.phone = ${phone} order by n.created_at limit 1`;
    return n ?? null;
  }
  /** Every SIP account of every workspace that is filled in, with its password: the phone system signs in to all of them. */
  async sipConnections(): Promise<(Connection & { password: string })[]> {
    const rows = await this.sql<Connection[]>`select * from phone_connections where kind = 'sip' and sip_username <> '' and sip_password_enc is not null order by created_at`;
    return rows.map((c) => ({ ...c, password: this.box.decrypt(c.sip_password_enc!) }));
  }
  /**
   * Our number that a call on this SIP account is for. called: what the provider put in the request, a phone number or the username.
   * A provider that does not say on which account it calls can only be told apart by that, so accounts at the same server count too.
   */
  async sipNumber(connectionId: string, called: string[]): Promise<PhoneNumber | null> {
    const rows = await this.sql<(PhoneNumber & { sip_username: string })[]>`select n.*, c.kind, c.sip_username, '{}'::uuid[] as users from phone_numbers n
      join phone_connections c on c.id = n.connection_id
      where c.kind = 'sip' and c.sip_server = (select sip_server from phone_connections where id = ${connectionId}) order by (c.id = ${connectionId}) desc, n.created_at`;
    // the first one first: the username is often the main number, also on a call to another number of the account
    const n = called.map(parsePhone).map((p) => rows.find((x) => x.phone === p)).find((x) => x) ?? rows.find((x) => called.includes(x.sip_username)) ?? rows.find((x) => x.connection_id === connectionId);
    return n ? this.number(n.id) : null;
  }

  /** Can this person call, text and answer with this number? */
  async usable(user: User, numberId: string): Promise<PhoneNumber> {
    const n = await this.number(numberId);
    if (!n?.project_id) throw notFound('Phone number not found');
    await this.core.assertProjectAccess(user, n.project_id);
    if (user.role !== 'admin' && !n.users.includes(user.id)) throw forbidden('This number is not assigned to you');
    return n;
  }
  private async managedNumber(admin: User, id: string): Promise<{ n: PhoneNumber; c: Connection }> {
    const n = await this.number(id);
    if (!n) throw notFound('Phone number not found');
    return { n, c: await this.managedConnection(admin, n.connection_id) };
  }

  /** Every number in the Twilio account, and which ones are in the CRM already. */
  async twilioNumbers(admin: User, connectionId: string) {
    const c = await this.managedConnection(admin, connectionId);
    const list = await this.client(c).request('GET', '/IncomingPhoneNumbers.json', { PageSize: 200 });
    const here = await this.sql<{ provider_sid: string; connection_id: string }[]>`select provider_sid, connection_id from phone_numbers where provider_sid is not null`;
    return (list.incoming_phone_numbers as any[]).map((x) => ({
      sid: x.sid as string, phone: x.phone_number as string, name: x.friendly_name as string,
      canText: !!x.capabilities?.sms, inCrm: here.some((h) => h.provider_sid === x.sid),
      /** where its calls or texts go today, so nobody is surprised when they stop arriving there */
      usedBy: [...new Set([x.voice_url, x.sms_url].map(hostOf).filter((h) => h && h !== hostOf(this.publicUrl)))].join(', '),
    }));
  }

  async searchToBuy(admin: User, connectionId: string, area: string) {
    const c = await this.managedConnection(admin, connectionId);
    const api = this.client(c);
    const [found, prices] = await Promise.all([
      api.request('GET', '/AvailablePhoneNumbers/US/Local.json', { AreaCode: area, VoiceEnabled: true, SmsEnabled: true, PageSize: 12 }),
      api.request('GET', 'https://pricing.twilio.com/v1/PhoneNumbers/Countries/US').catch(() => null),
    ]);
    const local = prices?.phone_number_prices?.find((p: any) => p.number_type === 'local');
    return {
      price: local ? { amount: String(local.current_price ?? local.base_price), currency: String(prices.price_unit ?? 'USD') } : null,
      numbers: (found.available_phone_numbers as any[]).map((n) => ({ phone: n.phone_number as string, city: [n.locality, n.region].filter(Boolean).join(', ') })),
    };
  }

  async buy(admin: User, connectionId: string, input: NewNumber & { phone: string }): Promise<PhoneNumber> {
    const c = await this.managedConnection(admin, connectionId);
    await this.checkOwners(admin, input);
    const bought = await this.client(c).request('POST', '/IncomingPhoneNumbers.json', { PhoneNumber: input.phone, FriendlyName: input.label, ...this.ourSetup() });
    return this.insertNumber(c, { ...input, phone: bought.phone_number ?? input.phone, provider_sid: bought.sid });
  }

  /** Brings a number the Twilio account already has into the CRM. From then on its calls and texts come here. */
  async importTwilio(admin: User, connectionId: string, input: NewNumber & { sid: string }): Promise<PhoneNumber> {
    const c = await this.managedConnection(admin, connectionId);
    await this.checkOwners(admin, input);
    const [taken] = await this.sql`select 1 from phone_numbers where provider_sid = ${input.sid}`;
    if (taken) throw badRequest('This number is in the CRM already');
    const api = this.client(c);
    const now = await api.request('GET', `/IncomingPhoneNumbers/${input.sid}.json`);
    const ours = [now.voice_url, now.sms_url].some((u) => hostOf(u) === hostOf(this.publicUrl));
    const previous = ours ? null : Object.fromEntries(SETUP.map(([read]) => [read, now[read] ?? '']));
    await api.request('POST', `/IncomingPhoneNumbers/${input.sid}.json`, this.ourSetup());
    return this.insertNumber(c, { ...input, phone: now.phone_number, provider_sid: input.sid, previous });
  }

  async addSip(admin: User, connectionId: string, input: NewNumber & { phone: string }): Promise<PhoneNumber> {
    const c = await this.managedConnection(admin, connectionId);
    if (c.kind !== 'sip') throw badRequest('This is not a SIP connection');
    await this.checkOwners(admin, input);
    const phone = parsePhone(input.phone);
    if (!phone) throw badRequest('Type the full phone number, such as (512) 555-0100');
    const [taken] = await this.sql`select 1 from phone_numbers where connection_id = ${c.id} and phone = ${phone}`;
    if (taken) throw badRequest('This number is in the CRM already');
    return this.insertNumber(c, { ...input, phone });
  }

  /** Everything a customer does with the number goes to the CRM. The app and trunk are cleared because they would win. */
  private ourSetup() {
    return {
      VoiceUrl: this.hook('voice/in'), VoiceMethod: 'POST', VoiceFallbackUrl: '', VoiceApplicationSid: '', TrunkSid: '',
      SmsUrl: this.hook('text/in'), SmsMethod: 'POST', SmsFallbackUrl: '', SmsApplicationSid: '',
      StatusCallback: this.hook('voice/ended'), StatusCallbackMethod: 'POST',
    };
  }

  private async insertNumber(c: Connection, i: NewNumber & { phone: string; provider_sid?: string; previous?: Record<string, string> | null }) {
    const id = await this.sql.begin(async (tx) => {
      const [n] = await tx<{ id: string }[]>`insert into phone_numbers (connection_id, project_id, phone, label, provider_sid, previous, time_zone)
        values (${c.id}, ${i.projectId}, ${i.phone}, ${i.label.trim() || showPhone(i.phone)}, ${i.provider_sid ?? null}, ${i.previous ? tx.json(i.previous) : null},
          ${areaInfo(i.phone)?.timeZone ?? 'America/New_York'}) returning id`;
      for (const u of i.userIds) await tx`insert into phone_number_users (number_id, user_id) values (${n.id}, ${u})`;
      return n.id;
    });
    return (await this.number(id))!;
  }

  private async checkOwners(admin: User, i: { projectId?: string; userIds?: string[] }) {
    if (i.projectId) await this.core.assertProjectAccess(admin, i.projectId);
    if (i.userIds?.length) {
      const people = new Set((await this.core.listUsers(workspaceOf(admin), true)).filter((u) => !u.ai).map((u) => u.id));
      if (i.userIds.some((u) => !people.has(u))) throw badRequest('Pick people from this workspace');
    }
  }

  /** Admins: which project a number belongs to and who has it. */
  async assign(admin: User, id: string, p: { projectId?: string; userIds?: string[] }) {
    await this.managedNumber(admin, id);
    await this.checkOwners(admin, p);
    await this.sql.begin(async (tx) => {
      if (p.projectId) await tx`update phone_numbers set project_id = ${p.projectId} where id = ${id}`;
      if (p.userIds) {
        await tx`delete from phone_number_users where number_id = ${id}`;
        for (const u of new Set(p.userIds)) await tx`insert into phone_number_users (number_id, user_id) values (${id}, ${u})`;
      }
    });
  }

  /** How one number behaves. Anyone in its project can change this. */
  async configure(user: User, id: string, p: NumberSettings) {
    const n = await this.number(id);
    if (!n) throw notFound('Phone number not found');
    if (n.project_id) await this.core.assertProjectAccess(user, n.project_id);
    else if (user.role === 'admin') await this.managedNumber(user, id);
    else throw forbidden();
    const hours = p.hours === undefined ? n.hours : p.hours;
    await this.sql`update phone_numbers set label = ${p.label?.trim() || n.label}, record = ${p.record ?? n.record}, notice = ${p.notice ?? n.notice},
      ring_rule = ${p.ring_rule ?? n.ring_rule}, ring_seconds = ${p.ring_seconds ?? n.ring_seconds}, time_zone = ${p.time_zone ?? n.time_zone},
      hours = ${hours ? this.sql.json(hours as any) : null} where id = ${id}`;
  }

  /** Out of the CRM. release: also give the number up at Twilio, which cannot be undone. Calls and texts stay in the timelines. */
  async removeNumber(admin: User, id: string, release: boolean) {
    const { n, c } = await this.managedNumber(admin, id);
    if (release) {
      if (c.kind !== 'twilio') throw badRequest('Give up this number at your phone provider');
      await this.client(c).request('DELETE', `/IncomingPhoneNumbers/${n.provider_sid}.json`).catch((e) => { if (!gone(e)) throw e; });
    } else await this.giveBack(c, n);
    await this.sql`delete from phone_numbers where id = ${id}`;
  }

  /** Points a number back at whatever handled it before. */
  private async giveBack(c: Connection, n: PhoneNumber) {
    if (c.kind !== 'twilio') return;
    const setup = Object.fromEntries(SETUP.map(([read, write]) => [write, n.previous?.[read] || (write.endsWith('Method') ? 'POST' : '')]));
    await this.client(c).request('POST', `/IncomingPhoneNumbers/${n.provider_sid}.json`, setup).catch((e) => { if (!gone(e)) throw e; });
  }
}

/** The number or the whole login no longer exists at Twilio, so there is nothing left to undo there. */
const gone = (e: unknown) => e instanceof TwilioError && (e.status === 404 || e.status === 401);
const hostOf = (url: string | null | undefined): string => { try { return url ? new URL(url).host : ''; } catch { return ''; } };
/** Twilio allows letters, digits and _ in the name a browser calls as. */
export const identityOf = (userId: string) => `u_${userId.replace(/-/g, '')}`;
