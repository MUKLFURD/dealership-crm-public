-- An AI phone agent is a member like any other, so projects are assigned to it the same way. It can never log in.
alter table users add column ai boolean not null default false;
