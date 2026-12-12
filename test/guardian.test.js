import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { buildApp } from '../src/server.js';
import { watchGuardian } from '../src/guardian.js';
Object.assign(process.env, { XAI_API_KEY: "mock", FAMILY_SAFE_WORD: "test only", GRANDMA_PHONE: "+15555550123" });

test('browser scam reports produce a single restricted alert; no transcript or caller data', async t => {
  const sent = [];
  const app = await buildApp({ dryRun: true, quiet: true, guardian: async e => { sent.push(e); return true; } });
  t.after(() => app.close());
  assert.deepEqual((await app.inject('/guardian-status')).json(), { configured: true });
  for (const callId of ['web-1', 'CA123', 'web-2']) {
    const publish = (type, fields) => app.bus.publish({ type, callId, ...fields });
    publish('call_start');
    publish('line', { text: 'private' });
    publish('verify', { match: callId === 'web-2' });
    if (callId !== 'web-2') {
      for (let n = 0; n < 2; n++) publish('scam', {
        caller: 'private', summary: 'private', tactics: ['urgency', 'gift cards private', 'unknown'],
      });
    }
    publish('call_end');
  }
  await setImmediate();
  assert.equal(sent.length, 1);
  const [{ incidentId, timestamp }] = sent;
  assert.deepEqual(sent[0], { event: 'suspected_scam', incidentId, timestamp, failedAttempts: 1,
    tactics: ['urgency', 'gift cards'] });
  assert.deepEqual(app.bus.history.filter(e => e.type === 'guardian').map(e => e.state), ['pending','accepted']);
  assert.match((await app.inject('/')).body, /Grok Bot Guardian/);
});

test('failed deliveries and bursts are contained', async () => {
  const events = [];
  let listener;
  watchGuardian({ subscribe: fn => { listener = fn; }, publish: e => events.push(e) },
    async () => { throw Error('sensitive'); });
  for (let i = 0; i < 6; i++) {
    listener({ type: 'call_start', callId: 'web-'+i });
    listener({ type: 'scam', callId: 'web-'+i });
  }
  await setImmediate();
  assert.equal(events.filter(e => e.state === 'failed').length, 5);
  assert.equal(events.filter(e => e.state === 'limited').length, 1);
  assert(!JSON.stringify(events).includes('sensitive'));
});
