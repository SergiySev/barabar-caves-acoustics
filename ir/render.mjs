// Renders cave echo files (impulse responses) from the web sound model. Run: node ir/render.mjs <work folder>
// The work folder must hold dry.f32 (mono, 48 kHz, 32-bit float), used for the previews.
// For the plugin: node ir/render.mjs <work folder> plugin, then node ir/finish-plugin.mjs <work folder>
import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
import { spawn } from 'node:child_process';
const here = import.meta.dirname, root = path.dirname(here), work = path.resolve(process.argv[2]);
const chrome = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const types = { '.js': 'text/javascript', '.html': 'text/html', '.json': 'application/json' };
// The listener faces the source, so the direct sound is in the middle (the web page always faces north).
const panOld = 'const sinAz = dx / Math.sqrt(dx * dx + dz * dz + 0.18 * 0.18);';
const panNew = `const at = globalThis.lookAt || model.src, fx = at.x - model.lis.x, fz = at.z - model.lis.z, fl = Math.hypot(fx, fz) || 1;
    const sinAz = (-fz * dx + fx * dz) / fl / Math.sqrt(dx * dx + dz * dz + 0.18 * 0.18);`;
// For the plugin: switches for single parts of the model (set by render.html)
const patches = [
  [panOld, panNew],
  ['const directGainVal = (', 'const directGainVal = (globalThis.parts?.direct === false ? 0 : 1) * ('],
  ['* 0.85;', '* (globalThis.parts?.early === false ? 0 : 0.85);'],
  ['nodes.bank.connect(nodes.caveSum);', 'if (globalThis.parts?.low !== false) nodes.bank.connect(nodes.caveSum);'],
];
// The side signal needs its own late echo: the same network, but with other signs at its input
const signsOld = 'const SIGN_IN = new Float32Array([1,  1,  1, -1,  1, -1, -1,  1])';
const signsSide = 'const SIGN_IN = new Float32Array([-1, 1, 1, 1, 1, 1, 1, 1])';
let side = false, child;
const server = http.createServer((q, r) => {
  const u = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  if (q.method === 'POST') {
    const c = []; q.on('data', (d) => c.push(d)); q.on('end', () => {
      const b = Buffer.concat(c);
      if (u === '/log') console.log(b.toString());
      else if (u === '/side') side = b.toString() === 'yes';
      else if (u.startsWith('/save/')) fs.writeFileSync(path.join(work, path.basename(u) + '.f32'), b);
      r.end('ok');
      if (u === '/done') { child.kill(); server.close(); process.exit(b.toString() === 'ok' ? 0 : 1); }
    }); return;
  }
  const f = u === '/dry.f32' ? path.join(work, 'dry.f32') : path.join(root, path.normalize(u));
  if (!fs.existsSync(f) || !fs.statSync(f).isFile()) { r.writeHead(404); return r.end(); }
  let body = fs.readFileSync(f);
  const patch = (list) => {
    let t = body.toString();
    for (const [from, to] of list) {
      if (t.split(from).length !== 2) throw new Error(`${u} changed, this patch does not fit: ${from}`);
      t = t.replace(from, () => to);
    }
    body = t;
  };
  if (u === '/viewer/audio.js') patch(patches);
  if (u === '/viewer/fdn-worklet.js' && side) patch([[signsOld, signsSide]]);
  r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); r.end(body);
});
server.listen(0, '127.0.0.1', () => {
  child = spawn(chrome, ['--headless=new', '--no-first-run', '--user-data-dir=' + path.join(work, 'profile'),
    `http://127.0.0.1:${server.address().port}/ir/render.html${process.argv[3] === 'plugin' ? '?plugin' : ''}`], { stdio: 'ignore' });
});
setTimeout(() => { console.log('TIMEOUT'); child?.kill(); process.exit(2); }, 540000);
