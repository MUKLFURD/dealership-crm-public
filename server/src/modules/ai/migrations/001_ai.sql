create table project_ai_guides (
  project_id uuid primary key references projects(id) on delete cascade,
  guide text not null default '',
  auto_first_draft boolean not null default true,
  auto_reply_draft boolean not null default true,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table ai_drafts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  kind text not null check (kind in ('first', 'reply')),
  reply_to_email_id uuid references emails(id) on delete set null,
  status text not null default 'generating' check (status in ('generating', 'ready', 'failed', 'sent', 'discarded')),
  subject text not null default '',
  body text not null default '',
  instructions text not null default '',
  provider text not null default '',
  model text not null default '',
  error text,
  edited boolean not null default false,
  sent_email_id uuid references emails(id) on delete set null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index ai_drafts_lead on ai_drafts(lead_id, created_at desc);
