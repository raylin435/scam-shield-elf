import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {buildApp} from '../src/server.js';
import {voiceMatcher} from '../src/voice-match.js';

Object.assign(process.env,{XAI_API_KEY:'test',FAMILY_SAFE_WORD:'test',GRANDMA_PHONE:'test'});
const voice=process.argv.includes('--voice');
const matcher=voice?voiceMatcher('ab'.repeat(32)):null;
const app=await buildApp({dryRun:true,quiet:true,matcher,familyOnly:voice});
await app.listen({host:'127.0.0.1',port:0});
const base='http://localhost:'+app.server.address().port;
const browser=await chromium.launch({channel:'chrome',args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--autoplay-policy=no-user-gesture-required']});
try{
  const ctx=await browser.newContext();
  ctx.setDefaultTimeout(12000);
  ctx.on('page',p=>p.on('pageerror',e=>console.error(e.message)));
  const admin=await ctx.newPage(), g=await ctx.newPage(), c=await ctx.newPage();
  const session=await ctx.newCDPSession(c);
  await session.send('WebAuthn.enable');
  await session.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  await g.addInitScript(()=>{
    window.mics=[];
    const get=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia=async opts=>{const stream=await get(opts);mics.push(...stream.getTracks());return stream};
  });
  await ctx.addInitScript(()=>{
    window.receivedAudio=false;
    const open = WebSocket.prototype.addEventListener;
    window.WebSocket=class extends WebSocket {
      constructor(...args){
        super(...args);
        open.call(this,'message',event=>{
          if(event.data instanceof ArrayBuffer && event.data.byteLength===1920)
            window.receivedAudio=true;
        });
      }
    };
  });
  await g.goto(base+'/grandma');
  await g.getByText('Waiting for a family call.').waitFor();
  await admin.goto(base);
  await admin.fill('#memberName','Robin');
  if(voice)await admin.locator('#voice:checked').waitFor();
  await admin.click('#inviteForm button');
  await admin.locator('#inviteLink').waitFor();
  const url=await admin.locator('#inviteLink').getAttribute('href');
  await c.goto(url);
  const click=name=>c.locator('#family').filter({hasText:name}).click();
  await click('Create family passkey');
  await click('Save passkey');
  if(voice)await click('Agree and speak');
  await c.getByText(/Passkey saved/).waitFor();
  console.log('Enrolled');
  await c.goto(url);
  await c.reload();
  await click('Create family passkey');
  await c.getByText(/Invite expired/).waitFor();
  await c.goto(base+'/call');
  await c.reload();
  await click('Call with passkey');
  await click('Verify passkey');
  if(voice)await click('Agree and speak');
  await click('Ring Grandma');
  await g.getByText('Robin is calling.').waitFor();
  assert.equal(await g.evaluate(()=>mics.length),0);
  await g.click('#answer');
  await c.getByText('You are talking to Grandma.').waitFor();
  await Promise.all([c,g].map(page=>page.waitForFunction(()=>window.receivedAudio)));
  await g.click('#hang');
  await c.getByText('Grandma hung up.').waitFor();
  assert(await g.evaluate(()=>mics.length===1 && mics[0].readyState==='ended'));
  if(voice){
    matcher.matches=()=>false;
    await click('Call with passkey');
    await click('Verify passkey');
    await click('Agree and speak');
    await c.getByText('Voice check failed.').waitFor();
    assert.equal(app.bus.history.filter(e=>e.type==='family_ring').length,1);
    console.log('Simulated voice mismatch after valid passkey did not ring');
  }
  admin.on('dialog',d=>d.accept());
  await admin.getByText('Revoke').click();
  await admin.getByText('Revoke').waitFor({state:'detached'});
  await click('Call with passkey');
  await click('Verify passkey');
  await c.getByText(/Passkey not verified/).waitFor();
  console.log('Invite reuse blocked, verified call answered, microphone released, revoked passkey rejected');
}finally{await browser.close();await app.close();}
