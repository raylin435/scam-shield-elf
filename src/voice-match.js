// Optional speaker similarity check. Never use without a verified passkey.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { accessSync } from 'node:fs';

export function voiceMatcher(secret) {
  if (!secret) return null;
  if (!/^[0-9a-f]{64}$/i.test(secret)) throw Error('Expected a 32-byte hex voice profile key');
  const key = Buffer.from(secret, 'hex');
  const model = '.models/speaker.onnx';
  accessSync(model);
  const {SpeakerEmbeddingExtractor} = createRequire(import.meta.url)('sherpa-onnx-node');
  const extractor = new SpeakerEmbeddingExtractor({model,numThreads:2,provider:'cpu',debug:0});
  function vector(pcm) {
    if(pcm.length!==240000) throw Error('Expected five seconds');
    const samples = new Float32Array(80000);
    let power=0;
    for(let i=0;i<samples.length;i++){
      const offset=Math.floor(i*1.5)*2;
      samples[i]=pcm.readInt16LE(offset)/32768;
      power+=samples[i]**2;
    }
    if(power/samples.length<0.00001) throw Error('Too quiet');
    const stream=extractor.createStream();
    stream.acceptWaveform({sampleRate:16000,samples});
    stream.inputFinished();
    if(!extractor.isReady(stream)) throw Error('Sample too short');
    const embedding=extractor.compute(stream,false);
    const norm=Math.hypot(...embedding);
    if(!Number.isFinite(norm)||!norm)throw Error('Invalid embedding');
    return Array.from(embedding,x=>x/norm);
  }
  return {
    enroll(id,pcm){
      const nonce=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',key,nonce);
      cipher.setAAD(Buffer.from(id));
      const body=cipher.update(JSON.stringify(vector(pcm)));
      return Buffer.concat([nonce,body,cipher.final(),cipher.getAuthTag()]).toString('base64');
    },
    matches(id,profile,pcm){
      const bytes=Buffer.from(profile,'base64');
      const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
      decipher.setAAD(Buffer.from(id));
      decipher.setAuthTag(bytes.subarray(-16));
      const saved=JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]));
      const fresh=vector(pcm);
      return fresh.reduce((sum,x,i)=>sum+x*saved[i],0)>=0.65;
    },
  };
}
