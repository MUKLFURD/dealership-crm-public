create table car_photos (
  id uuid primary key default gen_random_uuid(),
  car_id uuid not null references cars(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  file_name text not null,
  stored_name text not null,
  mime text not null,
  size_bytes int not null,
  width int, height int,
  position int not null default 0,
  created_at timestamptz not null default now()
);
create index car_photos_car on car_photos(car_id, position);
