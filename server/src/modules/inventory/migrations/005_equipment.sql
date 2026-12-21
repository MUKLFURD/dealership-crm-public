-- Equipment checkboxes on each car (project cars and their library entries).
alter table cars add column power_steering boolean not null default false;
alter table cars add column power_brakes boolean not null default false;
alter table cars add column disc_brakes boolean not null default false;
alter table cars add column air_conditioning boolean not null default false;
alter table library_cars add column power_steering boolean not null default false;
alter table library_cars add column power_brakes boolean not null default false;
alter table library_cars add column disc_brakes boolean not null default false;
alter table library_cars add column air_conditioning boolean not null default false;
