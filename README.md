# Scam-Shield Elf

Only an enrolled family passkey can ring Grandma. Screened callers can talk to Jingle, but even a correct safe word cannot transfer a browser or Twilio call. Family calls bypass Grok and carry audio through the local server after Grandma answers.

## Run the voice demo on your computer

Install Node.js 22 or later, then run these commands in the repository.

```sh
npm ci
npm run demo
```

The first launch downloads and checks a 27 MB speaker model. No API keys are needed. Open [Grandma’s phone](http://localhost:3011/grandma) and [the dashboard](http://localhost:3011/) if they don’t open automatically. Use a browser with passkey support.

1. Enter your name under **Family passkeys**, select **Create private invite**, and click **Open invitation**.
2. Create a fresh passkey. Select **Agree and speak**, allow the microphone and talk normally through the five-second countdown.
3. Choose **Call with passkey** and verify with the same passkey. Repeat the voice check. Select **Ring Grandma**, switch to her tab and answer.
4. To try a mismatch, verify your passkey again, then have a consenting teammate speak instead. A failed check stops before ringing.

## Full Mac demo

1. Install Node 22+, Chrome or Safari, cloudflared, and 1Password CLI with desktop integration. Run `npm ci`. Import `scam-shield.env.template` into the 1Password Environment named `scam-shield` and fill in its values.
2. Double-click **Grandma.command** and approve the 1Password prompt. Keep Terminal and [Grandma’s phone](http://localhost:3010/grandma) open. The launcher opens Grok Bot and starts a temporary caller-only tunnel. Browsers may silence ringing until the first interaction.
3. Open the [private dashboard](http://localhost:3010/). Wait for the phone link. Enter a name under **Family passkeys**, then select **Create private invite**. Show the private QR only to the intended person. Whoever redeems it first can use that name. Each new invitation cancels the previous one and expires in five minutes.
4. On the phone, scan the invitation, create the passkey and select 1Password if desired. Then choose **Call with passkey**, **Verify passkey**, and **Ring Grandma**. Grandma taps **Answer** and allows microphone access. Subsequent calls use the ordinary QR on the dashboard.
5. Revoke access on the dashboard to prevent future logins. Public keys and labels live in the ignored local `.family-keys.json`. A new tunnel hostname requires new enrollment. For same-Mac testing choose **On this computer** and use localhost.

For voice checks in the full app, run `npm run setup:voice` before launching, then check **Require voice match too** when inviting a member. This selects local enrollment. Voice-required credentials expire when the server exits. Existing passkey-only credentials remain separate and valid unless revoked. Phone links support passkeys only.

Keep the dashboard private. The public link permits anyone with the URL to use billable voice screening. Only expose the limited proxy in `scripts/phone-link.js`. Call audio is relayed by the proxy and server, without end-to-end encryption. Keep the Mac account trusted and locked when unattended.

## Private voice experiment

Double-click **Voice-Local.command**. This separate localhost-only session opens port 3011 without xAI, Grok Bot, Twilio or a tunnel. Create an invitation, click **Open invitation**, and use a new passkey. Tap **Agree and speak** to provide five seconds of ordinary speech at enrollment and again after signing in. Avoid saying secrets. The encrypted speaker embedding is bound to the credential ID and held in server memory. Exit the process to discard it. The saved passkey may remain in your manager.

The sample is compared by cosine similarity with an experimental threshold of 0.65. This is not a liveness test. Replays or cloned voices may match, and different microphones can cause false rejections. No real-speaker accuracy testing has been performed.

The setup script puts [the speaker model](https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx) at `.models/speaker.onnx` (SHA-256 `e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25`).

## Developer tools used

- **1Password Environments and `op run`**: every secret (xAI key, Twilio credentials, the family safe word, Grandma's number) lives in one 1Password Environment and is injected into the server process at start. There is no `.env` file.
- **1Password CLI** 2.41 or later.
- **Grok realtime voice** (`grok-voice-latest`) for the conversation, tool calling and the roast.
- **xAI text-to-speech** in the automated call test.
- **Twilio Programmable Voice and Media Streams** for the optional phone number.

## What stays secret

| Secret | Who receives it |
|---|---|
| Family safe word | The server reads the reference. Grok hears any phrase spoken during screening. |
| Grandma's phone number | The server and Twilio only |
| xAI and Twilio credentials | The server only |

`src/vault.js` is the only file that reads these values. Text sent to the dashboard and logs is passed through `redact()` first.

Known limits:

- After a correct answer, that one Grok session has heard the right phrase. The server refuses transfer even after a match.
- Matching tolerates small speech-to-text slips (roughly one letter in seven), so pick three plain, distinct words.
- Twilio carries the call audio, as any phone carrier does.

## Local tests

Run `npm test` for screening and Guardian tests, `npm run test:browser` for virtual WebAuthn enrollment and calls, and `npm run test:voice` for the local model with generated audio and a simulated rejection. Browser tests require Chrome.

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
