-- The city's time zone, like America/Chicago. Null: not looked up yet, empty: the lookup knew none.
alter table project_weather_location add column time_zone text;
