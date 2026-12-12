import { guardianSender } from '../src/vault.js';
import { randomUUID } from 'node:crypto';
const send = guardianSender();
if (!send) throw new Error('Configure both Grok Bot webhook variables in 1Password.');
const incidentId = 'TEST-' + randomUUID();
const ok = await send({
  event: 'suspected_scam', incidentId, timestamp: new Date().toISOString(),
  failedAttempts: 2, tactics: ['urgency', 'gift cards'], synthetic: true,
}).catch(() => false);
console.log(incidentId, ok ? 'Webhook accepted' : 'Delivery unconfirmed');
if (!ok) process.exitCode = 1;
