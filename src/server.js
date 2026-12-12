// Web server: Twilio's webhook, the audio stream, and the live dashboard.

import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import websocket from '@fastify/websocket';
import { Call } from './call.js';
import { assertSecrets, isFromTwilio, isOurAccount } from './vault.js';

const DEFAULT_XAI_URL = 'wss://api.x.ai/v1/realtime?model=grok-voice-latest';

function makeBus() {
  const history = [];
  const listeners = new Set();
  return {
    history,
    publish(event) {
      const stamped = { at: Date.now(), ...event };
      history.push(stamped);
      if (history.length > 300) history.shift();
      for (const fn of listeners) fn(stamped);
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

export async function buildApp(options = {}) {
  const dryRun = options.dryRun ?? process.env.DRY_RUN === '1';
  const xaiUrl = options.xaiUrl || process.env.XAI_REALTIME_URL || DEFAULT_XAI_URL;
  const signatureMode = process.env.TWILIO_SIGNATURE || 'enforce';
  const checkSignature = !dryRun && signatureMode !== 'off';
  assertSecrets({ dryRun });

  const bus = makeBus();
  // Call events are already redacted, so they are safe to log.
  if (process.env.LOG_EVENTS !== '0' && !options.quiet) {
    bus.subscribe((event) => console.log('[event]', JSON.stringify(event)));
  }
  const tickets = new Map();
  const app = Fastify({ logger: false });
  await app.register(formbody);
  await app.register(websocket);
  app.decorate('bus', bus);

  const publicHost = (req) =>
    process.env.PUBLIC_HOST || req.headers['x-forwarded-host'] || req.headers.host;

  app.get('/health', async () => ({ ok: true }));

  app.get('/', async (req, reply) => {
    const file = fileURLToPath(new URL('../public/index.html', import.meta.url));
    reply.type('text/html').send(await readFile(file, 'utf8'));
  });

  app.get('/events', (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const send = (event) => reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    bus.history.forEach(send);
    const stop = bus.subscribe(send);
    const beat = setInterval(() => reply.raw.write(': keep-alive\n\n'), 20_000);
    req.raw.on('close', () => {
      stop();
      clearInterval(beat);
    });
  });

  // Twilio calls this when the phone number rings.
  app.post('/voice', async (req, reply) => {
    const host = publicHost(req);
    const params = req.body || {};
    if (checkSignature) {
      const signature = req.headers['x-twilio-signature'];
      const hosts = [...new Set([host, req.headers.host, req.headers['x-forwarded-host']].filter(Boolean))];
      const signed = hosts.some((h) => isFromTwilio(`https://${h}${req.url}`, params, signature));
      if (!signed) {
        const ours = isOurAccount(params.AccountSid);
        console.warn(
          `[voice] signature mismatch (header ${signature ? 'present' : 'missing'}, hosts tried: ${hosts.join(', ')}, ` +
            `account ${ours ? 'matches' : 'does not match'}, fields: ${Object.keys(params).join(',')})`
        );
        // TWILIO_SIGNATURE=warn lets a call through when only the signature
        // fails but the webhook names our own Twilio account. Used for trial
        // numbers; the default is to refuse.
        if (signatureMode !== 'warn' || !ours) return reply.code(403).send('Forbidden');
      }
    }
    // One-time ticket so only this call can open the audio stream.
    const ticket = crypto.randomBytes(16).toString('hex');
    tickets.set(ticket, Date.now() + 30_000);
    const caller = String(params.From || '').replace(/[^0-9+]/g, '');
    const twiml =
      '<?xml version="1.0" encoding="UTF-8"?><Response><Connect>' +
      `<Stream url="wss://${host}/media">` +
      `<Parameter name="ticket" value="${ticket}"/>` +
      `<Parameter name="caller" value="${caller}"/>` +
      '</Stream></Connect></Response>';
    reply.type('text/xml').send(twiml);
  });

  // Twilio streams the call audio here.
  app.get('/media', { websocket: true }, (socket) => {
    let call = null;
    socket.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.event === 'start') {
        const custom = msg.start?.customParameters || {};
        const expiry = tickets.get(custom.ticket);
        tickets.delete(custom.ticket);
        if (!expiry || expiry < Date.now()) {
          console.warn('[media] rejected a stream without a valid ticket');
          socket.close();
          return;
        }
        call = new Call({
          twilio: socket,
          streamSid: msg.start.streamSid,
          callSid: msg.start.callSid,
          caller: custom.caller,
          bus,
          xaiUrl,
          dryRun,
        });
        call.start();
      } else if (msg.event === 'media' && call) {
        call.onCallerAudio(msg.media.payload);
      } else if (msg.event === 'mark' && call) {
        call.onMark(msg.mark?.name);
      } else if (msg.event === 'stop' && call) {
        call.close();
      }
    });
    socket.on('close', () => call?.close());
  });

  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  buildApp()
    .then((app) => app.listen({ port, host: '0.0.0.0' }))
    .then(() => {
      console.log(`Scam-Shield Elf is listening on http://localhost:${port}`);
      console.log('Point your Twilio number\'s voice webhook at  https://<your-tunnel>/voice  (HTTP POST)');
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
