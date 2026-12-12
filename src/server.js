// Web server: the dashboard, browser calls, Twilio's webhook and audio stream.

import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import { voiceMatcher } from './voice.js';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import websocket from '@fastify/websocket';
import QRCode from 'qrcode';
import { Call, maskNumber } from './call.js';
import { familyRoutes, localRequest } from './family.js';
import { registerWebCalls } from './web.js';
import { watchGuardian } from './guardian.js';
import { guardianSender, assertSecrets, hangUp, isFromTwilio, isOurAccount } from './vault.js';

const DEFAULT_XAI_URL = 'wss://api.x.ai/v1/realtime?model=grok-voice-latest';
const PAGES = { '/': 'index.html', '/call': 'call.html', '/grandma': 'grandma.html' };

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
  const phoneEnabled = dryRun || Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN);
  assertSecrets({ dryRun: true });

  const bus = makeBus();
  // Call events are already redacted, so they are safe to log.
  if (process.env.LOG_EVENTS !== '0' && !options.quiet) {
    bus.subscribe((event) => console.log('[event]', JSON.stringify(event)));
  }
  const tickets = new Map();
  const app = Fastify({ logger: false });
  app.addHook('onRequest',async (req,reply)=>{
    reply.header('X-Frame-Options','DENY');
    if(options.familyOnly && ['/web-call','/voice','/media','/phone-host'].includes(req.url.split('?')[0]))
      return reply.code(404).send();
  });
  await app.register(formbody);
  await app.register(websocket);
  app.decorate('bus', bus);

  const publicHost = (req) =>
    process.env.PUBLIC_HOST || req.headers['x-forwarded-host'] || req.headers.host;

  const sendAlert = options.guardian ?? (dryRun ? null : guardianSender());
  const unsubscribe = watchGuardian(bus, sendAlert);
  app.addHook('onClose', async () => unsubscribe());
  app.get('/guardian-status', async () => ({ configured: Boolean(sendAlert) }));

  app.get('/health', async () => ({ ok: true }));

  for (const [route, file] of Object.entries(PAGES)) {
    app.get(route, async (req, reply) => {
      const path = fileURLToPath(new URL(`../public/${file}`, import.meta.url));
      reply.type('text/html').send(await readFile(path, 'utf8'));
    });
  }
  const ASSETS = { '/audio.js': 'text/javascript', '/wave.js': 'text/javascript', '/style.css': 'text/css' };
  for (const [route, type] of Object.entries(ASSETS)) {
    app.get(route, async (req, reply) => {
      const path = fileURLToPath(new URL(`../public${route}`, import.meta.url));
      reply.type(type).send(await readFile(path, 'utf8'));
    });
  }

  // QR code that opens the browser call page on a phone.
  // The address phones can reach: PUBLIC_HOST if set, otherwise the last
  // non-local host a request arrived on (the tunnel).
  const isLocal = (host) => /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(host || '');
  let announcedHost, lastAnnouncement=0;
  const phoneHost=()=>process.env.PUBLIC_HOST || (Date.now()-lastAnnouncement<35000 ? announcedHost : null);
  // Only the loopback tunnel helper can announce a temporary passkey origin.
  app.post('/phone-host', async (req, reply) => {
    if (!localRequest(req) || req.headers.origin || req.headers['x-phone-link'] !== '1' ||
        !/^[a-z0-9-]+\.trycloudflare\.com$/.test(req.body?.host)) return reply.code(403).send({});
    announcedHost = req.body.host;
    lastAnnouncement=Date.now();
    return { ok: true };
  });
  app.get('/passkeys.js',async (_,reply)=>reply.type('text/javascript').send(
    await readFile(new URL('../node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js',import.meta.url))));
  const callUrl = (req) => {
    const host = phoneHost() || req.headers.host;
    return `${isLocal(host) ? 'http' : 'https'}://${host}/call`;
  };
  app.get('/call-url', async (req) => ({ url: callUrl(req) }));
  app.get('/qr.svg', async (req, reply) => {
    const svg = await QRCode.toString(callUrl(req), { type: 'svg', margin: 1 });
    reply.header('Cache-Control', 'no-store').type('image/svg+xml').send(svg);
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

  // ----- browser calls -----
  // Encrypted voice profiles live only for this process, including in the full app.
  const matcher = options.matcher ?? (!dryRun && existsSync('.models/speaker.onnx')
    ? voiceMatcher(crypto.randomBytes(32).toString('hex')) : null);
  const authenticate = familyRoutes(app, phoneHost, options.familyFile ?? (dryRun ? null : undefined),
    matcher, !!options.familyOnly);
  registerWebCalls(app, { bus, xaiUrl, authenticate });

  // ----- phone calls through Twilio -----

  // Twilio calls this when the phone number rings.
  app.post('/voice', async (req, reply) => {
    if (!phoneEnabled) return reply.code(503).send('Phone line is not configured');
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
            `account ${ours ? 'matches' : 'does not match'})`
        );
        // TWILIO_SIGNATURE=warn lets a call through when only the signature
        // fails but the webhook names our own Twilio account. The default is
        // to refuse.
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
    let line = null;
    const send = (obj) => {
      if (socket.readyState === 1) socket.send(JSON.stringify(obj));
    };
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
        const { streamSid, callSid } = msg.start;
        line = {
          format: { type: 'audio/pcmu' },
          sendAudio: (payload) => send({ event: 'media', streamSid, media: { payload } }),
          clear: () => send({ event: 'clear', streamSid }),
          whenPlayed(fn) {
            // Twilio echoes the mark back once everything before it has played.
            this.onPlayed = fn;
            send({ event: 'mark', streamSid, mark: { name: 'final' } });
          },
          hangUp: () => (dryRun ? null : hangUp(callSid)),
        };
        call = new Call({ line, callId: callSid, caller: maskNumber(custom.caller), bus, xaiUrl });
        call.start();
      } else if (msg.event === 'media' && call) {
        call.onCallerAudio(msg.media.payload);
      } else if (msg.event === 'mark' && line?.onPlayed) {
        line.onPlayed();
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
      console.log('Dashboard: /   Browser call: /call   Grandma\'s phone: /grandma   Twilio webhook: /voice');
    })
    .catch((err) => {
      console.error(err.message);
      process.exit(1);
    });
}
