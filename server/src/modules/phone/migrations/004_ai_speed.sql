-- fast: answers the moment the caller seems done. calm: leaves people more time to think.
alter table phone_agents add column pace text not null default 'fast' check (pace in ('fast', 'calm'));
-- GPT-Live answers sooner than GPT-Realtime. Agents that exist keep the model they were set to.
alter table phone_agents alter column model set default 'gpt-live-1.2';
-- How long the caller waited for each answer of the AI, in ms, and which model it was.
alter table phone_calls add column agent_waits int[] not null default '{}';
alter table phone_calls add column agent_model text;
