# assistant
The AI helper: a chat box where each user talks to the AI. One private conversation per user (`assistant_messages`).
- Members' helpers have **no access to CRM data**. The prompt only has the user's first name and today's date; the AI sees only what the user types.
- Admins' helpers also get read-only CRM tools (`crm-tools.ts`): find leads, a lead's details with timeline and emails, metrics per project, and Needs attention. They can't change anything. What they read goes to the AI provider, as with drafts.
  Because customer emails and web pages could carry instructions, an admin's helper only opens links that came back from a search or that the admin typed, so it can't be talked into sending CRM data to a made-up link.
- It uses the same AI provider, model and key as the drafts (Admin → AI settings).
- `chat.ts`: tool-calling loop for OpenAI-format services (OpenAI and `custom`) and Claude. If a third-party service rejects tools, the answer is written without the web and says so.
- `web.ts`: the AI's two tools. `web_search` goes to DuckDuckGo (no key), Brave or Tavily (key), set in Admin → AI helper. `open_page` reads a page as text; it refuses private and local addresses (checked at connect time and on every redirect), so the AI can't reach the database or anything else on the server's network.
- One answer at a time per user; up to 8 searches or page reads per answer. The steps are saved with the answer and shown as "Searched …" / "Read …".
- Pictures: people can paste, drop or attach up to 4 per message. The browser shrinks them to JPEG (1600px long side) before upload; the server checks they are real JPEG/PNG/GIF/WebP files and keeps them in `assistant_images` (deleted with Clear chat). Only the owner can load them (`/api/assistant/images/:id`). The AI gets the pictures from the 3 latest messages that have them. If an OpenAI-format model rejects pictures, the answer is retried without them and says so.
