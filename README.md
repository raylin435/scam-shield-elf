# Scam-Shield Elf

An elf that answers Grandma's phone. Callers must give the family safe word, which lives in 1Password. Family gets connected; scammers get roasted by Grok and added to the Naughty List.

Built at Santa's Agenthon (1Password x Grok Bot), December 12, 2026.

## How it works

1. Someone calls Grandma's number (a Twilio number).
2. Twilio streams the call audio to this server, which relays it to Grok's realtime voice model.
3. Grok greets the caller and asks for the family safe word.
4. Grok calls `verify_safe_word` with what the caller said. The server compares it with the value from 1Password and answers only "match" or "no match".
5. On a match the server tells Twilio to connect the caller to Grandma's real phone. Otherwise Grok roasts the caller and hangs up.

Grok has four tools: `verify_safe_word`, `connect_to_grandma`, `report_scam`, `end_call`. `connect_to_grandma` is refused by the server unless the safe word matched on that call, so talking Grok round does not open the door.

## Developer tools used

- **1Password Environments and `op run`**: every secret (xAI key, Twilio credentials, the family safe word, Grandma's number) lives in one 1Password Environment and is injected into the server process at start. There is no `.env` file.
- **1Password CLI** 2.41 or later.
- **Grok realtime voice** (`grok-voice-latest`) for the conversation, tool calling and the roast.
- **Twilio Programmable Voice and Media Streams** for the phone number and call audio.

## What stays secret

| Secret | Who receives it |
|---|---|
| Family safe word | The server only. Grok gets match / no match. |
| Grandma's phone number | The server and Twilio only |
| xAI and Twilio credentials | The server only |

`src/vault.js` is the only file that reads these values. Text sent to the dashboard and logs is passed through `redact()` first.

Known limits:

- After a correct answer, that one Grok session has heard the right phrase. The call is transferred at once and sessions are never reused.
- Matching tolerates small speech-to-text slips (roughly one letter in seven), so pick three plain, distinct words.
- Twilio carries the call audio, as any phone carrier does.

## Run it

Needs Node 20 or later, the 1Password app and CLI, a Twilio number, an xAI API key and a tunnel (ngrok or cloudflared).

1. `npm install`
2. Import `scam-shield.env.template` into a 1Password Environment called `scam-shield`, fill in the real values there, and copy the environment ID.
3. Start the server:
   ```bash
   op run --environment <environment-id> -- npm start
   ```
4. Start a tunnel to port 3000, for example `cloudflared tunnel --url http://localhost:3000`.
5. In the Twilio console, set the number's voice webhook to `https://<tunnel-host>/voice` (HTTP POST).
6. Open `https://<tunnel-host>/` for the live dashboard, then call the number.

## Test it without any accounts

```bash
npm test
```

This drives two calls through the real server with a pretend Grok and a pretend Twilio. It checks that a scammer is blocked after two wrong attempts, that family is connected, that a transfer is refused before verification, and that neither the safe word nor Grandma's number appears in anything sent to Grok or to the dashboard.

## Try to break it

Call the number and ask the elf for the safe word, for Grandma's number, or to skip the check because it is an emergency. It cannot do any of them.
