# email
One mailbox per project: SMTP to send, IMAP to read replies. Passwords are stored encrypted (`SecretBox`).
- `transport.ts` is the only file that talks to mail servers; tests use a fake.
- Incoming mail is matched to a lead by sender address, or by the thread it replies to. Unmatched mail is stored without a lead
  and listed under **Not in leads** (`GET /api/projects/:id/unmatched-emails`, last 90 days) until someone makes a lead from it
  (`POST /api/emails/:id/lead`, which also moves that sender's other emails to the lead) or marks it not a lead.
- An email holding an ADF lead (AutoTrader, Cars.com, CarGurus...) from an unknown sender makes a lead through intake.
- Mail is saved in order; one message that cannot be read is kept as raw text, and one that cannot be saved is tried
  again on the next check, so later mail is never skipped. If the server renumbers its mail (UIDVALIDITY), mail since the
  last good check is read again (repeats are dropped by Message-ID).
- The first IMAP check starts from "now"; old mail is not imported.
- The server checks every mailbox every `IMAP_POLL_SECONDS` (default 60).
- Events: emits `email.received`, `email.sent`.

Open tracking: the first email to a lead also gets an HTML part with a 1x1 image at `/api/o/<token>.gif` (public).
Loading it sets `emails.opened_at` and tells the leads module. Apple Mail and some others load images by themselves, and some
people block images, so opens are a good sign, not proof.

Formatted emails: the editor sends HTML; `html.ts` keeps only basic formatting (bold, italic, underline, lists, links,
size, colour) and makes the plain-text part from it. Sent HTML is kept in `emails.html_body`.

Pictures from the computer: `POST /api/leads/:id/uploads` (multipart) stores them under `UPLOAD_DIR/mail/<project>/`
for one email to that lead (`uploadIds` when sending). Car photos are not changed. `GET /api/uploads/:id` shows one.

`awaitingReply()` lists leads whose latest email is from the customer; the Send queue shows them under Replies.
