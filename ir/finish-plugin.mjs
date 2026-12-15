// Makes the echo files of the plugin from the raw renders. Run: node ir/render.mjs <work folder> plugin,
// then node ir/finish-plugin.mjs <work folder>. Needs macOS (afconvert).
//
// Each FLAC file has 4 channels: the echo of the middle signal (left ear, right ear), and the echo of the side signal.
// Each .txt file lists the low resonances of the cave: one decaying tone per line. The plugin can make them quieter.
import fs from 'node:fs'; import path from 'node:path'; import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
const FS = 48000, LENGTH = 35 * FS, FADE = 3 * FS, LN1000 = 6.907755278982137;
const work = path.resolve(process.argv[2]), root = path.dirname(import.meta.dirname), out = path.join(root, 'plugin/resources');
const read = (f) => { const b = fs.readFileSync(path.join(work, f + '.f32')); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };

// The low part of the model, outside of the browser
let Bank;
vm.runInNewContext(fs.readFileSync(path.join(root, 'viewer/modal-worklet.js'), 'utf8'), {
  sampleRate: FS, AudioWorkletProcessor: class { constructor() { this.port = { postMessage() {} }; } },
  registerProcessor: (_, c) => { Bank = c; }, Float32Array, Float64Array, Math,
});

// One click in one resonance with strength 1 gives exp(-d t) (a cos(w t) + b sin(w t)) after the first moments.
// Plays it, and finds a and b with least squares.
function fit(freq, t60) {
  const bank = new Bank(), n = Math.round(0.5 * FS / 128) * 128, y = new Float32Array(n);
  bank.onMessage({ type: 'modes', freq: [freq], t60: [t60] });
  bank.gs[0] = bank.gr[0] = bank.gsT[0] = bank.grT[0] = 1;
  for (let i = 0; i < n; i += 128) {
    const x = new Float32Array(128); if (i === 0) x[0] = 1;
    bank.process([[x]], [[y.subarray(i, i + 128)]]);
  }
  const d = LN1000 / t60, w = Math.sqrt((2 * Math.PI * freq) ** 2 - d * d);
  let cc = 0, cs = 0, ss = 0, yc = 0, ys = 0;
  for (let i = 0.1 * FS; i < n; i++) {
    const t = i / FS, e = Math.exp(-d * t), c = e * Math.cos(w * t), s = e * Math.sin(w * t);
    cc += c * c; cs += c * s; ss += s * s; yc += y[i] * c; ys += y[i] * s;
  }
  const det = cc * ss - cs * cs;
  return { hz: w / (2 * Math.PI), a: (yc * ss - ys * cs) / det, b: (ys * cc - yc * cs) / det };
}

for (const [name, source] of [['hall', '1-both-in-hall'], ['round-room', '4-both-in-round-room'], ['doorway', '2-singer-hall-listener-round-room']]) {
  const [middle, left, right, tail] = ['middle', 'left', 'right', 'side-tail'].map((p) => read(`plugin-${source}-${p}`));
  const all = new Float32Array(4 * LENGTH);
  let peak = 0;
  for (let i = 0; i < LENGTH; i++) {
    const rest = LENGTH - i, fade = rest < FADE ? 0.5 - 0.5 * Math.cos((Math.PI * rest) / FADE) : 1;
    for (let c = 0; c < 2; c++) {
      all[4 * i + c] = fade * middle[2 * i + c];
      all[4 * i + 2 + c] = fade * ((left[2 * i + c] - right[2 * i + c]) / 2 + tail[2 * i + c]);
    }
  }
  for (const v of all) peak = Math.max(peak, Math.abs(v));
  if (!(peak > 0) || !all.every(Number.isFinite)) throw new Error(name + ': the render is empty or has invalid numbers');
  const gain = 0.9 / peak, size = LENGTH * 12, b = Buffer.alloc(44 + size);
  b.write('RIFF', 0); b.writeUInt32LE(36 + size, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(4, 22);
  b.writeUInt32LE(FS, 24); b.writeUInt32LE(FS * 12, 28); b.writeUInt16LE(12, 32); b.writeUInt16LE(24, 34); b.write('data', 36); b.writeUInt32LE(size, 40);
  for (let i = 0; i < all.length; i++) b.writeIntLE(Math.round(all[i] * gain * 8388607), 44 + 3 * i, 3);
  const wav = path.join(work, name + '.wav'), flac = path.join(out, name + '.flac');
  fs.writeFileSync(wav, b);
  execFileSync('afconvert', ['-f', 'flac', '-d', 'flac', wav, flac]);

  const { modes, shapes } = JSON.parse(fs.readFileSync(path.join(work, `modes-${source}.f32`), 'utf8'));
  const lines = modes.freq.map((freq, m) => {
    const { hz, a, b: s } = fit(freq, modes.t60[m]);
    const mid = shapes.middle.gs[m] * shapes.middle.gr[m] * gain;
    const side = (shapes.left.gs[m] - shapes.right.gs[m]) / 2 * shapes.middle.gr[m] * gain;
    return [hz.toFixed(5), modes.t60[m], ...[mid * a, mid * s, side * a, side * s].map((v) => v.toExponential(5))].join(' ');
  });
  fs.writeFileSync(path.join(out, name + '.txt'),
    '# Low resonances of the cave. Columns: Hz, seconds until -60 dB, then cosine and sine part for the middle signal and for the side signal\n' + lines.join('\n') + '\n');
  console.log(name, 'gain', (20 * Math.log10(gain)).toFixed(1), 'dB,', (fs.statSync(flac).size / 1e6).toFixed(1), 'MB,', lines.length, 'resonances');
}
