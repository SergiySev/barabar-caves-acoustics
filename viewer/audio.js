// Sudama cave WebAudio DSP engine.
// Combines:
// 1. Low-frequency modal resonator AudioWorklet (modal-worklet.js) up to fmaxLoaded * tempFactor
// 2. Time-aligned 4th-order Butterworth high-pass crossover (Q in dB: -5.333 dB, +2.323 dB)
// 3. Direct sound with physical propagation delay, inverse-distance attenuation,
//    smooth LOS diffraction low-pass, and stereo azimuth panning
// 4. 7 first-order geometric early reflections (hall walls/barrel vault + dome hemispherical focus)
// 5. Real-time coupled-room high-frequency FDN AudioWorklet (fdn-worklet.js) with reciprocal
//    aperture coupling, ISO 9613-1 temperature air absorption, and diffuse LF stereo coherence
// 6. Pre-master/pre-limiter 16384-pt AnalyserNode (zero -3 dB HF downmix bias) + transparent limiter
// 7. Calibrated sound sources: Voice (30-440 Hz cascaded formants), Pure Tone, Multi-tap Clap,
//    Friedlander N-wave Balloon Pop, Drum, Log Frequency Sweep, Audio File, and Mic (20 Hz HPF + Trim + AEC)

const HP1_Q_DB = 20 * Math.log10(1 / (2 * Math.cos(Math.PI / 8)));       // -5.332908 dB
const HP2_Q_DB = 20 * Math.log10(1 / (2 * Math.cos((3 * Math.PI) / 8))); // +2.322585 dB
const LP2_BUTTERWORTH_Q_DB = -3.0103;                                    // linear Q = 0.7071
const LP6_SUM_INV_Q = 1 / 0.5176380902050415 + 1 / 0.7071067811865476 + 1 / 1.9318516525781366;
const GRANITE_REFL = 0.97;

// Cascaded 3-formant vocal tract parameters: [freqHz, gainDb, Q]
const VOWEL_FORMANTS = {
  a: [[730, 12, 5.5], [1090, 9.5, 6.5], [2440, 5.5, 8.0]],
  o: [[500, 12, 5.5], [840, 9.0, 6.5], [2410, 4.5, 8.0]],
  u: [[320, 12, 5.0], [800, 8.0, 6.5], [2240, 3.5, 8.0]],
  i: [[280, 11.5, 5.5], [2250, 10.0, 7.5], [2950, 6.0, 8.0]],
};

export function speedOfSound(tempC = 21.5) {
  return 20.05 * Math.sqrt(273.15 + tempC);
}

// ISO 9613-1 energy attenuation constant of air m [1/m]
export function airAbsorptionM(f, tC = 21.5, rh = 50.0, pa = 101.325) {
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

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function dist3(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.hypot(dx, dy, dz);
}

function smoothParam(param, value, now, tau = 0.02) {
  if (!param) return;
  const v = Number.isFinite(value) ? value : 0;
  try {
    param.cancelScheduledValues(now);
    param.setTargetAtTime(v, now, tau);
  } catch (_) {
    param.value = v;
  }
}

function computeModalGroupDelay(fs) {
  const D = Math.max(1, Math.round(fs / 1500));
  const lpDelay = (2 * LP6_SUM_INV_Q) / (2 * Math.PI * 330);
  const zohDelay = (D - 1) / (2 * fs) + D / fs;
  return lpDelay + zohDelay; // ~4.72 ms at 48 kHz
}

// Trilinear interpolation fallback for mode shapes when audio.js computes gs/gr directly
function trilinearShapes(model, pos, count, out) {
  const { meta, psi, cellmap } = model;
  if (!meta || !psi || !cellmap || !pos) return false;
  const [nx, ny, nz] = meta.shape;
  const h = meta.h;
  const nc = meta.ncell;
  const sc = meta.psi_scale;

  const gx = (pos.x - meta.lo[0]) / h - 0.5;
  const gy = (pos.y - meta.lo[1]) / h - 0.5;
  const gz = (pos.z - meta.lo[2]) / h - 0.5;
  const i0 = Math.floor(gx), j0 = Math.floor(gy), k0 = Math.floor(gz);
  const fx = clamp(gx - i0, 0, 1);
  const fy = clamp(gy - j0, 0, 1);
  const fz = clamp(gz - k0, 0, 1);

  const cells = [];
  const weights = [];
  let wSum = 0;

  for (let di = 0; di <= 1; di++) {
    const i = i0 + di;
    if (i < 0 || i >= nx) continue;
    const wi = di ? fx : 1 - fx;
    for (let dj = 0; dj <= 1; dj++) {
      const j = j0 + dj;
      if (j < 0 || j >= ny) continue;
      const wij = wi * (dj ? fy : 1 - fy);
      for (let dk = 0; dk <= 1; dk++) {
        const k = k0 + dk;
        if (k < 0 || k >= nz) continue;
        const c = cellmap[(i * ny + j) * nz + k];
        if (c >= 0) {
          const w = wij * (dk ? fz : 1 - fz);
          if (w > 0) {
            cells.push(c);
            weights.push(w);
            wSum += w;
          }
        }
      }
    }
  }

  if (wSum <= 0) {
    // Fallback to nearest cell
    const ni = clamp(Math.floor((pos.x - meta.lo[0]) / h), 0, nx - 1);
    const nj = clamp(Math.floor((pos.y - meta.lo[1]) / h), 0, ny - 1);
    const nk = clamp(Math.floor((pos.z - meta.lo[2]) / h), 0, nz - 1);
    const c = cellmap[(ni * ny + nj) * nz + nk];
    if (c < 0) return false;
    for (let m = 0; m < count; m++) out[m] = psi[m * nc + c] * sc[m];
    return true;
  }

  const invW = 1 / wSum;
  const nC = cells.length;
  for (let m = 0; m < count; m++) {
    const base = m * nc;
    let acc = 0;
    for (let t = 0; t < nC; t++) acc += psi[base + cells[t]] * weights[t];
    out[m] = acc * invW * sc[m];
  }
  return true;
}

const MODAL_URL = new URL('./modal-worklet.js', import.meta.url).href;
const FDN_URL = new URL('./fdn-worklet.js', import.meta.url).href;

export function createAudioEngine(callbacks = {}) {
  const onStatus = typeof callbacks.onStatus === 'function' ? callbacks.onStatus : () => {};
  const onError = typeof callbacks.onError === 'function' ? callbacks.onError : () => {};
  const onStateChange = typeof callbacks.onStateChange === 'function' ? callbacks.onStateChange : () => {};

  const state = {
    ready: false,
    starting: false,
    muted: false,
    dry: false,
    activeSource: 'voice',
    singing: false,
    toning: false,
    filePlaying: false,
    fileLoaded: false,
    fileName: '',
    micOn: false,
    sweeping: false,
    peakDb: -Infinity,
    clipping: false,
  };

  let ctx = null;
  let A = null;
  let startPromise = null;

  // Cached model & acoustic parameters (persist even before AudioContext starts)
  const model = {
    meta: null,
    psi: null,
    cellmap: null,
    loadedModes: 0,
    fmaxLoaded: 250,
    src: { x: -4.0, y: 1.5, z: 0.4 },
    lis: { x: 1.2, y: 1.5, z: 2.2 },
    temp: 21.5,
    losOccluded: 0,
    directDist: 5.5,
    modeFreqs: null,
    modeT60s: null,
  };

  // Preallocated / reusable gain buffers (rawGs = psi(src), rawGr = psi(lis))
  let rawGs = null;
  let rawGr = null;
  let scaledGr = null;
  let lastModesSent = 0;

  // User controls state
  let volume = 0.5;
  const voiceOpts = { vowel: 'a', pitchHz: 110, vibrato: 0.0055 };
  let toneFreqHz = 34.5;
  let fileLoop = false;
  let pendingFile = null;
  let fileBuf = null;
  let fileSrc = null;

  // Mic state
  let micPending = null; // the open permission request. stopMic() cancels it.
  let micStream = null;
  let micSrcNode = null;
  let micHpfNode = null;
  let micTrimNode = null;
  const micOpts = { trimDb: 0, aec: false, hpf: true };

  // Sweep state
  let sweepOsc = null;
  let sweepGain = null;

  // Energy & metering state
  let modalHasEnergy = false;
  let fdnHasEnergy = false;
  let modalPeak = 0;
  let fdnPeak = 0;
  let impulseHoldUntil = 0;
  let meterTimer = 0;
  let meterBuf = null;
  let lastMeterEmit = 0;

  function emitState() {
    onStateChange({ ...state });
  }

  function tempFactor(tempC = model.temp) {
    const tRef = model.meta ? model.meta.t_ref : 21.5;
    return Math.sqrt((273.15 + tempC) / (273.15 + tRef));
  }

  function currentCrossoverHz() {
    const fBase = model.fmaxLoaded || (model.meta ? model.meta.fmax : 250);
    const fs = ctx ? ctx.sampleRate : 48000;
    return clamp(fBase * tempFactor(), 60, fs * 0.42);
  }

  // Smooth room weight: 0 = Hall, 1 = Dome, with 0.6 m blend across the doorway radius
  function domeWeight(pos) {
    const d = model.meta && model.meta.dome;
    if (!d || !pos) return 0;
    const r = Math.hypot(pos.x - d.cx, pos.z - d.cz);
    const band = 0.3;
    if (r <= d.r - band) return 1;
    if (r >= d.r + band) return 0;
    return (d.r + band - r) / (2 * band);
  }

  function computeAzimuthPan(fromPos, lisPos) {
    // Camera looks along -Z (+X is right on screen, -X is left on screen)
    const dx = fromPos.x - lisPos.x;
    const dz = fromPos.z - lisPos.z;
    const sinAz = dx / Math.sqrt(dx * dx + dz * dz + 0.18 * 0.18);
    return clamp(sinAz * 0.72, -0.85, 0.85);
  }

  function getCaveBounds() {
    const m = model.meta;
    if (m && m.lo && m.shape && m.h) {
      const x0 = m.lo[0] + 0.35;
      const y0 = Math.max(0, m.lo[1] + 0.22);
      const y1 = m.lo[1] + m.shape[1] * m.h - 0.55;
      const z0 = Math.max(-1.85, m.lo[2] + 1.65); // main hall north wall (ignoring entrance porch)
      const z1 = m.lo[2] + m.shape[2] * m.h - 0.65;
      const d = m.dome;
      const xEast = d ? d.cx - d.r + 0.05 : 4.15;
      return { xMin: x0, xEast, yFloor: y0, yCeil: y1, zMin: z0, zMax: z1 };
    }
    return { xMin: -6.2, xEast: 4.15, yFloor: 0.05, yCeil: 3.6, zMin: -1.7, zMax: 3.9 };
  }

  function getAperturePos() {
    const ap = model.meta && model.meta.geometry && model.meta.geometry.aperture_pos;
    if (ap && ap.length >= 3) return { x: ap[0], y: ap[1], z: ap[2] };
    const d = model.meta && model.meta.dome;
    if (d) return { x: d.cx - d.r, y: 1.05, z: d.cz };
    return { x: 4.15, y: 1.05, z: 1.37 };
  }

  function resumeIfNeeded() {
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
  }

  function anyContinuousActive() {
    return state.singing || state.toning || state.filePlaying || state.micOn || state.sweeping;
  }

  function hasActiveAudio() {
    if (!state.ready) return false;
    if (anyContinuousActive()) return true;
    if (performance.now() < impulseHoldUntil) return true;
    return modalHasEnergy || fdnHasEnergy;
  }

  function updateMeter(force = false) {
    if (!A || !A.outMeter || !meterBuf) return;
    const now = performance.now();
    if (!force && now - lastMeterEmit < 60) return;
    lastMeterEmit = now;

    A.outMeter.getFloatTimeDomainData(meterBuf);
    let peak = 0;
    for (let i = 0; i < meterBuf.length; i++) {
      const a = meterBuf[i] < 0 ? -meterBuf[i] : meterBuf[i];
      if (a > peak) peak = a;
    }

    // If muted, meter shows silent output
    if (state.muted) peak = 0;
    const peakDb = peak > 1e-6 ? 20 * Math.log10(peak) : -Infinity;
    const reduction = A.limiter ? A.limiter.reduction : 0;
    // Gate limiter-reduction check on real output level (avoids Chromium's startup -21 dB reduction spike)
    const clipping = !state.muted && (peak >= 0.96 || (peak >= 0.65 && reduction <= -1.5));

    const changed =
      Math.abs((Number.isFinite(peakDb) ? peakDb : -120) - (Number.isFinite(state.peakDb) ? state.peakDb : -120)) >= 0.4 ||
      clipping !== state.clipping ||
      (peak === 0 && Number.isFinite(state.peakDb));

    if (changed || force) {
      state.peakDb = peakDb;
      state.clipping = clipping;
      emitState();
    }
  }

  function ensureMeterLoop() {
    if (meterTimer) return;
    meterTimer = setInterval(() => {
      if (!state.ready) {
        clearInterval(meterTimer);
        meterTimer = 0;
        return;
      }
      updateMeter(false);
      if (!hasActiveAudio()) {
        if (Number.isFinite(state.peakDb) || state.clipping) {
          state.peakDb = -Infinity;
          state.clipping = false;
          emitState();
        }
        clearInterval(meterTimer);
        meterTimer = 0;
      }
    }, 66);
  }

  // ---- DSP parameter pushes to worklets & nodes ----

  function applyMasterGain() {
    if (!A || !ctx) return;
    const t = ctx.currentTime;
    const gMaster = 6.0 * volume * volume;
    smoothParam(A.master.gain, gMaster, t, 0.02);
    smoothParam(A.muteGain.gain, state.muted ? 0 : 1, t, 0.015);
  }

  function applyDryWet() {
    if (!A || !ctx || !A.wetGain) return; // the offline echo graph has no dry path
    const t = ctx.currentTime;
    const dist = Math.max(0.35, model.directDist || dist3(model.src, model.lis));
    smoothParam(A.wetGain.gain, state.dry ? 0 : 1, t, 0.025);
    // Calibrated dry level: preserves 1/r distance law while staying audible at normal volume
    const dryLvl = state.dry ? Math.min(0.4, 3.0 / (4 * Math.PI * dist)) : 0;
    smoothParam(A.dryGain.gain, dryLvl, t, 0.025);
    smoothParam(A.dryDelay.delayTime, clamp(dist / speedOfSound(model.temp), 0, 0.25), t, 0.025);
    smoothParam(A.dryPan.pan, computeAzimuthPan(model.src, model.lis), t, 0.025);
  }

  function applyCrossover() {
    if (!A || !ctx) return;
    const t = ctx.currentTime;
    const fc = currentCrossoverHz();
    smoothParam(A.hp1.frequency, fc, t, 0.025);
    smoothParam(A.hp2.frequency, fc, t, 0.025);
  }

  function sendModesToWorklet() {
    if (!A || !A.bank || !model.meta) return;
    const count = Math.min(model.loadedModes || model.meta.nmodes, model.meta.freq.length);
    if (count <= 0) return;

    let freqs = model.modeFreqs;
    if (!freqs || freqs.length !== count) {
      const tf = tempFactor();
      freqs = new Float64Array(count);
      for (let i = 0; i < count; i++) freqs[i] = model.meta.freq[i] * tf;
    }

    let t60s = model.modeT60s;
    if (!t60s || t60s.length !== count) {
      t60s = new Float64Array(count);
      for (let i = 0; i < count; i++) t60s[i] = model.meta.t60[i];
    }

    A.bank.port.postMessage({ type: 'modes', freq: freqs, t60: t60s });
    lastModesSent = count;
  }

  function sendGainsToWorklet() {
    if (!A || !A.bank || !model.meta) return;
    const count = lastModesSent;
    if (count <= 0) return;

    if (!rawGs || !rawGr || rawGs.length !== count || rawGr.length !== count) {
      const nextGs = new Float32Array(count);
      const nextGr = new Float32Array(count);
      if (trilinearShapes(model, model.src, count, nextGs) && trilinearShapes(model, model.lis, count, nextGr)) {
        rawGs = nextGs;
        rawGr = nextGr;
      } else if (rawGs && rawGr && rawGs.length > count && rawGr.length > count) {
        // Safe slice fallback if caller updated gains ahead of modes
        nextGs.set(rawGs.subarray(0, count));
        nextGr.set(rawGr.subarray(0, count));
        rawGs = nextGs;
        rawGr = nextGr;
      } else {
        return;
      }
    }
    if (!scaledGr || scaledGr.length !== count) scaledGr = new Float32Array(count);

    const c = speedOfSound(model.temp);
    const scale = (c * c) / Math.max(model.meta.volume || 300, 1);
    for (let i = 0; i < count; i++) scaledGr[i] = rawGr[i] * scale;

    A.bank.port.postMessage({ type: 'gains', gs: rawGs, gr: scaledGr });
  }

  function sendFdnConfig() {
    if (!A || !A.fdn || !model.meta) return;
    const m = model.meta;
    A.fdn.port.postMessage({
      type: 'config',
      bands: m.bands,
      rtHall: m.rt_hall,
      rtDome: m.rt_dome,
      vHall: m.hall ? m.hall.volume : 219.71,
      vDome: m.dome ? m.dome.volume : 88.28,
      apertureArea: m.aperture_area || 1.45,
      tRef: m.t_ref || 21.5,
      temp: model.temp,
      rh: 50.0,
      fCross: currentCrossoverHz(),
    });
  }

  function sendRoomWeights() {
    A.fdn.port.postMessage({ type: 'rooms', srcDome: domeWeight(model.src), lisDome: domeWeight(model.lis) });
  }

  function updateDirectAndEarlyReflections() {
    if (!A || !ctx) return;
    const t = ctx.currentTime;
    const c = speedOfSound(model.temp);
    const src = model.src;
    const lis = model.lis;
    const dist = Math.max(0.35, model.directDist || dist3(src, lis));
    const occ = clamp(typeof model.losOccluded === 'number' ? model.losOccluded : (model.losOccluded ? 1 : 0), 0, 1);
    const ap = getAperturePos();

    // Direct sound (or aperture-diffracted path when LOS is occluded by granite wall)
    const diffDist = dist3(src, ap) + dist3(ap, lis);
    const effDist = dist * (1 - occ) + Math.max(dist, diffDist) * occ;
    const directDelaySec = clamp(effDist / c, 0, 0.24);
    model.directDelaySec = directDelaySec; // renderImpulseResponse uses it as time zero
    const directGainVal = (1 / (4 * Math.PI * dist)) * (1 - 0.78 * occ);
    // Smooth diffraction low-pass: transparent 18 kHz on clear LOS, ~550 Hz when occluded
    const diffFreq = Math.min(ctx.sampleRate * 0.44, 18000 * Math.pow(550 / 18000, occ));
    // Apparent direction shifts toward doorway when occluded
    const apparentSrc = occ > 0.5
      ? { x: src.x * (1 - occ) + ap.x * occ, y: src.y * (1 - occ) + ap.y * occ, z: src.z * (1 - occ) + ap.z * occ }
      : src;

    smoothParam(A.directDelay.delayTime, directDelaySec, t, 0.025);
    smoothParam(A.directDiffLP.frequency, diffFreq, t, 0.025);
    smoothParam(A.directGain.gain, directGainVal, t, 0.025);
    smoothParam(A.directPan.pan, computeAzimuthPan(apparentSrc, lis), t, 0.025);

    // Room weights for FDN & early reflection geometry
    const sDome = domeWeight(src);
    const lDome = domeWeight(lis);
    sendRoomWeights();

    // 7 geometric 1st-order early reflections
    const b = getCaveBounds();
    const dome = model.meta && model.meta.dome ? model.meta.dome : { cx: 7.31, cz: 1.37, r: 3.2 };
    const bothHall = (1 - sDome) * (1 - lDome);
    const bothDome = sDome * lDome;
    const crossRoom = 1 - bothHall - bothDome;
    // Slight granite+air HF rolloff on early reflections
    const reflLpHz = clamp(9500 - 80 * Math.max(0, 21.5 - model.temp), 4500, ctx.sampleRate * 0.42);

    // Build 7 virtual reflection targets: { pos, gainScale, delayOverride? }
    const taps = [];

    // 0: Floor bounce (valid in both rooms, attenuated if cross-room)
    taps.push({
      pos: { x: src.x, y: 2 * b.yFloor - src.y, z: src.z },
      scale: (bothHall + bothDome) * GRANITE_REFL + crossRoom * 0.25,
    });
    // 1: Ceiling / barrel vault bounce
    taps.push({
      pos: { x: src.x, y: 2 * b.yCeil - src.y, z: src.z },
      scale: (bothHall + bothDome) * GRANITE_REFL + crossRoom * 0.22,
    });

    // 2 & 3: Lateral walls (Hall north/south walls OR Dome north/south cylindrical walls)
    const zMinRoom = bothDome > 0.5 ? dome.cz - dome.r : b.zMin;
    const zMaxRoom = bothDome > 0.5 ? dome.cz + dome.r : b.zMax;
    taps.push({
      pos: { x: src.x, y: src.y, z: 2 * zMinRoom - src.z },
      scale: (bothHall + bothDome) * GRANITE_REFL + crossRoom * 0.18,
    });
    taps.push({
      pos: { x: src.x, y: src.y, z: 2 * zMaxRoom - src.z },
      scale: (bothHall + bothDome) * GRANITE_REFL + crossRoom * 0.18,
    });

    // 4 & 5: Hall end walls (west + east partition) OR Dome hemispherical curved-wall focusing bounces
    if (bothDome > 0.5) {
      const mx = (src.x - dome.cx) + (lis.x - dome.cx);
      const mz = (src.z - dome.cz) + (lis.z - dome.cz);
      const mLen = Math.hypot(mx, mz);
      const ux = mLen > 1e-3 ? mx / mLen : 1;
      const uz = mLen > 1e-3 ? mz / mLen : 0;

      // Nearest dome wall reflection point & opposite focusing dome wall point
      const pNear = { x: dome.cx + dome.r * ux, y: 0.5 * (src.y + lis.y), z: dome.cz + dome.r * uz };
      const pOpp = { x: dome.cx - dome.r * ux, y: 0.5 * (src.y + lis.y), z: dome.cz - dome.r * uz };

      // Hemispherical focusing boost grows gently when src & lis are near the dome center
      const rSrc = Math.hypot(src.x - dome.cx, src.z - dome.cz);
      const rLis = Math.hypot(lis.x - dome.cx, lis.z - dome.cz);
      const centerProx = clamp(1 - (rSrc + rLis) / (2 * dome.r), 0, 1);
      const focusBoost = 1.0 + 0.85 * centerProx;

      taps.push({
        pos: pNear,
        dist: dist3(src, pNear) + dist3(pNear, lis),
        scale: bothDome * GRANITE_REFL * focusBoost,
      });
      taps.push({
        pos: pOpp,
        dist: dist3(src, pOpp) + dist3(pOpp, lis),
        scale: bothDome * GRANITE_REFL * focusBoost,
      });
    } else {
      taps.push({
        pos: { x: 2 * b.xMin - src.x, y: src.y, z: src.z },
        scale: bothHall * GRANITE_REFL + crossRoom * 0.15,
      });
      taps.push({
        pos: { x: 2 * b.xEast - src.x, y: src.y, z: src.z },
        scale: bothHall * GRANITE_REFL + crossRoom * 0.15,
      });
    }

    // 6: Aperture doorway diffraction bounce (cross-room) OR dome apex focusing bounce (in dome)
    if (crossRoom > 0.35) {
      taps.push({
        pos: ap,
        dist: diffDist + 0.45,
        scale: crossRoom * 0.65,
      });
    } else if (bothDome > 0.5) {
      const apex = { x: dome.cx, y: b.yCeil, z: dome.cz };
      taps.push({
        pos: apex,
        dist: dist3(src, apex) + dist3(apex, lis),
        scale: bothDome * GRANITE_REFL * 1.25,
      });
    } else {
      // Subtle 2nd-order floor-to-vault barrel echo in the hall
      const vaultCenter = { x: 0.5 * (src.x + lis.x), y: b.yCeil, z: 0.5 * (b.zMin + b.zMax) };
      taps.push({
        pos: vaultCenter,
        dist: dist3(src, vaultCenter) + dist3(vaultCenter, lis) + 1.8,
        scale: bothHall * 0.55,
      });
    }

    for (let i = 0; i < A.earlyTaps.length; i++) {
      const tap = A.earlyTaps[i];
      const spec = taps[i];
      const dPath = Math.max(0.5, spec.dist !== undefined ? spec.dist : dist3(spec.pos, lis));
      const delaySec = clamp(dPath / c, 0.001, 0.24);
      const gainVal = (spec.scale / (4 * Math.PI * dPath)) * 0.85;
      smoothParam(tap.delay.delayTime, delaySec, t, 0.025);
      smoothParam(tap.lp.frequency, reflLpHz, t, 0.04);
      smoothParam(tap.gain.gain, gainVal, t, 0.025);
      smoothParam(tap.pan.pan, computeAzimuthPan(spec.pos, lis), t, 0.025);
    }

    applyDryWet();
  }

  // ---- Sound sources construction ----

  function buildSources(localCtx, inputNode) {
    const src = {};

    // 1. Voice: glottal wave + subtle breathiness -> cascaded 3-formant peaking filters -> soft LP
    const nh = 48;
    const real = new Float32Array(nh + 1);
    const imag = new Float32Array(nh + 1);
    for (let k = 1; k <= nh; k++) imag[k] = 1 / Math.pow(k, 1.35);

    src.vOsc = localCtx.createOscillator();
    src.vOsc.setPeriodicWave(localCtx.createPeriodicWave(real, imag));
    src.vOsc.frequency.value = voiceOpts.pitchHz;

    src.vib = localCtx.createOscillator();
    src.vib.frequency.value = 5.2;
    src.vibG = localCtx.createGain();
    src.vibG.gain.value = voiceOpts.pitchHz * voiceOpts.vibrato;
    src.vib.connect(src.vibG);
    src.vibG.connect(src.vOsc.frequency);

    // Subtle vocal breathiness noise buffer (looped 2 s)
    const breathLen = Math.round(localCtx.sampleRate * 2);
    const breathBuf = localCtx.createBuffer(1, breathLen, localCtx.sampleRate);
    const bd = breathBuf.getChannelData(0);
    let lpState = 0;
    for (let i = 0; i < breathLen; i++) {
      const w = Math.random() * 2 - 1;
      lpState = 0.7 * lpState + 0.3 * w;
      bd[i] = (w - lpState) * 0.04;
    }
    src.breathSrc = localCtx.createBufferSource();
    src.breathSrc.buffer = breathBuf;
    src.breathSrc.loop = true;

    src.vPre = localCtx.createGain();
    src.vPre.gain.value = 0.45;
    src.vOsc.connect(src.vPre);
    src.breathSrc.connect(src.vPre);

    // Cascaded 3-formant vocal tract filters (preserves 30-100 Hz fundamental!)
    src.formants = [];
    let chain = src.vPre;
    const vf = VOWEL_FORMANTS[voiceOpts.vowel] || VOWEL_FORMANTS.a;
    for (let i = 0; i < 3; i++) {
      const f = localCtx.createBiquadFilter();
      f.type = 'peaking';
      f.frequency.value = vf[i][0];
      f.gain.value = vf[i][1];
      f.Q.value = vf[i][2];
      chain.connect(f);
      chain = f;
      src.formants.push(f);
    }

    src.vRadLp = localCtx.createBiquadFilter();
    src.vRadLp.type = 'lowpass';
    src.vRadLp.frequency.value = 3400;
    src.vRadLp.Q.value = LP2_BUTTERWORTH_Q_DB;
    chain.connect(src.vRadLp);

    src.vGain = localCtx.createGain();
    src.vGain.gain.value = 0;
    src.vRadLp.connect(src.vGain);
    src.vGain.connect(inputNode);

    src.vOsc.start();
    src.vib.start();
    src.breathSrc.start();

    // 2. Pure tone: clean sine oscillator
    src.tOsc = localCtx.createOscillator();
    src.tOsc.type = 'sine';
    src.tOsc.frequency.value = toneFreqHz;
    src.tGain = localCtx.createGain();
    src.tGain.gain.value = 0;
    src.tOsc.connect(src.tGain);
    src.tGain.connect(inputNode);
    src.tOsc.start();

    return src;
  }

  function applyVoiceParams() {
    if (!A || !A.src || !ctx) return;
    const t = ctx.currentTime;
    const f = clamp(voiceOpts.pitchHz, 30, 440);
    smoothParam(A.src.vOsc.frequency, f, t, 0.02);
    smoothParam(A.src.vibG.gain, f * clamp(voiceOpts.vibrato, 0, 0.05), t, 0.02);
    const vf = VOWEL_FORMANTS[voiceOpts.vowel] || VOWEL_FORMANTS.a;
    for (let i = 0; i < 3; i++) {
      smoothParam(A.src.formants[i].frequency, vf[i][0], t, 0.025);
      smoothParam(A.src.formants[i].gain, vf[i][1], t, 0.025);
      smoothParam(A.src.formants[i].Q, vf[i][2], t, 0.025);
    }
  }

  // The cave itself: modal bank (low notes), crossover, FDN (high notes), direct sound and
  // early reflections, summed in caveSum. Used by the live graph and by renderImpulseResponse.
  // setup: messages that the worklets apply before their first sample, { bank: [...], fdn: [...] }
  function buildCaveCore(c, setup = { bank: [], fdn: [] }) {
    const fs = c.sampleRate;
    const nodes = {};

    nodes.input = c.createGain();
    nodes.input.gain.value = 1.0;

    // LF Modal worklet (mono)
    nodes.bank = new AudioWorkletNode(c, 'modal-bank', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: { setup: setup.bank },
    });

    // Time alignment delay for HF + Direct + Early Reflections matching Lowpass6 + ZOH (~4.72 ms)
    nodes.alignDelay = c.createDelay(0.05);
    nodes.alignDelay.delayTime.value = computeModalGroupDelay(fs);

    // 4th-order Butterworth high-pass crossover (Q strictly in dB per W3C Web Audio spec!)
    const fcInit = currentCrossoverHz();
    nodes.hp1 = c.createBiquadFilter();
    nodes.hp1.type = 'highpass';
    nodes.hp1.frequency.value = fcInit;
    nodes.hp1.Q.value = HP1_Q_DB;

    nodes.hp2 = c.createBiquadFilter();
    nodes.hp2.type = 'highpass';
    nodes.hp2.frequency.value = fcInit;
    nodes.hp2.Q.value = HP2_Q_DB;

    // Coupled-room stereo HF FDN worklet
    nodes.fdn = new AudioWorkletNode(c, 'coupled-fdn', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 1,
      channelCountMode: 'explicit',
      processorOptions: { setup: setup.fdn },
    });

    // Direct sound path (above crossover, with smooth LOS diffraction LP & stereo pan)
    nodes.directDelay = c.createDelay(0.25);
    nodes.directDiffLP = c.createBiquadFilter();
    nodes.directDiffLP.type = 'lowpass';
    nodes.directDiffLP.frequency.value = Math.min(fs * 0.44, 18000);
    nodes.directDiffLP.Q.value = LP2_BUTTERWORTH_Q_DB;
    nodes.directGain = c.createGain();
    nodes.directGain.gain.value = 0.015;
    nodes.directPan = c.createStereoPanner();
    nodes.directPan.pan.value = 0;

    // 7 first-order geometric early reflections
    nodes.earlySum = c.createGain();
    nodes.earlySum.gain.value = 1.0;
    nodes.earlyTaps = [];
    for (let i = 0; i < 7; i++) {
      const delay = c.createDelay(0.25);
      const lp = c.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = Math.min(fs * 0.42, 9000);
      lp.Q.value = LP2_BUTTERWORTH_Q_DB;
      const gain = c.createGain();
      gain.gain.value = 0;
      const pan = c.createStereoPanner();
      pan.pan.value = 0;
      nodes.hp2.connect(delay);
      delay.connect(lp);
      lp.connect(gain);
      gain.connect(pan);
      pan.connect(nodes.earlySum);
      nodes.earlyTaps.push({ delay, lp, gain, pan });
    }

    nodes.caveSum = c.createGain();
    nodes.caveSum.channelCount = 2;
    nodes.caveSum.channelCountMode = 'explicit';

    nodes.input.connect(nodes.bank);
    nodes.bank.connect(nodes.caveSum);

    nodes.input.connect(nodes.alignDelay);
    nodes.alignDelay.connect(nodes.hp1);
    nodes.hp1.connect(nodes.hp2);

    nodes.hp2.connect(nodes.fdn);
    nodes.fdn.connect(nodes.caveSum);

    nodes.hp2.connect(nodes.directDelay);
    nodes.directDelay.connect(nodes.directDiffLP);
    nodes.directDiffLP.connect(nodes.directGain);
    nodes.directGain.connect(nodes.directPan);
    nodes.directPan.connect(nodes.caveSum);

    nodes.earlySum.connect(nodes.caveSum);
    return nodes;
  }

  // ---- Offline echo (impulse response) at the listener ----
  // Renders one click at the source through the same cave graph as the live sound, without
  // playing it. Returns stereo samples and t0, the time the direct sound arrives.
  let renderBusy = null;
  function renderImpulseResponse(modelState, opts = {}) {
    if (renderBusy) return renderBusy;
    renderBusy = doRender(modelState, opts).finally(() => { renderBusy = null; });
    return renderBusy;
  }

  async function doRender(modelState, opts) {
    if (modelState) ingestModelState(modelState);
    if (opts.freqs) model.modeFreqs = opts.freqs;
    if (opts.t60s) model.modeT60s = opts.t60s;
    if (!model.meta) throw new Error('The cave data is not loaded yet.');
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OAC) throw new Error('This browser cannot render audio offline.');

    const fs = opts.sampleRate || 32000;
    const seconds = opts.seconds || 30;
    const lead = 0.3; // silence before the click: all parameter ramps have settled
    const oc = new OAC({ numberOfChannels: 2, length: Math.ceil((lead + seconds) * fs), sampleRate: fs });
    if (!oc.audioWorklet) throw new Error('AudioWorklet is unavailable (open the page over https or localhost).');
    await Promise.all([oc.audioWorklet.addModule(MODAL_URL), oc.audioWorklet.addModule(FDN_URL)]);

    // Build and configure the offline graph with the live functions: point ctx and A at it for a moment.
    // Everything in this block is synchronous, so the live graph never sees the swap.
    const live = { ctx, A, lastModesSent };
    let nodes;
    try {
      ctx = oc;
      // First collect the settings, then build the worklets with them. A message could arrive after the
      // rendering has started, and Firefox has no OfflineAudioContext.suspend() to wait for it.
      const setup = { bank: [], fdn: [] };
      const collect = (list) => ({ port: { postMessage: (m) => list.push(m) } });
      A = { bank: collect(setup.bank), fdn: collect(setup.fdn) };
      sendFdnConfig();
      sendModesToWorklet();
      sendGainsToWorklet();
      sendRoomWeights();
      nodes = buildCaveCore(oc, setup);
      A = nodes;
      applyCrossover();
      updateDirectAndEarlyReflections();
    } finally {
      ctx = live.ctx;
      A = live.A;
      lastModesSent = live.lastModesSent;
    }
    nodes.caveSum.connect(oc.destination);

    const click = oc.createBuffer(1, 1, fs);
    click.getChannelData(0)[0] = 1;
    const src = oc.createBufferSource();
    src.buffer = click;
    src.connect(nodes.input);
    src.start(lead);

    const out = await oc.startRendering();

    const t0 = lead + computeModalGroupDelay(fs) + (model.directDelaySec || 0);
    const k0 = Math.floor(lead * fs);
    const left = out.getChannelData(0).slice(k0);
    const right = out.getChannelData(1).slice(k0);
    return {
      fs,
      left,
      right,
      t0: t0 - lead,
      lisDome: domeWeight(model.lis),
      srcDome: domeWeight(model.src),
      temp: model.temp,
    };
  }

  // ---- AudioContext startup (idempotent, re-entrant, race-free) ----

  async function ensureStarted(modelState) {
    if (modelState) ingestModelState(modelState);

    if (state.ready && ctx && A) {
      resumeIfNeeded();
      if (modelState) syncAllModelToDSP();
      return true;
    }

    if (startPromise) {
      resumeIfNeeded();
      return startPromise;
    }

    startPromise = (async () => {
      state.starting = true;
      onError('audio', '');
      onStatus('Starting audio…');
      emitState();

      let localCtx = null;
      try {
        // iOS Safari: ensure playback audio session so mute switch doesn't silence sound
        try {
          if (typeof navigator !== 'undefined' && navigator.audioSession) {
            navigator.audioSession.type = 'playback';
          }
        } catch (_) { /* ignore unsupported */ }

        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) throw new Error('Web Audio API is not supported in this browser.');

        // Do NOT force sampleRate: 48000 — adapt worklets to device native sample rate
        localCtx = new AudioCtx({ latencyHint: 'interactive' });
        ctx = localCtx;

        // Call resume() synchronously inside the user gesture BEFORE any await!
        const resumeProm = localCtx.resume().catch(() => {});

        if (!localCtx.audioWorklet) {
          throw new Error(
            'AudioWorklet is unavailable. Open the viewer over HTTPS or http://localhost (insecure LAN HTTP disables AudioWorklet).'
          );
        }

        await Promise.all([
          localCtx.audioWorklet.addModule(MODAL_URL),
          localCtx.audioWorklet.addModule(FDN_URL),
          resumeProm,
        ]);

        const nodes = buildCaveCore(localCtx);

        // Cave sum (stereo) & Dry compare bypass (stereo)
        nodes.wetGain = localCtx.createGain();
        nodes.wetGain.gain.value = state.dry ? 0 : 1;

        nodes.dryDelay = localCtx.createDelay(0.25);
        nodes.dryGain = localCtx.createGain();
        nodes.dryGain.gain.value = 0;
        nodes.dryPan = localCtx.createStereoPanner();

        nodes.preMasterSum = localCtx.createGain();
        nodes.preMasterSum.channelCount = 2;
        nodes.preMasterSum.channelCountMode = 'explicit';

        // Spectrum AnalyserNode: PRE-master and PRE-limiter, tapped from ch 0 (zero -3 dB HF downmix bias)
        nodes.anSplit = localCtx.createChannelSplitter(2);
        nodes.analyser = localCtx.createAnalyser();
        nodes.analyser.fftSize = 16384;
        nodes.analyser.smoothingTimeConstant = 0.65;
        nodes.analyser.minDecibels = -110;
        nodes.analyser.maxDecibels = -10;
        nodes.analyser.channelCount = 1;
        nodes.analyser.channelCountMode = 'explicit';

        // Output stage: Mute -> Master -> Transparent Safety Limiter -> Output Peak Meter -> Destination
        nodes.muteGain = localCtx.createGain();
        nodes.muteGain.gain.value = state.muted ? 0 : 1;
        nodes.master = localCtx.createGain();
        nodes.master.gain.value = 6.0 * volume * volume;

        const limiterOpts = { threshold: -2, knee: 4, ratio: 20, attack: 0.0005, release: 0.08 };
        if (typeof DynamicsCompressorNode === 'function') {
          nodes.limiter = new DynamicsCompressorNode(localCtx, limiterOpts);
        } else {
          nodes.limiter = localCtx.createDynamicsCompressor();
          nodes.limiter.threshold.value = limiterOpts.threshold;
          nodes.limiter.knee.value = limiterOpts.knee;
          nodes.limiter.ratio.value = limiterOpts.ratio;
          nodes.limiter.attack.value = limiterOpts.attack;
          nodes.limiter.release.value = limiterOpts.release;
        }

        nodes.outMeter = localCtx.createAnalyser();
        nodes.outMeter.fftSize = 256;
        meterBuf = new Float32Array(256);

        // Connect DSP graph (the cave core is already wired inside buildCaveCore)
        nodes.caveSum.connect(nodes.wetGain);
        nodes.wetGain.connect(nodes.preMasterSum);

        nodes.input.connect(nodes.dryDelay);
        nodes.dryDelay.connect(nodes.dryGain);
        nodes.dryGain.connect(nodes.dryPan);
        nodes.dryPan.connect(nodes.preMasterSum);

        // Pre-master spectrum tap
        nodes.preMasterSum.connect(nodes.anSplit);
        nodes.anSplit.connect(nodes.analyser, 0);

        // Post-master output chain
        nodes.preMasterSum.connect(nodes.muteGain);
        nodes.muteGain.connect(nodes.master);
        nodes.master.connect(nodes.limiter);
        nodes.limiter.connect(nodes.outMeter);
        nodes.outMeter.connect(localCtx.destination);

        // Build continuous sound sources
        nodes.src = buildSources(localCtx, nodes.input);

        // Consume worklet level/energy IPC messages
        nodes.bank.port.onmessage = (e) => {
          const d = e.data;
          if (!d || d.type !== 'level') return;
          modalPeak = d.peak || 0;
          modalHasEnergy = !!d.hasEnergy;
          if (modalHasEnergy) ensureMeterLoop();
          updateMeter(false);
        };
        nodes.fdn.port.onmessage = (e) => {
          const d = e.data;
          if (!d || d.type !== 'level') return;
          fdnPeak = d.peak || 0;
          fdnHasEnergy = !!d.hasEnergy;
          if (fdnHasEnergy) ensureMeterLoop();
          updateMeter(false);
        };

        localCtx.onstatechange = () => {
          if (localCtx.state === 'interrupted') {
            onStatus('Audio paused by system — tap any control to resume.');
          } else if (localCtx.state === 'running') {
            onStatus('');
          }
        };

        // Only expose A and set ready=true AFTER every node & source is constructed!
        A = nodes;
        state.ready = true;
        state.starting = false;

        syncAllModelToDSP();
        applyVoiceParams();
        applyMasterGain();
        applyDryWet();
        emitState();
        onStatus('');

        // Decode any audio file selected before audio started (await so immediate toggleFilePlay works)
        if (pendingFile) {
          const f = pendingFile;
          pendingFile = null;
          await decodeAndStoreFile(f);
        }

        return true;
      } catch (err) {
        if (localCtx) {
          try { await localCtx.close(); } catch (_) { /* ignore */ }
        }
        ctx = null;
        A = null;
        startPromise = null;
        state.ready = false;
        state.starting = false;
        emitState();
        onStatus('');
        onError('audio', err && err.message ? err.message : 'Could not start audio.');
        return false;
      }
    })();

    return startPromise;
  }

  function ingestModelState(ms) {
    if (!ms) return;
    if (ms.meta) model.meta = ms.meta;
    if (ms.psi) model.psi = ms.psi;
    if (ms.cellmap) model.cellmap = ms.cellmap;
    if (typeof ms.loadedModes === 'number' && ms.loadedModes > 0) {
      model.loadedModes = ms.loadedModes;
    } else if (ms.meta && !model.loadedModes) {
      model.loadedModes = ms.meta.nmodes;
    }
    if (typeof ms.fmaxLoaded === 'number' && ms.fmaxLoaded > 0) {
      model.fmaxLoaded = ms.fmaxLoaded;
    } else if (ms.meta && !model.fmaxLoaded) {
      model.fmaxLoaded = ms.meta.fmax;
    }
    if (ms.src) model.src = { x: ms.src.x, y: ms.src.y, z: ms.src.z };
    if (ms.lis) model.lis = { x: ms.lis.x, y: ms.lis.y, z: ms.lis.z };
    if (typeof ms.temp === 'number') model.temp = ms.temp;
    if (ms.losOccluded !== undefined) model.losOccluded = ms.losOccluded;
    if (typeof ms.directDist === 'number') model.directDist = ms.directDist;
    else model.directDist = dist3(model.src, model.lis);
    if (ms.modeGains) ingestModeGains(ms.modeGains);
    // Invalidate cached temp-shifted arrays so new tier count recalculates cleanly
    model.modeFreqs = null;
    model.modeT60s = null;
  }

  function ingestModeGains(modeGains) {
    if (!modeGains) {
      rawGs = null;
      rawGr = null;
      return;
    }
    if (modeGains.gs && modeGains.gr) {
      const n = modeGains.gs.length;
      if (!rawGs || rawGs.length !== n) rawGs = new Float32Array(n);
      if (!rawGr || rawGr.length !== n) rawGr = new Float32Array(n);
      rawGs.set(modeGains.gs);
      rawGr.set(modeGains.gr);
    } else if (ArrayBuffer.isView(modeGains) || Array.isArray(modeGains)) {
      // Flat psi(m,src)*psi(m,lis) array fallback: prefer exact split if psi+cellmap exist
      const n = modeGains.length;
      if (model.psi && model.cellmap && model.meta) {
        if (!rawGs || rawGs.length !== n) rawGs = new Float32Array(n);
        if (!rawGr || rawGr.length !== n) rawGr = new Float32Array(n);
        if (trilinearShapes(model, model.src, n, rawGs) && trilinearShapes(model, model.lis, n, rawGr)) {
          return;
        }
      }
      if (!rawGs || rawGs.length !== n) rawGs = new Float32Array(n);
      if (!rawGr || rawGr.length !== n) rawGr = new Float32Array(n);
      rawGs.fill(1.0);
      for (let i = 0; i < n; i++) rawGr[i] = modeGains[i];
    }
  }

  function syncAllModelToDSP() {
    if (!state.ready || !A) return;
    applyCrossover();
    sendFdnConfig();
    sendModesToWorklet();
    sendGainsToWorklet();
    updateDirectAndEarlyReflections();
  }

  // ---- Model & acoustic updates ----

  function updateModelData(modelState) {
    const prevLoaded = model.loadedModes;
    ingestModelState(modelState);
    // If tier expanded, force recompute of gs/gr for the new mode count if not supplied
    if (model.loadedModes !== prevLoaded && (!modelState || !modelState.modeGains)) {
      rawGs = null;
      rawGr = null;
    }
    if (state.ready && A) {
      applyCrossover();
      sendModesToWorklet();
      sendGainsToWorklet();
      if (A.fdn) {
        A.fdn.port.postMessage({ type: 'crossover', fCross: currentCrossoverHz() });
      }
      updateDirectAndEarlyReflections();
    }
  }

  function updatePositions(src, lis, modeGains, losOccluded, directDist) {
    if (src) model.src = { x: src.x, y: src.y, z: src.z };
    if (lis) model.lis = { x: lis.x, y: lis.y, z: lis.z };
    if (losOccluded !== undefined) model.losOccluded = losOccluded;
    model.directDist = typeof directDist === 'number' && Number.isFinite(directDist)
      ? directDist
      : dist3(model.src, model.lis);

    if (modeGains !== undefined) {
      ingestModeGains(modeGains);
    } else {
      rawGs = null;
      rawGr = null;
    }

    if (state.ready && A) {
      sendGainsToWorklet();
      updateDirectAndEarlyReflections();
    }
  }

  function updateTemperature(tempC, modeFreqs, modeT60s, fmaxLoaded) {
    if (typeof tempC === 'number' && Number.isFinite(tempC)) {
      model.temp = clamp(tempC, -10, 60);
    }
    if (typeof fmaxLoaded === 'number' && fmaxLoaded > 0) {
      model.fmaxLoaded = fmaxLoaded;
    }
    model.modeFreqs = modeFreqs || null;
    model.modeT60s = modeT60s || null;

    if (state.ready && A) {
      applyCrossover();
      sendModesToWorklet();
      // Temperature changes c(T)^2 / V scaling on gr!
      sendGainsToWorklet();
      A.fdn.port.postMessage({
        type: 'temp',
        temp: model.temp,
        fCross: currentCrossoverHz(),
      });
      updateDirectAndEarlyReflections();
    }
  }

  // ---- Sound source controls ----

  function setVoice(opts = {}) {
    if (!opts) return;
    if (opts.vowel && VOWEL_FORMANTS[opts.vowel]) voiceOpts.vowel = opts.vowel;
    if (typeof opts.pitchHz === 'number' && Number.isFinite(opts.pitchHz)) {
      voiceOpts.pitchHz = clamp(opts.pitchHz, 30, 440);
    }
    if (typeof opts.vibrato === 'boolean') {
      // the checkbox in the page sends on/off; on = the default natural depth
      voiceOpts.vibrato = opts.vibrato ? 0.0055 : 0;
    } else if (typeof opts.vibrato === 'number' && Number.isFinite(opts.vibrato)) {
      voiceOpts.vibrato = clamp(opts.vibrato, 0, 0.05);
    }
    applyVoiceParams();
  }

  function setSinging(on) {
    const next = !!on;
    if (!state.ready || !A) {
      state.singing = false;
      emitState();
      return false;
    }
    resumeIfNeeded();
    state.singing = next;
    smoothParam(A.src.vGain.gain, next ? 0.28 : 0, ctx.currentTime, next ? 0.04 : 0.06);
    if (next) ensureMeterLoop();
    emitState();
    return state.singing;
  }

  function toggleSing() {
    if (!state.ready || !A) return false;
    return setSinging(!state.singing);
  }

  function setTone(freqHz) {
    if (typeof freqHz === 'number' && Number.isFinite(freqHz)) {
      const fs = ctx ? ctx.sampleRate : 48000;
      toneFreqHz = clamp(freqHz, 12, fs * 0.45);
    }
    if (A && A.src && ctx) {
      smoothParam(A.src.tOsc.frequency, toneFreqHz, ctx.currentTime, 0.015);
    }
  }

  function setToning(on) {
    const next = !!on;
    if (!state.ready || !A) {
      state.toning = false;
      emitState();
      return false;
    }
    resumeIfNeeded();
    state.toning = next;
    smoothParam(A.src.tGain.gain, next ? 0.12 : 0, ctx.currentTime, next ? 0.03 : 0.05);
    if (next) ensureMeterLoop();
    emitState();
    return state.toning;
  }

  function toggleTone() {
    if (!state.ready || !A) return false;
    return setToning(!state.toning);
  }

  function triggerClap() {
    if (!state.ready || !A || !ctx) return;
    resumeIfNeeded();
    const fs = ctx.sampleRate;
    const dur = 0.048;
    const len = Math.round(fs * dur);
    const buf = ctx.createBuffer(1, len, fs);
    const d = buf.getChannelData(0);

    // Multi-tap palm clap envelope (4 crisp reflections over 22 ms + short air burst)
    const taps = [
      { t: 0.000, tau: 0.0022, amp: 1.0 },
      { t: 0.007, tau: 0.0026, amp: 0.85 },
      { t: 0.013, tau: 0.0032, amp: 0.72 },
      { t: 0.021, tau: 0.0085, amp: 0.55 },
    ];
    for (let i = 0; i < len; i++) {
      const sec = i / fs;
      let env = 0;
      for (let k = 0; k < taps.length; k++) {
        const dt = sec - taps[k].t;
        if (dt >= 0) env += taps[k].amp * Math.exp(-dt / taps[k].tau);
      }
      d[i] = (Math.random() * 2 - 1) * env;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;

    // Bandpass 600-3500 Hz (realistic hand clap spectrum; avoids unphysical 20 Hz infrasound)
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1450;
    bp.Q.value = 0.75;

    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 550;
    hp.Q.value = LP2_BUTTERWORTH_Q_DB;

    const g = ctx.createGain();
    g.gain.value = 2.4;

    src.connect(hp);
    hp.connect(bp);
    bp.connect(g);
    g.connect(A.input);
    src.start();
    src.onended = () => {
      try { src.disconnect(); hp.disconnect(); bp.disconnect(); g.disconnect(); } catch (_) {}
    };

    impulseHoldUntil = Math.max(impulseHoldUntil, performance.now() + 800);
    ensureMeterLoop();
  }

  function triggerBalloon() {
    if (!state.ready || !A || !ctx) return;
    resumeIfNeeded();
    const fs = ctx.sampleRate;
    const dur = 0.032;
    const len = Math.round(fs * dur);
    const buf = ctx.createBuffer(1, len, fs);
    const d = buf.getChannelData(0);

    // Physically shaped Friedlander N-wave balloon burst (strong energy down to 18 Hz
    // like Chevalier's Sudama measurements, plus crisp latex snap crack at 2-10 kHz)
    const tPos = 0.0024; // positive phase duration ~2.4 ms
    const tRise = 0.00018;
    for (let i = 0; i < len; i++) {
      const t = i / fs;
      const rise = t < tRise ? t / tRise : 1;
      const u = t / tPos;
      // Modified Friedlander waveform: (1 - u) * exp(-1.25 * u)
      const nWave = rise * (1 - u) * Math.exp(-1.25 * u);
      // Short broadband membrane snap burst
      const crack = (Math.random() * 2 - 1) * 0.42 * Math.exp(-t / 0.0016);
      d[i] = nWave + crack;
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;

    const g = ctx.createGain();
    g.gain.value = 2.1;

    src.connect(g);
    g.connect(A.input);
    src.start();
    src.onended = () => {
      try { src.disconnect(); g.disconnect(); } catch (_) {}
    };

    impulseHoldUntil = Math.max(impulseHoldUntil, performance.now() + 1200);
    ensureMeterLoop();
  }

  function triggerDrum() {
    if (!state.ready || !A || !ctx) return;
    resumeIfNeeded();
    const t = ctx.currentTime;

    // Resonant low-end membrane thump (115 -> 38 Hz)
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(115, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.16);

    const gBody = ctx.createGain();
    gBody.gain.setValueAtTime(0.001, t);
    gBody.gain.linearRampToValueAtTime(0.85, t + 0.003);
    gBody.gain.exponentialRampToValueAtTime(0.0008, t + 0.36);

    osc.connect(gBody);
    gBody.connect(A.input);
    osc.start(t);
    osc.stop(t + 0.38);
    osc.onended = () => {
      try { osc.disconnect(); gBody.disconnect(); } catch (_) {}
    };

    // Crisp skin/beater attack transient (bandpass 350-2600 Hz)
    const fs = ctx.sampleRate;
    const len = Math.round(fs * 0.018);
    const buf = ctx.createBuffer(1, len, fs);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      d[i] = (Math.random() * 2 - 1) * Math.exp(-(i / fs) / 0.0032);
    }
    const clickSrc = ctx.createBufferSource();
    clickSrc.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1100;
    bp.Q.value = 0.8;
    const gClick = ctx.createGain();
    gClick.gain.value = 1.1;

    clickSrc.connect(bp);
    bp.connect(gClick);
    gClick.connect(A.input);
    clickSrc.start(t);
    clickSrc.onended = () => {
      try { clickSrc.disconnect(); bp.disconnect(); gClick.disconnect(); } catch (_) {}
    };

    impulseHoldUntil = Math.max(impulseHoldUntil, performance.now() + 900);
    ensureMeterLoop();
  }

  function stopSweep() {
    if (!sweepOsc) {
      if (state.sweeping) {
        state.sweeping = false;
        emitState();
      }
      return;
    }
    const osc = sweepOsc;
    const gain = sweepGain;
    sweepOsc = null;
    sweepGain = null;
    osc.onended = null;
    if (ctx && gain) {
      const t = ctx.currentTime;
      try {
        gain.gain.cancelScheduledValues(t);
        gain.gain.setTargetAtTime(0, t, 0.015);
        osc.stop(t + 0.08);
      } catch (_) {}
      setTimeout(() => {
        try { osc.disconnect(); gain.disconnect(); } catch (_) {}
      }, 120);
    } else {
      try { osc.stop(); osc.disconnect(); } catch (_) {}
      if (gain) try { gain.disconnect(); } catch (_) {}
    }
    state.sweeping = false;
    emitState();
  }

  function triggerSweep(opts = {}) {
    if (!state.ready || !A || !ctx) return false;
    if (state.sweeping) {
      stopSweep();
      return false;
    }
    resumeIfNeeded();

    const fs = ctx.sampleRate;
    const fStart = clamp(opts.fStart || 15, 12, fs * 0.4);
    const fEnd = clamp(opts.fEnd || currentCrossoverHz(), fStart + 1, fs * 0.45);
    const durationSec = clamp(opts.durationSec || 12, 1, 60);

    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(fStart, t);
    osc.frequency.exponentialRampToValueAtTime(fEnd, t + durationSec);

    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.10, t + 0.035);
    g.gain.setValueAtTime(0.10, t + Math.max(0.05, durationSec - 0.08));
    g.gain.linearRampToValueAtTime(0.0001, t + durationSec);

    osc.connect(g);
    g.connect(A.input);
    sweepOsc = osc;
    sweepGain = g;
    state.sweeping = true;
    emitState();
    ensureMeterLoop();

    osc.onended = () => {
      if (sweepOsc === osc) {
        sweepOsc = null;
        sweepGain = null;
        state.sweeping = false;
        emitState();
      }
      try { osc.disconnect(); g.disconnect(); } catch (_) {}
    };

    osc.start(t);
    osc.stop(t + durationSec + 0.02);
    return true;
  }

  // ---- Audio File source ----

  function stopFile() {
    if (fileSrc) {
      const s = fileSrc;
      fileSrc = null;
      s.onended = null;
      try { s.stop(); } catch (_) {}
      try { s.disconnect(); } catch (_) {}
    }
    if (state.filePlaying) {
      state.filePlaying = false;
      emitState();
    }
  }

  async function decodeAndStoreFile(file) {
    if (!file || !ctx) return false;
    stopFile();
    onError('file', '');
    state.fileName = file.name || 'Audio file';
    state.fileLoaded = false;
    emitState();

    try {
      const arr = await file.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);
      fileBuf = decoded;
      state.fileLoaded = true;
      emitState();
      return true;
    } catch (err) {
      fileBuf = null;
      state.fileLoaded = false;
      onError('file', 'Could not decode audio file (try MP3, WAV, M4A, or OGG).');
      emitState();
      return false;
    }
  }

  async function loadFile(file) {
    if (!file) return false;
    onError('file', '');
    if (!state.ready || !ctx) {
      // Queue file so it decodes automatically as soon as audio starts
      pendingFile = file;
      state.fileName = file.name || 'Audio file';
      state.fileLoaded = true; // marks a file as ready to play once started
      emitState();
      return true;
    }
    pendingFile = null;
    return decodeAndStoreFile(file);
  }

  function toggleFilePlay() {
    if (!state.ready || !A || !ctx) return false;
    if (state.filePlaying) {
      stopFile();
      return false;
    }
    if (!fileBuf) return false;
    resumeIfNeeded();
    stopFile();

    const s = ctx.createBufferSource();
    s.buffer = fileBuf;
    s.loop = fileLoop;
    s.connect(A.input);
    fileSrc = s;
    state.filePlaying = true;
    emitState();
    ensureMeterLoop();

    s.onended = () => {
      if (fileSrc === s) {
        fileSrc = null;
        state.filePlaying = false;
        emitState();
      }
      try { s.disconnect(); } catch (_) {}
    };

    s.start();
    return true;
  }

  function setFileLoop(loop) {
    fileLoop = !!loop;
    if (fileSrc) {
      fileSrc.loop = fileLoop;
    }
  }

  // ---- Microphone source ----

  function stopMic() {
    micPending = null;
    if (micSrcNode) { try { micSrcNode.disconnect(); } catch (_) {} micSrcNode = null; }
    if (micHpfNode) { try { micHpfNode.disconnect(); } catch (_) {} micHpfNode = null; }
    if (micTrimNode) { try { micTrimNode.disconnect(); } catch (_) {} micTrimNode = null; }
    if (micStream) {
      try { micStream.getTracks().forEach((tr) => tr.stop()); } catch (_) {}
      micStream = null;
    }
    if (state.micOn) {
      state.micOn = false;
      emitState();
    }
  }

  function applyMicNodes() {
    if (!ctx) return;
    const t = ctx.currentTime;
    if (micTrimNode) {
      const gain = Math.pow(10, clamp(micOpts.trimDb, -30, 24) / 20);
      smoothParam(micTrimNode.gain, gain, t, 0.02);
    }
    if (micHpfNode) {
      smoothParam(micHpfNode.frequency, micOpts.hpf ? 20 : 2, t, 0.02);
    }
  }

  function setMicOptions(opts = {}) {
    if (!opts) return;
    if (typeof opts.trimDb === 'number' && Number.isFinite(opts.trimDb)) {
      micOpts.trimDb = clamp(opts.trimDb, -30, 24);
    }
    if (typeof opts.hpf === 'boolean') {
      micOpts.hpf = opts.hpf;
    }
    if (typeof opts.aec === 'boolean') {
      const aecChanged = micOpts.aec !== opts.aec;
      micOpts.aec = opts.aec;
      if (aecChanged && micStream) {
        const track = micStream.getAudioTracks()[0];
        if (track && typeof track.applyConstraints === 'function') {
          track.applyConstraints({ echoCancellation: micOpts.aec }).catch(() => {});
        }
      }
    }
    applyMicNodes();
  }

  async function toggleMic() {
    if (!state.ready || !A || !ctx) return false;
    if (state.micOn) {
      stopMic();
      return false;
    }
    if (micPending) return false;

    const request = {};
    micPending = request;
    onError('mic', '');
    resumeIfNeeded();

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Microphone access requires HTTPS or localhost.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: !!micOpts.aec,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });

      // The user switched the source or pressed Stop while the permission dialog was open
      if (micPending !== request || !state.ready || !A || !ctx) {
        stream.getTracks().forEach((tr) => tr.stop());
        return false;
      }

      micStream = stream;
      micSrcNode = ctx.createMediaStreamSource(stream);

      // 20 Hz DC / rumble high-pass filter
      micHpfNode = ctx.createBiquadFilter();
      micHpfNode.type = 'highpass';
      micHpfNode.frequency.value = micOpts.hpf ? 20 : 2;
      micHpfNode.Q.value = LP2_BUTTERWORTH_Q_DB;

      micTrimNode = ctx.createGain();
      micTrimNode.gain.value = Math.pow(10, clamp(micOpts.trimDb, -30, 24) / 20);

      micSrcNode.connect(micHpfNode);
      micHpfNode.connect(micTrimNode);
      micTrimNode.connect(A.input);

      state.micOn = true;
      emitState();
      ensureMeterLoop();
      return true;
    } catch (err) {
      if (micPending !== request) return false;
      stopMic();
      let msg = err && err.message ? err.message : 'Could not access microphone.';
      if (err && err.name === 'NotAllowedError') msg = 'Microphone permission denied.';
      else if (err && err.name === 'NotFoundError') msg = 'No microphone detected.';
      onError('mic', msg);
      emitState();
      return false;
    } finally {
      if (micPending === request) micPending = null;
    }
  }

  // ---- Mode switching, mute, volume, stop & silence ----

  function stopSources() {
    if (state.singing) setSinging(false);
    if (state.toning) setToning(false);
    if (state.filePlaying) stopFile();
    stopMic(); // also when it is still waiting for permission
    if (state.sweeping) stopSweep();
  }

  function setMode(kind) {
    if (!kind) return;
    // Automatically stop any active continuous source so nothing leaks hidden in the background
    stopSources();
    state.activeSource = kind;
    emitState();
  }

  function silenceEcho() {
    if (!state.ready || !A) return;
    A.bank.port.postMessage({ type: 'silence' });
    A.fdn.port.postMessage({ type: 'silence' });
    impulseHoldUntil = 0;
  }

  function setMuted(muted) {
    state.muted = !!muted;
    applyMasterGain();
    updateMeter(true);
    emitState();
  }

  function toggleMute() {
    setMuted(!state.muted);
    return state.muted;
  }

  function setDry(dry) {
    state.dry = !!dry;
    applyDryWet();
    emitState();
  }

  function setVolume(v) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      volume = clamp(v, 0, 1);
      applyMasterGain();
    }
  }

  return {
    ensureStarted,
    isReady: () => state.ready,
    isMuted: () => state.muted,
    setMuted,
    toggleMute,
    isDry: () => state.dry,
    setDry,
    setVolume,
    updateModelData,
    updatePositions,
    updateTemperature,
    setMode,
    setVoice,
    toggleSing,
    setTone,
    toggleTone,
    triggerClap,
    triggerBalloon,
    triggerDrum,
    triggerSweep,
    stopSweep,
    loadFile,
    toggleFilePlay,
    stopFile,
    setFileLoop,
    toggleMic,
    setMicOptions,
    stopSources,
    silenceEcho,
    getAnalyser: () => (A ? A.analyser : null),
    getSampleRate: () => (ctx ? ctx.sampleRate : 48000),
    renderImpulseResponse,
    hasActiveAudio,
  };
}
