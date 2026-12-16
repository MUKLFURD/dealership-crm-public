create table cars (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  year int,
  make text not null default '',
  model text not null default '',
  trim text not null default '',
  price numeric(12,2),
  mileage int,
  stock_number text not null default '',
  vin text not null default '',
  color text not null default '',
  notes text not null default '',
  available boolean not null default true,
  updated_at timestamptz not null default now()
);
create index cars_project on cars(project_id, available);
