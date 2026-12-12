// Browser calls: a caller opens /call on their phone and talks to the elf
// over a WebSocket (16-bit PCM audio at 24 kHz). Grandma's "phone" is the
// /grandma page; a verified caller is bridged to it.

import { Call } from './call.js';

const MAX_WEB_CALLS = 6;
const RING_MS = Number(process.env.RING_MS) || 30_000;
const AUDIO_FORMAT = { type: 'audio/pcm', rate: 24000 };

export function registerWebCalls(app, { bus, xaiUrl }) {
  const grandmas = new Set();
  let active = 0;
  let counter = 0;

  const json = (socket, obj) => {
    if (socket.readyState === 1) socket.send(JSON.stringify(obj));
  };

  function unbridge(socket, reason) {
    clearTimeout(socket.ringTimer);
    const peer = socket.peer;
    if (peer) clearTimeout(peer.ringTimer);
    socket.peer = null;
    socket.bridged = false;
    if (!peer) return;
    peer.peer = null;
    peer.bridged = false;
    if (peer.isGrandma) {
      peer.busy = false;
      json(peer, { type: 'idle', text: reason });
    } else {
      json(peer, { type: 'end', outcome: 'connected', text: reason });
    }
  }

  // ----- caller -----
  app.get('/web-call', { websocket: true }, (socket) => {
    if (active >= MAX_WEB_CALLS) {
      json(socket, { type: 'end', outcome: 'busy', text: 'All elves are busy. Try again in a minute.' });
      socket.close();
      return;
    }
    active += 1;
    counter += 1;
    const callId = `web-${Date.now().toString(36)}-${counter}`;

    const line = {
      format: AUDIO_FORMAT,
      sendAudio: (base64) => {
        if (socket.readyState === 1) socket.send(Buffer.from(base64, 'base64'));
      },
      clear: () => json(socket, { type: 'clear' }),
      whenPlayed(fn) {
        this.onPlayed = fn;
        json(socket, { type: 'mark' });
      },
      transfer: () => {
        const grandma = [...grandmas].find((g) => !g.busy && g.readyState === 1);
        if (!grandma) {
          bus.publish({ type: 'error', callId, message: "Grandma's phone is off: open /grandma and tap Switch on" });
          json(socket, { type: 'end', outcome: 'declined', text: 'Safe word verified, but Grandma\'s phone is switched off. Try again in a minute.' });
          setTimeout(() => socket.close(), 500);
          return;
        }
        grandma.busy = true;
        grandma.peer = socket;
        socket.peer = grandma;
        json(grandma, { type: 'ring' });
        json(socket, { type: 'status', state: 'ringing', text: 'Safe word verified. Ringing Grandma…' });
        socket.ringTimer = setTimeout(() => {
          if (socket.bridged) return;
          unbridge(socket, 'Missed call.');
          json(socket, { type: 'end', outcome: 'declined', text: 'Grandma did not pick up. Try again in a minute.' });
          setTimeout(() => socket.close(), 500);
        }, RING_MS);
      },
      hangUp: (outcome) => {
        const text =
          outcome === 'scam'
            ? 'The elf hung up. You are on the naughty list.'
            : 'The elf hung up. No safe word, no Grandma.';
        json(socket, { type: 'end', outcome, text });
        setTimeout(() => socket.close(), 500);
      },
    };

    const call = new Call({ line, callId, caller: `Web caller #${counter}`, bus, xaiUrl });
    call.start();

    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        if (socket.peer && socket.bridged) {
          if (socket.peer.readyState === 1) socket.peer.send(data);
        } else {
          call.onCallerAudio(Buffer.from(data).toString('base64'));
        }
        return;
      }
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.type === 'mark' && line.onPlayed) line.onPlayed();
      if (msg.type === 'hangup') socket.close();
    });

    socket.on('close', () => {
      active -= 1;
      call.close();
      unbridge(socket, 'The caller hung up.');
    });
  });

  // ----- Grandma's phone -----
  app.get('/grandma-line', { websocket: true }, (socket) => {
    socket.isGrandma = true;
    socket.busy = false;
    grandmas.add(socket);
    bus.publish({ type: 'grandma', online: true });

    socket.on('message', (data, isBinary) => {
      if (isBinary) {
        if (socket.peer && socket.bridged && socket.peer.readyState === 1) socket.peer.send(data);
        return;
      }
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.type === 'answer' && socket.peer) {
        clearTimeout(socket.peer.ringTimer);
        socket.bridged = true;
        socket.peer.bridged = true;
        json(socket.peer, { type: 'status', state: 'bridged', text: 'You are talking to Grandma.' });
      }
      if (msg.type === 'hangup') unbridge(socket, 'Grandma hung up.');
    });

    socket.on('close', () => {
      grandmas.delete(socket);
      unbridge(socket, 'Grandma hung up.');
      bus.publish({ type: 'grandma', online: grandmas.size > 0 });
    });
  });
}
