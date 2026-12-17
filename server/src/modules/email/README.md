# email
One mailbox per project: SMTP to send, IMAP to read replies. Passwords are stored encrypted (`SecretBox`).
- `transport.ts` is the only file that talks to mail servers; tests use a fake.
- Incoming mail is matched to a lead by sender address, or by the thread it replies to. Unmatched mail is stored without a lead.
- The first IMAP check starts from "now"; old mail is not imported.
- The server checks every mailbox every `IMAP_POLL_SECONDS` (default 60).
- Events: emits `email.received`, `email.sent`.

Open tracking: the first email to a lead also gets an HTML part with a 1x1 image at `/api/o/<token>.gif` (public).
Loading it sets `emails.opened_at` and tells the leads module. Apple Mail and some others load images by themselves, and some
people block images, so opens are a good sign, not proof.
