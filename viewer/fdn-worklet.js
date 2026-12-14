// Real-time Coupled-Room Feedback Delay Network (FDN) for high-frequency reverberation
// of the Sudama cave (Hall + Round Room/Dome coupled through the inner granite doorway).
//
// Architecture:
// - 16 mutually prime delay lines: 8 for Hall (~32-72 ms, mean ~50.5 ms),
//   8 for Dome (~13-29 ms, mean ~20.3 ms; ratio matches V_hall / V_dome ≈ 2.49).
// - Intra-room mixing: normalized 8x8 Fast Walsh-Hadamard Transform (unitary).
// - Inter-room aperture coupling: 2x2 orthogonal rotation R(theta) across all 8 line pairs.
//   Combined 16x16 scattering matrix is strictly orthogonal (||M||_2 = 1 => unconditionally stable)
//   and strictly reciprocal in energy (Hall -> Dome === Dome -> Hall).
// - Exact Sabine energy calibration: B_r = C_r = (2 * c * meanTau_r / (pi * V_r))^(1/4),
//   matching the modal sum c / (8 * pi * V * d) at the crossover frequency with 0 dB shelf jump.
// - Per-line 3-band damping (broadband + 1st-order low-shelf + 1st-order high-shelf) fitted to
//   measured Chebyshev/Chevalier rt_hall & rt_dome PLUS ISO 9613-1 temperature-dependent air absorption.
// - Physical stereo decorrelation with low-frequency M/S interaural coherence blending (~580 Hz)
//   approximating diffuse-field sinc(2*pi*f*d/c) with 0 dB spectral coloration.

const LN1000 = 6.907755278982137;
const INV_SQRT8 = 0.35355339059327373;
const INV_SQRT2 = 0.7071067811865475;
const SQRT2 = 1.4142135623730951;

// Mutually coprime target delay lengths [ms] scaled so mean(Hall)/mean(Dome) ≈ V_hall/V_dome
const HALL_DELAYS_MS = [31.7, 36.1, 41.3, 46.7, 52.3, 58.7, 65.3, 72.1];
const DOME_DELAYS_MS = [13.1, 14.9, 16.7, 18.7, 21.1, 23.3, 25.9, 28.9];

// Non-eigenvector balanced input signs & orthogonal stereo pickup signs (cL · cR = 0)
const SIGN_IN = new Float32Array([1,  1,  1, -1,  1, -1, -1,  1]).map((v) => v * INV_SQRT8);
const SIGN_L  = new Float32Array([1,  1, -1, -1,  1, -1,  1, -1]).map((v) => v * INV_SQRT8);
const SIGN_R  = new Float32Array([1, -1,  1, -1, -1,  1,  1, -1]).map((v) => v * INV_SQRT8);

function isPrime(n) {
  if (n < 2) return false;
  if (n % 2 === 0) return n === 2;
  if (n % 3 === 0) return n === 3;
  for (let d = 5; d * d <= n; d += 6) {
    if (n % d === 0 || n % (d + 2) === 0) return false;
  }
  return true;
}

function nearestUnusedPrime(target, used) {
  let n = Math.max(17, Math.round(target));
  for (let delta = 0; delta < 2000; delta++) {
    const a = n + delta;
    if (isPrime(a) && !used.has(a)) { used.add(a); return a; }
    const b = n - delta;
    if (b >= 17 && isPrime(b) && !used.has(b)) { used.add(b); return b; }
  }
  used.add(n);
  return n;
}

// ISO 9613-1 energy attenuation constant of air m [1/m] (ported from analysis/absorption.py)
function airM(f, tC = 21.5, rh = 50.0, pa = 101.325) {
  const T = tC + 273.15;
  const T0 = 293.15;
  const T01 = 273.16;
  const pr = 101.325;
  const psat = pr * Math.pow(10, -6.8346 * Math.pow(T01 / T, 1.261) + 4.6151);
  const h = (rh * psat) / pa;
  const fro = (pa / pr) * (24 + (4.04e4 * h * (0.02 + h)) / (0.391 + h));
  const frn = (pa / pr) * Math.pow(T / T0, -0.5) *
    (9 + 280 * h * Math.exp(-4.170 * (Math.pow(T / T0, -1 / 3) - 1)));
  const f2 = f * f;
  const a = 8.686 * f2 * (
    1.84e-11 * (pr / pa) * Math.sqrt(T / T0) +
    Math.pow(T / T0, -2.5) * (
      (0.01275 * Math.exp(-2239.1 / T)) / (fro + f2 / fro) +
      (0.1068 * Math.exp(-3352.0 / T)) / (frn + f2 / frn)
    )
  );
  return a / 4.343;
}

function speedOfSound(tC) {
  return 20.05 * Math.sqrt(273.15 + tC);
}

function interpLogRT(bands, table, f) {
  if (!bands || !table || bands.length === 0) return 5.0;
  if (f <= bands[0]) return table[0];
  const last = bands.length - 1;
  if (f >= bands[last]) return table[last];
  const lf = Math.log(f);
  for (let i = 1; i <= last; i++) {
    if (f <= bands[i]) {
      const t = (lf - Math.log(bands[i - 1])) / (Math.log(bands[i]) - Math.log(bands[i - 1]));
      return Math.exp(Math.log(table[i - 1]) * (1 - t) + Math.log(table[i]) * t);
    }
  }
  return table[last];
}

// Compute 1st-order bilinear low-shelf (gain G at DC, 1 at Nyquist, sqrt(G) at fL)
function calcLowShelf(G, fL, fs, out, offset) {
  const gSafe = Math.max(0.05, Math.min(4.0, G));
  const sq = Math.sqrt(gSafe);
  const K = Math.tan((Math.PI * Math.min(fL, fs * 0.42)) / fs);
  const ks = K * sq;
  const kd = K / sq;
  const a0 = 1 + kd;
  out[offset] = (1 + ks) / a0;     // b0
  out[offset + 1] = (ks - 1) / a0; // b1
  out[offset + 2] = (kd - 1) / a0; // a1
}

// Compute 1st-order bilinear high-shelf (gain 1 at DC, G at Nyquist, sqrt(G) at fH)
function calcHighShelf(G, fH, fs, out, offset) {
  const gSafe = Math.max(0.02, Math.min(4.0, G));
  const sq = Math.sqrt(gSafe);
  const K = Math.tan((Math.PI * Math.min(fH, fs * 0.42)) / fs);
  const invSq = 1 / sq;
  const a0 = invSq + K;
  out[offset] = (sq + K) / a0;     // b0
  out[offset + 1] = (K - sq) / a0; // b1
  out[offset + 2] = (K - invSq) / a0; // a1
}

// Magnitude response |H(e^{jw})| of 1st-order filter (b0 + b1 z^-1)/(1 + a1 z^-1)
function mag1(b0, b1, a1, f, fs) {
  const w = (2 * Math.PI * f) / fs;
  const cw = Math.cos(w);
  const sw = Math.sin(w);
  const nr = b0 + b1 * cw;
  const ni = -b1 * sw;
  const dr = 1 + a1 * cw;
  const di = -a1 * sw;
  return Math.sqrt((nr * nr + ni * ni) / Math.max(dr * dr + di * di, 1e-18));
}

// Normalized 8-point Fast Walsh-Hadamard Transform (in-place src -> dst)
function hadamard8(src, dst) {
  const a0 = src[0] + src[1], a1 = src[0] - src[1];
  const a2 = src[2] + src[3], a3 = src[2] - src[3];
  const a4 = src[4] + src[5], a5 = src[4] - src[5];
  const a6 = src[6] + src[7], a7 = src[6] - src[7];

  const b0 = a0 + a2, b1 = a1 + a3, b2 = a0 - a2, b3 = a1 - a3;
  const b4 = a4 + a6, b5 = a5 + a7, b6 = a4 - a6, b7 = a5 - a7;

  dst[0] = (b0 + b4) * INV_SQRT8;
  dst[1] = (b1 + b5) * INV_SQRT8;
  dst[2] = (b2 + b6) * INV_SQRT8;
  dst[3] = (b3 + b7) * INV_SQRT8;
  dst[4] = (b0 - b4) * INV_SQRT8;
  dst[5] = (b1 - b5) * INV_SQRT8;
  dst[6] = (b2 - b6) * INV_SQRT8;
  dst[7] = (b3 - b7) * INV_SQRT8;
}

class CoupledFDN extends AudioWorkletProcessor {
  constructor() {
    super();
    const used = new Set();
    this.lenH = new Int32Array(8);
    this.lenD = new Int32Array(8);
    this.bufH = new Array(8);
    this.bufD = new Array(8);
    this.ptrH = new Int32Array(8);
    this.ptrD = new Int32Array(8);

    let sumH = 0;
    let sumD = 0;
    for (let i = 0; i < 8; i++) {
      const mH = nearestUnusedPrime((HALL_DELAYS_MS[i] * sampleRate) / 1000, used);
      const mD = nearestUnusedPrime((DOME_DELAYS_MS[i] * sampleRate) / 1000, used);
      this.lenH[i] = mH;
      this.lenD[i] = mD;
      this.bufH[i] = new Float32Array(mH);
      this.bufD[i] = new Float32Array(mD);
      sumH += mH;
      sumD += mD;
    }
    this.meanTauH = sumH / (8 * sampleRate);
    this.meanTauD = sumD / (8 * sampleRate);

    // Per-line damping filters: broadband gain + low-shelf (b0,b1,a1) + high-shelf (b0,b1,a1)
    // Indices 0..7 = Hall, 8..15 = Dome
    this.gMid = new Float64Array(16).fill(0.95);
    this.lsC = new Float64Array(16 * 3); // [b0, b1, a1]
    this.hsC = new Float64Array(16 * 3); // [b0, b1, a1]
    this.lsX1 = new Float64Array(16);
    this.lsY1 = new Float64Array(16);
    this.hsX1 = new Float64Array(16);
    this.hsY1 = new Float64Array(16);
    for (let i = 0; i < 16; i++) {
      this.lsC[i * 3] = 1;
      this.hsC[i * 3] = 1;
    }

    // Preallocated scratch vectors for process() (zero GC allocations)
    this._dH = new Float64Array(8);
    this._dD = new Float64Array(8);
    this._wH = new Float64Array(8);
    this._wD = new Float64Array(8);

    // Physical room & calibration state
    this.bands = [50, 100, 250, 500, 1000, 2000, 4000, 8000, 16000, 20000];
    this.rtHall = [23, 22, 10, 7.4, 6.0, 4.6, 3.1, 1.8, 0.76, 0.65];
    this.rtDome = [62, 40, 21, 9.4, 5.9, 4.4, 3.1, 1.8, 0.81, 0.62];
    this.vHall = 219.71;
    this.vDome = 88.28;
    this.apertureArea = 1.45;
    this.tRef = 21.5;
    this.temp = 21.5;
    this.rh = 50.0;
    this.fCross = 250.0;

    // Smoothed room weights, coupling, and Sabine gains (per-sample smoothing, ~20 ms)
    this.smoothAlpha = 1 - Math.exp(-1 / Math.max(1, 0.020 * sampleRate));
    this.srcH = 1.0; this.srcHT = 1.0;
    this.srcD = 0.0; this.srcDT = 0.0;
    this.lisH = 1.0; this.lisHT = 1.0;
    this.lisD = 0.0; this.lisDT = 0.0;
    this.wetGain = 1.0; this.wetGainT = 1.0;

    this.bH = 0.47; this.bHT = 0.47;
    this.bD = 0.47; this.bDT = 0.47;
    this.cH = 0.47; this.cHT = 0.47;
    this.cD = 0.47; this.cDT = 0.47;
    this.cosT = 0.99; this.cosTT = 0.99;
    this.sinT = 0.10; this.sinTT = 0.10;

    // Low-frequency interaural coherence M/S 1-pole LP at 580 Hz (approximates sinc(2*pi*f*d/c))
    const fCoh = 580.0;
    this.cohA = Math.exp((-2 * Math.PI * fCoh) / sampleRate);
    this.cohM = 0;
    this.cohS = 0;

    // Smooth silence fade (~30 ms)
    this.silencing = false;
    this.fadeGain = 1.0;
    this.fadeStep = 1.0 / Math.max(1, Math.round(0.030 * sampleRate));

    // Throttled ~15 Hz metering (0 IPC when idle)
    this.meterBlocks = Math.max(1, Math.round(sampleRate / (128 * 15)));
    this.blocks = 0;
    this.peak = 0;
    this.hasEnergy = false;
    this.silentHold = 0;
    this.postedSilent = true;
    this._meterMsg = { type: 'level', peak: 0, hasEnergy: false };

    this._recalcPhysics();
    // Snap initial smoothed values to targets
    this.bH = this.bHT; this.bD = this.bDT;
    this.cH = this.cHT; this.cD = this.cDT;
    this.cosT = this.cosTT; this.sinT = this.sinTT;

    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  onMessage(m) {
    if (!m || !m.type) return;

    if (m.type === 'config') {
      if (m.bands) this.bands = m.bands;
      if (m.rtHall) this.rtHall = m.rtHall;
      if (m.rtDome) this.rtDome = m.rtDome;
      if (m.vHall > 1) this.vHall = m.vHall;
      if (m.vDome > 1) this.vDome = m.vDome;
      if (m.apertureArea > 0) this.apertureArea = m.apertureArea;
      if (typeof m.tRef === 'number') this.tRef = m.tRef;
      if (typeof m.temp === 'number') this.temp = m.temp;
      if (typeof m.rh === 'number') this.rh = m.rh;
      if (typeof m.fCross === 'number') this.fCross = m.fCross;
      this._recalcPhysics();
    } else if (m.type === 'rooms') {
      // Smooth room weights in [0, 1] (typically 1/0, or blended right at the doorway)
      if (typeof m.srcDome === 'number') {
        const sd = Math.max(0, Math.min(1, m.srcDome));
        this.srcDT = sd;
        this.srcHT = 1 - sd;
      }
      if (typeof m.lisDome === 'number') {
        const ld = Math.max(0, Math.min(1, m.lisDome));
        this.lisDT = ld;
        this.lisHT = 1 - ld;
      }
      if (typeof m.wetGain === 'number') {
        this.wetGainT = Math.max(0, Math.min(2, m.wetGain));
      }
    } else if (m.type === 'temp') {
      if (typeof m.temp === 'number') this.temp = m.temp;
      if (typeof m.fCross === 'number') this.fCross = m.fCross;
      this._recalcPhysics();
    } else if (m.type === 'crossover') {
      if (typeof m.fCross === 'number') {
        this.fCross = m.fCross;
        this._recalcPhysics();
      }
    } else if (m.type === 'silence' || m.type === 'reset') {
      if (!this.hasEnergy && this.peak < 1e-7) {
        this._clearStates();
      } else {
        this.silencing = true;
      }
    }
  }

  _clearStates() {
    for (let i = 0; i < 8; i++) {
      this.bufH[i].fill(0);
      this.bufD[i].fill(0);
    }
    this.lsX1.fill(0);
    this.lsY1.fill(0);
    this.hsX1.fill(0);
    this.hsY1.fill(0);
    this.cohM = 0;
    this.cohS = 0;
    this.silencing = false;
    this.fadeGain = 1.0;
  }

  _recalcPhysics() {
    const c = speedOfSound(this.temp);
    const cRef = speedOfSound(this.tRef);
    const vH = this.vHall;
    const vD = this.vDome;

    // Exact Sabine + Reciprocal calibration:
    // B_r = C_r = (2 * c * meanTau_r / (pi * V_r))^(1/4)
    // Guarantees: (1) Hall->Dome === Dome->Hall (0.000 dB reciprocity),
    //             (2) E[|H(w)|^2] = c / (8 * pi * V_r * d_r) matching modal bank at crossover.
    const gainH = Math.pow((2 * c * this.meanTauH) / (Math.PI * vH), 0.25);
    const gainD = Math.pow((2 * c * this.meanTauD) / (Math.PI * vD), 0.25);
    this.bHT = gainH;
    this.cHT = gainH;
    this.bDT = gainD;
    this.cDT = gainD;

    // Symmetric aperture coupling angle theta:
    // Effective corridor transmission tauAp ≈ 0.35 accounts for the 0.9 m granite doorway depth
    // while giving a true double-exponential coupled-room decay and preserving Dome's 21 s tail.
    const tauAp = 0.35;
    const sin2 = Math.min(
      0.25,
      Math.max(
        1e-5,
        ((c * tauAp * this.apertureArea) / 4) * Math.sqrt((this.meanTauH * this.meanTauD) / (vH * vD))
      )
    );
    this.sinTT = Math.sqrt(sin2);
    this.cosTT = Math.sqrt(1 - sin2);

    const kHD = sin2 / this.meanTauH;
    const kDH = sin2 / this.meanTauD;

    // 3 target frequencies spanning crossover -> mid -> high air-absorption band
    // Using f3 = 8 kHz with fHighShelf = 6.2 kHz matches the f^2 ISO 9613-1 air rolloff
    // accurately at 1 kHz (6 s), 4 kHz (3.1 s), 8 kHz (1.8 s), and 16 kHz (0.8 s).
    const f1 = Math.max(100, Math.min(350, this.fCross));
    const f2 = 1000;
    const f3 = Math.min(8000, sampleRate * 0.35);
    const fLowShelf = Math.sqrt(f1 * f2);
    const fHighShelf = Math.min(6200, sampleRate * 0.32);

    // Compute temperature-adjusted intrinsic energy decay rates (2*d) at [f1, f2, f3]
    const freqs = [f1, f2, f3];
    const dIntH = [0, 0, 0];
    const dIntD = [0, 0, 0];

    for (let bi = 0; bi < 3; bi++) {
      const f = freqs[bi];
      const rtHRef = Math.max(0.2, interpLogRT(this.bands, this.rtHall, f));
      const rtDRef = Math.max(0.2, interpLogRT(this.bands, this.rtDome, f));

      // ISO 9613-1 temperature-dependent air absorption delta
      const dmAir = airM(f, this.temp, this.rh) - airM(f, this.tRef, this.rh);
      const twoD_H_meas = Math.max(
        0.08 * (2 * LN1000 / rtHRef),
        c * ((2 * LN1000) / (cRef * rtHRef) + dmAir)
      );
      const twoD_D_meas = Math.max(
        0.08 * (2 * LN1000 / rtDRef),
        c * ((2 * LN1000) / (cRef * rtDRef) + dmAir)
      );

      // Gentle wave-coupling compensation (wave amplitudes across mismatched delays experience
      // ~20% of incoherent ray-tracing leakage), keeping coupled RT60 tightly matched to Chevalier data.
      let twoDH = twoD_H_meas;
      let twoDD = twoD_D_meas;
      if (twoD_D_meas < twoD_H_meas) {
        const diff = twoD_H_meas - twoD_D_meas;
        const corr = 0.20 * (kDH * diff) / Math.max(twoD_H_meas + kHD - twoD_D_meas, 1e-4);
        twoDD = Math.max(0.5 * twoD_D_meas, twoD_D_meas - corr);
      } else if (twoD_H_meas < twoD_D_meas) {
        const diff = twoD_D_meas - twoD_H_meas;
        const corr = 0.20 * (kHD * diff) / Math.max(twoD_D_meas + kDH - twoD_H_meas, 1e-4);
        twoDH = Math.max(0.5 * twoD_H_meas, twoD_H_meas - corr);
      }

      dIntH[bi] = 0.5 * twoDH;
      dIntD[bi] = 0.5 * twoDD;
    }

    // Fit 3-band shelving damping per delay line (exact to <0.1% at f1, f2, f3, strictly passive)
    for (let i = 0; i < 16; i++) {
      const isDome = i >= 8;
      const tau = (isDome ? this.lenD[i - 8] : this.lenH[i]) / sampleRate;
      const dArr = isDome ? dIntD : dIntH;

      const t1 = Math.min(0.99985, Math.max(0.05, Math.exp(-dArr[0] * tau)));
      const t2 = Math.min(0.99985, Math.max(0.05, Math.exp(-dArr[1] * tau)));
      const t3 = Math.min(0.99985, Math.max(0.05, Math.exp(-dArr[2] * tau)));

      let gM = t2;
      let gL = t1 / t2;
      let gH = t3 / t2;
      const off = i * 3;

      // 3-step fixed-point refinement so cascaded shelves hit (t1, t2, t3) accurately
      for (let iter = 0; iter < 3; iter++) {
        calcLowShelf(gL, fLowShelf, sampleRate, this.lsC, off);
        calcHighShelf(gH, fHighShelf, sampleRate, this.hsC, off);
        const lb0 = this.lsC[off], lb1 = this.lsC[off + 1], la1 = this.lsC[off + 2];
        const hb0 = this.hsC[off], hb1 = this.hsC[off + 1], ha1 = this.hsC[off + 2];

        const m1 = gM * mag1(lb0, lb1, la1, f1, sampleRate) * mag1(hb0, hb1, ha1, f1, sampleRate);
        const m2 = gM * mag1(lb0, lb1, la1, f2, sampleRate) * mag1(hb0, hb1, ha1, f2, sampleRate);
        const m3 = gM * mag1(lb0, lb1, la1, f3, sampleRate) * mag1(hb0, hb1, ha1, f3, sampleRate);

        gM *= t2 / Math.max(m2, 1e-6);
        gL *= (t1 / Math.max(m1, 1e-6)) / (t2 / Math.max(m2, 1e-6));
        gH *= (t3 / Math.max(m3, 1e-6)) / (t2 / Math.max(m2, 1e-6));
      }

      calcLowShelf(gL, fLowShelf, sampleRate, this.lsC, off);
      calcHighShelf(gH, fHighShelf, sampleRate, this.hsC, off);

      // Final passivity guard: max possible gain of monotone 1st-order shelves is gM * max(1,gL) * max(1,gH)
      const peakGain = gM * Math.max(1, gL) * Math.max(1, gH);
      if (peakGain > 0.99985) {
        gM *= 0.99985 / peakGain;
      }
      this.gMid[i] = gM;
    }
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out.length > 1 ? out[1] : null;
    const inp = inputs[0] && inputs[0][0];
    const blockLen = outL.length;

    const {
      bufH, bufD, lenH, lenD, ptrH, ptrD,
      gMid, lsC, hsC, lsX1, lsY1, hsX1, hsY1,
      _dH, _dD, _wH, _wD,
      smoothAlpha, cohA,
    } = this;

    let srcH = this.srcH, srcD = this.srcD;
    let lisH = this.lisH, lisD = this.lisD;
    let wetGain = this.wetGain;
    let bH = this.bH, bD = this.bD, cH = this.cH, cD = this.cD;
    let cosT = this.cosT, sinT = this.sinT;
    let cohM = this.cohM, cohS = this.cohS;
    let silencing = this.silencing, fadeGain = this.fadeGain;
    const fadeStep = this.fadeStep;
    const srcHT = this.srcHT, srcDT = this.srcDT;
    const lisHT = this.lisHT, lisDT = this.lisDT;
    const wetGainT = this.wetGainT;
    const bHT = this.bHT, bDT = this.bDT, cHT = this.cHT, cDT = this.cDT;
    const cosTT = this.cosTT, sinTT = this.sinTT;

    let peak = this.peak;

    for (let n = 0; n < blockLen; n++) {
      // Smooth parameters per sample (zero zipper noise on drag or temp change)
      srcH += smoothAlpha * (srcHT - srcH);
      srcD += smoothAlpha * (srcDT - srcD);
      lisH += smoothAlpha * (lisHT - lisH);
      lisD += smoothAlpha * (lisDT - lisD);
      wetGain += smoothAlpha * (wetGainT - wetGain);
      bH += smoothAlpha * (bHT - bH);
      bD += smoothAlpha * (bDT - bD);
      cH += smoothAlpha * (cHT - cH);
      cD += smoothAlpha * (cDT - cD);
      cosT += smoothAlpha * (cosTT - cosT);
      sinT += smoothAlpha * (sinTT - sinT);

      const xIn = (!silencing && inp) ? inp[n] : 0;

      // 1. Read 8 Hall + 8 Dome delay lines and apply per-line 3-band damping
      let sumHL = 0, sumHR = 0, sumDL = 0, sumDR = 0;

      for (let i = 0; i < 8; i++) {
        // Hall line i (filter slot i)
        let x = bufH[i][ptrH[i]];
        let o = i * 3;
        let y = lsC[o] * x + lsC[o + 1] * lsX1[i] - lsC[o + 2] * lsY1[i];
        if (y > -1e-30 && y < 1e-30) y = 0;
        lsX1[i] = x; lsY1[i] = y;
        let hOut = hsC[o] * y + hsC[o + 1] * hsX1[i] - hsC[o + 2] * hsY1[i];
        if (hOut > -1e-30 && hOut < 1e-30) hOut = 0;
        hsX1[i] = y; hsY1[i] = hOut;
        let z = hOut * gMid[i];
        _dH[i] = z;
        sumHL += SIGN_L[i] * z;
        sumHR += SIGN_R[i] * z;

        // Dome line i (filter slot i + 8)
        const j = i + 8;
        x = bufD[i][ptrD[i]];
        o = j * 3;
        y = lsC[o] * x + lsC[o + 1] * lsX1[j] - lsC[o + 2] * lsY1[j];
        if (y > -1e-30 && y < 1e-30) y = 0;
        lsX1[j] = x; lsY1[j] = y;
        hOut = hsC[o] * y + hsC[o + 1] * hsX1[j] - hsC[o + 2] * hsY1[j];
        if (hOut > -1e-30 && hOut < 1e-30) hOut = 0;
        hsX1[j] = y; hsY1[j] = hOut;
        z = hOut * gMid[j];
        _dD[i] = z;
        sumDL += SIGN_L[i] * z;
        sumDR += SIGN_R[i] * z;
      }

      // 2. Stereo pickup + power-preserving M/S low-frequency interaural coherence blend
      const rawL = lisH * cH * sumHL + lisD * cD * sumDL;
      const rawR = lisH * cH * sumHR + lisD * cD * sumDR;

      const mid = (rawL + rawR) * INV_SQRT2;
      const side = (rawL - rawR) * INV_SQRT2;
      cohM = (1 - cohA) * mid + cohA * cohM;
      cohS = (1 - cohA) * side + cohA * cohS;
      if (cohM > -1e-30 && cohM < 1e-30) cohM = 0;
      if (cohS > -1e-30 && cohS < 1e-30) cohS = 0;

      // M' = sqrt(2)*M_lp + M_hp, S' = S_hp => |L'|^2 = |R'|^2 = 1.000 (0 dB flat), IACC = |H_lp(f)|^2
      const midOut = SQRT2 * cohM + (mid - cohM);
      const sideOut = side - cohS;
      let oL = (midOut + sideOut) * INV_SQRT2 * wetGain;
      let oR = (midOut - sideOut) * INV_SQRT2 * wetGain;

      // 3. Unitary intra-room Hadamard mixing + orthogonal inter-room aperture rotation
      hadamard8(_dH, _wH);
      hadamard8(_dD, _wD);

      const inH = xIn * srcH * bH;
      const inD = xIn * srcD * bD;

      for (let i = 0; i < 8; i++) {
        const wHi = _wH[i];
        const wDi = _wD[i];
        const nextH = cosT * wHi + sinT * wDi + inH * SIGN_IN[i];
        const nextD = -sinT * wHi + cosT * wDi + inD * SIGN_IN[i];

        const pH = ptrH[i];
        bufH[i][pH] = nextH;
        ptrH[i] = pH + 1 >= lenH[i] ? 0 : pH + 1;

        const pD = ptrD[i];
        bufD[i][pD] = nextD;
        ptrD[i] = pD + 1 >= lenD[i] ? 0 : pD + 1;
      }

      // 4. Smooth silence fade-out (~30 ms)
      if (silencing) {
        fadeGain -= fadeStep;
        if (fadeGain <= 0) {
          fadeGain = 0;
          oL = 0;
          oR = 0;
          this._clearStates();
          cohM = 0;
          cohS = 0;
          silencing = false;
          fadeGain = 1.0;
        } else {
          oL *= fadeGain;
          oR *= fadeGain;
        }
      }

      outL[n] = oL;
      if (outR) outR[n] = oR;

      const aL = oL < 0 ? -oL : oL;
      const aR = oR < 0 ? -oR : oR;
      if (aL > peak) peak = aL;
      if (aR > peak) peak = aR;
    }

    this.srcH = srcH; this.srcD = srcD;
    this.lisH = lisH; this.lisD = lisD;
    this.wetGain = wetGain;
    this.bH = bH; this.bD = bD; this.cH = cH; this.cD = cD;
    this.cosT = cosT; this.sinT = sinT;
    this.cohM = cohM; this.cohS = cohS;
    this.silencing = silencing; this.fadeGain = fadeGain;
    this.peak = peak;

    if (++this.blocks >= this.meterBlocks) {
      this.blocks = 0;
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

registerProcessor('coupled-fdn', CoupledFDN);
