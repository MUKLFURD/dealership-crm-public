-- What the AI was given for each draft, so users can check it ("What the AI saw").
alter table ai_drafts add column prompt text not null default '';
