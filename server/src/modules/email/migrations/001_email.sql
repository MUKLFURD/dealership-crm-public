create table project_mailboxes (
  project_id uuid primary key references projects(id) on delete cascade,
  from_name text not null default '',
  email text not null,
  smtp_host text not null,
  smtp_port int not null default 587,
  smtp_secure boolean not null default false,
  smtp_user text not null,
  smtp_pass_enc text not null,
  imap_host text not null,
  imap_port int not null default 993,
  imap_secure boolean not null default true,
  imap_user text not null,
  imap_pass_enc text not null,
  enabled boolean not null default true,
  imap_uid_validity text,
  imap_last_uid bigint not null default 0,
  last_checked_at timestamptz,
  last_error text,
  updated_at timestamptz not null default now()
);

create table emails (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  lead_id uuid references leads(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  message_id text,
  in_reply_to text,
  refs text not null default '',
  from_addr text not null,
  to_addrs text not null,
  subject text not null default '',
  text_body text not null default '',
  html_body text,
  sent_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index emails_lead on emails(lead_id, created_at);
create unique index emails_message_id on emails(project_id, message_id) where message_id is not null;
