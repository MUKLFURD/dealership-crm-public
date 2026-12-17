-- Open tracking: the first email to a lead carries a tiny image; loading it marks the email opened.
alter table emails add column open_token text;
alter table emails add column opened_at timestamptz;
alter table emails add column open_count int not null default 0;
create unique index emails_open_token on emails(open_token) where open_token is not null;
