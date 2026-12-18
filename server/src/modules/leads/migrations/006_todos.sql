-- Things someone needs to do for a lead, with an optional due date (a plain date).
create table lead_todos (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references leads(id) on delete cascade,
  text text not null,
  due_date date,
  done_at timestamptz,
  done_by uuid references users(id) on delete set null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index lead_todos_lead on lead_todos(lead_id);
create index lead_todos_open_due on lead_todos(due_date) where done_at is null;
