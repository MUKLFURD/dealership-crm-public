-- Emails from people who are not leads are listed for review until someone makes a lead or says it is not one.
alter table emails add column reviewed_at timestamptz;
create index emails_unmatched on emails(project_id, created_at desc) where direction = 'in' and lead_id is null;
