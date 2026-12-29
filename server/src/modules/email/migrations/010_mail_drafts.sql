-- Emails someone started writing and has not sent, saved while they type (the AI's drafts are in ai_drafts).
-- lead_id: an email in that lead's conversation. thread_addr: a reply to someone who is not a lead. Neither: a new email.
create table mail_drafts (
  id uuid primary key,
  project_id uuid not null references projects(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  lead_id uuid references leads(id) on delete cascade,
  thread_addr text,
  -- the AI draft it was started from, if any
  ai_draft_id uuid,
  to_addrs text not null default '',
  subject text not null default '',
  html_body text not null default '',
  photo_ids jsonb not null default '[]',
  uploads jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index mail_drafts_mine on mail_drafts(user_id, project_id, updated_at desc);

-- Files on a draft to someone who is not a lead. They go when the draft is sent or deleted.
create table mail_draft_files (
  id uuid primary key default gen_random_uuid(),
  draft_id uuid not null references mail_drafts(id) on delete cascade,
  file_name text not null,
  mime text not null,
  size_bytes integer not null,
  content bytea not null,
  created_at timestamptz not null default now()
);
create index mail_draft_files_draft on mail_draft_files(draft_id);
