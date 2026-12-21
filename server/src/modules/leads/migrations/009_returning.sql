-- A lead that sent a new request after an earlier one: brought to the top of the list with a "returning" mark
-- until someone dismisses it or emails them.
alter table leads add column returned_at timestamptz;
