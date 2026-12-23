-- Pinned conversations stay on top of the Mail list (a lead's pin is on the lead).
alter table mail_threads add column pinned boolean not null default false;
