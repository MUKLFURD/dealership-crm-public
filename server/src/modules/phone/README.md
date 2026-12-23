# phone

Calls and texts. A workspace connects one or more phone accounts, each number belongs to a project and to the people it rings.

**Two kinds of connection**

| | Twilio | SIP |
|---|---|---|
| Set up with | Account SID and Auth Token | WebSocket address (`wss://`), domain, and a username and password per number |
| Who runs the call | The server, through Twilio's API. The browser only joins it. | The browser, straight to the provider (JsSIP). It tells the server what happened. |
| Texts, person or machine, voicemail, buying numbers | Yes | No. Voicemail is the provider's own. |
| Works with the CRM closed | Yes, callers get voicemail | No |

**How a Twilio call works.** Every call is a Twilio conference named after the call's id. Calling out: the browser joins first (`hooks/voice/browser`), then the server adds the customer. Calling in: `hooks/voice/in` plays the greetings, `hooks/voice/ring` rings people in turns (the lead's salesperson first), and Answer moves the caller into the conference. The first to press Answer gets it. Hold, keypad tones, the recording notice and recordings are requests to Twilio about the customer's side of the conference. Every hook checks Twilio's signature.

**How a SIP call works.** `web/src/phone/legs.ts` signs in to the provider. The microphone goes through a mixer, so the customer also hears the recording notice and the hold audio, and the browser records both sides and uploads the recording. When the notice is on but there is no uploaded audio for it, the call is not recorded.

**Tables:** `phone_connections`, `phone_numbers`, `phone_number_users`, `phone_user_settings`, `phone_threads` (one per project and customer number), `phone_calls`, `phone_texts`, `phone_files`, `phone_greetings`. Tokens and SIP passwords are encrypted. SIP passwords go to the browsers of the people who have that number, because the browser signs in.

**Files**
- `accounts.ts` connections and numbers. Bringing in a Twilio number remembers how it was set up and puts that back when it is taken out.
- `greetings.ts` welcome, recording notice, hold and voicemail, per project. Twilio fetches the audio through signed links.
- `service.ts` calls, texts and conversations. `tick()` runs every minute: closes calls Twilio forgot to report, and picks up texts that did not arrive by hook.
- `twilio.ts` the few Twilio requests we use, signatures, browser tokens and TwiML. `live.ts` pushes news to open tabs (`GET /api/phone/events`).

**Other modules:** asks `leads` and `contacts` who a number belongs to (`byPhones`), and adds `call`, `text_in` and `text_out` to the lead's timeline.

**Deploy:** the browser must be allowed to use the microphone and reach Twilio or the SIP provider; see the headers in `deploy/Caddyfile`. Twilio must be able to reach `PUBLIC_URL` over https.
