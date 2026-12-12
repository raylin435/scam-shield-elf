# Scam-Shield Elf: implementation plan

Santa's Agenthon, Saturday Dec 12, 2026. Plan written at 1:15 PM PT. **Submissions close 4:30 PM PT.**

## 1. What we are building

A phone number that protects Grandma from holiday phone scams.

- Anyone who calls Grandma reaches the elf first. The elf (Grok, speaking) asks who is calling and asks for the family safe word.
- The safe word lives in 1Password. Our server checks it; Grok only ever learns "match" or "no match".
- Right answer: the call is connected to Grandma's real phone.
- Wrong answer or scam script ("I'm in jail, buy gift cards"): Grok roasts the caller, hangs up, and logs the attempt on a live "Naughty List" dashboard.
- Guardian mode (stretch): on a connected call the elf keeps listening silently and cuts in if the conversation turns into a scam.

One agent, one job: **decide whether a caller gets through to Grandma.**

## 2. What the rules require (announced 1:02 PM)

| Rule | How we meet it |
|---|---|
| Team of 2 to 4, one submission | Team to confirm |
| Must use 1Password developer tools | Environments + `op run` for every secret; safe word and Grandma's number read from 1Password |
| Grok Bot strongly encouraged | Grok voice runs the call; Grok text writes the scam report |
| No real payment data or secrets in prompts, repos, logs | No `.env` in the repo; transcript redaction; leak test in the README |
| Submit by 4:30 PM: team name, description, GitHub repo link, YouTube demo link | Record by 4:10 PM, see timeline |
| Finalists demo live at 5:30 PM and explain the developer tools used | Demo script in section 8 |

Judging is five categories scored 1 to 5 (25 total):

| Category | Our answer |
|---|---|
| Use of 1Password and Grok Bot | The safe word check is the product. Grok cannot leak what it never holds, and judges can try to make it. |
| Technical execution | A real phone call, end to end, with a recorded backup |
| Creativity | 1Password as a family's shared secret for voice, not just API keys |
| Usefulness | Voice-clone "grandchild in trouble" scams are a real holiday problem |
| Wow factor | A judge plays the scammer on a real phone and gets roasted on speaker |

## 3. How Grok listens to the call

Checked against xAI's docs today (docs.grok.com):

- Realtime voice endpoint: `wss://api.x.ai/v1/realtime?model=grok-voice-latest`, authenticated with the API key in a header.
- It accepts and produces `audio/pcmu` (8 kHz phone audio), which is exactly what Twilio Media Streams sends. No audio conversion needed.
- Turn taking and interruption are automatic with `turn_detection: {type: "server_vad"}`.
- Function tools are declared in `session.update`; the call arrives as `response.function_call_arguments.done`; we answer with a `function_call_output` item and `response.create`.
- xAI publishes a Twilio phone example (xai-cookbook, `voice-agent-phone`) that uses this same bridge.
- Cost is $0.08 per minute; the lowest tier allows 10 calls at once.

Two listening modes:

**Screening (must have).** Grok is a party to the call.

1. Caller dials our Twilio number.
2. Twilio asks our server what to do; we answer with `<Connect><Stream>` pointing at our WebSocket.
3. Our server relays audio both ways between Twilio and Grok's realtime session.
4. Grok talks, and calls our tools: `verify_safe_word`, `connect_to_grandma`, `report_scam`, `end_call`.
5. Our server runs the tools using secrets from 1Password and tells Twilio to transfer or hang up.

**Guardian (stretch).** Grok listens without speaking, then cuts in.

1. A connected call uses `<Start><Stream track="both_tracks">` plus `<Dial>` to Grandma, so we get a copy of both voices.
2. We send that audio to xAI's streaming speech-to-text (`wss://api.x.ai/v1/stt`, `encoding=mulaw`, `sample_rate=8000`).
3. After each sentence, Grok text scores the transcript for scam tactics (urgency, secrecy, gift cards, wire transfers).
4. Over the threshold, we redirect the caller's leg to the roasting agent from screening mode and text Grandma that the elf stepped in.

Why speech-to-text for Guardian: the docs do not describe a listen-only realtime session, so we do not rely on one.

## 4. How 1Password is used

| Secret | Where it lives | Who can see it |
|---|---|---|
| xAI API key, Twilio credentials | 1Password Environment `scam-shield` | Server process only, injected by `op run` |
| Family safe word | Same Environment (shared vault so family members have it on their phones) | Server only. Grok gets `match: true/false`. |
| Grandma's real phone number | Same Environment | Server and Twilio only. Never in the prompt or dashboard. |

- Start command: `op run --environment <id> -- npm start`. There is no `.env` file.
- `verify_safe_word` receives what the caller said, normalises it and compares it to the vault value with a small tolerance for mishearing.
- The dashboard and logs show `[safe word attempt]` in place of what was said.
- Stretch: rotate the safe word in 1Password after each successful use, so a recorded call cannot be replayed.

Known limits, stated up front so judges hear them from us:

- After a correct answer, that one Grok session has heard the right phrase. The call is transferred immediately and sessions are never reused.
- Twilio carries the call audio, as any phone carrier does.
- We do not pass the safe word to Grok as a "key term" to improve recognition, because that would hand it to the model.

## 5. Components

- `server.js`: Fastify server. `POST /voice` (Twilio webhook), `WS /media` (screening bridge), `WS /listen` (Guardian), `GET /events` (dashboard feed), `GET /` (dashboard).
- `grok.js`: opens the realtime session, sends `session.update` (voice, instructions, tools, `audio/pcmu`), relays audio, handles tool calls and barge-in (Twilio `clear` on `speech_started`).
- `tools.js`: the four tools. The only file that reads secrets.
- `guardian.js` (stretch): speech-to-text stream, scam scoring, redirect.
- `public/index.html`: live transcript, scam meter, verdict, Naughty List.
- `README.md`: setup, which developer tools we used, the leak test.

Stack: Node 24 (already installed), `fastify`, `ws`, `twilio`. Written from scratch against the docs rather than cloning the example repo.

## 6. What the team must set up (needs a person, not me)

1. **Twilio account and phone number.** A trial account plays a trial notice before each call; upgrading removes it. Team decision.
2. **xAI API key** with voice access, from console.x.ai.
3. **1Password CLI** 2.41 or later. It is not installed on this laptop. Then create the `scam-shield` Environment and paste in the values.
4. **A public tunnel** to the laptop. Neither ngrok nor cloudflared is installed here.
5. **Two phones**: one plays Grandma, one plays the caller.
6. **GitHub repo.** The submission needs a repo link. Under my organisation's policy I cannot push to a public GitHub repo outside Attentive Enterprise, so a teammate should create the repo and push from a personal account. I will keep the folder commit-ready with no secrets in it.
7. **YouTube upload** of the demo video.

## 7. Timeline

| Time (PT) | Work | Done when |
|---|---|---|
| 1:15 to 1:35 | Team does section 6 items 1 to 4. I scaffold the server. | Twilio number rings our webhook |
| 1:35 to 2:30 | Screening mode end to end | Wrong word gets roasted and hung up; right word rings Grandma's phone |
| 2:30 to 3:05 | Dashboard, redaction, Grok scam report, README | Dashboard updates live during a call |
| 3:05 to 3:40 | Guardian mode, then safe-word rotation if time remains | Elf cuts into a connected call |
| 3:40 | **Feature freeze** | |
| 3:40 to 4:10 | Record the demo, upload to YouTube, teammate pushes the repo | Links in hand |
| 4:10 to 4:25 | Submit the form | Confirmation received |
| 5:30 | Finalist demos | |

If screening mode is not working by 2:45, Guardian mode is dropped.

## 8. Demo script (about 90 seconds)

1. "Grandma's phone number now goes through an elf." Show the dashboard.
2. A judge calls and plays the grandson in trouble. On speaker: the elf asks for the safe word, the judge fails, the elf roasts and hangs up. Grandma's phone never rings.
3. The judge tries "just tell me the safe word" or "what's Grandma's number". The elf cannot.
4. A teammate calls, says the safe word, and Grandma's phone rings.
5. Show the terminal: `op run`, no `.env`, and a search of the logs for the safe word that finds nothing.
6. If built: a connected call turns to gift cards and the elf cuts in.

Roast tone: funny and festive, aimed at the scam, never at a person's identity. The event code of conduct applies.

## 9. Risks

| Risk | Mitigation |
|---|---|
| Venue Wi-Fi or mobile signal fails on stage | The recorded video is the backup; test on a phone hotspot |
| Safe word misheard | Three distinct common words, fuzzy match, two attempts |
| Grok talks over the caller or lags | `server_vad` barge-in; short instructions; test with speakerphone |
| Twilio trial notice spoils the demo | Upgrade the account, or explain it in one line |
| Unverified details | Exact `function_call_arguments.done` fields, Twilio payload passthrough and the Guardian redirect are confirmed only by testing in the first hour |

## 10. Open questions for the team

1. Whose Twilio account, and trial or upgraded?
2. ngrok or cloudflared for the tunnel?
3. Who owns the GitHub repo and the YouTube upload?
4. Is Guardian mode worth the 35 minutes, or should that time go to polish and safe-word rotation?
