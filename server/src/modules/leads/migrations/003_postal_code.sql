-- Where the customer wants the car delivered, from the web form's ZIP or typed in.
alter table leads add column postal_code text not null default '';
