import { randomUUID } from 'node:crypto';

// Only fixed labels may leave the app. Never forward model-generated strings.
const categories = [
  ['urgency', /urgenc|panic|pressure|emergency/i],
  ['gift cards', /gift.?card/i],
  ['money request', /money|payment|cash|bail|wire transfer/i],
  ['impersonation', /impersonat|pretend/i],
  ['secrecy', /secrecy|keep.*secret/i],
  ['cryptocurrency', /crypto|bitcoin/i],
  ['credential request', /password|safe word|credential/i],
];

export function watchGuardian(bus, send) {
  if (!send) return () => {};
  const calls = new Map();
  const recent = [];
  return bus.subscribe((e) => {
    if (!e.callId?.startsWith('web-')) return;
    if (e.type === 'call_start') calls.set(e.callId, { failed: 0, sent: false });
    if (e.type === 'call_end') calls.delete(e.callId);
    const call = calls.get(e.callId);
    if (!call) return;
    if (e.type === 'verify' && e.match === false) call.failed++;
    if (e.type !== 'scam' || call.sent) return;
    call.sent = true;
    const incident = {
      event: 'suspected_scam',
      incidentId: randomUUID(),
      timestamp: new Date().toISOString(),
      failedAttempts: call.failed,
      tactics: categories.filter(([, re]) =>
        e.tactics?.some(t => typeof t === 'string' && re.test(t))
      ).map(([label]) => label),
    };
    const report = (state) => bus.publish({
      type: 'guardian', callId: e.callId, incidentId: incident.incidentId, state,
    });
    // Bound usage on a publicly accessible demo even if callers repeatedly dial.
    while (recent.length && recent[0] <= Date.now() - 60000) recent.shift();
    if (recent.length >= 5) return report('limited');
    recent.push(Date.now());
    report('pending');
    Promise.resolve().then(() => send(incident))
      .then(ok => report(ok ? 'accepted' : 'failed'), () => report('failed'));
  });
}
