-- AI helper chat: one private conversation per user. No CRM data is ever stored here except what the user types.
create table assistant_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null default '',
  -- What the AI did on the web for this answer: [{ "type": "search", "query": ... } | { "type": "open", "url": ... }]
  steps jsonb not null default '[]',
  error text,
  model text not null default '',
  created_at timestamptz not null default now()
);
create index assistant_messages_user on assistant_messages(user_id, created_at);
