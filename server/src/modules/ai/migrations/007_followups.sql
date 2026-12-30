-- Follow-up emails to leads without a phone number: the AI writes one 2 days after our last email.
alter table ai_drafts drop constraint ai_drafts_kind_check;
alter table ai_drafts add constraint ai_drafts_kind_check check (kind in ('first', 'reply', 'followup'));
alter table project_ai_guides add column auto_followup_draft boolean not null default true;
