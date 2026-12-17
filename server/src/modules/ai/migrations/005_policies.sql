-- Confirmed business policies per project, used by [bracket] variables and given to the AI.
create table project_policies (
  project_id uuid primary key references projects(id) on delete cascade,
  shipping text not null default '',
  trade_in text not null default '',
  financing_options text not null default '',
  outside_financing text not null default '',
  in_house_financing text not null default '',
  min_down_payment text not null default '',
  term_options text not null default '',
  apr text not null default '',
  financing_conditions text not null default '',
  additional text not null default '',
  updated_at timestamptz not null default now()
);

-- Old {{variables}} become [bracket] variables in instructions, guides and templates.
create function pg_temp.brackets(t text) returns text language sql as $$
  select replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(t,
    '{{first_name}}', '[customer first name]'), '{{vehicle}}', '[car]'), '{{salesperson}}', '[salesperson name]'),
    '{{dealership}}', '[dealership name]'), '{{website}}', '[dealership website]'), '{{customer_email}}', '[customer email]'),
    '{{stock_number}}', '[stock number]'), '{{car_year}}', '[year]'), '{{car_trim}}', '[trim]'), '{{car_price}}', '[price]'),
    '{{car_mileage}}', '[mileage]'), '{{car_color}}', '[exterior color]'), '{{salesperson_email}}', '[salesperson email]')
$$;
update project_ai_guides set guide = pg_temp.brackets(guide) where guide like '%{{%';
update crm_settings set value = to_jsonb(pg_temp.brackets(value #>> '{}'))
  where key = 'ai_global_instructions' and jsonb_typeof(value) = 'string' and value #>> '{}' like '%{{%';
