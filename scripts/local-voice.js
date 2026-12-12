import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {buildApp} from '../src/server.js';
import {voiceMatcher} from '../src/voice-match.js';

// No external credentials, tunnel, or persistent biometric storage in the lab.
Object.assign(process.env,{XAI_API_KEY:'disabled',FAMILY_SAFE_WORD:'disabled',GRANDMA_PHONE:'disabled',PUBLIC_HOST:''});
const matcher=voiceMatcher(randomBytes(32).toString('hex'));
const app=await buildApp({dryRun:true,quiet:true,matcher,familyOnly:true});
await app.listen({host:'127.0.0.1',port:3011});
console.log('Private session at http://localhost:3011');
for (const url of ['http://localhost:3011/grandma','http://localhost:3011/']) {
  const opener = {darwin:'open',win32:'explorer.exe'}[process.platform] || 'xdg-open';
  execFile(opener,[url],error=>{ if(error) console.log('Open '+url); });
}
