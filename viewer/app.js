// Sudama cave: interactive 3D view with sound.
// Low frequencies: sum of room resonances (modes) computed from the 3D scan, calibrated with the
// Chevalier measurements. High frequencies: statistical decay that follows the measured reverberation times.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

const $ = (id) => document.getElementById(id);
const status = (t) => { $('status').textContent = t; $('status').classList.toggle('hide', !t); };

const S = {
  meta: null, psi: null, cellmap: null,
  src: new THREE.Vector3(-4.0, 1.5, 0.4),
  lis: new THREE.Vector3(1.2, 1.5, 2.2),
  temp: 21.5,
  moving: 'src',
};
let ctx = null, A = null;            // audio context and audio nodes

// ---------------------------------------------------------------- data
async function fetchBin(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ': ' + r.status);
  return r.arrayBuffer();
}

// The mode shapes come in several files (GitHub refuses files over 100 MB).
async function fetchParts(names, total, onProgress) {
  const out = new Int8Array(total); let got = 0;
  for (const name of names) {
    const r = await fetch('./data/' + name);
    if (!r.ok) throw new Error(name + ': ' + r.status);
    if (!r.body) { const a = new Int8Array(await r.arrayBuffer()); out.set(a, got); got += a.length; onProgress(got / total); continue; }
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (got + value.length > total) throw new Error('mode data is larger than expected');
      out.set(new Int8Array(value.buffer, value.byteOffset, value.length), got); got += value.length;
      onProgress(got / total);
    }
  }
  if (got !== total) throw new Error('mode data has the wrong size');
  return out;
}

async function loadData() {
  S.meta = await (await fetch('./data/meta.json')).json();
  S.cellmap = new Int32Array(await fetchBin('./data/cellmap.bin'));
  S.psi = await fetchParts(S.meta.psi_parts, S.meta.nmodes * S.meta.ncell, (p) => status(`Loading resonances… ${Math.round(p * 100)}%`));
  const m = S.meta;
  S.freqRef = Float64Array.from(m.freq);
  S.t60 = Float64Array.from(m.t60);
  S.scale = Float32Array.from(m.psi_scale);
}

function cellAt(p) {
  const m = S.meta, [nx, ny, nz] = m.shape;
  const i = Math.floor((p.x - m.lo[0]) / m.h), j = Math.floor((p.y - m.lo[1]) / m.h), k = Math.floor((p.z - m.lo[2]) / m.h);
  if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return -1;
  return S.cellmap[(i * ny + j) * nz + k];
}
function roomOf(p) {
  const d = S.meta.dome;
  return (p.x - d.cx) ** 2 + (p.z - d.cz) ** 2 < d.r * d.r ? 'dome' : 'hall';
}
function shapeAt(cell, out, mult) {
  const n = S.meta.nmodes, nc = S.meta.ncell, psi = S.psi, sc = S.scale;
  for (let k = 0; k < n; k++) out[k] = psi[k * nc + cell] * sc[k] * mult;
  return out;
}
const speedOfSound = () => 20.05 * Math.sqrt(273.15 + S.temp);
const tempFactor = () => Math.sqrt((273.15 + S.temp) / (273.15 + S.meta.t_ref));
const modeFreq = (k) => S.freqRef[k] * tempFactor();

// ---------------------------------------------------------------- 3D scene
const view = $('view');
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
view.appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x14161a);
const camera = new THREE.PerspectiveCamera(50, 1, 0.05, 200);
camera.position.set(-7, 15, 17);
const orbit = new OrbitControls(camera, renderer.domElement);
orbit.target.set(1.8, 0.8, 1.4);
orbit.update();

const marker = (color) => new THREE.Mesh(new THREE.SphereGeometry(0.2, 24, 16), new THREE.MeshBasicMaterial({ color, depthTest: false, depthWrite: false, transparent: true }));
const srcMesh = marker(0xff9d3c), lisMesh = marker(0x4db3ff);
srcMesh.renderOrder = lisMesh.renderOrder = 5;
scene.add(srcMesh, lisMesh);
const link = new THREE.Line(new THREE.BufferGeometry().setFromPoints([S.src, S.lis]), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.25, depthTest: false }));
scene.add(link);

const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setSize(0.7);
gizmo.addEventListener('dragging-changed', (e) => { orbit.enabled = !e.value; if (!e.value) onMoved(true); });
gizmo.addEventListener('objectChange', () => onMoved(false));
scene.add(gizmo.getHelper());

function resize() {
  const w = view.clientWidth, h = view.clientHeight;
  renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);

async function loadMesh() {
  const mj = await (await fetch('./data/mesh.json')).json();
  const [pos, uv, idx] = await Promise.all(['mesh_pos.bin', 'mesh_uv.bin', 'mesh_idx.bin'].map((f) => fetchBin('./data/' + f)));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(idx), 1));
  const tex = await new THREE.TextureLoader().loadAsync('./data/texture.jpg');
  tex.colorSpace = THREE.SRGBColorSpace;
  // Only surfaces that face the camera are drawn. The scan faces inward, so near walls vanish
  // and you look into the cave like into a doll house.
  const cave = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: tex, side: THREE.FrontSide }));
  scene.add(cave);
  return mj;
}

// ---------------------------------------------------------------- loudness map (horizontal slice)
const MAP = { tex: null, mesh: null, cells: null, row: -1, f: 34.5 };
function buildMap() {
  const m = S.meta, [nx, , nz] = m.shape;
  const data = new Uint8Array(nx * nz * 4);
  MAP.tex = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat);
  MAP.tex.magFilter = THREE.LinearFilter; MAP.tex.minFilter = THREE.LinearFilter;
  MAP.tex.colorSpace = THREE.SRGBColorSpace;
  const x0 = m.lo[0], x1 = m.lo[0] + nx * m.h, z0 = m.lo[2], z1 = m.lo[2] + nz * m.h;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([x0, 0, z0, x1, 0, z0, x1, 0, z1, x0, 0, z1]), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  MAP.mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: MAP.tex, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }));
  MAP.mesh.renderOrder = 2;
  scene.add(MAP.mesh);
}
function ramp(t) {            // 0..1 -> blue, cyan, yellow, red
  const stops = [[18, 30, 90], [30, 140, 200], [240, 220, 70], [230, 60, 40]];
  const x = Math.min(0.9999, Math.max(0, t)) * 3, i = Math.floor(x), f = x - i;
  return [0, 1, 2].map((c) => stops[i][c] + (stops[i + 1][c] - stops[i][c]) * f);
}
function updateMap() {
  if (!MAP.mesh) return;
  MAP.mesh.visible = $('map').checked;
  if (!MAP.mesh.visible) return;
  const m = S.meta, [nx, ny, nz] = m.shape, n = m.nmodes, nc = m.ncell;
  const j = Math.min(ny - 1, Math.max(0, Math.floor((S.lis.y - m.lo[1]) / m.h)));
  if (j !== MAP.row) {
    MAP.row = j; MAP.cells = [];
    for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
      const c = S.cellmap[(i * ny + j) * nz + k];
      if (c >= 0) MAP.cells.push(c, k * nx + i);
    }
  }
  MAP.mesh.position.y = m.lo[1] + (j + 0.5) * m.h;
  const sc = cellAt(S.src); if (sc < 0) return;
  const w = 2 * Math.PI * MAP.f, tf = tempFactor();
  const cells = MAP.cells, np = cells.length / 2;
  const re = new Float32Array(np), im = new Float32Array(np);
  const psi = S.psi;
  for (let k = 0; k < n; k++) {
    const wn = 2 * Math.PI * S.freqRef[k] * tf, d = 6.9078 / S.t60[k];
    const a = wn * wn - w * w, b = 2 * d * w, den = a * a + b * b;
    const ps = psi[k * nc + sc] * S.scale[k] * S.scale[k];
    const cr = ps * a / den, ci = -ps * b / den, base = k * nc;
    for (let p = 0; p < np; p++) { const v = psi[base + cells[2 * p]]; re[p] += v * cr; im[p] += v * ci; }
  }
  let mx = 0;
  const mag = new Float32Array(np);
  for (let p = 0; p < np; p++) { mag[p] = Math.hypot(re[p], im[p]); if (mag[p] > mx) mx = mag[p]; }
  const data = MAP.tex.image.data; data.fill(0);
  for (let p = 0; p < np; p++) {
    const db = 20 * Math.log10(mag[p] / mx + 1e-9);        // 0 dB = loudest point of the slice
    const [r, g, b] = ramp(1 + db / 36);
    const o = cells[2 * p + 1] * 4;
    data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = 255;
  }
  MAP.tex.needsUpdate = true;
}

// ---------------------------------------------------------------- positions
const lastGood = { src: S.src.clone(), lis: S.lis.clone() };
let irTimer = 0;
function onMoved(final) {
  for (const [key, mesh] of [['src', srcMesh], ['lis', lisMesh]]) {
    if (cellAt(mesh.position) < 0) mesh.position.copy(lastGood[key]);   // keep the point inside the air
    else lastGood[key].copy(mesh.position);
    S[key].copy(mesh.position);
  }
  link.geometry.setFromPoints([S.src, S.lis]);
  const names = { hall: 'hall', dome: 'round room' };
  $('where').textContent = `Source: ${names[roomOf(S.src)]}. Listener: ${names[roomOf(S.lis)]}. Distance ${S.src.distanceTo(S.lis).toFixed(1)} m.`;
  sendGains();
  updateMap();
  clearTimeout(irTimer);
  irTimer = setTimeout(rebuildHighIR, final ? 30 : 200);
}
function place(key, x, y, z) {
  (key === 'src' ? srcMesh : lisMesh).position.set(x, y, z);
  onMoved(true);
}
function pick(key) {
  S.moving = key;
  gizmo.attach(key === 'src' ? srcMesh : lisMesh);
  $('pickSrc').classList.toggle('on', key === 'src');
  $('pickLis').classList.toggle('on', key === 'lis');
}

// ---------------------------------------------------------------- audio: helpers
function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (inverse ? 2 : -2) * Math.PI / len, wr = Math.cos(ang), wi = Math.sin(ang), half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < half; k++) {
        const a = i + k, b = a + half;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}
function gauss() { let u = 0; while (u === 0) u = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random()); }
function interpRT(table, f) {
  const b = S.meta.bands, lf = Math.log(f);
  if (f <= b[0]) return table[0];
  for (let i = 1; i < b.length; i++) if (f <= b[i]) {
    const t = (lf - Math.log(b[i - 1])) / (Math.log(b[i]) - Math.log(b[i - 1]));
    return Math.exp(Math.log(table[i - 1]) * (1 - t) + Math.log(table[i]) * t);
  }
  return table[table.length - 1];
}
const tick = () => new Promise((r) => setTimeout(r, 0));

// Split white noise into frequency bands once. Each band later gets its own decay time.
async function buildNoiseBands() {
  const fs = ctx.sampleRate, N = 1 << 19, fx = S.meta.fmax;
  const edges = [fx];
  while (edges[edges.length - 1] * Math.SQRT2 < fs / 2 * 0.9) edges.push(edges[edges.length - 1] * Math.SQRT2);
  edges.push(fs / 2);
  const nb = edges.length - 1;
  const bands = { N, edges, centre: [], data: [[], []] };
  for (let b = 0; b < nb; b++) bands.centre.push(Math.sqrt(edges[b] * Math.min(edges[b + 1], 20000)));
  for (let ch = 0; ch < 2; ch++) {
    const wr = new Float64Array(N), wi = new Float64Array(N);
    for (let i = 0; i < N; i++) wr[i] = gauss();
    fft(wr, wi, false);
    for (let b = 0; b < nb; b++) {
      status(`Preparing the high-frequency echo… ${Math.round(100 * (ch * nb + b) / (2 * nb))}%`);
      await tick();
      const re = new Float64Array(N), im = new Float64Array(N);
      const i0 = Math.ceil(edges[b] * N / fs), i1 = Math.min(N / 2, Math.ceil(edges[b + 1] * N / fs));
      for (let i = i0; i < i1; i++) { re[i] = wr[i]; im[i] = wi[i]; re[N - i] = wr[N - i]; im[N - i] = wi[N - i]; }
      fft(re, im, true);
      bands.data[ch].push(Float32Array.from(re));
    }
  }
  return bands;
}

// High-frequency impulse response for the current positions.
function rebuildHighIR() {
  if (!ctx || !A || !A.bands) return;
  const m = S.meta, fs = ctx.sampleRate, { N, centre, data } = A.bands;
  const rs = roomOf(S.src), rl = roomOf(S.lis), same = rs === rl;
  const c = speedOfSound(), dist = Math.max(0.25, S.src.distanceTo(S.lis));
  const vol = { hall: m.hall.volume, dome: m.dome.volume }, rt = { hall: m.rt_hall, dome: m.rt_dome };
  const buf = ctx.createBuffer(2, N, fs);
  const k0 = Math.min(N - 1, Math.round(dist / c * fs));
  const tauIn = (same ? 0.008 : 0.05) * fs;
  for (let ch = 0; ch < 2; ch++) {
    const h = buf.getChannelData(ch);
    for (let b = 0; b < centre.length; b++) {
      const tl = interpRT(rt[rl], centre[b]), ts = interpRT(rt[rs], centre[b]);
      const T = same ? tl : Math.max(tl, ts);
      let dens = c / (2 * Math.PI * vol[rs]);                 // energy density of the reverberant sound
      if (!same) {                                            // sound must pass the opening between the rooms
        const absorb = 0.161 * vol[rl] / tl;
        dens *= m.aperture_area / (m.aperture_area + absorb);
      }
      const amp = Math.sqrt(dens / (2 * fs)), r = Math.exp(-6.9078 / (T * fs)), nz = data[ch][b];
      let g = amp;
      for (let k = k0; k < N; k++) { h[k] += g * nz[k] * (1 - Math.exp(-(k - k0) / tauIn)); g *= r; }
    }
    const fade = Math.round(0.3 * fs);
    for (let k = 0; k < fade; k++) h[N - 1 - k] *= k / fade;
    if (same) h[k0] += 1 / (4 * Math.PI * dist);               // direct sound
  }
  // new convolver, short cross-fade from the old one
  const conv = ctx.createConvolver(); conv.normalize = false; conv.buffer = buf;
  const g = ctx.createGain(); g.gain.value = 0;
  A.hp2.connect(conv); conv.connect(g); g.connect(A.wet);
  const t = ctx.currentTime;
  g.gain.linearRampToValueAtTime(1, t + 0.08);
  if (A.conv) {
    const old = A.conv, oldG = A.convGain;
    oldG.gain.setValueAtTime(oldG.gain.value, t); oldG.gain.linearRampToValueAtTime(0, t + 0.08);
    setTimeout(() => { try { A.hp2.disconnect(old); old.disconnect(); oldG.disconnect(); } catch (e) { /* already gone */ } }, 300);
  }
  A.conv = conv; A.convGain = g;
  A.dryGain.gain.value = $('dry').checked ? 1 / (4 * Math.PI * dist) : 0;
}

function sendModes() {
  if (!A) return;
  const n = S.meta.nmodes, f = new Float64Array(n);
  for (let k = 0; k < n; k++) f[k] = modeFreq(k);
  A.bank.port.postMessage({ type: 'modes', freq: f, t60: S.t60 });
}
function sendGains() {
  if (!A) return;
  const n = S.meta.nmodes, cs = cellAt(S.src), cl = cellAt(S.lis);
  if (cs < 0 || cl < 0) return;
  const c = speedOfSound();
  A.bank.port.postMessage({ type: 'gains', gs: shapeAt(cs, new Float32Array(n), 1), gr: shapeAt(cl, new Float32Array(n), c * c / S.meta.volume) });
}

// ---------------------------------------------------------------- audio: graph
async function startAudio() {
  $('start').disabled = true;
  ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
  await ctx.audioWorklet.addModule('./modal-worklet.js');
  A = {};
  A.input = ctx.createGain();
  A.bank = new AudioWorkletNode(ctx, 'modal-bank', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 1, channelCountMode: 'explicit' });
  A.hp1 = ctx.createBiquadFilter(); A.hp1.type = 'highpass'; A.hp1.frequency.value = S.meta.fmax; A.hp1.Q.value = 0.541;
  A.hp2 = ctx.createBiquadFilter(); A.hp2.type = 'highpass'; A.hp2.frequency.value = S.meta.fmax; A.hp2.Q.value = 1.307;
  A.wet = ctx.createGain(); A.dryGain = ctx.createGain(); A.dryGain.gain.value = 0;
  A.master = ctx.createGain();
  A.comp = ctx.createDynamicsCompressor();
  A.comp.threshold.value = -10; A.comp.ratio.value = 12; A.comp.knee.value = 6; A.comp.attack.value = 0.005; A.comp.release.value = 0.25;
  A.an = ctx.createAnalyser(); A.an.fftSize = 16384; A.an.smoothingTimeConstant = 0.6;
  A.input.connect(A.bank); A.bank.connect(A.wet);
  A.input.connect(A.hp1); A.hp1.connect(A.hp2);
  A.input.connect(A.dryGain);
  A.wet.connect(A.master); A.dryGain.connect(A.master);
  A.master.connect(A.comp); A.comp.connect(A.an); A.an.connect(ctx.destination);
  sendModes(); sendGains(); setVolume(); setDry();
  A.bands = await buildNoiseBands();
  rebuildHighIR();
  buildSources();
  status('');
  $('start').textContent = 'Sound is on';
  drawSpectrum();
}
function setVolume() {
  const v = +$('vol').value;
  $('volVal').textContent = Math.round(v * 100) + '%';
  if (A) A.master.gain.value = 20 * v * v;
}
function setDry() {
  if (!A) return;
  const dry = $('dry').checked, t = ctx.currentTime;
  A.wet.gain.setTargetAtTime(dry ? 0 : 1, t, 0.03);
  A.dryGain.gain.setTargetAtTime(dry ? 1 / (4 * Math.PI * Math.max(0.25, S.src.distanceTo(S.lis))) : 0, t, 0.03);
}

// ---------------------------------------------------------------- audio: sound sources
const VOWELS = { a: [[700, 1], [1220, 0.5], [2600, 0.25]], o: [[450, 1], [800, 0.45], [2830, 0.15]], u: [[325, 1], [700, 0.35], [2530, 0.1]], i: [[270, 1], [2300, 0.35], [3000, 0.25]] };
const pitchHz = () => 55 * Math.pow(440 / 55, +$('pitch').value);       // 55..440 Hz
const sliderHz = (id) => 15 * Math.pow(300 / 15, +$(id).value);         // 15..300 Hz
const hzToSlider = (f) => Math.log(f / 15) / Math.log(300 / 15);
const SRC = {};
function buildSources() {
  // voice: buzzing source + vowel filters
  const nh = 48, real = new Float32Array(nh + 1), imag = new Float32Array(nh + 1);
  for (let k = 1; k <= nh; k++) imag[k] = 1 / Math.pow(k, 1.3);
  SRC.vOsc = ctx.createOscillator(); SRC.vOsc.setPeriodicWave(ctx.createPeriodicWave(real, imag));
  SRC.vib = ctx.createOscillator(); SRC.vib.frequency.value = 5.2; SRC.vibG = ctx.createGain();
  SRC.vib.connect(SRC.vibG); SRC.vibG.connect(SRC.vOsc.frequency);
  SRC.vGain = ctx.createGain(); SRC.vGain.gain.value = 0;
  SRC.formants = [];
  for (let i = 0; i < 3; i++) {
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 7;
    const g = ctx.createGain(); SRC.vOsc.connect(bp); bp.connect(g); g.connect(SRC.vGain); SRC.formants.push([bp, g]);
  }
  const body = ctx.createGain(); body.gain.value = 0.35; SRC.vOsc.connect(body); body.connect(SRC.vGain);   // keeps the low fundamental
  SRC.vGain.connect(A.input);
  SRC.vOsc.start(); SRC.vib.start();
  setVoice();
  // pure tone
  SRC.tOsc = ctx.createOscillator(); SRC.tGain = ctx.createGain(); SRC.tGain.gain.value = 0;
  SRC.tOsc.connect(SRC.tGain); SRC.tGain.connect(A.input); SRC.tOsc.start();
  setTone();
}
function setVoice() {
  const f = pitchHz();
  $('pitchVal').textContent = f.toFixed(0) + ' Hz';
  if (!SRC.vOsc) return;
  SRC.vOsc.frequency.setTargetAtTime(f, ctx.currentTime, 0.02);
  SRC.vibG.gain.value = f * 0.006;
  VOWELS[$('vowel').value].forEach(([ff, g], i) => { SRC.formants[i][0].frequency.value = ff; SRC.formants[i][1].gain.value = g * 2.2; });
}
function setTone() {
  const f = sliderHz('tone');
  $('toneVal').textContent = f.toFixed(1) + ' Hz';
  if (SRC.tOsc) SRC.tOsc.frequency.setTargetAtTime(f, ctx.currentTime, 0.02);
}
function toggle(btn, gainNode, level, onText, offText) {
  const on = !btn.classList.contains('on');
  btn.classList.toggle('on', on); btn.textContent = on ? onText : offText;
  gainNode.gain.setTargetAtTime(on ? level : 0, ctx.currentTime, on ? 0.05 : 0.08);
}
function clap() {
  const n = Math.round(ctx.sampleRate * 0.004), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
  const s = ctx.createBufferSource(); s.buffer = b; const g = ctx.createGain(); g.gain.value = 30;
  s.connect(g); g.connect(A.input); s.start();
}
function drum() {
  const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.setValueAtTime(120, t); o.frequency.exponentialRampToValueAtTime(42, t + 0.18);
  g.gain.setValueAtTime(3, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.45);
  o.connect(g); g.connect(A.input); o.start(t); o.stop(t + 0.5);
  clap();
}
let fileBuf = null, fileSrc = null, micNode = null, micStream = null;
function stopFile() { if (fileSrc) { try { fileSrc.stop(); } catch (e) { /* not started */ } fileSrc = null; } }
function playFile() {
  stopFile(); if (!fileBuf) return;
  fileSrc = ctx.createBufferSource(); fileSrc.buffer = fileBuf; fileSrc.loop = $('fileLoop').checked;
  fileSrc.connect(A.input); fileSrc.start();
}
async function toggleMic() {
  const btn = $('mic');
  if (micNode) {
    micNode.disconnect(); micStream.getTracks().forEach((t) => t.stop()); micNode = null;
    btn.classList.remove('on'); btn.textContent = 'Turn microphone on'; return;
  }
  micStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  micNode = ctx.createMediaStreamSource(micStream); micNode.connect(A.input);
  btn.classList.add('on'); btn.textContent = 'Turn microphone off';
}

// ---------------------------------------------------------------- UI
function nearestModes(f, count) {
  const n = S.meta.nmodes, idx = [];
  for (let k = 0; k < n; k++) idx.push(k);
  idx.sort((a, b) => Math.abs(modeFreq(a) - f) - Math.abs(modeFreq(b) - f));
  return idx.slice(0, count).sort((a, b) => a - b);
}
function updateModeTable() {
  const f = MAP.f, rows = nearestModes(f, 7), best = rows.reduce((a, b) => (Math.abs(modeFreq(a) - f) < Math.abs(modeFreq(b) - f) ? a : b));
  $('modes').innerHTML = rows.map((k) => {
    const room = S.meta.dome_share[k] > 0.6 ? 'round room' : S.meta.dome_share[k] < 0.4 ? 'hall' : 'hall + round room';
    return `<tr data-f="${modeFreq(k).toFixed(2)}" class="${k === best ? 'near' : ''}"><td>${S.meta.measured[k] ? '★' : ''}</td><td>${modeFreq(k).toFixed(1)} Hz</td><td>rings ${S.t60[k].toFixed(0)} s</td><td>${room}</td></tr>`;
  }).join('');
}
function setMapFreq(f, fromTone) {
  MAP.f = f;
  $('mapVal').textContent = f.toFixed(1) + ' Hz';
  if (fromTone) $('mapf').value = hzToSlider(f);
  updateMap(); updateModeTable();
}
function showSoundUI() {
  for (const k of ['voice', 'tone', 'clap', 'drum', 'file', 'mic']) $('ui-' + k).classList.toggle('hide', $('sound').value !== k);
}
function drawSpectrum() {
  const cv = $('spec'), g = cv.getContext('2d'), W = cv.width, H = cv.height;
  const bins = new Float32Array(A.an.frequencyBinCount);
  const fmin = 20, fmax = 2000, xOf = (f) => W * Math.log(f / fmin) / Math.log(fmax / fmin);
  const loop = () => {
    requestAnimationFrame(loop);
    A.an.getFloatFrequencyData(bins);
    g.fillStyle = '#101216'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#2e333c'; g.fillStyle = '#9aa1ad'; g.font = '20px sans-serif'; g.lineWidth = 1;
    for (const f of [34.4, 50, 100, 200, 500, 1000]) { const x = xOf(f); g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); g.fillText(String(f), x + 4, 20); }
    g.strokeStyle = '#e8c268'; g.lineWidth = 2; g.beginPath();
    const df = ctx.sampleRate / A.an.fftSize;
    let first = true;
    for (let i = Math.ceil(fmin / df); i * df < fmax; i++) {
      const x = xOf(i * df), y = H * (1 - (bins[i] + 110) / 100);
      if (first) { g.moveTo(x, y); first = false; } else g.lineTo(x, y);
    }
    g.stroke();
  };
  loop();
}

function bindUI() {
  $('start').onclick = () => startAudio().catch((e) => { status('Sound error: ' + e.message); console.error(e); });
  $('pickSrc').onclick = () => pick('src');
  $('pickLis').onclick = () => pick('lis');
  const d = S.meta.dome;
  $('lisHall').onclick = () => { place('lis', 1.2, 1.5, 2.2); pick('lis'); };
  $('lisDome').onclick = () => { place('lis', d.cx + 1.0, 1.5, d.cz - 0.6); pick('lis'); };
  $('srcHall').onclick = () => { place('src', -4.0, 1.5, 0.4); pick('src'); };
  $('srcDome').onclick = () => { place('src', d.cx, 1.5, d.cz); pick('src'); };
  $('sound').onchange = showSoundUI;
  $('pitch').oninput = setVoice; $('vowel').onchange = setVoice;
  $('sing').onclick = () => A && toggle($('sing'), SRC.vGain, 0.5, 'Stop singing', 'Sing');
  $('tone').oninput = () => { setTone(); setMapFreq(sliderHz('tone'), true); };
  $('tonePlay').onclick = () => A && toggle($('tonePlay'), SRC.tGain, 0.4, 'Tone off', 'Tone on');
  $('toneSnap').onclick = () => {
    const k = nearestModes(sliderHz('tone'), 1)[0];
    $('tone').value = hzToSlider(modeFreq(k)); $('tone').oninput();
  };
  $('clap').onclick = () => A && clap();
  $('drum').onclick = () => A && drum();
  $('file').onchange = async (e) => {
    if (!A || !e.target.files[0]) return;
    fileBuf = await ctx.decodeAudioData(await e.target.files[0].arrayBuffer());
    $('filePlay').disabled = $('fileStop').disabled = false;
  };
  $('filePlay').onclick = playFile; $('fileStop').onclick = stopFile;
  $('mic').onclick = () => A && toggleMic().catch((e) => status('Microphone: ' + e.message));
  $('vol').oninput = setVolume;
  $('dry').onchange = setDry;
  $('silence').onclick = () => { if (A) { A.bank.port.postMessage({ type: 'reset' }); rebuildHighIR(); } };
  $('temp').oninput = () => {
    S.temp = +$('temp').value; $('tempVal').textContent = S.temp.toFixed(1) + ' °C';
    sendModes(); sendGains(); updateMap(); updateModeTable();
    clearTimeout(irTimer); irTimer = setTimeout(rebuildHighIR, 200);
  };
  $('map').onchange = updateMap;
  $('mapf').oninput = () => setMapFreq(sliderHz('mapf'), false);
  $('modes').onclick = (e) => {
    const tr = e.target.closest('tr'); if (!tr) return;
    const f = +tr.dataset.f;
    $('tone').value = hzToSlider(f); setTone(); setMapFreq(f, true);
  };
  $('tempVal').textContent = S.temp.toFixed(1) + ' °C';
  showSoundUI(); setVoice(); setTone(); setVolume();
}

// ---------------------------------------------------------------- start
async function main() {
  resize();
  renderer.setAnimationLoop(() => renderer.render(scene, camera));
  status('Loading the cave model…');
  await loadMesh();
  await loadData();
  buildMap();
  srcMesh.position.copy(S.src); lisMesh.position.copy(S.lis);
  bindUI();
  pick('src');
  onMoved(true);
  setMapFreq(34.5, true);
  $('start').disabled = false;
  status('');
  window.__cave = { S, MAP, cellAt, roomOf, modeFreq, get A() { return A; }, get ctx() { return ctx; } };   // for debugging in the console
}
main().catch((e) => { status('Error: ' + e.message); console.error(e); });
