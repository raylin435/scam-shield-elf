// Run separately from the voice server, without op run.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { WebSocket, WebSocketServer } from 'ws';

const app = 'http://127.0.0.1:' + Number(process.argv[2] || 3010);
import { readFile } from 'node:fs/promises';
const files = new Map();
for (const file of ['call.html','audio.js','style.css','wave.js','elf.png','elf-mad.png','elf-glad.png']) {
  const type = file.endsWith('.png') ? 'image/png' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html';
  files.set(file === 'call.html' ? '/call' : '/' + file, { type, body: await readFile(new URL('../public/' + file, import.meta.url)) });
}
files.set('/passkeys.js',{type:'text/javascript',body:await readFile(new URL('../node_modules/@simplewebauthn/browser/dist/bundle/index.umd.min.js',import.meta.url))});
let host;

const proxy = http.createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  if (!host || req.method !== 'GET' || !files.has(path)) return res.writeHead(404).end();
  try {
    const { type, body } = files.get(path);
    res.writeHead(200, { 'Content-Type': type === 'image/png' ? type : type + '; charset=utf-8',
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
    res.end(body);
  } catch { res.writeHead(502).end(); }
});
const calls = new WebSocketServer({ noServer: true, maxPayload: 65536 });
let recent = [];
proxy.on('upgrade', (req, socket, head) => {
  recent = recent.filter(t => Date.now() - t < 60000);
  if (!host || !['/web-call','/family-call'].includes(req.url) || req.headers.origin !== 'https://' + host ||
      calls.clients.size >= 2 || recent.length >= 6) return socket.destroy();
  calls.handleUpgrade(req, socket, head, (client) => {
    recent.push(Date.now());
    const upstream = new WebSocket(app.replace('http:', 'ws:') + req.url, {origin:req.headers.origin});
    // The browser can send its first challenge request before the local socket opens.
    client.pause();
    upstream.once('open',()=>client.resume());
    for (const [from, to] of [[client, upstream], [upstream, client]]) {
      from.on('message', (data, binary) => {
        if (to.readyState === WebSocket.OPEN) to.send(data, { binary });
      });
      from.on('error', () => from.terminate());
      from.on('close', () => to.close());
    }
  });
});
proxy.listen(0, '127.0.0.1', () => {
  const url = 'http://127.0.0.1:' + proxy.address().port;
  const tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--protocol', 'http2', '--url', url]);
  tunnel.stderr.on('data', async data => {
    const text = data.toString();
    if (text.includes(' ERR ') || text.includes('Registered tunnel')) console.error(text.trim());
    const match = text.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)\b/);
    if (!match || host) return;
    host = match[1];
    console.log('Phone link: https://' + host + '/call');
    let registered = false;
    async function register() {
      try {
        const result = await fetch(app+'/phone-host',{method:'POST',headers:{'Content-Type':'application/json','x-phone-link':'1'},body:JSON.stringify({host})});
        if(!result.ok) throw Error('Host rejected');
        const response = await fetch(app + '/call-url');
        const info = await response.json();
        if (!registered) console.log('Dashboard QR target:', info.url);
        registered = true;
      } catch { registered = false; }
    }
    await register();
    setInterval(register, 10000);
  });
  tunnel.on('exit', () => process.exit(1));
  process.on('exit', () => tunnel.kill());
  for (const sig of ['SIGTERM','SIGINT']) process.on(sig, () => process.exit(0));
});
