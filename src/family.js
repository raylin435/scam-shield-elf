import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { generateRegistrationOptions, generateAuthenticationOptions,
  verifyRegistrationResponse, verifyAuthenticationResponse } from '@simplewebauthn/server';
import QRCode from 'qrcode';

export function localRequest(req) {
  return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.ip) &&
    /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host) &&
    !req.headers['x-forwarded-host'] && !req.headers['x-forwarded-for'];
}

export function familyRoutes(app, getPublicHost, file = '.family-keys.json', matcher=null, voiceRequired=false) {
  let keys = [];
  if (file) {
    try { keys = JSON.parse(readFileSync(file, 'utf8')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  function save(next) {
    if (file) {
      writeFileSync(file + '.tmp', JSON.stringify(next.filter(k=>!k.profile)), {mode:0o600});
      renameSync(file + '.tmp', file);
    }
    keys = next;
  }
  const invites = new Map();
  app.post('/family-admin', async (req,reply) => {
    reply.header('Cache-Control','no-store');
    if (!localRequest(req) || req.headers.origin !== 'http://' + req.headers.host ||
        req.headers['content-type'] !== 'application/json') return reply.code(403).send({});
    const {action,name,id,local,voice} = req.body || {};
    const remote = getPublicHost();
    const origin = !local && remote ? 'https://' + remote : req.headers.origin;
    for (const [token,i] of invites) if(i.until<=Date.now()) invites.delete(token);
    if(action==='invite') {
      if(typeof name!=='string'||!name.trim()||name.length>36||/[\p{Cc}\p{Cf}]/u.test(name)) return reply.code(400).send({});
      if(voiceRequired && !voice)return reply.code(400).send({});
      if(voice && (!matcher || !origin.startsWith('http://localhost:')))return reply.code(400).send({});
      const token=randomBytes(32).toString('base64url');
      invites.clear();
      invites.set(token,{name:name.trim(),origin,voice:!!voice,until:Date.now()+300000});
      const url=origin+'/call#invite='+token;
      return {url,local:origin.startsWith("http:"),qr:await QRCode.toDataURL(url,{width:240,margin:3})};
    }
    if(action==='cancel') invites.clear();
    if(action==='revoke') save(keys.filter(k=>k.member!==id));
    return {remote, voiceEnabled:!!matcher, voiceRequired, pending:invites.size>0, members:keys.map(({member,name,rpID,profile})=>({member,name,rpID,voice:!!profile}))};
  });

  // Each socket owns exactly one ceremony. Public keys never grant admission by themselves.
  async function authenticate(ws,req,admit) {
    const origin=req.headers.origin;
    const allowed = localRequest(req) && origin==='http://'+req.headers.host && origin.startsWith('http://localhost');
    if(!allowed && !(getPublicHost() && origin==='https://'+getPublicHost())) return ws.close(1008);
    const rpID=new URL(origin).hostname;
    const send=obj=>{if(ws.readyState===1)ws.send(JSON.stringify(obj))};
    const until=Date.now()+120000;
    const timer=setTimeout(()=>ws.close(1008),120000);
    ws.once('close',()=>clearTimeout(timer));
    let stage='begin',invite,challenge,member;
    function fail(text='Passkey not verified. Retry or ask for a new invite.'){
      send({type:'end',text});ws.close(1008);
    }
    let capture;
    function askVoice(complete){
      if(!matcher || !allowed)return fail('Local voice verification unavailable.');
      stage='voice';
      capture={pcm:Buffer.alloc(240000),offset:0,complete};
      send({type:'voice'});
    }
    ws.once('close',()=>capture?.pcm.fill(0));
    async function step(data) {
      const msg=JSON.parse(data);
      const previous=stage;
      stage='waiting';
      if(previous==='begin'&&msg.type==='begin'){
        invite=msg.invite;
        const item=invites.get(invite);
        if(invite && (!item||item.origin!==origin||Date.now()>=item.until))return fail('Invite expired or already used. Request a new QR code.');
        const options=item ? await generateRegistrationOptions({
          rpID,rpName:'Scam-Shield Elf',userName:item.name,userDisplayName:item.name,
          authenticatorSelection:{residentKey:'required',userVerification:'required'},
          supportedAlgorithmIDs:[-7,-257],timeout:90000,
        }) : await generateAuthenticationOptions({rpID,userVerification:'required',timeout:90000});
        challenge=options.challenge;
        stage='verify';
        return send({type:'options',options,name:item?.name});
      }
      if(previous==='verify'&&msg.type==='proof'){
        const checks={response:msg.response,expectedOrigin:origin,expectedRPID:rpID,
          expectedChallenge:challenge,requireUserVerification:true};
        if(invite){
          const result=await verifyRegistrationResponse(checks);
          const item=invites.get(invite);
          if(!result.verified||!item||item.origin!==origin||Date.now()>=Math.min(item.until,until)||ws.readyState!==1)return fail();
          const {id,publicKey,counter}=result.registrationInfo.credential;
          if(keys.some(k=>k.id===id))return fail();
          function register(pcm){
            if(invites.get(invite)!==item || Date.now()>=Math.min(item.until,until) || keys.some(k=>k.id===id))return fail();
            const profile=item.voice?matcher.enroll(id,pcm):undefined;
            save([...keys,{member:randomUUID(),name:item.name,rpID,id,profile,publicKey:Buffer.from(publicKey).toString('base64url'),counter}]);
            invites.delete(invite);
            send({type:'enrolled',name:item.name});
            ws.close();
          }
          return item.voice?askVoice(register):register();
        }
        const k=keys.find(k=>k.id===msg.response.id&&k.rpID===rpID);
        if(!k)return fail();
        const result=await verifyAuthenticationResponse({...checks,credential:{
          id:k.id,publicKey:Buffer.from(k.publicKey,'base64url'),counter:k.counter}});
        if(!result.verified||!keys.includes(k)||Date.now()>=until||ws.readyState!==1)return fail();
        member={...k,counter:result.authenticationInfo.newCounter};
        save(keys.map(key=>key===k?member:key));
        function verified(pcm){
          if(!keys.includes(member) || (member.profile && !matcher.matches(member.id,member.profile,pcm)))return fail('Voice check failed.');
          stage='ready';
          send({type:'verified',name:k.name});
        }
        return member.profile?askVoice(verified):verified();
      }
      if(previous==='ready'&&msg.type==='ready'&&keys.includes(member)&&Date.now()<until){
        clearTimeout(timer);
        ws.off('message',receive);
        return admit(member);
      }
      fail();
    }
    function receive(data,binary){
      if(stage==='voice' && binary && data.length===1920){
        capture.offset+=data.copy(capture.pcm,capture.offset);
        if(capture.offset===capture.pcm.length){
          stage='waiting';
          try{capture.complete(capture.pcm);}
          catch{fail('Voice verification unavailable.');}
          finally{capture.pcm.fill(0);capture=null;}
        }
        return;
      }
      if(binary||data.length>65536||stage==='waiting')return fail();
      step(data).catch(()=>fail());
    }
    ws.on('message',receive);
  }
  return authenticate;
}
