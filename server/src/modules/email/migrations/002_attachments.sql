-- Names and sizes of files sent with an email (the files themselves stay where they came from).
alter table emails add column attachments jsonb not null default '[]';
