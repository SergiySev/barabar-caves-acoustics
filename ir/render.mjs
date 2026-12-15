// Renders cave echo files (impulse responses) from the web sound model. Run: node ir/render.mjs <work folder>
// The work folder must hold dry.f32 (mono, 48 kHz, 32-bit float), used for the previews.
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { spawn } from 'node:child_process';
const here = import.meta.dirname, root = path.dirname(here), work = path.resolve(process.argv[2]);
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json' };
// The listener faces the source, so the direct sound is in the middle (the web page always faces north).
const panOld = 'const sinAz = dx / Math.sqrt(dx * dx + dz * dz + 0.18 * 0.18);';
const panNew = `const fx = model.src.x - model.lis.x, fz = model.src.z - model.lis.z, fl = Math.hypot(fx, fz) || 1;
    const sinAz = (-fz * dx + fx * dz) / fl / Math.sqrt(dx * dx + dz * dz + 0.18 * 0.18);`;
let child;
const server = http.createServer((q, r) => {
  const u = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  if (q.method === 'POST') {
    const c = []; q.on('data', (d) => c.push(d)); q.on('end', () => {
      const b = Buffer.concat(c);
      if (u === '/log') console.log(b.toString());
      else if (u.startsWith('/save/')) fs.writeFileSync(path.join(work, path.basename(u) + '.f32'), b);
      r.end('ok');
      if (u === '/done') { child.kill(); server.close(); process.exit(b.toString() === 'ok' ? 0 : 1); }
    }); return;
  }
  const f = u === '/dry.f32' ? path.join(work, 'dry.f32') : path.join(root, path.normalize(u));
  if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); return r.end(); }
  let body = fs.readFileSync(f);
  if (u === '/viewer/audio.js') {
    const s = body.toString(); if (!s.includes(panOld)) throw new Error('audio.js changed: pan patch does not fit');
    body = s.replace(panOld, () => panNew);
  }
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' }); r.end(body);
});
server.listen(0, '127.0.0.1', () => {
  child = spawn(chrome, ['--headless=new', '--no-first-run', '--user-data-dir=' + path.join(work, 'profile'),
    `http://127.0.0.1:${server.address().port}/ir/render.html`], { stdio: 'ignore' });
});
setTimeout(() => { console.log('TIMEOUT'); child?.kill(); process.exit(2); }, 540000);
