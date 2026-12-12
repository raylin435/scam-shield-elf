// Points the Twilio phone number(s) at this server.
//   op run --environment <id> -- node scripts/set-webhook.js https://<tunnel-host>
import { pointNumbersAt } from '../src/vault.js';

const host = (process.argv[2] || '').replace(/\/+$/, '');
if (!/^https:\/\//.test(host)) {
  console.error('Usage: node scripts/set-webhook.js https://<tunnel-host>');
  process.exit(1);
}
const numbers = await pointNumbersAt(`${host}/voice`);
if (!numbers.length) {
  console.error('This Twilio account has no phone number yet. Get one in the Twilio console first.');
  process.exit(1);
}
console.log(`Calls to ${numbers.join(', ')} now go to ${host}/voice`);
