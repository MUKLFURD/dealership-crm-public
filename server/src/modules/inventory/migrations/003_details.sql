-- More car details for [bracket] variables and the AI.
alter table cars add column listing_url text not null default '';
alter table cars add column interior_color text not null default '';
alter table cars add column engine text not null default '';
alter table cars add column transmission text not null default '';
alter table cars add column drivetrain text not null default '';
alter table cars add column location text not null default '';
alter table cars add column condition text not null default '';
alter table cars add column history text not null default '';
alter table cars add column details text not null default '';
alter table cars add column warranty text not null default '';
