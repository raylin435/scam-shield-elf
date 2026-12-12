// Browser calls: a caller opens /call on their phone and talks to the elf
// over a WebSocket (16-bit PCM audio at 24 kHz). Grandma's "phone" is the
// /grandma page; a verified caller is bridged to it.

import { localRequest } from './family.js';
import { Call } from './call.js';

const MAX_WEB_CALLS = 6;
const AUDIO_FORMAT = { type: 'audio/pcm', rate: 24000 };

export function registerWebCalls(app, { bus, xaiUrl, authenticate }) {
  const grandmas = new Set();
  let active = 0;
  let counter = 0;

  const json = (socket, obj) => {
    if (socket.readyState === 1) socket.send(JSON.stringify(obj));
  };

  function unbridge(socket, reason) {
    const peer = socket.peer;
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
      hangUp: (outcome) => {
        const text =
          outcome === 'passkey_required' ? 'Word matched. Use your family passkey to call Grandma.' :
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

  app.get('/family-call', { websocket: true }, (socket,req) => {
    authenticate(socket, req, (member) => {
      const grandma = [...grandmas].find(g => !g.busy && g.readyState === 1);
      if (!grandma) {
        json(socket,{type:'end',text:'Verified. Grandma is offline or busy.'});
        return socket.close();
      }
      const callId = 'family-' + (++counter);
      grandma.busy = true;
      grandma.peer = socket;
      socket.peer = grandma;
      socket.callId = callId;
      json(grandma,{type:'ring',familyName:member.name,callId});
      json(socket,{type:'status',state:'ringing',text:'Passkey verified. Ringing Grandma…'});
      bus.publish({type:'family_ring',callId,name:member.name});
      socket.on('message',(data,binary)=>{
        if(binary && socket.bridged && socket.peer?.readyState===1) socket.peer.send(data);
        else if(!binary) socket.close();
      });
      socket.once('close',()=>{
        unbridge(socket,'The caller hung up.');
        bus.publish({type:'call_end',callId});
      });
    }).catch(()=>socket.close(1008));
  });

  const stop = bus.subscribe(event => {
    if (event.type === 'guardian') for (const line of grandmas)
      json(line, {type:'guardian',state:event.state});
  });
  app.addHook('onClose',async () => stop());

  // ----- Grandma's phone -----
  app.get('/grandma-line', { websocket: true }, (socket,req) => {
    if (!localRequest(req) || req.headers.origin !== 'http://' + req.headers.host) return socket.close(1008);
    socket.isGrandma = true;
    socket.busy = false;
    for(const other of grandmas) {
      if(!other.busy)other.close(4001,'Another phone opened');
    }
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
      if (msg.type === 'answer' && socket.peer && msg.callId === socket.peer.callId && !socket.bridged) {
        if (socket.peer.callId?.startsWith('family-')) bus.publish({type:'family_answer',callId:socket.peer.callId});
        socket.bridged = true;
        socket.peer.bridged = true;
        json(socket.peer, { type: 'status', state: 'bridged', text: 'You are talking to Grandma.' });
      }
      if (msg.type === 'hangup' && socket.peer?.callId === msg.callId) {
        const peer = socket.peer;
        unbridge(socket, 'Grandma hung up.');
        peer?.close();
      }
    });

    socket.on('close', () => {
      grandmas.delete(socket);
      unbridge(socket, 'Grandma hung up.');
      bus.publish({ type: 'grandma', online: grandmas.size > 0 });
    });
  });
}
