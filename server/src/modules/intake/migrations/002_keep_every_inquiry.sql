-- Keep every inquiry as it came, and what happened to it, so none is lost without anyone seeing it.
alter table inquiries add column raw_body text;
alter table inquiries add column content_type text not null default '';
-- lead: a lead was made or updated; no_contact: nothing to reach a person by; failed: making the lead failed (retried);
-- dismissed: someone looked at it and said it is not a lead
alter table inquiries add column status text not null default 'lead'
  check (status in ('lead', 'no_contact', 'failed', 'dismissed'));
alter table inquiries add column error text;
alter table inquiries add column attempts int not null default 0;
-- inquiries from before: the ones without a lead go to the review list so they can be checked
update inquiries set status = 'no_contact' where lead_id is null;
create index inquiries_review on inquiries(project_id, received_at desc) where lead_id is null;
