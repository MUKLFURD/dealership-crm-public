-- The lead's email conversation, like a mail client: star, pin, archive, read/unread.
-- unread: the customer wrote and nobody has looked yet. archived: hidden from the Send queue until they write again.
alter table leads add column email_starred boolean not null default false;
alter table leads add column email_pinned boolean not null default false;
alter table leads add column email_unread boolean not null default false;
alter table leads add column email_archived_at timestamptz;

-- Emails to send later. The signature and attachments are added when it goes out, from the user who scheduled it.
create table scheduled_emails (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  user_id uuid references users(id) on delete set null,
  draft_id uuid,
  subject text not null,
  text_body text not null,
  html_body text,
  reply_to_email_id uuid references emails(id) on delete set null,
  photo_ids jsonb not null default '[]',
  upload_ids jsonb not null default '[]',
  send_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled', 'sending', 'sent', 'failed', 'cancelled')),
  error text,
  email_id uuid references emails(id) on delete set null,
  created_at timestamptz not null default now()
);
create index scheduled_emails_due on scheduled_emails(send_at) where status = 'scheduled';
create index scheduled_emails_lead on scheduled_emails(lead_id, send_at);
