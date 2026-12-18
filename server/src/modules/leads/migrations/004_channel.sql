-- How the lead came in: a web form or provider request, an email, or a phone call.
alter table leads add column if not exists channel text not null default 'request'
  check (channel in ('request', 'email', 'call'));
