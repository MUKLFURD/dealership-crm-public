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

Mail page (`mail.ts`, `mail-routes.ts`): a copy of the project's Inbox and Sent folder, last 90 days, in `mailbox_messages`.
- The copy is only for reading. `emails` still drives leads, AI drafts, Replies and metrics, so copying old mail never touches a lead.
- `sync()` runs on its own timer every `IMAP_POLL_SECONDS`: new mail first, then older mail, newest first, 200 emails a round.
- The list is one row per person: a lead (their `emails` plus copied mail with their address), or an address that is not a lead.
  An email that is in both shows once (by Message-ID). Pinned conversations come first. Pin, star, archive and read marks stay in the CRM; the mailbox is not changed.
- Files are not stored. `GET /api/mail/:id/files/:n` fetches one from the mailbox, always as a download.
- `POST /api/projects/:id/mail` writes to anyone. To a lead it goes through `sendToLead()`, like any other email to them.

Drafts (`saved-drafts.ts`, `web/src/lib/savedDrafts.ts`): an email someone starts is saved in `mail_drafts` while they type, and listed under
Drafts on the Mail page, for that user only. The browser picks the id, so saving is a plain `PUT /api/projects/:id/mail/drafts/:draftId`.
A conversation has one draft per user. Files on an email to someone who is not a lead are kept with the draft (`mail_draft_files`) and
sent from there. The draft goes away when the email is sent, scheduled or discarded. Drafts are not copied to the mailbox.
AI drafts are separate (`ai_drafts`); one that the user changes, or asks the AI for, is saved here too.

Metrics (admin): `GET /api/admin/metrics/email?days=` counts the same emails as the Mail page, each once: to and from leads, and
apart from those the ones with people who are not leads. Mail deleted from the CRM is not counted, and mail from before the 90-day copy is missing.
`users` has the same per user: who sent it, and for an answer who last wrote to that lead.

"Send queue" below is the New leads and Replies part of the Mail page.

Open tracking: every email to a lead also gets an HTML part with a 1x1 image at `/api/o/<token>.gif` (public).
Loading it sets `emails.opened_at` and tells the leads module. Apple Mail and some others load images by themselves, and some
people block images, so opens are a good sign, not proof. The conversation shows a grey eye on a tracked
email until then, and a green one with the time after (`tracked` and `opened_at` in `GET /api/leads/:id/emails`); in the Mail list it is
about the email the row shows. Emails
without the image (sent before every email was tracked, or from another mail app) show no eye. The copy for the project's own mailbox has no tracking image.

Formatted emails: the editor sends HTML; `html.ts` keeps only basic formatting (bold, italic, underline, lists, links,
size, colour) and makes the plain-text part from it. Sent HTML is kept in `emails.html_body`.

Pictures from the computer: `POST /api/leads/:id/uploads` (multipart) stores them under `UPLOAD_DIR/mail/<project>/`
for one email to that lead (`uploadIds` when sending). Car photos are not changed. `GET /api/uploads/:id` shows one.

`awaitingReply()` lists leads whose latest email is from the customer; the Send queue shows them under Replies.

Conversation (the lead's Email tab, like a mail client): `PATCH /api/leads/:id/conversation` sets star, pin, read/unread
and archive (columns on `leads`). A new email from the customer marks it unread and takes it out of the archive. Archived
conversations stay off the Send queue. Pinned leads come first in the leads list. `DELETE /api/leads/:id/emails` (all) and
`DELETE /api/emails/:id` (one) remove emails from the CRM only; the mailbox and the lead keep them.

Scheduled emails: `POST /api/leads/:id/scheduled` stores the email; `sendDue()` runs with the mailbox check (every
`IMAP_POLL_SECONDS`), claims each due email so it is sent once, and adds the sender's signature and the attachments then.
A failed one stays on the conversation as "Not sent" until someone edits or cancels it (`DELETE /api/scheduled/:id`).
One cut off by a server restart shows as "Not sent" too (`recoverInterrupted()`), because it may already have gone out.
A lead whose email was scheduled after they last wrote is not listed under Replies in the Send queue.
