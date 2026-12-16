-- project_id null = a basic template, managed by admins and copied into every new project.
create table templates (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references projects(id) on delete cascade,
  name text not null,
  subject text not null default '',
  body text not null,
  copied_from uuid references templates(id) on delete set null,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);
create index templates_project on templates(project_id);

create table project_signatures (
  project_id uuid primary key references projects(id) on delete cascade,
  body text not null default '',
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into templates (name, subject, body) values
('First reply to a new inquiry', 'Your inquiry about {{vehicle}}',
 E'Hi {{first_name}},\n\nThank you for reaching out about the {{vehicle}}. It is available and I would be happy to set up a time for you to see it.\n\nWhat day works best for you?'),
('Follow up, no answer', 'Following up on the {{vehicle}}',
 E'Hi {{first_name}},\n\nI wanted to follow up on your interest in the {{vehicle}}. Do you have any questions I can answer?'),
('Appointment confirmation', 'See you soon',
 E'Hi {{first_name}},\n\nThis confirms your visit. We will have the {{vehicle}} ready for you. Reply here if anything changes.');
