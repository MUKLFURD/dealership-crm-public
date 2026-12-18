-- Each ready-made signature's lines can be edited per project: { "simple": "...", "formal": "..." }.
alter table project_signatures add column if not exists edits jsonb not null default '{}';
