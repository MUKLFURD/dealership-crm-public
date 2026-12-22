-- A copy of each project's mailbox (Inbox and Sent), for the Mail page. It is kept apart from `emails` on purpose:
-- `emails` drives the leads (timeline, AI drafts, Replies, metrics), and copying old mail must not touch any of that.
create table mailbox_messages (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  -- where it is in the mailbox, to fetch its files; null for an email just sent from the CRM until the copy finds it
  folder text check (folder in ('inbox', 'sent')),
  uid_validity text,
  uid bigint,
  message_id text,
  in_reply_to text,
  refs text not null default '',
  -- who the email is with: the sender, or the first person it was sent to
  addr text not null,
  from_name text not null default '',
  from_addr text not null,
  to_addrs text not null,
  subject text not null default '',
  text_body text not null default '',
  html_body text,
  files jsonb not null default '[]',
  read_at timestamptz,
  -- deleted from the CRM (the mailbox keeps it)
  hidden_at timestamptz,
  sent_by uuid references users(id) on delete set null,
  created_at timestamptz not null,
  saved_at timestamptz not null default now()
);
create index mailbox_messages_addr on mailbox_messages(project_id, addr, created_at);
create index mailbox_messages_message_id on mailbox_messages(project_id, message_id);
create unique index mailbox_messages_uid on mailbox_messages(project_id, folder, uid_validity, uid);

-- How far each folder is copied: everything from low_uid to last_uid. New mail is above it, older mail below.
create table mailbox_folders (
  project_id uuid not null references projects(id) on delete cascade,
  folder text not null check (folder in ('inbox', 'sent')),
  uid_validity text not null,
  low_uid bigint not null,
  last_uid bigint not null,
  primary key (project_id, folder)
);

-- Star and archive for conversations with people who are not leads (a lead's are on the lead).
create table mail_threads (
  project_id uuid not null references projects(id) on delete cascade,
  addr text not null,
  starred boolean not null default false,
  archived_at timestamptz,
  primary key (project_id, addr)
);
