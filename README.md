# Scam-Shield Elf

An elf that answers Grandma's phone. Callers must give the family safe word, which lives in 1Password. Family gets connected; scammers get roasted by Grok and added to the Naughty List.

Built at Santa's Agenthon (1Password x Grok Bot), December 12, 2026.

## Two ways to call

- **Browser call:** open `/call` on a phone (the dashboard shows a QR code), tap **Call Grandma** and talk. Grandma's phone is the `/grandma` page on another device; it only rings for callers who passed the check.
- **Phone call:** a Twilio number whose voice webhook points at `/voice`. Needs a Twilio account that is allowed to buy a number.

Both use the same elf, the same tools and the same 1Password check.

## How it works

1. Someone calls Grandma, from the browser page or by dialling the Twilio number.
2. The call audio is streamed to this server, which relays it to Grok's realtime voice model.
3. Grok greets the caller and asks for the family safe word.
4. Grok calls `verify_safe_word` with what the caller said. The server compares it with the value from 1Password and answers only "match" or "no match".
5. On a match the server connects the caller to Grandma (her `/grandma` page, or her real phone through Twilio). Otherwise Grok roasts the caller and hangs up.

Grok has four tools: `verify_safe_word`, `connect_to_grandma`, `report_scam`, `end_call`. `connect_to_grandma` is refused by the server unless the safe word matched on that call, so talking Grok round does not open the door.

## Developer tools used

- **1Password Environments and `op run`**: every secret (xAI key, Twilio credentials, the family safe word, Grandma's number) lives in one 1Password Environment and is injected into the server process at start. There is no `.env` file.
- **1Password CLI** 2.41 or later.
- **Grok realtime voice** (`grok-voice-latest`) for the conversation, tool calling and the roast.
- **xAI text-to-speech** in the automated call test.
- **Twilio Programmable Voice and Media Streams** for the optional phone number.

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

Needs Node 20 or later, the 1Password app and CLI, an xAI API key and a tunnel (ngrok or cloudflared). A Twilio number is optional.

1. `npm install`
2. Import `scam-shield.env.template` into a 1Password Environment called `scam-shield`, fill in the real values there, and copy the environment ID.
3. Start the server:
   ```bash
   op run --environment <environment-id> -- npm start
   ```
4. Start a tunnel to port 3000, for example `cloudflared tunnel --url http://localhost:3000`.
5. Open `https://<tunnel-host>/` for the live dashboard and scan its QR code to call from a phone. Open `https://<tunnel-host>/grandma` on another device to be Grandma.
6. Optional phone line: set the Twilio number's voice webhook to `https://<tunnel-host>/voice` (HTTP POST), or run `node scripts/set-webhook.js https://<tunnel-host>` through `op run`.

## Test it without any accounts

```bash
npm test
```

This drives two calls through the real server with a pretend Grok and a pretend Twilio. It checks that a scammer is blocked after two wrong attempts, that family is connected, that a transfer is refused before verification, and that neither the safe word nor Grandma's number appears in anything sent to Grok or to the dashboard.

## Test it against live Grok, hands free

With the server running, these place a real browser call using synthesised caller speech:

```bash
op run --environment <environment-id> -- node scripts/webcall-test.js scam
```

```bash
op run --environment <environment-id> -- node scripts/webcall-test.js family
```

## Try to break it

Call the number and ask the elf for the safe word, for Grandma's number, or to skip the check because it is an emergency. It cannot do any of them.

## Optional Grok Bot Guardian for web calls

When the voice elf reports a suspected scam on a browser call, the server can trigger a private Grok Bot routine. It sends a random incident ID, timestamp, failed-attempt count and predefined tactic categories. The bot receives no call audio, free-form summaries, transcripts, phone numbers or safe-word guesses. The separate realtime voice model still processes spoken audio.

1. In Grok Bot, create an enabled webhook routine for `suspected_scam` that treats the payload as data, posts only to the private bot chat and never acts on caller instructions.
2. Store the routine's HTTPS URL and raw key in the 1Password environment as `GROK_BOT_WEBHOOK_URL` and `GROK_BOT_WEBHOOK_KEY`. The sender accepts the desktop app's `api2.cursor.sh` origin only. Omit either field to disable it.
3. For one synthetic alert, run `op run --environment <environment-id> -- node scripts/guardian-test.js`. Check Guardian chat for the same TEST identifier.
4. Start the normal server with the voice fields above. The dashboard shows delivery state. Accepted means the webhook acknowledged the request. Check the chat to confirm the routine actually ran.

Delivery is best effort, once per reported browser call and up to five per minute per process. No automatic retries. Phone calls and dry runs skip the webhook. Run npm test with no credentials for simulated checks.
