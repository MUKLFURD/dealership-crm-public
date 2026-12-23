-- SIP is now an ordinary account, with the same fields as in MicroSIP, that the CRM's own phone system signs in to (deploy/phone).
-- Before, every number had its own login, and the browser signed in over WebSocket.
alter table phone_connections
  -- empty: calls go straight to the domain
  add column sip_proxy text not null default '',
  add column sip_username text not null default '',
  -- empty: the username is used
  add column sip_login text not null default '',
  add column sip_password_enc text,
  add column sip_transport text not null default 'udp' check (sip_transport in ('udp', 'tcp', 'tls')),
  -- how the provider wants US numbers: 15551234567, +15551234567 or 5551234567
  add column sip_dial_as text not null default '1' check (sip_dial_as in ('1', '+1', '10')),
  add column sip_prefix text not null default '';

update phone_connections c set sip_server = sip_domain where kind = 'sip';
update phone_connections c set sip_username = n.sip_username, sip_password_enc = n.sip_password_enc
  from (select distinct on (connection_id) connection_id, sip_username, sip_password_enc from phone_numbers where sip_username is not null order by connection_id, created_at) n
  where n.connection_id = c.id and c.kind = 'sip';

alter table phone_numbers drop column sip_username, drop column sip_password_enc;
