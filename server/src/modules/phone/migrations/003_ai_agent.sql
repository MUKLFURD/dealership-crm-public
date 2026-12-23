-- What an AI phone agent (a user with ai = true) knows and may do.
create table phone_agents (
  user_id uuid primary key references users(id) on delete cascade,
  -- the owner's own text
  instructions text not null default '',
  -- the first thing it says, after the project's welcome message
  opening text not null default '',
  -- how the team handles calls, written by AI from real calls and corrected by people
  guide text not null default '',
  -- unanswered: when nobody picks up, and when closed. closed: only outside business hours. always: every call.
  mode text not null default 'unanswered' check (mode in ('unanswered', 'closed', 'always')),
  model text not null default 'gpt-realtime-2.1',
  voice text not null default 'marin',
  tell_prices boolean not null default true,
  transfer boolean not null default true,
  updated_at timestamptz not null default now()
);

-- Real calls the agent learns from, as text. The sound of an uploaded call is not kept.
create table phone_agent_lessons (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references phone_agents(user_id) on delete cascade,
  call_id uuid references phone_calls(id) on delete cascade,
  name text not null,
  status text not null default 'working' check (status in ('working', 'ready', 'failed')),
  transcript text not null default '',
  error text,
  created_at timestamptz not null default now(),
  unique (agent_id, call_id)
);
create index phone_agent_lessons_agent on phone_agent_lessons(agent_id);

-- Set when an AI agent talked to the caller, also when a person took over later.
alter table phone_calls add column agent_id uuid references users(id) on delete set null;
-- [{who: 'caller' | 'agent', text}]
alter table phone_calls add column transcript jsonb not null default '[]';
-- what the agent wrote down about the caller; becomes a lead when the call is over
alter table phone_calls add column caller jsonb;
