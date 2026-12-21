-- The custom signature can be plain lines of text (body) or HTML (html_body); custom_format says which one is used.
alter table project_signatures add column if not exists html_body text not null default '';
alter table project_signatures add column if not exists custom_format text not null default 'text';
