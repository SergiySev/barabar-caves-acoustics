// Real-time coupled-room feedback delay network (FDN) for the high-frequency reverberation
// of the Sudama cave (hall + round room, joined by the inner doorway).
//
// Layout:
// - Input diffuser: 4 stages of 8 short delays + Hadamard mixing + sign flips. One click becomes
//   about 4000 echoes within 0.1 s, so the reverberation is dense from the start.
// - Early tap: the diffuser output is also heard directly, at the level of the tail. It fills the
//   time before the first pass through the delay lines.
// - 32 delay lines for the hall (about 30-170 ms) and 16 for the round room (about 24-137 ms).
//   Total delay: about 3.2 s and 1.3 s. Their ratio equals the ratio of the room volumes, and the
//   long total delay gives many resonances per Hz, so the response is even over frequency.
// - Mixing inside each room: normalised fast Walsh-Hadamard transform (unitary).
// - Coupling through the doorway: a 2x2 rotation between each round-room line and one hall line.
//   The whole feedback matrix stays orthogonal, so the network is always stable.
// - Level: input and output gains (T_total * c / (4 pi V))^(1/4) give the diffuse-field level
//   that matches the modal part at the crossover frequency.
// - Decay: per-line gain + low shelf + high shelf, fitted at four frequencies (crossover, 1, 4 and
//   8 kHz) to the measured decay times of the hall and the round room, plus the change of air absorption with temperature (ISO 9613-1).
// - Stereo: two orthogonal pickups, blended to mono at low frequencies (below about 580 Hz).

const LN1000 = 6.907755278982137;
const INV_SQRT8 = 0.35355339059327373;
const INV_SQRT2 = 0.7071067811865475;
const SQRT2 = 1.4142135623730951;

const NH = 32;                    // hall delay lines
const ND = 16;                    // round-room delay lines
const NT = NH + ND;
const HALL_RANGE_MS = [30, 170];
const DOME_RANGE_MS = [24, 137];
const DIFF_STAGES_MS = [8, 16, 32, 48];   // longest delay of each diffuser stage

// Input signs of the diffuser and its two orthogonal stereo pickups (8 channels)
const SIGN_IN = new Float32Array([1,  1,  1, -1,  1, -1, -1,  1]).map((v) => v * INV_SQRT8);
const SIGN_L  = new Float32Array([1,  1, -1, -1,  1, -1,  1, -1]).map((v) => v * INV_SQRT8);
const SIGN_R  = new Float32Array([1, -1,  1, -1, -1,  1,  1, -1]).map((v) => v * INV_SQRT8);

// Small repeatable random generator (the same network on every start)
function makeRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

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

// Normalised fast Walsh-Hadamard transform for any power-of-two length n (src -> dst)
function hadamardN(src, dst, n) {
  for (let i = 0; i < n; i++) dst[i] = src[i];
  for (let len = 1; len < n; len <<= 1) {
    for (let i = 0; i < n; i += len << 1) {
      for (let j = i; j < i + len; j++) {
        const u = dst[j];
        const v = dst[j + len];
        dst[j] = u + v;
        dst[j + len] = u - v;
      }
    }
  }
  const g = 1 / Math.sqrt(n);
  for (let i = 0; i < n; i++) dst[i] *= g;
}

class CoupledFDN extends AudioWorkletProcessor {
  constructor() {
    super();
    const rnd = makeRandom(20240611);
    const used = new Set();

    // ---- delay lines: spread evenly over the range, with a small random shift, snapped to primes
    const makeLines = (n, range) => {
      const len = new Int32Array(n);
      const buf = new Array(n);
      let sum = 0;
      for (let i = 0; i < n; i++) {
        const ms = range[0] + (range[1] - range[0]) * ((i + 0.5 + 0.6 * (rnd() - 0.5)) / n);
        len[i] = nearestUnusedPrime((ms * sampleRate) / 1000, used);
        buf[i] = new Float32Array(len[i]);
        sum += len[i];
      }
      return { len, buf, total: sum / sampleRate };
    };
    const hall = makeLines(NH, HALL_RANGE_MS);
    const dome = makeLines(ND, DOME_RANGE_MS);
    this.lenH = hall.len; this.bufH = hall.buf; this.ptrH = new Int32Array(NH);
    this.lenD = dome.len; this.bufD = dome.buf; this.ptrD = new Int32Array(ND);
    this.totalH = hall.total;             // total delay of the hall lines [s]
    this.totalD = dome.total;             // total delay of the round-room lines [s]

    // ---- random signs: how the 8 diffuser channels feed the lines, and the two stereo pickups
    const signs = (n, g) => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = (rnd() < 0.5 ? -g : g); return a; };
    this.injH = signs(NH, 1 / Math.sqrt(NH / 8));   // each diffuser channel feeds NH/8 hall lines
    this.injD = signs(ND, 1 / Math.sqrt(ND / 8));
    const pickups = (n) => {
      const l = signs(n, 1 / Math.sqrt(n));
      const r = new Float32Array(l);
      // flip half of the entries (chosen at random): the two pickups are then exactly orthogonal
      const idx = Array.from({ length: n }, (_, i) => i);
      for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
      for (let i = 0; i < n / 2; i++) r[idx[i]] = -r[idx[i]];
      return [l, r];
    };
    [this.pickHL, this.pickHR] = pickups(NH);
    [this.pickDL, this.pickDR] = pickups(ND);

    // ---- input diffuser: 4 stages x 8 channels
    this.nStages = DIFF_STAGES_MS.length;
    this.diffLen = new Int32Array(this.nStages * 8);
    this.diffPtr = new Int32Array(this.nStages * 8);
    this.diffBuf = new Array(this.nStages * 8);
    this.diffSign = new Float32Array(this.nStages * 8);
    for (let st = 0; st < this.nStages; st++) {
      const maxLen = Math.max(8, Math.round((DIFF_STAGES_MS[st] * sampleRate) / 1000));
      for (let i = 0; i < 8; i++) {
        // one delay in each eighth of the stage range, so the echoes spread evenly in time
        const d = Math.max(1, Math.round((maxLen * (i + rnd())) / 8));
        const k = st * 8 + i;
        this.diffLen[k] = d;
        this.diffBuf[k] = new Float32Array(d);
        this.diffSign[k] = rnd() < 0.5 ? -1 : 1;
      }
      // shuffle which channel gets which delay
      for (let i = 7; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        const a = st * 8 + i, b = st * 8 + j;
        const tl = this.diffLen[a]; this.diffLen[a] = this.diffLen[b]; this.diffLen[b] = tl;
        const tb = this.diffBuf[a]; this.diffBuf[a] = this.diffBuf[b]; this.diffBuf[b] = tb;
      }
    }
    this._u = new Float64Array(8);       // diffuser working vector / output
    this._u2 = new Float64Array(8);
    this.diffTeff = this._measureDiffuser();   // length of the diffuser echo cloud [s]

    // Per-line damping filters: broadband gain + low-shelf (b0,b1,a1) + high-shelf (b0,b1,a1)
    // Slots 0..NH-1 = hall, NH..NT-1 = round room
    this.gMid = new Float64Array(NT).fill(0.95);
    this.lsC = new Float64Array(NT * 3);
    this.hsC = new Float64Array(NT * 3);
    this.lsX1 = new Float64Array(NT);
    this.lsY1 = new Float64Array(NT);
    this.hsX1 = new Float64Array(NT);
    this.hsY1 = new Float64Array(NT);
    for (let i = 0; i < NT; i++) {
      this.lsC[i * 3] = 1;
      this.hsC[i * 3] = 1;
    }

    // Preallocated scratch vectors for process()
    this._dH = new Float64Array(NH);
    this._dD = new Float64Array(ND);
    this._wH = new Float64Array(NH);
    this._wD = new Float64Array(ND);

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

    // Smoothed room weights, coupling and gains (per-sample smoothing, ~20 ms)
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
    this.eH = 0.3; this.eHT = 0.3;        // early-tap gains (diffuser output heard directly)
    this.eD = 0.5; this.eDT = 0.5;
    this.cosT = 0.99; this.cosTT = 0.99;
    this.sinT = 0.10; this.sinTT = 0.10;

    // Low-frequency interaural coherence M/S 1-pole LP at 580 Hz
    const fCoh = 580.0;
    this.cohA = Math.exp((-2 * Math.PI * fCoh) / sampleRate);
    this.cohM = 0;
    this.cohS = 0;

    // Smooth silence fade (~30 ms)
    this.silencing = false;
    this.fadeGain = 1.0;
    this.fadeStep = 1.0 / Math.max(1, Math.round(0.030 * sampleRate));

    // Throttled ~15 Hz metering (no messages when idle)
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
    this.eH = this.eHT; this.eD = this.eDT;
    this.cosT = this.cosTT; this.sinT = this.sinTT;

    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  // One sample through the diffuser. Leaves the 8 output channels in this._u (total energy kept).
  _diffuse(x) {
    const u = this._u, u2 = this._u2;
    const { diffBuf, diffLen, diffPtr, diffSign, nStages } = this;
    for (let i = 0; i < 8; i++) u[i] = x * SIGN_IN[i];
    for (let st = 0; st < nStages; st++) {
      const o = st * 8;
      for (let i = 0; i < 8; i++) {
        const k = o + i;
        const b = diffBuf[k];
        const p = diffPtr[k];
        const y = b[p];
        b[p] = u[i];
        diffPtr[k] = p + 1 >= diffLen[k] ? 0 : p + 1;
        u2[i] = y;
      }
      hadamard8(u2, u);
      for (let i = 0; i < 8; i++) u[i] *= diffSign[o + i];
    }
  }

  // Effective length [s] of the echo cloud that the diffuser makes from one click
  _measureDiffuser() {
    let n = 0;
    for (let st = 0; st < this.nStages; st++) n += Math.round((DIFF_STAGES_MS[st] * sampleRate) / 1000) + 2;
    const bin = Math.max(1, Math.round(0.002 * sampleRate));
    const e = new Float64Array(Math.ceil(n / bin) + 1);
    for (let t = 0; t < n; t++) {
      this._diffuse(t === 0 ? 1 : 0);
      let p = 0;
      for (let i = 0; i < 8; i++) p += this._u[i] * this._u[i];
      e[Math.floor(t / bin)] += p;
    }
    for (let k = 0; k < this.diffBuf.length; k++) { this.diffBuf[k].fill(0); this.diffPtr[k] = 0; }
    let s1 = 0, s2 = 0;
    for (let i = 0; i < e.length; i++) { s1 += e[i]; s2 += e[i] * e[i]; }
    return s2 > 0 ? ((s1 * s1) / s2) * (bin / sampleRate) : 0.05;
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
    } else if (m.type === 'ping') {
      // Messages arrive in order: the reply means every earlier message is applied
      this.port.postMessage({ type: 'pong' });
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
    for (let i = 0; i < NH; i++) this.bufH[i].fill(0);
    for (let i = 0; i < ND; i++) this.bufD[i].fill(0);
    for (let k = 0; k < this.diffBuf.length; k++) this.diffBuf[k].fill(0);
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
    const TH = this.totalH;
    const TD = this.totalD;

    // Diffuse-field level. One unit of input energy is stored in T_total seconds of delay and read
    // once per pass, so the output power per sample is b^2 c^2 / (T_total fs). Setting it equal to
    // the room value c_sound / (4 pi V fs), with b = c, gives:
    const gainH = Math.pow((TH * c) / (4 * Math.PI * vH), 0.25);
    const gainD = Math.pow((TD * c) / (4 * Math.PI * vD), 0.25);
    this.bHT = gainH;
    this.cHT = gainH;
    this.bDT = gainD;
    this.cDT = gainD;
    // Early tap: the diffuser cloud (8 channels, length diffTeff) heard at the level of the tail
    // (factor 0.85: the cloud has a bell shape, so its peak would otherwise stand above the tail)
    this.eHT = 0.85 * Math.sqrt((8 * this.diffTeff) / TH);
    this.eDT = 0.85 * Math.sqrt((8 * this.diffTeff) / TD);

    // Doorway coupling. Each of the ND round-room lines is rotated against one hall line.
    // Energy flow per second: hall -> round room = sin^2 * ND / T_hall, back = sin^2 * ND / T_dome.
    // tauAp = 0.35 is a tuned transmission factor of the 0.9 m deep doorway (not a measured value).
    const tauAp = 0.35;
    const sin2 = Math.min(
      0.25,
      Math.max(1e-5, ((c * tauAp * this.apertureArea) / (4 * ND)) * Math.sqrt((TH * TD) / (vH * vD)))
    );
    this.sinTT = Math.sqrt(sin2);
    this.cosTT = Math.sqrt(1 - sin2);

    const kHD = (sin2 * ND) / TH;
    const kDH = (sin2 * ND) / TD;

    // Target frequencies: crossover, 1 kHz, 8 kHz, and 4 kHz as a fourth check point
    const f1 = Math.max(100, Math.min(350, this.fCross));
    const f2 = 1000;
    const f3 = Math.min(8000, sampleRate * 0.35);
    const f4 = Math.min(4000, f3 * 0.5);
    const fLowShelf = Math.sqrt(f1 * f2);
    const fHighMin = 2500;
    const fHighMax = Math.min(14000, sampleRate * 0.42);

    // Energy decay rates (2*d) at [f1, f2, f3, f4], adjusted for temperature
    const freqs = [f1, f2, f3, f4];
    const dIntH = [0, 0, 0, 0];
    const dIntD = [0, 0, 0, 0];

    for (let bi = 0; bi < 4; bi++) {
      const f = freqs[bi];
      const rtHRef = Math.max(0.2, interpLogRT(this.bands, this.rtHall, f));
      const rtDRef = Math.max(0.2, interpLogRT(this.bands, this.rtDome, f));

      // ISO 9613-1: change of air absorption with temperature
      const dmAir = airM(f, this.temp, this.rh) - airM(f, this.tRef, this.rh);
      const twoD_H_meas = Math.max(
        0.08 * (2 * LN1000 / rtHRef),
        c * ((2 * LN1000) / (cRef * rtHRef) + dmAir)
      );
      const twoD_D_meas = Math.max(
        0.08 * (2 * LN1000 / rtDRef),
        c * ((2 * LN1000) / (cRef * rtDRef) + dmAir)
      );

      // Small correction for the energy that leaks between the rooms (tuned factor 0.20)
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

    // Fit the three-band damping of every delay line
    for (let i = 0; i < NT; i++) {
      const isDome = i >= NH;
      const tau = (isDome ? this.lenD[i - NH] : this.lenH[i]) / sampleRate;
      const dArr = isDome ? dIntD : dIntH;

      const t1 = Math.min(0.99985, Math.max(0.02, Math.exp(-dArr[0] * tau)));
      const t2 = Math.min(0.99985, Math.max(0.02, Math.exp(-dArr[1] * tau)));
      const t3 = Math.min(0.99985, Math.max(0.02, Math.exp(-dArr[2] * tau)));

      const t4 = Math.min(0.99985, Math.max(0.02, Math.exp(-dArr[3] * tau)));
      const off = i * 3;
      let gM = t2;
      let gL = t1 / t2;
      let gH = t3 / t2;

      // For a given corner of the high shelf: fit the gains so the line hits (t1, t2, t3),
      // then return its gain at the fourth point f4.
      const fit = (fHighShelf) => {
        gM = t2; gL = t1 / t2; gH = t3 / t2;
        for (let iter = 0; iter < 5; iter++) {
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
        return gM * mag1(this.lsC[off], this.lsC[off + 1], this.lsC[off + 2], f4, sampleRate) *
          mag1(this.hsC[off], this.hsC[off + 1], this.hsC[off + 2], f4, sampleRate);
      };

      // Move the corner of the high shelf until the fourth point (4 kHz) fits as well.
      // A higher corner gives less loss at 4 kHz, so a simple bisection works.
      let lo = fHighMin, hi = fHighMax;
      if (fit(lo) >= t4) {
        hi = lo;                                  // even the lowest corner loses too little: keep it
      } else if (fit(hi) <= t4) {
        lo = hi;                                  // even the highest corner loses too much: keep it
      } else {
        for (let it = 0; it < 12; it++) {
          const mid = Math.sqrt(lo * hi);
          if (fit(mid) < t4) lo = mid; else hi = mid;
        }
      }
      fit(Math.sqrt(lo * hi));

      // Passivity guard: the largest possible gain of the line must stay below 1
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
      _dH, _dD, _wH, _wD, _u,
      injH, injD, pickHL, pickHR, pickDL, pickDR,
      smoothAlpha, cohA,
    } = this;

    let srcH = this.srcH, srcD = this.srcD;
    let lisH = this.lisH, lisD = this.lisD;
    let wetGain = this.wetGain;
    let bH = this.bH, bD = this.bD, cH = this.cH, cD = this.cD;
    let eH = this.eH, eD = this.eD;
    let cosT = this.cosT, sinT = this.sinT;
    let cohM = this.cohM, cohS = this.cohS;
    let silencing = this.silencing, fadeGain = this.fadeGain;
    const fadeStep = this.fadeStep;
    const srcHT = this.srcHT, srcDT = this.srcDT;
    const lisHT = this.lisHT, lisDT = this.lisDT;
    const wetGainT = this.wetGainT;
    const bHT = this.bHT, bDT = this.bDT, cHT = this.cHT, cDT = this.cDT;
    const eHT = this.eHT, eDT = this.eDT;
    const cosTT = this.cosTT, sinTT = this.sinTT;

    let peak = this.peak;

    for (let n = 0; n < blockLen; n++) {
      // Smooth parameters per sample (no zipper noise on drag or temperature change)
      srcH += smoothAlpha * (srcHT - srcH);
      srcD += smoothAlpha * (srcDT - srcD);
      lisH += smoothAlpha * (lisHT - lisH);
      lisD += smoothAlpha * (lisDT - lisD);
      wetGain += smoothAlpha * (wetGainT - wetGain);
      bH += smoothAlpha * (bHT - bH);
      bD += smoothAlpha * (bDT - bD);
      cH += smoothAlpha * (cHT - cH);
      cD += smoothAlpha * (cDT - cD);
      eH += smoothAlpha * (eHT - eH);
      eD += smoothAlpha * (eDT - eD);
      cosT += smoothAlpha * (cosTT - cosT);
      sinT += smoothAlpha * (sinTT - sinT);

      const xIn = (!silencing && inp) ? inp[n] : 0;

      // 0. Input diffuser: one click -> a dense cloud of echoes in 8 channels (this._u)
      this._diffuse(xIn);
      let earlyL = 0, earlyR = 0;
      for (let i = 0; i < 8; i++) {
        earlyL += SIGN_L[i] * _u[i];
        earlyR += SIGN_R[i] * _u[i];
      }

      // 1. Read the delay lines and apply the per-line damping
      let sumHL = 0, sumHR = 0, sumDL = 0, sumDR = 0;

      for (let i = 0; i < NH; i++) {
        const x = bufH[i][ptrH[i]];
        const o = i * 3;
        let y = lsC[o] * x + lsC[o + 1] * lsX1[i] - lsC[o + 2] * lsY1[i];
        if (y > -1e-30 && y < 1e-30) y = 0;
        lsX1[i] = x; lsY1[i] = y;
        let hOut = hsC[o] * y + hsC[o + 1] * hsX1[i] - hsC[o + 2] * hsY1[i];
        if (hOut > -1e-30 && hOut < 1e-30) hOut = 0;
        hsX1[i] = y; hsY1[i] = hOut;
        const z = hOut * gMid[i];
        _dH[i] = z;
        sumHL += pickHL[i] * z;
        sumHR += pickHR[i] * z;
      }
      for (let i = 0; i < ND; i++) {
        const j = i + NH;
        const x = bufD[i][ptrD[i]];
        const o = j * 3;
        let y = lsC[o] * x + lsC[o + 1] * lsX1[j] - lsC[o + 2] * lsY1[j];
        if (y > -1e-30 && y < 1e-30) y = 0;
        lsX1[j] = x; lsY1[j] = y;
        let hOut = hsC[o] * y + hsC[o + 1] * hsX1[j] - hsC[o + 2] * hsY1[j];
        if (hOut > -1e-30 && hOut < 1e-30) hOut = 0;
        hsX1[j] = y; hsY1[j] = hOut;
        const z = hOut * gMid[j];
        _dD[i] = z;
        sumDL += pickDL[i] * z;
        sumDR += pickDR[i] * z;
      }

      // 2. Stereo pickup: tail from the lines + early cloud from the diffuser (same room only)
      const inH = srcH * bH;
      const inD = srcD * bD;
      const earlyGain = lisH * cH * inH * eH + lisD * cD * inD * eD;
      const rawL = lisH * cH * sumHL + lisD * cD * sumDL + earlyGain * earlyL;
      const rawR = lisH * cH * sumHR + lisD * cD * sumDR + earlyGain * earlyR;

      // Low-frequency coherence blend (mono below ~580 Hz, power kept)
      const mid = (rawL + rawR) * INV_SQRT2;
      const side = (rawL - rawR) * INV_SQRT2;
      cohM = (1 - cohA) * mid + cohA * cohM;
      cohS = (1 - cohA) * side + cohA * cohS;
      if (cohM > -1e-30 && cohM < 1e-30) cohM = 0;
      if (cohS > -1e-30 && cohS < 1e-30) cohS = 0;

      const midOut = SQRT2 * cohM + (mid - cohM);
      const sideOut = side - cohS;
      let oL = (midOut + sideOut) * INV_SQRT2 * wetGain;
      let oR = (midOut - sideOut) * INV_SQRT2 * wetGain;

      // 3. Mixing inside each room, doorway rotation, new input
      hadamardN(_dH, _wH, NH);
      hadamardN(_dD, _wD, ND);

      for (let i = 0; i < NH; i++) {
        let next = _wH[i];
        if ((i & 1) === 0) next = cosT * next + sinT * _wD[i >> 1];   // even hall lines are coupled
        next += inH * injH[i] * _u[i & 7];
        const p = ptrH[i];
        bufH[i][p] = next;
        ptrH[i] = p + 1 >= lenH[i] ? 0 : p + 1;
      }
      for (let i = 0; i < ND; i++) {
        const next = -sinT * _wH[i << 1] + cosT * _wD[i] + inD * injD[i] * _u[i & 7];
        const p = ptrD[i];
        bufD[i][p] = next;
        ptrD[i] = p + 1 >= lenD[i] ? 0 : p + 1;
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
    this.eH = eH; this.eD = eD;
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
