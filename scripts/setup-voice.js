import {createHash} from 'node:crypto';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';

const model = '.models/speaker.onnx';
const expected = 'e6af4d4c444f3dab01d991bb9b7d5af98eb979e329f6c8880a19d5553561ed25';
const valid = bytes => createHash('sha256').update(bytes).digest('hex') === expected;
const cached = await readFile(model).catch(error => {
  if (error.code !== 'ENOENT') throw error;
});
if (!cached || !valid(cached)) {
  console.log('Downloading the speaker model (27 MB)…');
  const url = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx';
  const response = await fetch(url, {signal: AbortSignal.timeout(120000)});
  if (!response.ok) throw Error('Model download failed with HTTP ' + response.status);
  const data = Buffer.from(await response.arrayBuffer());
  if (!valid(data)) throw Error('Speaker model checksum mismatch');
  await mkdir('.models', {recursive:true});
  const temp = model + '.' + process.pid;
  await writeFile(temp, data, {flag:'wx'});
  await rename(temp, model);
}
console.log('Local speaker model verified.');
