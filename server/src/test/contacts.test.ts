import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup } from './helpers.js';

let s: Awaited<ReturnType<typeof setup>>;
beforeEach(async () => { s = await setup(); });
afterEach(async () => { await s.close(); });

async function project(name = 'Main St Motors') {
  const r = await s.call(s.adminAuth, 'POST', '/api/projects', { name, dealership: name, address: '1 Main St' });
  expect(r.status).toBe(200);
  return r.body.project as { id: string };
}

describe('contacts book', () => {
  it('saves only contact details and a comment, and keeps the comment on edits', async () => {
    const p = await project();
    const r = await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/contacts`,
      { first_name: ' Jane ', last_name: 'Doe', email: 'Jane@Example.com', phone: '(555) 123-4567', comment: 'Prefers texts' });
    expect(r.status).toBe(200);
    expect(r.body.contact).toMatchObject({ first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com', phone: '5551234567', comment: 'Prefers texts' });
    const id = r.body.contact.id;
    const u = await s.call(s.adminAuth, 'PATCH', `/api/contacts/${id}`, { phone: '555-999-0000' });
    expect(u.body.contact).toMatchObject({ phone: '5559990000', comment: 'Prefers texts', email: 'jane@example.com' });
    const c = await s.call(s.adminAuth, 'PATCH', `/api/contacts/${id}`, { comment: 'Call after 5' });
    expect(c.body.contact.comment).toBe('Call after 5');
  });

  it('rejects empty cards and bad email or phone', async () => {
    const p = await project();
    expect((await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/contacts`, { comment: 'x' })).status).toBe(400);
    expect((await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/contacts`, { first_name: 'A', email: 'nope' })).status).toBe(400);
    expect((await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/contacts`, { first_name: 'A', phone: '123' })).status).toBe(400);
  });

  it('searches and matches by email or phone, within the project only', async () => {
    const p = await project('One');
    const other = await project('Two');
    await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/contacts`, { first_name: 'Jane', last_name: 'Doe', phone: '5551234567' });
    await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/contacts`, { first_name: 'Bob', last_name: 'Adams', email: 'bob@x.com' });
    const all = await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/contacts`);
    expect(all.body.contacts.map((c: any) => c.last_name)).toEqual(['Adams', 'Doe']);
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/contacts?q=jane%20d`)).body.contacts).toHaveLength(1);
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/contacts?q=123-45`)).body.contacts[0].first_name).toBe('Jane');
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/contacts/match?email=BOB@x.com`)).body.contact.first_name).toBe('Bob');
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/contacts/match?phone=(555)%20123-4567`)).body.contact.first_name).toBe('Jane');
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${other.id}/contacts/match?email=bob@x.com`)).body.contact).toBeNull();
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${other.id}/contacts`)).body.contacts).toHaveLength(0);
  });

  it('only people on the project can see or change its contacts', async () => {
    const p = await project('One');
    const p2 = await project('Two');
    const r = await s.call(s.adminAuth, 'POST', `/api/projects/${p.id}/contacts`, { first_name: 'Jane' });
    await s.call(s.adminAuth, 'POST', '/api/users', { email: 'u@test.com', name: 'u', password: 'user-password-1', role: 'user', projectIds: [p2.id] });
    const u = await s.login('u@test.com', 'user-password-1');
    expect((await s.call(u, 'GET', `/api/projects/${p.id}/contacts`)).status).toBe(403);
    expect((await s.call(u, 'PATCH', `/api/contacts/${r.body.contact.id}`, { comment: 'x' })).status).toBe(403);
    expect((await s.call(u, 'DELETE', `/api/contacts/${r.body.contact.id}`)).status).toBe(403);
    expect((await s.call(s.adminAuth, 'DELETE', `/api/contacts/${r.body.contact.id}`)).status).toBe(200);
    expect((await s.call(s.adminAuth, 'GET', `/api/projects/${p.id}/contacts`)).body.contacts).toHaveLength(0);
  });
});
