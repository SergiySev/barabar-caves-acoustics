// Room acoustic numbers (ISO 3382-1 style) from a rendered echo (impulse response).
// Pure functions, no DOM: app.js draws the results.
//
// Method, per octave band:
// 1. Octave filter: 4th-order Butterworth high-pass at fc/sqrt(2) and low-pass at fc*sqrt(2).
// 2. Energy e(t) = (left^2 + right^2) / 2, summed in 1 ms bins.
// 3. The rendered echo is finite. The late part is fitted with a straight line in dB, and the echo
//    is extended with that decay (a noise-free form of Lundeby's correction). Values that need
//    this extension are marked "extended".
// 4. Schroeder backward integration gives the energy decay curve (EDC). EDT, T20 and T30 are
//    least-squares fits of the EDC between 0/-10, -5/-25 and -5/-35 dB, scaled to 60 dB.
// 5. C50, C80, D50 and the centre time Ts are taken from the direct-sound arrival t0.

export const OCTAVES = [31.5, 63, 125, 250, 500, 1000, 2000, 4000];

const BIN_SEC = 0.001;

function db(x) {
  return x > 0 ? 10 * Math.log10(x) : -Infinity;
}

// RBJ biquad, Butterworth sections; returns [b0, b1, b2, a1, a2] normalised by a0
function biquadCoefs(type, fc, fs, q) {
  const w = (2 * Math.PI * fc) / fs;
  const cw = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const a0 = 1 + alpha;
  if (type === 'lp') {
    const b = (1 - cw) / 2;
    return [b / a0, (2 * b) / a0, b / a0, (-2 * cw) / a0, (1 - alpha) / a0];
  }
  const b = (1 + cw) / 2;
  return [b / a0, (-2 * b) / a0, b / a0, (-2 * cw) / a0, (1 - alpha) / a0];
}

function runBiquad(x, c) {
  const [b0, b1, b2, a1, a2] = c;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) {
    const x0 = x[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x0; y2 = y1; y1 = y0;
    x[i] = y0;
  }
}

// 4th-order Butterworth = two 2nd-order sections with these Q values
const BW4_Q = [0.5411961, 1.3065630];

export function octaveFilter(input, fs, fc) {
  const x = Float64Array.from(input);
  const lo = fc / Math.SQRT2;
  const hi = Math.min(fc * Math.SQRT2, fs * 0.45);
  for (const q of BW4_Q) runBiquad(x, biquadCoefs('hp', lo, fs, q));
  for (const q of BW4_Q) runBiquad(x, biquadCoefs('lp', hi, fs, q));
  return x;
}

// Sum (l^2 + r^2) / 2 into bins of BIN_SEC
function binEnergy(l, r, fs) {
  const per = Math.max(1, Math.round(BIN_SEC * fs));
  const n = Math.floor(l.length / per);
  const w = new Float64Array(n);
  for (let b = 0, i = 0; b < n; b++) {
    let s = 0;
    for (let k = 0; k < per; k++, i++) s += 0.5 * (l[i] * l[i] + r[i] * r[i]);
    w[b] = s;
  }
  return { w, binSec: per / fs };
}

function linearFit(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    sx += xs[i]; sy += ys[i]; sxx += xs[i] * xs[i]; sxy += xs[i] * ys[i];
  }
  const den = n * sxx - sx * sx;
  if (den === 0) return null;
  const slope = (n * sxy - sx * sy) / den;
  return { slope, icpt: (sy - slope * sx) / n };
}

// Energy level in dB, smoothed over `win` bins (moving average of energy)
function smoothLevel(w, win) {
  const n = w.length;
  const out = new Float64Array(n);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    acc += w[i];
    if (i >= win) acc -= w[i - win];
    out[i] = db(acc / Math.min(i + 1, win));
  }
  return out;
}

// Analyse one band (or broadband) of energy bins w, direct sound at bin n0
function analyseBins(w, binSec, n0) {
  const n = w.length;
  const smooth = smoothLevel(w, 20);
  let peak = -Infinity;
  for (let i = n0; i < n; i++) if (smooth[i] > peak) peak = smooth[i];
  if (!Number.isFinite(peak)) return null;

  // End of useful data: last bin still within 80 dB of the peak (below that: float rounding)
  let nEnd = n - 1;
  while (nEnd > n0 && !(smooth[nEnd] > peak - 80)) nEnd--;

  // Late decay: fit the second half of the part that is more than 10 dB below the peak
  let nFit0 = n0;
  while (nFit0 < nEnd && smooth[nFit0] > peak - 10) nFit0++;
  nFit0 = Math.floor((nFit0 + nEnd) / 2);
  const xs = [], ys = [];
  const step = Math.max(1, Math.floor((nEnd - nFit0) / 2000));
  for (let i = nFit0; i <= nEnd; i += step) {
    if (Number.isFinite(smooth[i])) { xs.push(i * binSec); ys.push(smooth[i]); }
  }
  const fit = linearFit(xs, ys);
  const kDbPerSec = fit && fit.slope < -0.05 ? fit.slope : null;

  // Tail beyond nEnd: bin energies continue as wEnd * r^j
  let r = 0, wEnd = 0;
  if (kDbPerSec) {
    r = Math.pow(10, (kDbPerSec * binSec) / 10);
    wEnd = Math.pow(10, (fit.icpt + fit.slope * nEnd * binSec) / 10);
  }
  const tailSum = kDbPerSec ? (wEnd * r) / (1 - r) : 0;

  // Schroeder integral from the end, then the analytic tail as extra bins until -80 dB
  const edc = new Float64Array(nEnd + 1);
  let acc = tailSum;
  for (let i = nEnd; i >= 0; i--) {
    acc += w[i];
    edc[i] = acc;
  }
  const total = edc[n0];
  if (!(total > 0)) return null;
  const edcDb = new Float64Array(nEnd + 1);
  for (let i = 0; i <= nEnd; i++) edcDb[i] = db(edc[i] / total);

  // EDC beyond the rendered data (only the fitted tail): tailSum * r^j
  const edcAt = (i) => {
    if (i <= nEnd) return edcDb[i];
    if (!kDbPerSec) return -Infinity;
    return db((tailSum * Math.pow(r, i - nEnd)) / total);
  };

  const decay = (hiDb, loDb) => {
    const xs2 = [], ys2 = [];
    let reached = false;
    let extended = false;
    const maxBins = nEnd + Math.round(120 / binSec);
    const stride = Math.max(1, Math.round(0.01 / binSec)); // 10 ms steps
    for (let i = n0; i < maxBins; i += stride) {
      const v = edcAt(i);
      if (v > hiDb) continue;
      if (v < loDb) { reached = true; break; }
      xs2.push(i * binSec);
      ys2.push(v);
      if (i > nEnd) extended = true;
    }
    if (!reached) return null;
    const f = linearFit(xs2, ys2);
    if (!f || f.slope >= 0) return null;
    return { t: -60 / f.slope, extended };
  };

  const at = (sec) => Math.min(n0 + Math.round(sec / binSec), nEnd);
  const late50 = edc[at(0.05)];
  const late80 = edc[at(0.08)];

  // Centre time: first moment of the energy from t0, with the analytic tail
  let m1 = 0;
  for (let i = n0; i <= nEnd; i++) m1 += (i - n0) * binSec * w[i];
  if (kDbPerSec) {
    const tEnd = (nEnd - n0) * binSec;
    const tau = binSec / (1 - r); // mean extra time of the geometric tail
    m1 += tailSum * (tEnd + tau);
  }

  return {
    edt: decay(0, -10),
    t20: decay(-5, -25),
    t30: decay(-5, -35),
    c50: db((total - late50) / late50),
    c80: db((total - late80) / late80),
    d50: (total - late50) / total,
    ts: m1 / total,
    extendedFrom: (nEnd - n0) * binSec,
    level: smooth,
    edcDb,
    peak,
    nEnd,
  };
}

// Measured decay time for an octave: mean of its three third-octave values (null if missing)
export function measuredOctaveRt(bands, rt, fc) {
  if (!bands || !rt) return null;
  const vals = [];
  for (let i = 0; i < bands.length; i++) {
    const ratio = bands[i] / fc;
    if (ratio > 0.7 && ratio < 1.42) vals.push(rt[i]);
  }
  return vals.length === 3 ? vals.reduce((a, b) => a + b, 0) / 3 : null;
}

// ir: { fs, left, right, t0 } from audio.renderImpulseResponse
// Returns { bands: [{ fc: 'all' | number, ... }], binSec, n0 }. Yields between bands.
export async function analyseEcho(ir, bands = OCTAVES) {
  const { fs, left, right } = ir;
  const binSec0 = Math.max(1, Math.round(BIN_SEC * fs)) / fs;
  const n0 = Math.max(0, Math.round(ir.t0 / binSec0));
  const out = [];

  const all = binEnergy(left, right, fs);
  out.push({ fc: 'all', ...analyseBins(all.w, all.binSec, n0), w: all.w });

  for (const fc of bands) {
    await new Promise((res) => setTimeout(res, 0)); // keep the 3D view smooth
    const l = octaveFilter(left, fs, fc);
    const r = octaveFilter(right, fs, fc);
    const e = binEnergy(l, r, fs);
    out.push({ fc, ...analyseBins(e.w, e.binSec, n0), w: e.w });
  }
  return { bands: out, binSec: all.binSec, n0 };
}

// Single numbers for the room of the listener
export function roomNumbers(analysis, volume) {
  const mid = analysis.bands.filter((b) => b.fc === 500 || b.fc === 1000);
  const ts = mid.map((b) => b.t30 && b.t30.t).filter((t) => t > 0);
  if (!ts.length || !(volume > 0)) return null;
  const tMid = ts.reduce((a, b) => a + b, 0) / ts.length;
  return {
    tMid,
    schroederHz: 2000 * Math.sqrt(tMid / volume),
    criticalDistM: 0.057 * Math.sqrt(volume / tMid),
  };
}

export { db as toDb };
