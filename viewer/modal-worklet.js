// Low-frequency modal resonator bank for the Sudama cave.
// Each room eigenmode is an impulse-invariant 2nd-order damped resonator running at ~1500 Hz
// (decimated by integer D from the AudioContext's native sampleRate):
//
//   y[k] = a1 * y[k-1] - a2 * y[k-2] + b * gs * x[k-1],   output += gr * y[k]
//   gs = mode shape at source, gr = (c^2 / V) * mode shape at listener.
//
// Features:
// - Progressive mode tiers: growing N preserves states y1, y2, gs, gr, gsT, grT for 0..oldN-1
// - Buffer reuse when N is unchanged (zero GC churn on temperature drag)
// - Denormal flushing in Lowpass6 and resonators (prevents CPU spikes during silence)
// - Smooth ~25 ms fade-out on 'silence'/'reset' (zero clicks)
// - Throttled ~15 Hz level/hasEnergy meter that goes completely silent (0 IPC) when idle

class Lowpass6 {
  // 6th-order Butterworth low-pass made of 3 cascaded Direct Form I biquads
  constructor(fc, fs) {
    this.c = [];
    this.s = new Float64Array(12);
    const qs = [0.5176380902050415, 0.7071067811865476, 1.9318516525781366];
    const clampedFc = Math.min(fc, fs * 0.45);
    const w0 = (2 * Math.PI * clampedFc) / fs;
    const cw = Math.cos(w0);
    const sw = Math.sin(w0);
    for (let i = 0; i < 3; i++) {
      const q = qs[i];
      const al = sw / (2 * q);
      const a0 = 1 + al;
      this.c.push(new Float64Array([
        (1 - cw) / 2 / a0,
        (1 - cw) / a0,
        (1 - cw) / 2 / a0,
        (-2 * cw) / a0,
        (1 - al) / a0,
      ]));
    }
  }

  reset() {
    this.s.fill(0);
  }

  run(x) {
    const s = this.s;
    const cs = this.c;
    for (let i = 0; i < 3; i++) {
      const c = cs[i];
      const o = i * 4;
      let y = c[0] * x + c[1] * s[o] + c[2] * s[o + 1] - c[3] * s[o + 2] - c[4] * s[o + 3];
      // Flush IEEE-754 subnormals once both output taps drop below -500 dBFS (prevents x86 CPU spikes)
      if (y > -1e-25 && y < 1e-25 && s[o + 2] > -1e-25 && s[o + 2] < 1e-25 && x > -1e-25 && x < 1e-25) {
        y = 0;
        s[o + 2] = 0;
        s[o + 3] = 0;
      }
      s[o + 1] = s[o];
      s[o] = x;
      s[o + 3] = s[o + 2];
      s[o + 2] = y;
      x = y;
    }
    return x;
  }
}

class ModalBank extends AudioWorkletProcessor {
  constructor() {
    super();
    this.D = Math.max(1, Math.round(sampleRate / 1500));
    this.fsLow = sampleRate / this.D;
    this.lpIn = new Lowpass6(330, sampleRate);
    this.lpOut = new Lowpass6(330, sampleRate);

    this.N = 0;
    this.y1 = null;
    this.y2 = null;
    this.gs = null;
    this.gr = null;
    this.gsT = null;
    this.grT = null;
    this.a1 = null;
    this.a2 = null;
    this.b = null;

    this.phase = 0;
    this.xPrev = 0;
    this.hold = 0;

    // Smooth silence fade (~25 ms)
    this.silencing = false;
    this.fadeGain = 1.0;
    this.fadeStep = 1.0 / Math.max(1, Math.round(0.025 * sampleRate));

    // Throttled ~15 Hz metering with zero idle IPC
    this.meterBlocks = Math.max(1, Math.round(sampleRate / (128 * 15)));
    this.blocks = 0;
    this.peak = 0;
    this.hasEnergy = false;
    this.silentHold = 0;
    this.postedSilent = true;
    this._meterMsg = { type: 'level', peak: 0, hasEnergy: false };

    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  onMessage(m) {
    if (!m || !m.type) return;

    if (m.type === 'modes') {
      const freq = m.freq;
      const t60 = m.t60;
      if (!freq || !t60) return;
      const newN = freq.length;
      const oldN = this.N;
      const T = 1 / this.fsLow;
      const nyqSafe = this.fsLow * 0.49;

      if (newN !== oldN) {
        const y1 = new Float64Array(newN);
        const y2 = new Float64Array(newN);
        const gs = new Float32Array(newN);
        const gr = new Float32Array(newN);
        const gsT = new Float32Array(newN);
        const grT = new Float32Array(newN);
        const a1 = new Float64Array(newN);
        const a2 = new Float64Array(newN);
        const b = new Float64Array(newN);

        // Preserve existing resonator states & gains across progressive tier upgrades
        if (oldN > 0 && this.y1) {
          const keep = Math.min(oldN, newN);
          y1.set(this.y1.subarray(0, keep));
          y2.set(this.y2.subarray(0, keep));
          gs.set(this.gs.subarray(0, keep));
          gr.set(this.gr.subarray(0, keep));
          gsT.set(this.gsT.subarray(0, keep));
          grT.set(this.grT.subarray(0, keep));
        }

        this.N = newN;
        this.y1 = y1;
        this.y2 = y2;
        this.gs = gs;
        this.gr = gr;
        this.gsT = gsT;
        this.grT = grT;
        this.a1 = a1;
        this.a2 = a2;
        this.b = b;
      }

      // Reuse a1, a2, b in-place when newN === oldN (avoids GC churn on temp slider drag)
      const { a1, a2, b } = this;
      for (let i = 0; i < newN; i++) {
        const fi = Math.min(Math.max(freq[i], 1.0), nyqSafe);
        const ti = Math.max(t60[i], 0.05);
        const w = 2 * Math.PI * fi;
        const d = 6.907755278982137 / ti;
        const wd = Math.sqrt(Math.max(w * w - d * d, 1e-6));
        const r = Math.exp(-d * T);
        a1[i] = 2 * r * Math.cos(wd * T);
        a2[i] = r * r;
        b[i] = (T * r * Math.sin(wd * T)) / wd;
      }
    } else if (m.type === 'ping') {
      // Messages arrive in order: the reply means every earlier message is applied
      this.port.postMessage({ type: 'pong' });
    } else if (m.type === 'gains') {
      // Guard gains arriving before modes or with mismatched length during tier transition
      if (!this.gsT || !this.grT) return;
      if (m.gs && m.gs.length !== this.N) return;
      if (m.gr && m.gr.length !== this.N) return;
      if (m.gs) this.gsT.set(m.gs);
      if (m.gr) this.grT.set(m.gr);
    } else if (m.type === 'silence' || m.type === 'reset') {
      if (!this.hasEnergy && this.peak < 1e-7) {
        this._clearStates();
      } else {
        this.silencing = true;
      }
    }
  }

  _clearStates() {
    if (this.y1) {
      this.y1.fill(0);
      this.y2.fill(0);
    }
    this.lpIn.reset();
    this.lpOut.reset();
    this.xPrev = 0;
    this.hold = 0;
    this.silencing = false;
    this.fadeGain = 1.0;
  }

  process(inputs, outputs) {
    const out = outputs[0] && outputs[0][0];
    if (!out) return true;
    const inp = inputs[0] && inputs[0][0];
    const blockLen = out.length;
    const N = this.N;

    if (!N) {
      out.fill(0);
      return true;
    }

    const { a1, a2, b, y1, y2, gs, gr, gsT, grT, D, lpIn, lpOut } = this;
    let peak = this.peak;
    let phase = this.phase;
    let xPrev = this.xPrev;
    let hold = this.hold;
    let silencing = this.silencing;
    let fadeGain = this.fadeGain;
    const fadeStep = this.fadeStep;

    for (let i = 0; i < blockLen; i++) {
      const rawIn = (!silencing && inp) ? inp[i] : 0;
      const x = lpIn.run(rawIn);

      if (phase === 0) {
        const xp = xPrev;
        let acc = 0;
        for (let k = 0; k < N; k++) {
          // Smooth source/listener mode gains to eliminate zipper noise on drag
          gs[k] += 0.025 * (gsT[k] - gs[k]);
          gr[k] += 0.025 * (grT[k] - gr[k]);
          let y = a1[k] * y1[k] - a2[k] * y2[k] + b[k] * gs[k] * xp;
          if (y > -1e-30 && y < 1e-30) y = 0;
          y2[k] = y1[k];
          y1[k] = y;
          acc += gr[k] * y;
        }
        xPrev = x;
        hold = acc;
      }
      phase++;
      if (phase >= D) phase = 0;

      let o = lpOut.run(hold);
      if (silencing) {
        fadeGain -= fadeStep;
        if (fadeGain <= 0) {
          fadeGain = 0;
          o = 0;
          // Zero states synchronously at the bottom of the 25 ms fade
          y1.fill(0);
          y2.fill(0);
          lpIn.reset();
          lpOut.reset();
          xPrev = 0;
          hold = 0;
          silencing = false;
          fadeGain = 1.0;
        } else {
          o *= fadeGain;
        }
      }

      out[i] = o;
      const a = o < 0 ? -o : o;
      if (a > peak) peak = a;
    }

    this.phase = phase;
    this.xPrev = xPrev;
    this.hold = hold;
    this.silencing = silencing;
    this.fadeGain = fadeGain;
    this.peak = peak;

    if (++this.blocks >= this.meterBlocks) {
      this.blocks = 0;
      // 18.1 Hz has period 55 ms; a ~67 ms window + 3-tick holdover (~200 ms) avoids zero-crossing flicker
      if (peak > 1e-6) {
        this.silentHold = 3;
        this.hasEnergy = true;
      } else if (this.silentHold > 0) {
        this.silentHold--;
        this.hasEnergy = this.silentHold > 0;
      } else {
        this.hasEnergy = false;
      }

      if (this.hasEnergy || !this.postedSilent) {
        const msg = this._meterMsg;
        msg.peak = peak;
        msg.hasEnergy = this.hasEnergy;
        this.port.postMessage(msg);
        this.postedSilent = !this.hasEnergy;
      }
      this.peak = 0;
    }

    return true;
  }
}

registerProcessor('modal-bank', ModalBank);
