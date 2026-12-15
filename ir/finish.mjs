// Turns the raw renders from render.mjs into 24-bit WAV files. Run: node ir/finish.mjs <work folder>
// All echo files share one gain, so the real loudness differences between positions are kept. Same for previews.
import fs from 'node:fs'; import path from 'node:path';
const FS = 48000, work = process.argv[2], here = import.meta.dirname;
const read = (f) => { const b = fs.readFileSync(path.join(work, f)); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
for (const [kind, sec, fade] of [['ir-', 35, 3], ['preview-', Infinity, 3]]) {
  const files = fs.readdirSync(work).filter((f) => f.startsWith(kind) && f.endsWith('.f32')).sort();
  const data = files.map((f) => read(f));
  let peak = 0; for (const a of data) for (const v of a) peak = Math.max(peak, Math.abs(v));
  const g = 0.9 / peak;
  files.forEach((f, n) => {
    const a = data[n], len = Math.min(a.length / 2, sec * FS), nf = fade * FS, b = Buffer.alloc(44 + len * 6);
    b.write('RIFF', 0); b.writeUInt32LE(36 + len * 6, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
    b.writeUInt32LE(FS, 24); b.writeUInt32LE(FS * 6, 28); b.writeUInt16LE(6, 32); b.writeUInt16LE(24, 34); b.write('data', 36); b.writeUInt32LE(len * 6, 40);
    for (let i = 0; i < len; i++) {
      const left = len - i, w = left < nf ? 0.5 - 0.5 * Math.cos((Math.PI * left) / nf) : 1;
      for (let c = 0; c < 2; c++) b.writeIntLE(Math.round(a[2 * i + c] * g * w * 8388607), 44 + i * 6 + c * 3, 3);
    }
    const out = f.replace('.f32', '.wav').replace('ir-', 'sudama-');
    fs.writeFileSync(path.join(here, out), b); console.log(out, (len / FS).toFixed(1) + ' s', 'gain', (20 * Math.log10(g)).toFixed(1) + ' dB');
  });
}
