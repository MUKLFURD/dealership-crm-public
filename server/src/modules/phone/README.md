# phone

Calls and texts. A workspace connects one or more phone accounts, each number belongs to a project and to the people it rings.

**Two kinds of connection**

| | Twilio | SIP |
|---|---|---|
| Set up with | Account SID and Auth Token | The fields of a MicroSIP account: server, proxy, username, domain, login, password. More options: transport (UDP, TCP, TLS) and how numbers are dialed. |
| Who runs the call | The server, through Twilio's API. The browser only joins it. | The server, through our own phone system (Asterisk, `deploy/phone`). The browser only joins it. |
| Texts, buying numbers | Yes | No |
| Works with the CRM closed | Yes, callers get voicemail | Yes, callers get voicemail |

**How a Twilio call works.** Every call is a Twilio conference named after the call's id. Calling out: the browser joins first (`hooks/voice/browser`), then the server adds the customer. Calling in: `hooks/voice/in` plays the greetings, `hooks/voice/ring` rings people in turns (the lead's salesperson first), and Answer moves the caller into the conference. The first to press Answer gets it. Hold, keypad tones, the recording notice and recordings are requests to Twilio about the customer's side of the conference. Every hook checks Twilio's signature.

**How a SIP call works.** The same way, with a bridge in Asterisk instead of a conference.
- *Accounts.* The CRM sends every SIP connection to Asterisk (`sync()`), which signs in to the provider and keeps the sign-in alive. Asterisk only holds them in memory; it gets them again whenever it or the CRM starts. Its manager port tells when a sign-in changes, and Admin shows that.
- *The browser's side.* JsSIP connects to `/api/phone/sip-ws`, which passes the WebSocket on to Asterisk (`sip-tunnel.ts`, only for logged-in people of this site), and calls a one-time word the server gave it. The sound goes straight between the browser and the server's UDP ports 10000 to 10039.
- *Channels of a call* are named after its id: `cu-` the customer when we call out, `sn-` the recording, `am-` person or machine, `vm-` the voicemail message, `br-` the bridge. `customer_sid` and `agent_sid` are `sip:` plus the channel.
- *Sound files* are in the folder both containers share: greetings are copied there, typed ones are read out by `crm-say`, and `crm-mp3` turns a finished recording into the MP3 that is kept with the project.

**AI agents** answer calls on SIP numbers. An agent is a user with `ai = true` (it cannot log in, and is left out of ringing, numbers and lead owners) plus a row in `phone_agents`. It takes calls of the projects it is a member of.
- *Which calls.* `takes()`: when nobody answers, when closed, or every call. Never for muted people, and never when the project's welcome message is off, because that message tells callers that an AI answers.
- *A call.* `prepare()` connects to OpenAI's Realtime API while the welcome message plays. Then Asterisk opens an `ai-` channel (ARI external media, AudioSocket) into the call's bridge and brings its sound to `LineServer` on `PHONE_AUDIO_PORT`, where each call is let in once with a random word. `Line` plays the AI's sound in real time and drops what is left when the caller talks over it.
- *How it ends.* It hangs up, or leaves the bridge so the call rings for people (`agentDone`): when the caller wants a person, or the AI is gone. After that nobody answers: voicemail. A CRM restart ends the AI's part, and the caller gets voicemail.
- *What stays.* The transcript, one recording from start to end, a lead from what it wrote down (`keepCaller`), and a call back mark unless a person took over.
- *Learning.* OpenAI's voice models cannot be trained on calls. Instead calls are turned into text (`phone_agent_lessons`), the AI from AI settings writes a guide from them, a person corrects it, and it goes into the agent's instructions. The sound of uploads is not kept.
- *Trying it out.* The browser talks to OpenAI directly over WebRTC with a key that works once (`web/src/phone/tryTalk.ts`); its tools run through the CRM and save nothing.
- *Your own computer.* The model `local` is an AI on a computer of the dealership (`deploy/local-voice`), which speaks the language of OpenAI's Realtime API. The CRM connects to the address in the workspace setting `voice_local`, changes the kind of sound (`agent-local.ts`), and otherwise treats it like GPT-Realtime. The browser cannot reach that computer, so trying it out goes through the CRM: a WebSocket takes the place of the phone system (`agent-try.ts`). Learning from calls still uses OpenAI.
- *The key* is the workspace's own voice key, or the one in AI settings when that is OpenAI.

**Tables:** `phone_agents`, `phone_agent_lessons`, `phone_connections`, `phone_numbers`, `phone_number_users`, `phone_user_settings`, `phone_threads` (one per project and customer number), `phone_calls`, `phone_texts`, `phone_files`, `phone_greetings`. Tokens and SIP passwords are encrypted and never leave the server.

**Files**
- `accounts.ts` connections and numbers. Bringing in a Twilio number remembers how it was set up and puts that back when it is taken out.
- `greetings.ts` welcome, recording notice, hold and voicemail, per project. Twilio fetches the audio through signed links.
- `service.ts` calls, texts and conversations, and everything both kinds of calls share. `tick()` runs every minute: closes calls Twilio forgot to report, and picks up texts that did not arrive by hook.
- `sip-calls.ts` calls on SIP accounts. `pbx.ts` the connection to Asterisk; `test/helpers.ts` has a stand-in for it.
- `agents.ts` the AI agents: settings, instructions, tools, learning. `agent-calls.ts` the calls they are on, `agent-talk.ts` the conversation with OpenAI, `agent-line.ts` the sound, `agent-local.ts` and `agent-try.ts` an AI on the dealership's own computer.
- `twilio.ts` the few Twilio requests we use, signatures, browser tokens and TwiML. `live.ts` pushes news to open tabs (`GET /api/phone/events`).

**Other modules:** asks `leads` and `contacts` who a number belongs to (`byPhones`), and adds `call`, `text_in` and `text_out` to the lead's timeline.

**Deploy:** the browser must be allowed to use the microphone and reach Twilio; see the headers in `deploy/Caddyfile`. Twilio must be able to reach `PUBLIC_URL` over https. SIP needs the `phone` service of `deploy/docker-compose.yml`, and `PHONE_HOST` and `PHONE_DIR` for the CRM. Docker opens UDP ports 10000 to 10039 on the server itself; a firewall at the hosting company has to allow them too. Without `PHONE_HOST`, as on a developer's computer, only Twilio works. To look inside: `docker compose logs phone` and `docker compose exec phone asterisk -rx "pjsip show registrations"`.

Metrics (admin): `GET /api/admin/metrics/phone?days=` counts calls and texts per project (`metrics`) and per user (`users`).
