-- Two more follow-up days in the leads list, each with the time its note was last written.
alter table leads add column day4_note text not null default '';
alter table leads add column day5_note text not null default '';
alter table leads add column day4_note_at timestamptz;
alter table leads add column day5_note_at timestamptz;
