// Low-frequency part of the cave sound.
// Every room resonance ("mode") is one small ringing filter. The bank runs at a low
// sample rate (about 1500 Hz) because all modes here are below ~250 Hz.
//
// For mode n:  y[k] = a1*y[k-1] - a2*y[k-2] + b*gs*x[k-1]      output += gr*y[k]
//   gs = mode shape at the source, gr = (c^2/V) * mode shape at the listener.

class Lowpass6 {
  // 6th-order Butterworth low-pass made of 3 biquads
  constructor(fc, fs) {
    this.c = [];
    this.s = new Float64Array(12);
    const qs = [0.5176380902, 0.7071067812, 1.9318516526];
    const w0 = 2 * Math.PI * fc / fs, cw = Math.cos(w0), sw = Math.sin(w0);
    for (const q of qs) {
      const al = sw / (2 * q), a0 = 1 + al;
      this.c.push([(1 - cw) / 2 / a0, (1 - cw) / a0, (1 - cw) / 2 / a0, -2 * cw / a0, (1 - al) / a0]);
    }
  }
  run(x) {
    const s = this.s;
    for (let i = 0; i < 3; i++) {
      const c = this.c[i], o = i * 4;
      const y = c[0] * x + c[1] * s[o] + c[2] * s[o + 1] - c[3] * s[o + 2] - c[4] * s[o + 3];
      s[o + 1] = s[o]; s[o] = x; s[o + 3] = s[o + 2]; s[o + 2] = y;
      x = y;
    }
    return x;
  }
}

class ModalBank extends AudioWorkletProcessor {
  constructor() {
    super();
    this.D = Math.max(1, Math.round(sampleRate / 1500));   // decimation factor
    this.fsLow = sampleRate / this.D;
    this.lpIn = new Lowpass6(330, sampleRate);
    this.lpOut = new Lowpass6(330, sampleRate);
    this.n = 0;
    this.phase = 0;
    this.xPrev = 0;
    this.hold = 0;
    this.peak = 0;
    this.blocks = 0;
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  onMessage(m) {
    if (m.type === 'modes') {
      // m.freq [Hz], m.t60 [s]
      const n = m.freq.length, T = 1 / this.fsLow;
      if (n !== this.n) {
        this.n = n;
        this.y1 = new Float64Array(n); this.y2 = new Float64Array(n);
        this.gs = new Float32Array(n); this.gr = new Float32Array(n);
        this.gsT = new Float32Array(n); this.grT = new Float32Array(n);
      }
      this.a1 = new Float64Array(n); this.a2 = new Float64Array(n); this.b = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const w = 2 * Math.PI * m.freq[i], d = 6.9078 / m.t60[i];
        const wd = Math.sqrt(Math.max(w * w - d * d, 1e-6));
        const r = Math.exp(-d * T);
        this.a1[i] = 2 * r * Math.cos(wd * T);
        this.a2[i] = r * r;
        this.b[i] = T * r * Math.sin(wd * T) / wd;
      }
    } else if (m.type === 'gains') {
      if (m.gs) this.gsT.set(m.gs);
      if (m.gr) this.grT.set(m.gr);
    } else if (m.type === 'reset') {
      if (this.y1) { this.y1.fill(0); this.y2.fill(0); }
    }
  }

  process(inputs, outputs) {
    const out = outputs[0][0];
    const inp = inputs[0] && inputs[0][0];
    const N = out.length, n = this.n;
    if (!n) { out.fill(0); return true; }
    const { a1, a2, b, y1, y2, gs, gr, gsT, grT, D } = this;
    for (let i = 0; i < N; i++) {
      const x = this.lpIn.run(inp ? inp[i] : 0);
      if (this.phase === 0) {
        const xp = this.xPrev;
        let acc = 0;
        for (let k = 0; k < n; k++) {
          // smooth the gains so that moving the source or listener makes no clicks
          gs[k] += 0.02 * (gsT[k] - gs[k]);
          gr[k] += 0.02 * (grT[k] - gr[k]);
          const y = a1[k] * y1[k] - a2[k] * y2[k] + b[k] * gs[k] * xp;
          y2[k] = y1[k]; y1[k] = y;
          acc += gr[k] * y;
        }
        this.xPrev = x;
        this.hold = acc;
      }
      this.phase = (this.phase + 1) % D;
      const o = this.lpOut.run(this.hold);
      out[i] = o;
      const a = o < 0 ? -o : o;
      if (a > this.peak) this.peak = a;
    }
    if (++this.blocks >= 32) {
      this.port.postMessage({ type: 'level', peak: this.peak });
      this.peak = 0; this.blocks = 0;
    }
    return true;
  }
}

registerProcessor('modal-bank', ModalBank);
