// Sudama cave: interactive 3D view, progressive v2 data loader, loudness map, and audio UI.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { createAudioEngine } from './audio.js';
import { analyseEcho, measuredOctaveRt, roomNumbers, OCTAVES } from './room-numbers.js';

const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------- state
const S = {
  meta: null,
  psi: null,
  cellmap: null,
  freqRef: null,
  t60: null,
  scale: null,
  loadedModes: 0,
  fmaxLoaded: 100,
  allTiersLoaded: false,
  src: new THREE.Vector3(-4.0, 1.5, 0.4),
  lis: new THREE.Vector3(1.2, 1.5, 2.2),
  temp: 21.5,
  moving: 'src',
  toneHz: 34.5,
  losOccluded: false,
  directDist: 0,
  uiBound: false,
  loading: false,
};

let audioState = {
  ready: false,
  starting: false,
  muted: false,
  dry: false,
  activeSource: null,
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

// ---------------------------------------------------------------- status & errors
function setLoadStatus(text, pct = null, showRetry = false) {
  const box = $('statusBox');
  const txt = $('statusText');
  const bar = $('loadBar');
  const fill = $('loadFill');
  const retry = $('retryBtn');
  if (!text) {
    box.classList.add('hide');
    return;
  }
  box.classList.remove('hide');
  txt.textContent = text;
  if (pct === null) {
    bar.classList.add('hide');
  } else {
    bar.classList.remove('hide');
    fill.style.width = `${Math.max(0, Math.min(100, pct * 100)).toFixed(1)}%`;
  }
  retry.classList.toggle('hide', !showRetry);
}

function setTierBadge(text) {
  const el = $('tierBadge');
  el.textContent = text || '';
  el.classList.toggle('hide', !text);
}

function showError(scope, msg) {
  const id = scope === 'file' ? 'fileErr' : scope === 'mic' ? 'micErr' : 'audioErr';
  const el = $(id);
  if (!el) return;
  el.textContent = msg || '';
  el.classList.toggle('hide', !msg);
}

// ---------------------------------------------------------------- v2 data loader
async function fetchDecompressed(url, onProgress, expectedBytes = 0) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const cl = Number(r.headers.get('content-length')) || expectedBytes || 0;
  let buf;
  if (r.body && typeof r.body.getReader === 'function') {
    const reader = r.body.getReader();
    const chunks = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      if (onProgress) onProgress(loaded, cl || loaded);
    }
    const merged = new Uint8Array(loaded);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    buf = merged.buffer;
  } else {
    buf = await r.arrayBuffer();
    if (onProgress) onProgress(buf.byteLength, cl || buf.byteLength);
  }
  const u8 = new Uint8Array(buf);
  if (u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b) {
    if (typeof DecompressionStream !== 'function') {
      throw new Error('Browser lacks gzip DecompressionStream support.');
    }
    const ds = new DecompressionStream('gzip');
    return new Response(new Blob([buf]).stream().pipeThrough(ds)).arrayBuffer();
  }
  return buf;
}

function expandCellmapMask(buf, shape) {
  const [nx, ny, nz] = shape;
  const total = nx * ny * nz;
  const mask = new Uint8Array(buf);
  const out = new Int32Array(total);
  let cid = 0;
  for (let idx = 0; idx < total; idx++) {
    if ((mask[idx >> 3] >> (idx & 7)) & 1) {
      out[idx] = cid++;
    } else {
      out[idx] = -1;
    }
  }
  return out;
}

function decodePsiTier(buf, dst, startMode, count, ncell) {
  const raw = new Uint8Array(buf);
  const expected = count * ncell;
  if (raw.byteLength < expected) {
    throw new Error(`Mode tier truncated (${raw.byteLength} < ${expected} bytes)`);
  }
  for (let m = 0; m < count; m++) {
    const off = m * ncell;
    const dstOff = (startMode + m) * ncell;
    let acc = 0;
    for (let c = 0; c < ncell; c++) {
      acc = (acc + raw[off + c]) & 0xff;
      dst[dstOff + c] = acc > 127 ? acc - 256 : acc;
    }
  }
}

function dequantizeU16(buf, nitems, stride, bbox) {
  const u16 = new Uint16Array(buf);
  const out = new Float32Array(nitems * stride);
  const mins = bbox[0];
  const spans = new Float32Array(stride);
  for (let d = 0; d < stride; d++) spans[d] = bbox[1][d] - mins[d];
  const inv = 1 / 65535;
  for (let i = 0; i < nitems; i++) {
    const base = i * stride;
    for (let d = 0; d < stride; d++) {
      out[base + d] = mins[d] + u16[base + d] * inv * spans[d];
    }
  }
  return out;
}

// ---------------------------------------------------------------- acoustic grid math
function cellAtIdx(i, j, k) {
  const [nx, ny, nz] = S.meta.shape;
  if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return -1;
  return S.cellmap[(i * ny + j) * nz + k];
}

function cellAt(p) {
  if (!S.meta || !S.cellmap) return -1;
  const m = S.meta;
  const i = Math.floor((p.x - m.lo[0]) / m.h);
  const j = Math.floor((p.y - m.lo[1]) / m.h);
  const k = Math.floor((p.z - m.lo[2]) / m.h);
  return cellAtIdx(i, j, k);
}

function roomOf(p) {
  const d = S.meta.dome;
  return (p.x - d.cx) ** 2 + (p.z - d.cz) ** 2 < d.r * d.r ? 'dome' : 'hall';
}

const tempFactor = () => Math.sqrt((273.15 + S.temp) / (273.15 + (S.meta ? S.meta.t_ref : 21.5)));
const modeFreq = (k) => S.freqRef[k] * tempFactor();
const maxSliderHz = () => Math.max(40, (S.fmaxLoaded || (S.meta ? S.meta.fmax : 100)) * tempFactor());

// Precompute 8-corner trilinear stencil once per 3D position for fast evaluation across all modes
function trilinearStencil(p) {
  const m = S.meta;
  const fx = (p.x - m.lo[0]) / m.h - 0.5;
  const fy = (p.y - m.lo[1]) / m.h - 0.5;
  const fz = (p.z - m.lo[2]) / m.h - 0.5;
  const i0 = Math.floor(fx), j0 = Math.floor(fy), k0 = Math.floor(fz);
  const tx = fx - i0, ty = fy - j0, tz = fz - k0;

  const cells = new Int32Array(8);
  const weights = new Float32Array(8);
  let count = 0;
  let wsum = 0;

  for (let dx = 0; dx <= 1; dx++) {
    const wx = dx ? tx : 1 - tx;
    for (let dy = 0; dy <= 1; dy++) {
      const wxy = wx * (dy ? ty : 1 - ty);
      for (let dz = 0; dz <= 1; dz++) {
        const c = cellAtIdx(i0 + dx, j0 + dy, k0 + dz);
        if (c >= 0) {
          const w = wxy * (dz ? tz : 1 - tz);
          if (w > 1e-6) {
            cells[count] = c;
            weights[count] = w;
            wsum += w;
            count++;
          }
        }
      }
    }
  }

  if (count === 0) {
    const fallback = cellAt(p);
    if (fallback >= 0) {
      cells[0] = fallback;
      weights[0] = 1;
      return { cells, weights, count: 1 };
    }
    return { cells, weights, count: 0 };
  }

  const inv = 1 / wsum;
  for (let n = 0; n < count; n++) weights[n] *= inv;
  return { cells, weights, count };
}

function psiAt(mIdx, pos) {
  if (!S.psi || mIdx < 0 || mIdx >= S.loadedModes) return 0;
  const st = trilinearStencil(pos);
  if (st.count === 0) return 0;
  const base = mIdx * S.meta.ncell;
  let sum = 0;
  for (let n = 0; n < st.count; n++) {
    sum += st.weights[n] * S.psi[base + st.cells[n]];
  }
  return sum * S.scale[mIdx];
}

function computeModeGains(srcPos, lisPos) {
  const n = S.loadedModes;
  const gs = new Float32Array(n);
  const gr = new Float32Array(n);
  if (!n || !S.psi) return { gs, gr };
  const stS = trilinearStencil(srcPos);
  const stL = trilinearStencil(lisPos);
  if (stS.count === 0 || stL.count === 0) return { gs, gr };
  const nc = S.meta.ncell;
  const psi = S.psi;
  const sc = S.scale;
  for (let m = 0; m < n; m++) {
    const base = m * nc;
    const scale = sc[m];
    let vs = 0;
    for (let i = 0; i < stS.count; i++) vs += stS.weights[i] * psi[base + stS.cells[i]];
    let vl = 0;
    for (let i = 0; i < stL.count; i++) vl += stL.weights[i] * psi[base + stL.cells[i]];
    gs[m] = vs * scale;
    gr[m] = vl * scale;
  }
  return { gs, gr };
}

const _losTmp = new THREE.Vector3();
function checkLosOccluded(a, b) {
  if (!S.meta || !S.cellmap) return false;
  const dist = a.distanceTo(b);
  if (dist < S.meta.h * 0.75) return false;
  const step = S.meta.h * 0.35;
  const steps = Math.max(2, Math.ceil(dist / step));
  for (let s = 1; s < steps; s++) {
    const t = s / steps;
    _losTmp.lerpVectors(a, b, t);
    if (cellAt(_losTmp) < 0) return true;
  }
  return false;
}

function findNearestAir(p) {
  if (cellAt(p) >= 0) return p.clone();
  const m = S.meta, [nx, ny, nz] = m.shape;
  const ci = Math.min(nx - 1, Math.max(0, Math.floor((p.x - m.lo[0]) / m.h)));
  const cj = Math.min(ny - 1, Math.max(0, Math.floor((p.y - m.lo[1]) / m.h)));
  const ck = Math.min(nz - 1, Math.max(0, Math.floor((p.z - m.lo[2]) / m.h)));
  for (let rad = 1; rad <= 12; rad++) {
    let best = null, bestD2 = Infinity;
    for (let di = -rad; di <= rad; di++) {
      for (let dj = -rad; dj <= rad; dj++) {
        for (let dk = -rad; dk <= rad; dk++) {
          if (Math.abs(di) !== rad && Math.abs(dj) !== rad && Math.abs(dk) !== rad) continue;
          const ii = ci + di, jj = cj + dj, kk = ck + dk;
          if (cellAtIdx(ii, jj, kk) >= 0) {
            const d2 = di * di + dj * dj + dk * dk;
            if (d2 < bestD2) {
              bestD2 = d2;
              best = new THREE.Vector3(
                m.lo[0] + (ii + 0.5) * m.h,
                m.lo[1] + (jj + 0.5) * m.h,
                m.lo[2] + (kk + 0.5) * m.h
              );
            }
          }
        }
      }
    }
    if (best) return best;
  }
  return p.clone();
}

// Smooth wall-sliding clamp: try 2-axis & 1-axis projections + binary search to wall edge
const _slideTmp = new THREE.Vector3();
const _bsLo = new THREE.Vector3();
const _bsHi = new THREE.Vector3();
const _bsMid = new THREE.Vector3();

function clampToAir(candidate, prev) {
  if (cellAt(candidate) >= 0) return candidate;
  const trials = [
    [candidate.x, candidate.y, prev.z],
    [candidate.x, prev.y, candidate.z],
    [prev.x, candidate.y, candidate.z],
    [candidate.x, prev.y, prev.z],
    [prev.x, candidate.y, prev.z],
    [prev.x, prev.y, candidate.z],
  ];
  let best = null;
  let bestD2 = Infinity;
  for (const [x, y, z] of trials) {
    _slideTmp.set(x, y, z);
    if (cellAt(_slideTmp) >= 0) {
      const d2 = _slideTmp.distanceToSquared(candidate);
      if (d2 < bestD2) {
        bestD2 = d2;
        if (!best) best = new THREE.Vector3();
        best.copy(_slideTmp);
      }
    }
  }
  _bsLo.copy(best || prev);
  _bsHi.copy(candidate);
  for (let iter = 0; iter < 7; iter++) {
    _bsMid.lerpVectors(_bsLo, _bsHi, 0.5);
    if (cellAt(_bsMid) >= 0) _bsLo.copy(_bsMid);
    else _bsHi.copy(_bsMid);
  }
  candidate.copy(_bsLo);
  return candidate;
}

// ---------------------------------------------------------------- perceptually uniform LUTs
function buildLUT(stops) {
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    let s = 0;
    while (s < stops.length - 2 && t > stops[s + 1][0]) s++;
    const [t0, c0] = stops[s];
    const [t1, c1] = stops[s + 1];
    const f = t1 > t0 ? (t - t0) / (t1 - t0) : 0;
    lut[i * 3] = Math.round(c0[0] + (c1[0] - c0[0]) * f);
    lut[i * 3 + 1] = Math.round(c0[1] + (c1[1] - c0[1]) * f);
    lut[i * 3 + 2] = Math.round(c0[2] + (c1[2] - c0[2]) * f);
  }
  return lut;
}

// Colorblind-safe Inferno LUT
const INFERNO_LUT = buildLUT([
  [0.00, [0, 0, 4]],
  [0.16, [40, 11, 84]],
  [0.33, [101, 21, 110]],
  [0.50, [159, 42, 99]],
  [0.67, [212, 72, 66]],
  [0.84, [245, 125, 21]],
  [1.00, [252, 255, 164]],
]);

// Colorblind-safe diverging blue <-> dark <-> orange-red LUT for signed eigenmode phase
const SIGNED_LUT = buildLUT([
  [0.00, [43, 108, 176]],
  [0.25, [99, 179, 237]],
  [0.50, [24, 27, 34]],
  [0.75, [246, 173, 85]],
  [1.00, [229, 62, 62]],
]);

// ---------------------------------------------------------------- 3D scene (on-demand rendering)
let GL = null;
const COARSE_MQ = window.matchMedia('(pointer: coarse)');

function makeHaloSprite(hexColor) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d');
  // Dark contrast outer halo
  g.beginPath();
  g.arc(64, 64, 48, 0, Math.PI * 2);
  g.strokeStyle = 'rgba(0,0,0,0.85)';
  g.lineWidth = 14;
  g.stroke();
  // Bright colored ring
  g.beginPath();
  g.arc(64, 64, 48, 0, Math.PI * 2);
  g.strokeStyle = hexColor;
  g.lineWidth = 7;
  g.stroke();
  // Crisp white inner rim
  g.beginPath();
  g.arc(64, 64, 41, 0, Math.PI * 2);
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  g.lineWidth = 2.5;
  g.stroke();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const sp = new THREE.Sprite(mat);
  sp.scale.set(0.76, 0.76, 1);
  sp.renderOrder = 6;
  return sp;
}

function makeLabelSprite(text, accentColor = '#e8eaef', scaleMul = 1.0) {
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  const font = '600 28px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  g.font = font;
  const tw = Math.ceil(g.measureText(text).width);
  const padX = 18, padY = 10;
  c.width = tw + padX * 2;
  c.height = 36 + padY * 2;
  g.font = font;
  g.fillStyle = 'rgba(18, 21, 27, 0.84)';
  g.strokeStyle = accentColor;
  g.lineWidth = 3;
  const r = 14;
  const w = c.width - 4, h = c.height - 4;
  g.beginPath();
  if (typeof g.roundRect === 'function') g.roundRect(2, 2, w, h, r);
  else g.rect(2, 2, w, h);
  g.fill();
  g.stroke();
  g.fillStyle = '#f3f5f8';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, c.width / 2, c.height / 2 + 1);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
  const sp = new THREE.Sprite(mat);
  const hWorld = 0.44 * scaleMul;
  sp.scale.set((c.width / c.height) * hWorld, hWorld, 1);
  sp.renderOrder = 7;
  return sp;
}

function updateTouchAdaptations() {
  const coarse = COARSE_MQ.matches;
  $('hint').textContent = coarse
    ? '1 finger: rotate · 2 fingers: zoom/pan · Tap marker to move'
    : 'Drag: rotate · Wheel: zoom · Right-drag: pan · Click a sphere or arrows to move';
  if (GL && GL.gizmo) {
    GL.gizmo.setSize(coarse ? 1.05 : 0.72);
    requestRender();
  }
}

function requestRender() {
  if (!GL || GL.contextLost) return;
  GL.needsRender = true;
  if (!GL.rafId) {
    GL.rafId = requestAnimationFrame(renderFrame);
  }
}

function renderFrame(now) {
  if (!GL) return;
  GL.rafId = 0;
  GL.needsRender = false;
  if (GL.contextLost) return;

  // Camera preset tween
  if (GL.camTween) {
    const tw = GL.camTween;
    const t = Math.min(1, (now - tw.start) / tw.dur);
    const e = 1 - Math.pow(1 - t, 3);
    GL.camera.position.lerpVectors(tw.p0, tw.p1, e);
    GL.orbit.target.lerpVectors(tw.t0, tw.t1, e);
    if (t >= 1) GL.camTween = null;
    else GL.needsRender = true;
  }

  // OrbitControls damping settle check
  const prevP = GL._prevCamPos;
  const prevT = GL._prevCamTgt;
  prevP.copy(GL.camera.position);
  prevT.copy(GL.orbit.target);
  GL.orbit.update();
  if (
    prevP.distanceToSquared(GL.camera.position) > 1e-8 ||
    prevT.distanceToSquared(GL.orbit.target) > 1e-8
  ) {
    GL.needsRender = true;
  }

  GL.renderer.render(GL.scene, GL.camera);
  if (GL.needsRender && !GL.rafId) {
    GL.rafId = requestAnimationFrame(renderFrame);
  }
}

function resize3D() {
  if (!GL) return;
  const view = $('view');
  const w = view.clientWidth;
  const h = view.clientHeight;
  if (w <= 0 || h <= 0) return;
  GL.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  GL.renderer.setSize(w, h, false);
  GL.camera.aspect = w / h;
  GL.camera.updateProjectionMatrix();
  requestRender();
}

function initScene() {
  const view = $('view');
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'default' });
  } catch (err) {
    $('webglFallback').classList.remove('hide');
    $('webglFallbackMsg').textContent = `WebGL could not be initialized (${err.message}). Audio simulation and resonance controls remain usable.`;
    return false;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.domElement.setAttribute('aria-label', 'Interactive 3D view of Sudama cave with acoustic source, listener, and loudness map');
  renderer.domElement.setAttribute('role', 'img');
  view.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x14161a);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.08, 200);
  camera.position.set(-7, 15, 17);

  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.08;
  orbit.minDistance = 0.8;
  orbit.maxDistance = 35;
  orbit.target.set(1.8, 0.8, 1.4);
  orbit.update();

  // Markers with high-contrast halo rings & generous invisible click/tap hit targets
  const makeMarker = (colorHex, cssColor, labelText) => {
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 24, 16),
      new THREE.MeshBasicMaterial({ color: colorHex, depthTest: false, depthWrite: false, transparent: true })
    );
    sphere.renderOrder = 5;
    const halo = makeHaloSprite(cssColor);
    sphere.add(halo);
    sphere.userData.halo = halo;

    const hit = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 12, 10),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false })
    );
    sphere.add(hit);
    sphere.userData.hit = hit;

    const lbl = makeLabelSprite(labelText, cssColor, 0.92);
    lbl.position.set(0, 0.56, 0);
    sphere.add(lbl);
    sphere.userData.label = lbl;
    return sphere;
  };

  const srcMesh = makeMarker(0xff9d3c, '#ff9d3c', 'Source');
  const lisMesh = makeMarker(0x4db3ff, '#4db3ff', 'Listener');
  // Position markers BEFORE first render so they are never stacked at (0,0,0)
  srcMesh.position.copy(S.src);
  lisMesh.position.copy(S.lis);
  scene.add(srcMesh, lisMesh);

  const linkGeo = new THREE.BufferGeometry().setFromPoints([S.src, S.lis]);
  linkGeo.computeBoundingSphere();
  const linkMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthTest: false });
  const link = new THREE.Line(linkGeo, linkMat);
  link.renderOrder = 4;
  scene.add(link);

  const labelGroup = new THREE.Group();
  scene.add(labelGroup);

  const gizmo = new TransformControls(camera, renderer.domElement);
  gizmo.setSize(COARSE_MQ.matches ? 1.05 : 0.72);
  let gizmoDragging = false;
  gizmo.addEventListener('dragging-changed', (e) => {
    gizmoDragging = e.value;
    orbit.enabled = !e.value;
    if (!e.value) onMoved(true);
    requestRender();
  });
  gizmo.addEventListener('objectChange', () => {
    onMoved(false);
    requestRender();
  });
  gizmo.addEventListener('change', requestRender);
  scene.add(gizmo.getHelper());

  orbit.addEventListener('start', () => {
    if (GL) GL.camTween = null;
  });
  orbit.addEventListener('change', requestRender);

  // Direct 3D raycast click/tap on srcMesh / lisMesh
  const raycaster = new THREE.Raycaster();
  const ptrNdc = new THREE.Vector2();
  let downX = 0, downY = 0, downT = 0;

  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    downX = e.clientX;
    downY = e.clientY;
    downT = performance.now();
  });

  renderer.domElement.addEventListener('pointerup', (e) => {
    if (gizmoDragging || !S.meta) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 7) return;
    if (performance.now() - downT > 450) return;
    const rect = renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    ptrNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    ptrNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(ptrNdc, camera);
    const hits = raycaster.intersectObjects([srcMesh.userData.hit, lisMesh.userData.hit], false);
    if (hits.length > 0) {
      const target = hits[0].object === srcMesh.userData.hit ? 'src' : 'lis';
      pick(target);
    }
  });

  // WebGL context lost / restored handling
  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    if (GL) GL.contextLost = true;
    setLoadStatus('3D graphics context lost — waiting to restore…', null, false);
  });
  renderer.domElement.addEventListener('webglcontextrestored', () => {
    if (GL) {
      GL.contextLost = false;
      setLoadStatus('');
      requestRender();
    }
  });

  GL = {
    renderer,
    scene,
    camera,
    orbit,
    gizmo,
    srcMesh,
    lisMesh,
    link,
    linkMat,
    labelGroup,
    caveMesh: null,
    rafId: 0,
    needsRender: false,
    contextLost: false,
    camTween: null,
    _prevCamPos: new THREE.Vector3(),
    _prevCamTgt: new THREE.Vector3(),
  };

  // ResizeObserver on #view with w>0 && h>0 guard
  const ro = new ResizeObserver(resize3D);
  ro.observe(view);
  window.addEventListener('resize', resize3D);
  if (typeof COARSE_MQ.addEventListener === 'function') {
    COARSE_MQ.addEventListener('change', updateTouchAdaptations);
  }
  updateTouchAdaptations();
  resize3D();
  return true;
}

function addCaveMesh(posBuf, uvBuf, idxBuf, tex) {
  if (!GL) return;
  if (GL.caveMesh) {
    GL.scene.remove(GL.caveMesh);
    GL.caveMesh.geometry.dispose();
    GL.caveMesh.material.dispose();
  }
  const mm = S.meta.mesh;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(dequantizeU16(posBuf, mm.nvert, 3, mm.bbox), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(dequantizeU16(uvBuf, mm.nvert, 2, mm.uv_bbox), 2));
  g.setIndex(new THREE.BufferAttribute(new Uint32Array(idxBuf), 1));

  let mat;
  if (tex) {
    tex.colorSpace = THREE.SRGBColorSpace;
    mat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.FrontSide });
  } else {
    // Graceful untextured granite fallback if texture.jpg failed to load
    g.computeVertexNormals();
    if (!GL.fallbackLights) {
      const hemi = new THREE.HemisphereLight(0xd9d2c5, 0x3b3732, 1.15);
      const dir = new THREE.DirectionalLight(0xfff1dc, 0.75);
      dir.position.set(-6, 12, 10);
      GL.scene.add(hemi, dir);
      GL.fallbackLights = true;
    }
    mat = new THREE.MeshLambertMaterial({ color: 0x8c8378, side: THREE.FrontSide });
  }
  GL.caveMesh = new THREE.Mesh(g, mat);
  GL.scene.add(GL.caveMesh);
  requestRender();
}

function buildCaveLabels() {
  if (!GL || !S.meta) return;
  GL.labelGroup.clear();
  const d = S.meta.dome;
  const hallLbl = makeLabelSprite('Hall', '#9aa2b1', 1.0);
  hallLbl.position.set(-1.3, 3.85, 0.7);
  const domeLbl = makeLabelSprite('Round room', '#9aa2b1', 1.0);
  domeLbl.position.set(d.cx, 3.85, d.cz);
  const entLbl = makeLabelSprite('Entrance', '#9aa2b1', 0.88);
  entLbl.position.set(-4.2, 2.35, -2.55);
  GL.labelGroup.add(hallLbl, domeLbl, entLbl);
  syncLabelsVisibility();
}

function syncLabelsVisibility() {
  if (!GL) return;
  const vis = $('labelsToggle').checked;
  GL.labelGroup.visible = vis;
  GL.srcMesh.userData.label.visible = vis;
  GL.lisMesh.userData.label.visible = vis;
  requestRender();
}

function setCameraPreset(name) {
  if (!GL || !S.meta) return;
  const d = S.meta.dome;
  const presets = {
    overview: { pos: [-7.0, 15.0, 17.0], tgt: [1.8, 0.8, 1.4] },
    top: { pos: [1.6, 22.5, 1.5], tgt: [1.6, 1.0, 1.0] },
    hall: { pos: [-5.4, 2.2, 1.9], tgt: [3.2, 1.5, 0.8] },
    dome: { pos: [d.cx - 2.3, 2.1, d.cz + 1.9], tgt: [d.cx + 0.5, 1.5, d.cz - 0.3] },
  };
  const p = presets[name];
  if (!p) return;
  GL.camTween = {
    start: performance.now(),
    dur: 380,
    p0: GL.camera.position.clone(),
    p1: new THREE.Vector3(...p.pos),
    t0: GL.orbit.target.clone(),
    t1: new THREE.Vector3(...p.tgt),
  };
  requestRender();
}

// ---------------------------------------------------------------- loudness map (cached, Inferno, edge-padded)
const MAP = {
  tex: null,
  mesh: null,
  cells: null,
  mask: null,
  row: -1,
  f: 34.5,
  mode: 'forced',   // 'forced' | 'modeMag' | 'modeSigned'
  singleIdx: 2,
  cacheKey: '',
  re: null,
  im: null,
  mag: null,
  rafId: 0,
};

function buildMap() {
  if (!GL || !S.meta) return;
  if (MAP.mesh) {
    GL.scene.remove(MAP.mesh);
    MAP.mesh.geometry.dispose();
    MAP.mesh.material.dispose();
    if (MAP.tex) MAP.tex.dispose();
  }
  const m = S.meta, [nx, , nz] = m.shape;
  const data = new Uint8Array(nx * nz * 4);
  MAP.tex = new THREE.DataTexture(data, nx, nz, THREE.RGBAFormat);
  MAP.tex.magFilter = THREE.LinearFilter;
  MAP.tex.minFilter = THREE.LinearFilter;
  MAP.tex.colorSpace = THREE.SRGBColorSpace;
  MAP.mask = new Uint8Array(nx * nz);
  MAP.row = -1;
  MAP.cacheKey = '';

  const x0 = m.lo[0], x1 = m.lo[0] + nx * m.h;
  const z0 = m.lo[2], z1 = m.lo[2] + nz * m.h;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([x0, 0, z0, x1, 0, z0, x1, 0, z1, x0, 0, z1]), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  g.setIndex([0, 2, 1, 0, 3, 2]);
  MAP.mesh = new THREE.Mesh(
    g,
    new THREE.MeshBasicMaterial({ map: MAP.tex, transparent: true, opacity: 0.84, side: THREE.DoubleSide, depthWrite: false })
  );
  MAP.mesh.renderOrder = 2;
  GL.scene.add(MAP.mesh);
}

function scheduleMapUpdate(force = false) {
  if (force) MAP.cacheKey = '';
  if (MAP.rafId) return;
  MAP.rafId = requestAnimationFrame(() => {
    MAP.rafId = 0;
    updateMapNow();
  });
}

function updateMapLegendUI() {
  const bar = $('mapLegendBar');
  const minEl = $('mapLegendMin');
  const midEl = $('mapLegendMid');
  const maxEl = $('mapLegendMax');
  const note = $('mapNote');
  const signed = MAP.mode === 'modeSigned';
  bar.classList.toggle('signed', signed);
  if (signed) {
    minEl.textContent = '-1 (anti-phase)';
    midEl.textContent = '0 (node)';
    maxEl.textContent = '+1 (in-phase)';
    const fStr = S.freqRef && MAP.singleIdx < S.loadedModes ? `${modeFreq(MAP.singleIdx).toFixed(1)} Hz` : '';
    note.textContent = `Signed eigenmode pressure ψ${fStr ? ' at ' + fStr : ''}. Dark lines are silent pressure nodes.`;
  } else if (MAP.mode === 'modeMag') {
    minEl.textContent = '-36 dB (node)';
    midEl.textContent = '-18 dB';
    maxEl.textContent = '0 dB (antinode)';
    const fStr = S.freqRef && MAP.singleIdx < S.loadedModes ? `${modeFreq(MAP.singleIdx).toFixed(1)} Hz` : '';
    note.textContent = `Single eigenmode magnitude |ψ|${fStr ? ' at ' + fStr : ''} (Inferno colorblind-safe scale).`;
  } else {
    minEl.textContent = '-36 dB';
    midEl.textContent = '-18 dB';
    maxEl.textContent = '0 dB (loudest)';
    note.textContent = 'Steady sound field from the source at this frequency (Inferno colorblind-safe scale).';
  }
}

function updateMapNow() {
  if (!MAP.mesh || !S.meta || !S.psi || !S.loadedModes) return;
  const visible = $('map').checked;
  MAP.mesh.visible = visible;
  if (!visible) {
    requestRender();
    return;
  }

  const m = S.meta;
  const [nx, ny, nz] = m.shape;
  const nc = m.ncell;
  const n = S.loadedModes;
  const j = Math.min(ny - 1, Math.max(0, Math.floor((S.lis.y - m.lo[1]) / m.h)));

  if (j !== MAP.row) {
    MAP.row = j;
    const list = [];
    MAP.mask.fill(0);
    for (let i = 0; i < nx; i++) {
      for (let k = 0; k < nz; k++) {
        const c = S.cellmap[(i * ny + j) * nz + k];
        if (c >= 0) {
          const pix = k * nx + i;
          list.push(c, pix);
          MAP.mask[pix] = 1;
        }
      }
    }
    MAP.cells = Int32Array.from(list);
    MAP.cacheKey = '';
  }

  MAP.mesh.position.y = m.lo[1] + (j + 0.5) * m.h;

  const sc = cellAt(S.src);
  if (MAP.mode === 'forced' && sc < 0) return;

  const singleIdx = Math.min(n - 1, Math.max(0, MAP.singleIdx));
  const key = MAP.mode === 'forced'
    ? `F|${sc}|${j}|${MAP.f.toFixed(3)}|${S.temp.toFixed(2)}|${n}`
    : `${MAP.mode}|${j}|${singleIdx}|${n}`;

  if (key === MAP.cacheKey) {
    requestRender();
    return;
  }
  MAP.cacheKey = key;

  const cells = MAP.cells;
  const np = cells.length >> 1;
  if (!MAP.re || MAP.re.length < np) {
    MAP.re = new Float32Array(np);
    MAP.im = new Float32Array(np);
    MAP.mag = new Float32Array(np);
  }
  const re = MAP.re, im = MAP.im, mag = MAP.mag;
  const data = MAP.tex.image.data;
  data.fill(0);

  if (MAP.mode === 'forced') {
    re.fill(0, 0, np);
    im.fill(0, 0, np);
    const w = 2 * Math.PI * MAP.f;
    const tf = tempFactor();
    const psi = S.psi;
    const stS = trilinearStencil(S.src);

    for (let k = 0; k < n; k++) {
      const wn = 2 * Math.PI * S.freqRef[k] * tf;
      const d = 6.9078 / S.t60[k];
      const a = wn * wn - w * w;
      const b = 2 * d * w;
      const den = a * a + b * b;
      const base = k * nc;
      let psrc = 0;
      for (let s = 0; s < stS.count; s++) psrc += stS.weights[s] * psi[base + stS.cells[s]];
      const ps = psrc * S.scale[k] * S.scale[k];
      const cr = (ps * a) / den;
      const ci = (-ps * b) / den;
      for (let p = 0; p < np; p++) {
        const v = psi[base + cells[p << 1]];
        re[p] += v * cr;
        im[p] += v * ci;
      }
    }

    let mx = 0;
    for (let p = 0; p < np; p++) {
      const v = Math.hypot(re[p], im[p]);
      mag[p] = v;
      if (v > mx) mx = v;
    }

    const invMx = mx > 1e-12 ? 1 / mx : 0;
    for (let p = 0; p < np; p++) {
      const db = invMx > 0 ? 20 * Math.log10(mag[p] * invMx + 1e-9) : -36;
      const t = Math.max(0, Math.min(1, 1 + db / 36));
      const li = Math.round(t * 255) * 3;
      const o = cells[(p << 1) + 1] << 2;
      data[o] = INFERNO_LUT[li];
      data[o + 1] = INFERNO_LUT[li + 1];
      data[o + 2] = INFERNO_LUT[li + 2];
      data[o + 3] = 255;
    }
  } else {
    // Single eigenmode view (|psi| or signed ±psi)
    const base = singleIdx * nc;
    const psi = S.psi;
    let mx = 0;
    for (let p = 0; p < np; p++) {
      const v = psi[base + cells[p << 1]];
      const a = v < 0 ? -v : v;
      mag[p] = v;
      if (a > mx) mx = a;
    }
    const invMx = mx > 0 ? 1 / mx : 0;
    if (MAP.mode === 'modeMag') {
      for (let p = 0; p < np; p++) {
        const norm = invMx > 0 ? Math.abs(mag[p]) * invMx : 0;
        const db = norm > 0 ? 20 * Math.log10(norm + 1e-9) : -36;
        const t = Math.max(0, Math.min(1, 1 + db / 36));
        const li = Math.round(t * 255) * 3;
        const o = cells[(p << 1) + 1] << 2;
        data[o] = INFERNO_LUT[li];
        data[o + 1] = INFERNO_LUT[li + 1];
        data[o + 2] = INFERNO_LUT[li + 2];
        data[o + 3] = 255;
      }
    } else {
      for (let p = 0; p < np; p++) {
        const s = invMx > 0 ? mag[p] * invMx : 0; // -1..+1
        const t = Math.max(0, Math.min(1, 0.5 + 0.5 * s));
        const li = Math.round(t * 255) * 3;
        const o = cells[(p << 1) + 1] << 2;
        data[o] = SIGNED_LUT[li];
        data[o + 1] = SIGNED_LUT[li + 1];
        data[o + 2] = SIGNED_LUT[li + 2];
        data[o + 3] = 255;
      }
    }
  }

  // Edge-pad exterior texels adjacent to interior cells (RGB averaged, alpha stays 0)
  // Eliminates dark black wall-bleed fringes under WebGL LinearFilter!
  const mask = MAP.mask;
  for (let z = 0; z < nz; z++) {
    const rowOff = z * nx;
    for (let x = 0; x < nx; x++) {
      const pix = rowOff + x;
      if (mask[pix]) continue;
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      if (x > 0 && mask[pix - 1]) { const o = (pix - 1) << 2; sr += data[o]; sg += data[o + 1]; sb += data[o + 2]; cnt++; }
      if (x + 1 < nx && mask[pix + 1]) { const o = (pix + 1) << 2; sr += data[o]; sg += data[o + 1]; sb += data[o + 2]; cnt++; }
      if (z > 0 && mask[pix - nx]) { const o = (pix - nx) << 2; sr += data[o]; sg += data[o + 1]; sb += data[o + 2]; cnt++; }
      if (z + 1 < nz && mask[pix + nx]) { const o = (pix + nx) << 2; sr += data[o]; sg += data[o + 1]; sb += data[o + 2]; cnt++; }
      if (cnt > 0) {
        const o = pix << 2;
        data[o] = Math.round(sr / cnt);
        data[o + 1] = Math.round(sg / cnt);
        data[o + 2] = Math.round(sb / cnt);
      }
    }
  }

  MAP.tex.needsUpdate = true;
  requestRender();
}

// ---------------------------------------------------------------- audio engine bridge
function buildModelState() {
  const modeGains = computeModeGains(S.src, S.lis);
  return {
    meta: S.meta,
    psi: S.psi,
    loadedModes: S.loadedModes,
    fmaxLoaded: S.fmaxLoaded,
    src: S.src,
    lis: S.lis,
    temp: S.temp,
    cellmap: S.cellmap,
    modeGains,
    losOccluded: S.losOccluded,
    directDist: S.directDist,
  };
}

let specHint = '';
let audioStatusMsg = '';

function updateSpecInfo() {
  const el = $('specInfo');
  if (!el) return;
  if (audioState.starting) {
    el.textContent = 'Starting audio…';
  } else if (audioStatusMsg) {
    el.textContent = audioStatusMsg;
  } else if (!audioState.ready) {
    el.textContent = 'Ready';
  } else if (audioState.muted) {
    el.textContent = 'Muted';
  } else if (specHint) {
    el.textContent = specHint;
  } else {
    el.textContent = 'Live';
  }
}

const audio = createAudioEngine({
  onStatus(msg) {
    audioStatusMsg = msg || '';
    updateSpecInfo();
  },
  onError(scope, msg) {
    showError(scope, msg);
  },
  onStateChange(st) {
    audioState = { ...audioState, ...st };
    syncAudioUI();
  },
});

// Starting the audio takes a moment. If the user picks another source or presses Stop in this time,
// the click that waits for the audio no longer counts: requireAudio() then returns false.
let soundRequest = 0;

function cancelWaitingSound() {
  soundRequest++;
}

async function requireAudio() {
  if (!S.meta) return false;
  if (!S.loadedModes || !S.cellmap) {
    // the first block of resonances is still downloading: starting now would give a silent low end
    showError('audio', 'The cave data is still loading. Please try again in a moment.');
    return false;
  }
  showError('audio', '');
  if (audio.isReady()) return true;
  const request = soundRequest;
  const ok = await audio.ensureStarted(buildModelState());
  if (ok) {
    // more resonances may have arrived while the audio engine was starting: send the current set again
    audio.updateModelData(buildModelState());
    audio.setVolume(+$('vol').value);
    if (typeof audio.setDry === 'function') audio.setDry($('dry').checked);
    audio.setVoice({ vowel: $('vowel').value, pitchHz: pitchHz(), vibrato: $('vibrato').checked });
    audio.setTone(S.toneHz);
    audio.setFileLoop($('fileLoop').checked);
    audio.setMicOptions({ trimDb: +$('micTrim').value, hpf: $('micHpf').checked, aec: $('micAec').checked });
    sendPositions();
    wakeSpectrum();
  }
  return ok && request === soundRequest;
}

function sendPositions() {
  markEchoStale();
  S.directDist = S.src.distanceTo(S.lis);
  S.losOccluded = checkLosOccluded(S.src, S.lis);
  if (!audio.isReady() || !S.loadedModes) return;
  const modeGains = computeModeGains(S.src, S.lis);
  audio.updatePositions(S.src, S.lis, modeGains, S.losOccluded, S.directDist);
}

function syncAudioUI() {
  const st = audioState;
  const startBtn = $('start');
  if (S.meta) {
    if (st.starting) {
      startBtn.disabled = true;
      startBtn.textContent = 'Starting audio…';
      startBtn.className = 'big';
      startBtn.setAttribute('aria-pressed', 'false');
    } else if (!st.ready) {
      startBtn.disabled = false;
      startBtn.textContent = 'Turn sound on';
      startBtn.className = 'big';
      startBtn.setAttribute('aria-pressed', 'false');
    } else if (st.muted) {
      startBtn.disabled = false;
      startBtn.textContent = 'Unmute sound (M)';
      startBtn.className = 'big muted';
      startBtn.setAttribute('aria-pressed', 'true');
    } else {
      startBtn.disabled = false;
      startBtn.textContent = 'Mute sound (M)';
      startBtn.className = 'big ready';
      startBtn.setAttribute('aria-pressed', 'false');
    }
  }

  $('stopAll').disabled = !st.ready;
  $('silence').disabled = !st.ready;

  const singBtn = $('sing');
  singBtn.classList.toggle('on', !!st.singing);
  singBtn.textContent = st.singing ? 'Stop singing' : 'Sing';
  singBtn.setAttribute('aria-pressed', String(!!st.singing));

  const toneBtn = $('tonePlay');
  toneBtn.classList.toggle('on', !!st.toning);
  toneBtn.textContent = st.toning ? 'Tone off' : 'Tone on';
  toneBtn.setAttribute('aria-pressed', String(!!st.toning));

  const mapListenBtn = $('mapListen');
  mapListenBtn.classList.toggle('on', !!st.toning);
  mapListenBtn.textContent = st.toning ? 'Stop tone' : 'Hear this frequency';
  mapListenBtn.setAttribute('aria-pressed', String(!!st.toning));

  const sweepBtn = $('sweepBtn');
  sweepBtn.classList.toggle('on', !!st.sweeping);
  sweepBtn.textContent = st.sweeping ? 'Stop sweep' : `Start sweep (15–${Math.round(maxSliderHz())} Hz)`;
  sweepBtn.setAttribute('aria-pressed', String(!!st.sweeping));

  const fileBtn = $('filePlay');
  fileBtn.disabled = !st.fileLoaded;
  fileBtn.classList.toggle('on', !!st.filePlaying);
  fileBtn.textContent = st.filePlaying ? 'Stop' : 'Play';
  fileBtn.setAttribute('aria-pressed', String(!!st.filePlaying));
  if (st.fileName) $('fileName').textContent = st.fileName;

  const micBtn = $('mic');
  micBtn.classList.toggle('on', !!st.micOn);
  micBtn.textContent = st.micOn ? 'Turn microphone off' : 'Turn microphone on';
  micBtn.setAttribute('aria-pressed', String(!!st.micOn));

  // Level meter & clip indicator
  const db = Number.isFinite(st.peakDb) ? st.peakDb : -Infinity;
  const pct = db <= -60 ? 0 : Math.min(100, Math.max(0, ((db + 60) / 60) * 100));
  $('meterFill').style.width = `${pct.toFixed(1)}%`;
  $('meterDb').textContent = db <= -75 ? '-∞ dB' : `${db.toFixed(0)} dB`;
  $('meterClip').classList.toggle('hide', !st.clipping);

  if (st.singing || st.toning || st.filePlaying || st.micOn || st.sweeping || db > -80) {
    wakeSpectrum();
  }
  updateSpecInfo();
}

// ---------------------------------------------------------------- positions & markers
const lastGood = { src: S.src.clone(), lis: S.lis.clone() };

function updateWhereReadout() {
  if (!S.meta) return;
  const names = { hall: 'hall', dome: 'round room' };
  const losTxt = S.losOccluded ? 'obstructed (diffracted)' : 'direct line of sight';
  $('where').textContent = `Source: ${names[roomOf(S.src)]} · Listener: ${names[roomOf(S.lis)]} · ${S.directDist.toFixed(1)} m (${losTxt})`;
}

function onMoved(_final) {
  if (!S.meta) return;
  if (GL) {
    for (const [key, mesh] of [['src', GL.srcMesh], ['lis', GL.lisMesh]]) {
      clampToAir(mesh.position, lastGood[key]);
      lastGood[key].copy(mesh.position);
      S[key].copy(mesh.position);
    }
    GL.link.geometry.setFromPoints([S.src, S.lis]);
    GL.link.geometry.computeBoundingSphere();
  }
  sendPositions();
  if (GL) {
    GL.linkMat.color.setHex(S.losOccluded ? 0xf08c4b : 0xffffff);
    GL.linkMat.opacity = S.losOccluded ? 0.22 : 0.38;
  }
  updateWhereReadout();
  scheduleMapUpdate(false);
  requestRender();
}

function place(key, x, y, z) {
  const pt = findNearestAir(new THREE.Vector3(x, y, z));
  lastGood[key].copy(pt);
  S[key].copy(pt);
  if (GL) {
    (key === 'src' ? GL.srcMesh : GL.lisMesh).position.copy(pt);
  }
  onMoved(true);
}

function pick(key) {
  S.moving = key;
  if (GL) {
    GL.gizmo.attach(key === 'src' ? GL.srcMesh : GL.lisMesh);
    GL.srcMesh.userData.halo.scale.setScalar(key === 'src' ? 0.84 : 0.66);
    GL.lisMesh.userData.halo.scale.setScalar(key === 'lis' ? 0.84 : 0.66);
    requestRender();
  }
  $('pickSrc').classList.toggle('on', key === 'src');
  $('pickLis').classList.toggle('on', key === 'lis');
  $('pickSrc').setAttribute('aria-pressed', String(key === 'src'));
  $('pickLis').setAttribute('aria-pressed', String(key === 'lis'));
}

// ---------------------------------------------------------------- frequency sliders & modes table
const pitchHz = () => 30 * Math.pow(440 / 30, +$('pitch').value);       // 30..440 Hz
const hzToPitchSlider = (f) => Math.max(0, Math.min(1, Math.log(Math.max(30, Math.min(440, f)) / 30) / Math.log(440 / 30)));

const sliderHz = (id) => {
  const hi = maxSliderHz();
  return 15 * Math.pow(hi / 15, +$(id).value);
};
const hzToSlider = (f) => {
  const hi = maxSliderHz();
  const clamped = Math.max(15, Math.min(hi, f));
  return Math.log(clamped / 15) / Math.log(hi / 15);
};

function nearestModes(f, count) {
  const n = S.loadedModes;
  if (!n) return [];
  const idx = new Array(n);
  for (let k = 0; k < n; k++) idx[k] = k;
  idx.sort((a, b) => Math.abs(modeFreq(a) - f) - Math.abs(modeFreq(b) - f));
  return idx.slice(0, Math.min(count, n)).sort((a, b) => a - b);
}

// Mode whose frequency at the reference temperature (21.5 C) is nearest to fRef.
// The guided demos name a resonance by this value, so the choice must not depend on the temperature slider.
function modeByRefFreq(fRef) {
  const n = S.loadedModes;
  let best = 0;
  for (let k = 1; k < n; k++) {
    if (Math.abs(S.freqRef[k] - fRef) < Math.abs(S.freqRef[best] - fRef)) best = k;
  }
  return best;
}

function updateModeTable() {
  if (!S.meta || !S.loadedModes) return;
  const f = MAP.f;
  const rows = nearestModes(f, 8);
  if (!rows.length) return;
  const best = rows.reduce((a, b) => (Math.abs(modeFreq(a) - f) < Math.abs(modeFreq(b) - f) ? a : b));
  $('modesBody').innerHTML = rows.map((k) => {
    const freq = modeFreq(k);
    const room = S.meta.dome_share[k] > 0.6 ? 'round room' : S.meta.dome_share[k] < 0.4 ? 'hall' : 'coupled';
    const cls = [k === best ? 'near' : '', k === MAP.singleIdx ? 'sel' : ''].filter(Boolean).join(' ');
    const star = S.meta.measured[k] ? '★' : '';
    return `<tr tabindex="0" data-k="${k}" data-f="${freq.toFixed(2)}" class="${cls}" aria-label="Resonance ${freq.toFixed(1)} Hz, rings ${S.t60[k].toFixed(0)} seconds in ${room}${star ? ', measured' : ''}"><td>${star}</td><td>${freq.toFixed(1)} Hz</td><td>${S.t60[k].toFixed(0)} s</td><td>${room}</td></tr>`;
  }).join('');
}

function setMapFreq(f, syncSlider = true) {
  const hi = maxSliderHz();
  MAP.f = Math.max(15, Math.min(hi, f));
  $('mapVal').textContent = `${MAP.f.toFixed(1)} Hz`;
  if (syncSlider) $('mapf').value = hzToSlider(MAP.f);
  scheduleMapUpdate(false);
  updateModeTable();
  updateMapLegendUI();
  drawSpectrumFrame(false);
}

function setMapMode(mode) {
  MAP.mode = mode;
  for (const [id, m] of [['mapModeForced', 'forced'], ['mapModeMag', 'modeMag'], ['mapModeSigned', 'modeSigned']]) {
    const on = mode === m;
    $(id).classList.toggle('on', on);
    $(id).setAttribute('aria-pressed', String(on));
  }
  updateMapLegendUI();
  scheduleMapUpdate(true);
}

// ---------------------------------------------------------------- echo & numbers
const ECHO = { stale: true, busy: false, again: false, timer: 0, analysis: null, ir: null, band: 1000, range: 'early', info: null };

function echoTabOpen() {
  return !$('tabEcho').classList.contains('hide');
}

// Positions or air changed: the numbers are old. Measure again by itself when the tab is open.
function markEchoStale() {
  ECHO.stale = true;
  if (ECHO.analysis) $('echoStatus').textContent = 'The source, listener or air changed. Measuring again…';
  if (!echoTabOpen()) return;
  clearTimeout(ECHO.timer);
  ECHO.timer = setTimeout(measureEcho, 900);
}

function echoModeArrays() {
  const n = S.loadedModes;
  const freqs = new Float64Array(n);
  const t60s = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    freqs[k] = modeFreq(k);
    t60s[k] = S.t60[k];
  }
  return { freqs, t60s };
}

async function measureEcho() {
  if (!S.meta || !S.loadedModes || !S.cellmap) {
    $('echoStatus').textContent = 'The cave data is still loading.';
    return;
  }
  if (ECHO.busy) {
    ECHO.again = true;
    return;
  }
  ECHO.busy = true;
  ECHO.again = false;
  ECHO.stale = false;
  $('echoMeasure').disabled = true;
  $('echoStatus').textContent = 'Measuring… (about 30 s of echo, a few seconds of work)';
  const started = performance.now();
  try {
    S.directDist = S.src.distanceTo(S.lis);
    S.losOccluded = checkLosOccluded(S.src, S.lis);
    const ir = await audio.renderImpulseResponse(buildModelState(), { ...echoModeArrays(), seconds: 30 });
    const analysis = await analyseEcho(ir, OCTAVES);
    ECHO.ir = ir;
    ECHO.analysis = analysis;
    const sec = ((performance.now() - started) / 1000).toFixed(1);
    const room = ir.lisDome > 0.5 ? 'round room' : 'hall';
    const srcRoom = ir.srcDome > 0.5 ? 'round room' : 'hall';
    ECHO.info = { room, srcRoom, temp: ir.temp };
    $('echoStatus').textContent = `Source in the ${srcRoom}, listener in the ${room}, ${S.directDist.toFixed(1)} m apart, ${ir.temp.toFixed(1)} °C. Done in ${sec} s.`;
    renderEchoTable();
    drawEchoPlot();
  } catch (err) {
    console.error('Echo measurement failed:', err);
    $('echoStatus').textContent = 'Could not measure: ' + (err && err.message ? err.message : err);
    ECHO.stale = true;
  } finally {
    ECHO.busy = false;
    $('echoMeasure').disabled = false;
    if (ECHO.again) {
      ECHO.again = false;
      measureEcho();
    }
  }
}

function fmtT(d) {
  if (!d) return '–';
  const v = d.t >= 10 ? d.t.toFixed(0) : d.t.toFixed(1);
  return v + (d.extended ? '*' : '') + ' s';
}

function fmtDb(v) {
  if (!Number.isFinite(v)) return '–';
  return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1);
}

function bandLabel(fc) {
  if (fc === 'all') return 'All';
  return fc >= 1000 ? `${fc / 1000} kHz` : `${fc} Hz`;
}

function renderEchoTable() {
  const a = ECHO.analysis;
  if (!a) return;
  const m = S.meta;
  const inDome = ECHO.ir && ECHO.ir.lisDome > 0.5;
  const rtMeas = inDome ? m.rt_dome : m.rt_hall;
  const rows = a.bands.map((b) => {
    const meas = b.fc === 'all' ? null : measuredOctaveRt(m.bands, rtMeas, b.fc);
    const sel = ECHO.band === b.fc ? ' class="sel"' : '';
    const label = bandLabel(b.fc);
    return `<tr tabindex="0" data-band="${b.fc}"${sel} aria-label="${label}: decay ${fmtT(b.t30)}">` +
      `<td>${label}</td><td>${fmtT(b.t30)}</td><td class="meas">${meas ? (meas >= 10 ? meas.toFixed(0) : meas.toFixed(1)) + ' s' : '–'}</td>` +
      `<td>${fmtT(b.edt)}</td><td>${fmtDb(b.c80)}</td><td>${fmtDb(b.c50)}</td></tr>`;
  });
  $('echoBody').innerHTML = rows.join('');
  $('echoBandName').textContent = bandLabel(ECHO.band);

  const vol = inDome ? (m.dome && m.dome.volume) : (m.hall && m.hall.volume);
  const rn = roomNumbers(a, vol);
  const all = a.bands[0];
  const parts = [];
  if (all && Number.isFinite(all.ts)) parts.push(`<b>Centre time:</b> ${(all.ts * 1000).toFixed(0)} ms.`);
  if (rn) {
    parts.push(`<b>Schroeder frequency</b> of the ${ECHO.info.room} (${vol.toFixed(0)} m³): about ${rn.schroederHz.toFixed(0)} Hz.`);
    parts.push(`<b>Critical distance:</b> ${(rn.criticalDistM * 100).toFixed(0)} cm. Farther from the source, the echo is louder than the direct sound.`);
  }
  $('echoSingle').innerHTML = parts.join(' ');
}

function setEchoRange(r) {
  ECHO.range = r;
  for (const [id, key] of [['echoEarly', 'early'], ['echoFull', 'full']]) {
    $(id).classList.toggle('on', r === key);
    $(id).setAttribute('aria-pressed', String(r === key));
  }
  drawEchoPlot();
}

function drawEchoPlot() {
  const cv = $('echoPlot');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = cv.clientWidth || 320;
  const H = cv.clientHeight || 170;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
  }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  const css = getComputedStyle(document.documentElement);
  const dim = css.getPropertyValue('--dim').trim() || '#9aa2b1';
  const line = css.getPropertyValue('--line').trim() || '#303642';
  const accent = css.getPropertyValue('--accent').trim() || '#e8c268';
  const lisCol = css.getPropertyValue('--lis').trim() || '#4db3ff';
  g.font = '10.5px system-ui, -apple-system, sans-serif';

  const a = ECHO.analysis;
  if (!a) {
    g.fillStyle = dim;
    g.fillText('No echo yet: press "Measure at these positions".', 10, H / 2);
    return;
  }
  const b = a.bands.find((x) => x.fc === ECHO.band) || a.bands[0];
  const early = ECHO.range === 'early';
  const tMin = early ? -0.01 : 0;
  const tMax = early ? 0.25 : Math.max(1, Math.ceil((b.nEnd - a.n0) * a.binSec));
  const dbMin = -60;
  const L = 30, R = 6, T = 8, B = 18;
  const x = (t) => L + ((t - tMin) / (tMax - tMin)) * (W - L - R);
  const y = (v) => T + (Math.max(dbMin, Math.min(0, v)) / dbMin) * (H - T - B);

  // grid and axes
  g.strokeStyle = line;
  g.lineWidth = 1;
  g.fillStyle = dim;
  for (let v = 0; v >= dbMin; v -= 20) {
    g.beginPath(); g.moveTo(L, y(v) + 0.5); g.lineTo(W - R, y(v) + 0.5); g.stroke();
    g.fillText(`${v}`, 4, y(v) + 3.5);
  }
  const ticks = early ? [0, 0.05, 0.08, 0.1, 0.15, 0.2, 0.25] : niceTicks(tMax);
  for (const t of ticks) {
    g.beginPath(); g.moveTo(x(t) + 0.5, T); g.lineTo(x(t) + 0.5, H - B); g.stroke();
    const lab = t === 0 ? (early ? '0 ms' : '0 s') : early ? `${Math.round(t * 1000)}` : `${t}`;
    const lw = g.measureText(lab).width;
    g.fillText(lab, Math.min(W - lw - 2, Math.max(L - 4, x(t) - lw / 2)), H - 5);
  }
  g.fillText('dB', 4, H - 5);

  // level: energy per pixel column, relative to the peak
  const n0 = a.n0;
  const w = b.w;
  const cols = Math.max(2, Math.floor(W - L - R));
  const peakLin = Math.pow(10, b.peak / 10);
  g.strokeStyle = lisCol;
  g.lineWidth = 1.2;
  g.beginPath();
  let first = true;
  for (let c = 0; c < cols; c++) {
    const t0 = tMin + (c / cols) * (tMax - tMin);
    const t1 = tMin + ((c + 1) / cols) * (tMax - tMin);
    const i0 = Math.max(0, n0 + Math.floor(t0 / a.binSec));
    const i1 = Math.min(w.length, Math.max(i0 + 1, n0 + Math.floor(t1 / a.binSec)));
    let e = 0;
    for (let i = i0; i < i1; i++) e += w[i];
    e /= Math.max(1, i1 - i0);
    const v = e > 0 ? 10 * Math.log10(e / peakLin) : dbMin;
    const px = x(t0);
    if (first) { g.moveTo(px, y(v)); first = false; } else g.lineTo(px, y(v));
  }
  g.stroke();

  // decay curve (Schroeder)
  g.strokeStyle = accent;
  g.setLineDash([5, 3]);
  g.lineWidth = 1.4;
  g.beginPath();
  first = true;
  for (let c = 0; c <= cols; c++) {
    const t = Math.max(0, tMin + (c / cols) * (tMax - tMin));
    const i = n0 + Math.round(t / a.binSec);
    if (i >= b.edcDb.length) break;
    const px = x(t);
    if (first) { g.moveTo(px, y(b.edcDb[i])); first = false; } else g.lineTo(px, y(b.edcDb[i]));
  }
  g.stroke();
  g.setLineDash([]);

  if (early) {
    // 50 and 80 ms marks of C50 and C80
    g.fillStyle = dim;
    for (const [t, lab] of [[0.05, 'C50'], [0.08, 'C80']]) g.fillText(lab, x(t) + 2, H - B - 4);
  }
}

function niceTicks(tMax) {
  const step = tMax > 20 ? 5 : tMax > 8 ? 2 : tMax > 3 ? 1 : 0.5;
  const out = [];
  for (let t = 0; t <= tMax + 1e-9; t += step) out.push(+t.toFixed(2));
  return out;
}

// ---------------------------------------------------------------- repeated impulses
const IMPULSES = ['clap', 'balloon', 'drum'];
const REPEAT = { kind: null, timer: 0 };

function fireImpulse(kind) {
  if (!audio.isReady()) return;
  if (kind === 'clap') audio.triggerClap();
  else if (kind === 'balloon') audio.triggerBalloon();
  else if (kind === 'drum') audio.triggerDrum();
  wakeSpectrum();
}

function markRepeating(kind, on) {
  const b = $(kind);
  if (!b.dataset.label) b.dataset.label = b.textContent;
  b.textContent = on ? `Stop (every ${$('repeat').value} s)` : b.dataset.label;
  b.setAttribute('aria-pressed', String(on));
  b.classList.toggle('on', on);
}

function startRepeat(kind) {
  const sec = +$('repeat').value;
  if (!(sec > 0)) return;
  REPEAT.kind = kind;
  REPEAT.timer = setInterval(() => fireImpulse(kind), sec * 1000);
  markRepeating(kind, true);
}

function stopRepeat() {
  if (REPEAT.timer) clearInterval(REPEAT.timer);
  if (REPEAT.kind) markRepeating(REPEAT.kind, false);
  REPEAT.kind = null;
  REPEAT.timer = 0;
}

async function onImpulse(kind) {
  if (REPEAT.kind === kind) {
    stopRepeat();
    return;
  }
  if (!(await requireAudio())) return;
  stopRepeat();
  fireImpulse(kind);
  startRepeat(kind);
}

function setSoundMode(kind) {
  cancelWaitingSound();
  $('sound').value = kind;
  for (const k of ['voice', 'tone', 'clap', 'balloon', 'drum', 'sweep', 'file', 'mic']) {
    $('ui-' + k).classList.toggle('hide', kind !== k);
  }
  $('ui-repeat').classList.toggle('hide', !IMPULSES.includes(kind));
  if (REPEAT.kind && REPEAT.kind !== kind) stopRepeat();
  if (audio.isReady()) {
    audio.setMode(kind);
  }
}

function selectModeRow(k) {
  if (!S.meta || k < 0 || k >= S.loadedModes) return;
  const f = modeFreq(k);
  MAP.singleIdx = k;
  setMapFreq(f, true);
  S.toneHz = f;
  $('tone').value = hzToSlider(f);
  $('toneVal').textContent = `${f.toFixed(1)} Hz`;
  if (audio.isReady()) audio.setTone(f);

  const curSound = $('sound').value;
  if (curSound === 'voice' && f >= 30) {
    $('pitch').value = hzToPitchSlider(f);
    onVoiceInput();
  } else if (curSound !== 'tone') {
    setSoundMode('tone');
  }
  updateModeTable();
  updateMapLegendUI();
  scheduleMapUpdate(true);
}

function onVoiceInput() {
  const f = pitchHz();
  $('pitchVal').textContent = `${f.toFixed(f < 100 ? 1 : 0)} Hz`;
  if (audio.isReady()) {
    audio.setVoice({ vowel: $('vowel').value, pitchHz: f, vibrato: $('vibrato').checked });
  }
}

function onToneInput() {
  const f = sliderHz('tone');
  S.toneHz = f;
  $('toneVal').textContent = `${f.toFixed(1)} Hz`;
  if (audio.isReady()) audio.setTone(f);
  const near = nearestModes(f, 1);
  if (near.length) MAP.singleIdx = near[0];
  setMapFreq(f, true);
}

// ---------------------------------------------------------------- guided acoustic presets
async function runPreset(kind) {
  if (!S.meta || !S.loadedModes) return;
  const d = S.meta.dome;
  specHint = '';
  $('map').checked = true;

  if (kind === 'hall34') {
    const k = modeByRefFreq(34.5);
    const f = modeFreq(k);
    place('src', -4.2, 1.5, 0.6);
    place('lis', 1.8, 1.5, 1.2);
    pick('lis');
    MAP.singleIdx = k;
    setMapMode('forced');
    setMapFreq(f, true);
    S.toneHz = f;
    $('tone').value = hzToSlider(f);
    $('toneVal').textContent = `${f.toFixed(1)} Hz`;
    setSoundMode('tone');
    specHint = '34.5 Hz hall standing wave';
    updateSpecInfo();
    if (await requireAudio()) {
      audio.setTone(f);
      if (!audioState.toning) audio.toggleTone();
      updateSpecInfo();
    }
  } else if (kind === 'dome60') {
    const k = modeByRefFreq(59.7);
    const f = modeFreq(k);
    place('src', d.cx - 0.8, 1.5, d.cz + 0.5);
    place('lis', d.cx + 1.1, 1.5, d.cz - 0.5);
    pick('lis');
    MAP.singleIdx = k;
    setMapMode('forced');
    setMapFreq(f, true);
    S.toneHz = f;
    $('tone').value = hzToSlider(f);
    $('toneVal').textContent = `${f.toFixed(1)} Hz`;
    setSoundMode('tone');
    specHint = 'Toggle Tone off to hear 46s decay';
    updateSpecInfo();
    if (await requireAudio()) {
      audio.setTone(f);
      if (!audioState.toning) audio.toggleTone();
      updateSpecInfo();
    }
  } else if (kind === 'couple') {
    const k = modeByRefFreq(58.0);
    const f = modeFreq(k);
    place('src', -3.8, 1.5, 0.5);
    place('lis', d.cx + 0.6, 1.5, d.cz - 0.4);
    pick('src');
    MAP.singleIdx = k;
    setMapMode('forced');
    setMapFreq(f, true);
    setSoundMode('balloon');
    specHint = 'Hall → Dome doorway coupling';
    updateSpecInfo();
    if (await requireAudio()) {
      audio.triggerBalloon();
      updateSpecInfo();
    }
  } else if (kind === 'node') {
    const k = modeByRefFreq(34.5);
    const f = modeFreq(k);
    // Find a true antinode and main-hall interior pressure node of the 34.5 Hz mode at y ≈ 1.5 m
    // Restrict z >= -0.8 to stay cleanly inside the main hall (never in the entrance tunnel)
    const m = S.meta, [nx, ny, nz] = m.shape;
    const j = Math.min(ny - 1, Math.max(0, Math.floor((1.5 - m.lo[1]) / m.h)));
    const base = k * m.ncell;
    let bestMax = -1, maxPos = new THREE.Vector3(-4.2, 1.5, 0.6);
    const hallCells = [];
    for (let i = 1; i < nx - 1; i++) {
      const x = m.lo[0] + (i + 0.5) * m.h;
      if (x < -5.2 || x > d.cx - d.r - 0.8) continue;
      for (let kk = 1; kk < nz - 1; kk++) {
        const z = m.lo[2] + (kk + 0.5) * m.h;
        if (z < -0.8 || z > 2.8) continue;
        const c = cellAtIdx(i, j, kk);
        if (c < 0) continue;
        // Require interior air neighbors so point isn't jammed against a wall
        if (cellAtIdx(i - 1, j, kk) < 0 || cellAtIdx(i + 1, j, kk) < 0 || cellAtIdx(i, j, kk - 1) < 0 || cellAtIdx(i, j, kk + 1) < 0) continue;
        const a = Math.abs(S.psi[base + c]);
        hallCells.push({ x, z, a });
        if (a > bestMax) {
          bestMax = a;
          maxPos.set(x, 1.5, z);
        }
      }
    }
    let bestMin = Infinity, minPos = new THREE.Vector3(-1.0, 1.5, 1.0);
    const candPos = new THREE.Vector3();
    for (const hc of hallCells) {
      const dist2 = (hc.x - maxPos.x) ** 2 + (hc.z - maxPos.z) ** 2;
      if (dist2 < 2.25) continue;
      candPos.set(hc.x, 1.5, hc.z);
      if (checkLosOccluded(maxPos, candPos)) continue;
      if (hc.a < bestMin) {
        bestMin = hc.a;
        minPos.copy(candPos);
      }
    }
    place('src', maxPos.x, maxPos.y, maxPos.z);
    place('lis', minPos.x, minPos.y, minPos.z);
    pick('lis');
    MAP.singleIdx = k;
    setMapMode('modeSigned');
    setMapFreq(f, true);
    S.toneHz = f;
    $('tone').value = hzToSlider(f);
    $('toneVal').textContent = `${f.toFixed(1)} Hz`;
    setSoundMode('tone');
    specHint = 'Drag Listener off the dark node!';
    updateSpecInfo();
    if (await requireAudio()) {
      audio.setTone(f);
      if (!audioState.toning) audio.toggleTone();
      updateSpecInfo();
    }
  }
}

// ---------------------------------------------------------------- spectrum visualizer (DPR-aware, idle-pausing)
const SPEC = {
  rafId: 0,
  bins: null,
  lastActiveMs: 0,
  w: 320,
  h: 82,
  dpr: 1,
};

function resizeSpectrum() {
  const cv = $('spec');
  const w = cv.clientWidth || 300;
  const h = cv.clientHeight || 82;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  SPEC.w = w;
  SPEC.h = h;
  SPEC.dpr = dpr;
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  drawSpectrumFrame(audio.isReady() && !!SPEC.rafId);
}

function wakeSpectrum() {
  SPEC.lastActiveMs = performance.now();
  if (SPEC.rafId) return;
  if (!audio.isReady()) {
    drawSpectrumFrame(false);
    return;
  }
  const loop = (now) => {
    SPEC.rafId = 0;
    const loud = drawSpectrumFrame(true);
    const active = audio.hasActiveAudio() || loud;
    if (active) SPEC.lastActiveMs = now;
    if (now - SPEC.lastActiveMs < 1400) {
      SPEC.rafId = requestAnimationFrame(loop);
    } else {
      drawSpectrumFrame(false);
    }
  };
  SPEC.rafId = requestAnimationFrame(loop);
}

function drawSpectrumFrame(readLive) {
  const cv = $('spec');
  if (!cv) return false;
  const g = cv.getContext('2d');
  const W = SPEC.w, H = SPEC.h;
  g.setTransform(SPEC.dpr, 0, 0, SPEC.dpr, 0, 0);

  g.fillStyle = '#0f1115';
  g.fillRect(0, 0, W, H);

  const fmin = 20, fmax = 2000;
  const logRatio = Math.log(fmax / fmin);
  const xOf = (f) => (W * Math.log(f / fmin)) / logRatio;

  // Horizontal dB gridlines (-30, -60, -90 dB)
  g.strokeStyle = 'rgba(48, 54, 66, 0.55)';
  g.lineWidth = 1;
  g.font = '10px -apple-system, BlinkMacSystemFont, sans-serif';
  g.fillStyle = '#6f7785';
  g.textAlign = 'right';
  for (const db of [-30, -60, -90]) {
    const y = Math.round(H * (1 - (db + 110) / 100)) + 0.5;
    g.beginPath();
    g.moveTo(0, y);
    g.lineTo(W, y);
    g.stroke();
    g.fillText(`${db} dB`, W - 4, y - 2);
  }

  // Vertical frequency gridlines (34.5 Hz spaced cleanly from 60 Hz)
  g.textAlign = 'left';
  const gridFreqs = [34.5, 60, 100, 200, 500, 1000];
  for (const f of gridFreqs) {
    const x = Math.round(xOf(f)) + 0.5;
    g.strokeStyle = f === 34.5 ? 'rgba(232, 194, 104, 0.25)' : 'rgba(48, 54, 66, 0.75)';
    g.beginPath();
    g.moveTo(x, 0);
    g.lineTo(x, H);
    g.stroke();
    g.fillStyle = f === 34.5 ? '#c7aa63' : '#858e9e';
    const label = f === 1000 ? '1k' : f === 34.5 ? '34.5' : String(f);
    g.fillText(label, x + 3, 11);
  }
  g.fillStyle = '#6f7785';
  g.fillText('Hz', 4, H - 4);

  // Active cave mode peak ticks along bottom
  if (S.meta && S.freqRef && S.loadedModes) {
    const tf = tempFactor();
    for (let k = 0; k < S.loadedModes; k++) {
      const f = S.freqRef[k] * tf;
      if (f < fmin || f > fmax) continue;
      const x = xOf(f);
      const meas = S.meta.measured[k];
      g.strokeStyle = meas ? 'rgba(232, 194, 104, 0.65)' : 'rgba(130, 145, 168, 0.25)';
      g.lineWidth = meas ? 1.25 : 1;
      g.beginPath();
      g.moveTo(x, H);
      g.lineTo(x, H - (meas ? 9 : 4));
      g.stroke();
    }
  }

  // Current map/tone target frequency marker
  if (MAP.f >= fmin && MAP.f <= fmax) {
    const x = xOf(MAP.f);
    g.strokeStyle = 'rgba(255, 157, 60, 0.75)';
    g.lineWidth = 1.2;
    g.setLineDash([3, 3]);
    g.beginPath();
    g.moveTo(x, 14);
    g.lineTo(x, H);
    g.stroke();
    g.setLineDash([]);
  }

  let hasSignal = false;
  if (readLive && audio.isReady()) {
    const an = audio.getAnalyser();
    const sr = audio.getSampleRate();
    if (an && sr) {
      if (!SPEC.bins || SPEC.bins.length !== an.frequencyBinCount) {
        SPEC.bins = new Float32Array(an.frequencyBinCount);
      }
      an.getFloatFrequencyData(SPEC.bins);
      const df = sr / an.fftSize;
      const iStart = Math.max(1, Math.ceil(fmin / df));
      const iEnd = Math.min(SPEC.bins.length - 1, Math.floor(fmax / df));
      g.strokeStyle = '#e8c268';
      g.lineWidth = 1.75;
      g.beginPath();
      let first = true;
      for (let i = iStart; i <= iEnd; i++) {
        const db = SPEC.bins[i];
        if (db > -98) hasSignal = true;
        const x = xOf(i * df);
        const y = Math.max(2, Math.min(H - 1, H * (1 - (db + 110) / 100)));
        if (first) { g.moveTo(x, y); first = false; }
        else g.lineTo(x, y);
      }
      g.stroke();
    }
  }
  return hasSignal;
}

// ---------------------------------------------------------------- tabs & keyboard shortcuts
function selectTab(name) {
  for (const [btn, pane, key] of [['tabBtnPlay', 'tabPlay', 'play'], ['tabBtnMap', 'tabMap', 'map'], ['tabBtnEcho', 'tabEcho', 'echo']]) {
    $(btn).setAttribute('aria-selected', String(name === key));
    $(pane).classList.toggle('hide', name !== key);
  }
  if (name === 'echo') {
    drawEchoPlot();
    if (ECHO.stale) measureEcho();
  }
}

function bindUI() {
  if (S.uiBound) return;
  S.uiBound = true;

  // Tabs
  $('tabBtnPlay').onclick = () => selectTab('play');
  $('tabBtnMap').onclick = () => selectTab('map');
  $('tabBtnEcho').onclick = () => selectTab('echo');

  // Echo & numbers
  $('echoMeasure').onclick = () => measureEcho();
  $('echoEarly').onclick = () => setEchoRange('early');
  $('echoFull').onclick = () => setEchoRange('full');
  const pickRow = (e) => {
    const tr = e.target.closest('tr[data-band]');
    if (!tr) return;
    ECHO.band = tr.dataset.band === 'all' ? 'all' : +tr.dataset.band;
    renderEchoTable();
    drawEchoPlot();
  };
  $('echoBody').onclick = pickRow;
  $('echoBody').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickRow(e); } };
  window.addEventListener('resize', () => { if (!$('tabEcho').classList.contains('hide')) drawEchoPlot(); });

  // Audio bar
  $('start').onclick = async () => {
    if (!audio.isReady()) {
      await requireAudio();
    } else {
      audio.toggleMute();
    }
  };
  $('stopAll').onclick = () => {
    specHint = '';
    cancelWaitingSound();
    stopRepeat();
    if (audio.isReady()) audio.stopSources();
    updateSpecInfo();
  };
  $('silence').onclick = () => {
    specHint = '';
    if (audio.isReady()) audio.silenceEcho();
    updateSpecInfo();
  };

  // Guided presets
  $('presetHall34').onclick = () => runPreset('hall34');
  $('presetDome60').onclick = () => runPreset('dome60');
  $('presetCouple').onclick = () => runPreset('couple');
  $('presetNode').onclick = () => runPreset('node');

  // Position & Camera
  $('pickSrc').onclick = () => pick('src');
  $('pickLis').onclick = () => pick('lis');
  const placeButton = (id, key, position) => {
    $(id).onclick = () => {
      if (!S.cellmap) return; // the cave data is still loading
      place(key, ...position(S.meta.dome));
      pick(key);
    };
  };
  placeButton('lisHall', 'lis', () => [1.2, 1.5, 2.2]);
  placeButton('lisDome', 'lis', (d) => [d.cx + 1.0, 1.5, d.cz - 0.6]);
  placeButton('srcHall', 'src', () => [-4.0, 1.5, 0.4]);
  placeButton('srcDome', 'src', (d) => [d.cx, 1.5, d.cz]);

  $('camOverview').onclick = () => setCameraPreset('overview');
  $('camTop').onclick = () => setCameraPreset('top');
  $('camHall').onclick = () => setCameraPreset('hall');
  $('camDome').onclick = () => setCameraPreset('dome');
  $('labelsToggle').onchange = syncLabelsVisibility;

  // Sound source selector
  $('sound').onchange = () => {
    specHint = '';
    setSoundMode($('sound').value);
    updateSpecInfo();
  };

  // Voice
  $('pitch').oninput = onVoiceInput;
  $('vowel').onchange = onVoiceInput;
  $('vibrato').onchange = onVoiceInput;
  $('sing').onclick = async () => {
    if (!(await requireAudio())) return;
    audio.toggleSing();
    wakeSpectrum();
  };

  // Tone
  $('tone').oninput = onToneInput;
  $('tonePlay').onclick = async () => {
    if (!(await requireAudio())) return;
    audio.setTone(S.toneHz);
    audio.toggleTone();
    wakeSpectrum();
  };
  $('toneSnap').onclick = () => {
    if (!S.loadedModes) return;
    const k = nearestModes(S.toneHz, 1)[0];
    const f = modeFreq(k);
    MAP.singleIdx = k;
    S.toneHz = f;
    $('tone').value = hzToSlider(f);
    $('toneVal').textContent = `${f.toFixed(1)} Hz`;
    if (audio.isReady()) audio.setTone(f);
    setMapFreq(f, true);
  };

  // Impulses (one hit, or repeated every N seconds)
  for (const kind of IMPULSES) {
    $(kind).onclick = () => onImpulse(kind);
  }
  $('repeat').onchange = () => {
    if (!REPEAT.kind) return;
    const kind = REPEAT.kind;
    stopRepeat();
    if (+$('repeat').value > 0) startRepeat(kind);
  };

  // Log sweep
  $('sweepBtn').onclick = async () => {
    if (!(await requireAudio())) return;
    if (audioState.sweeping) {
      if (typeof audio.stopSweep === 'function') audio.stopSweep();
      else audio.stopSources();
    } else {
      audio.triggerSweep({ fStart: 15, fEnd: Math.round(maxSliderHz()), durationSec: 12 });
      wakeSpectrum();
    }
  };

  // File
  $('file').onchange = async (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    showError('file', '');
    $('fileName').textContent = file.name;
    await audio.loadFile(file);
  };
  $('filePlay').onclick = async () => {
    showError('file', '');
    if (!(await requireAudio())) return;
    audio.toggleFilePlay();
    wakeSpectrum();
  };
  $('fileLoop').onchange = () => {
    audio.setFileLoop($('fileLoop').checked);
  };

  // Mic
  $('mic').onclick = async () => {
    showError('mic', '');
    if (!(await requireAudio())) return;
    audio.setMicOptions({ trimDb: +$('micTrim').value, hpf: $('micHpf').checked, aec: $('micAec').checked });
    await audio.toggleMic();
    wakeSpectrum();
  };
  const syncMicOpts = () => {
    const db = +$('micTrim').value;
    $('micTrimVal').textContent = `${db > 0 ? '+' : ''}${db} dB`;
    audio.setMicOptions({ trimDb: db, hpf: $('micHpf').checked, aec: $('micAec').checked });
  };
  $('micTrim').oninput = syncMicOpts;
  $('micHpf').onchange = syncMicOpts;
  $('micAec').onchange = syncMicOpts;

  // Volume, Dry, Temperature
  $('vol').oninput = () => {
    const v = +$('vol').value;
    $('volVal').textContent = `${Math.round(v * 100)}%`;
    if (audio.isReady()) audio.setVolume(v);
  };
  $('dry').onchange = () => {
    if (audio.isReady() && typeof audio.setDry === 'function') {
      audio.setDry($('dry').checked);
    }
  };
  $('temp').oninput = () => {
    S.temp = +$('temp').value;
    $('tempVal').textContent = `${S.temp.toFixed(1)} °C`;
    if (!S.meta || !S.loadedModes) return;
    // Update slider positions to preserve current numeric frequency against new temp ceiling
    $('mapf').value = hzToSlider(MAP.f);
    $('tone').value = hzToSlider(S.toneHz);
    const n = S.loadedModes;
    const freqs = new Float64Array(n);
    const t60s = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      freqs[k] = modeFreq(k);
      t60s[k] = S.t60[k];
    }
    if (audio.isReady()) {
      audio.updateTemperature(S.temp, freqs, t60s, S.fmaxLoaded);
    }
    markEchoStale();
    updateMapLegendUI();
    scheduleMapUpdate(true);
    updateModeTable();
    drawSpectrumFrame(false);
  };

  // Loudness map controls
  $('map').onchange = () => scheduleMapUpdate(false);
  $('mapModeForced').onclick = () => setMapMode('forced');
  $('mapModeMag').onclick = () => setMapMode('modeMag');
  $('mapModeSigned').onclick = () => setMapMode('modeSigned');
  $('mapf').oninput = () => {
    const f = sliderHz('mapf');
    const near = nearestModes(f, 1);
    if (near.length) MAP.singleIdx = near[0];
    setMapFreq(f, false);
    if (audioState.toning) {
      S.toneHz = MAP.f;
      $('tone').value = hzToSlider(S.toneHz);
      $('toneVal').textContent = `${S.toneHz.toFixed(1)} Hz`;
      if (audio.isReady()) audio.setTone(S.toneHz);
    }
  };
  $('mapListen').onclick = async () => {
    if (!S.meta) return;
    S.toneHz = MAP.f;
    $('tone').value = hzToSlider(S.toneHz);
    $('toneVal').textContent = `${S.toneHz.toFixed(1)} Hz`;
    if ($('sound').value !== 'tone') setSoundMode('tone');
    if (!(await requireAudio())) return;
    audio.setTone(S.toneHz);
    audio.toggleTone();
    wakeSpectrum();
  };

  // Resonance table click + keyboard Enter/Space
  const handleRowActivate = (tr) => {
    if (!tr || tr.dataset.k === undefined) return;
    selectModeRow(Number(tr.dataset.k));
  };
  $('modesBody').onclick = (e) => handleRowActivate(e.target.closest('tr'));
  $('modesBody').onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const tr = e.target.closest('tr');
      if (tr) {
        e.preventDefault();
        handleRowActivate(tr);
      }
    }
  };

  // Retry button
  $('retryBtn').onclick = () => loadAll();

  // Global keyboard shortcuts (M mute, Esc stop/silence, S/L select marker)
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = document.activeElement ? document.activeElement.tagName : '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (e.key === 'm' || e.key === 'M') {
      if (audio.isReady()) {
        e.preventDefault();
        audio.toggleMute();
      }
    } else if (e.key === 'Escape') {
      cancelWaitingSound();
      stopRepeat();
      if (audio.isReady()) {
        e.preventDefault();
        audio.stopSources();
        audio.silenceEcho();
      }
    } else if (e.key === 's' || e.key === 'S') {
      if (S.meta) {
        e.preventDefault();
        pick('src');
      }
    } else if (e.key === 'l' || e.key === 'L') {
      if (S.meta) {
        e.preventDefault();
        pick('lis');
      }
    }
  });

  // Spectrum ResizeObserver
  const specRo = new ResizeObserver(resizeSpectrum);
  specRo.observe($('spec'));
  resizeSpectrum();

  // Initial control readouts
  $('tempVal').textContent = `${S.temp.toFixed(1)} °C`;
  $('volVal').textContent = `${Math.round(+$('vol').value * 100)}%`;
  $('micTrimVal').textContent = '0 dB';
  setSoundMode($('sound').value);
  onVoiceInput();
}

// ---------------------------------------------------------------- parallel + progressive loading
async function loadRemainingTiers() {
  const m = S.meta;
  if (!m || !Array.isArray(m.psi_tiers) || m.psi_tiers.length <= 1) {
    S.allTiersLoaded = true;
    setTierBadge('');
    return;
  }

  for (let t = 1; t < m.psi_tiers.length; t++) {
    const tier = m.psi_tiers[t];
    const prevFmax = Math.round(m.psi_tiers[t - 1].fmax);
    const nextFmax = Math.round(tier.fmax);
    setTierBadge(`Loading ${prevFmax}–${nextFmax} Hz modes…`);
    try {
      const buf = await fetchDecompressed('./data/' + tier.file, null, tier.bytes || 0);
      decodePsiTier(buf, S.psi, tier.start, tier.count, m.ncell);
      S.loadedModes = Math.max(S.loadedModes, tier.start + tier.count);
      S.fmaxLoaded = tier.fmax;

      // Keep numeric frequencies intact while expanding slider ceiling
      $('mapf').value = hzToSlider(MAP.f);
      $('tone').value = hzToSlider(S.toneHz);
      syncAudioUI();

      if (audio.isReady()) {
        audio.updateModelData(buildModelState());
        sendPositions();
      }
      markEchoStale();
      scheduleMapUpdate(true);
      updateModeTable();
      drawSpectrumFrame(false);
    } catch (err) {
      console.error('Background tier failed:', tier.file, err);
      setTierBadge(`Loaded up to ${Math.round(S.fmaxLoaded)} Hz (partial)`);
      return;
    }
  }
  S.allTiersLoaded = true;
  setTierBadge('');
}

async function loadAll() {
  if (S.loading) return;
  S.loading = true;
  setLoadStatus('Loading cave metadata…', 0.02, false);

  try {
    const metaResp = await fetch('./data/meta.json');
    if (!metaResp.ok) throw new Error(`meta.json: HTTP ${metaResp.status}`);
    const m = await metaResp.json();
    if (!m || m.version !== 2 || !Array.isArray(m.psi_tiers) || !m.psi_tiers.length) {
      throw new Error('Unexpected meta.json format (expected v2 with psi_tiers).');
    }
    S.meta = m;
    S.freqRef = Float64Array.from(m.freq);
    S.t60 = Float64Array.from(m.t60);
    S.scale = Float32Array.from(m.psi_scale);
    S.psi = new Int8Array(m.nmodes * m.ncell);
    S.loadedModes = 0;
    S.fmaxLoaded = m.psi_tiers[0].fmax;
    S.allTiersLoaded = false;

    const tier0 = m.psi_tiers[0];
    const mesh = m.mesh;

    // Parallel download progress tracker (cellmap + mesh + tier 0)
    const prog = {
      mask: { got: 0, tot: 12000 },
      pos: { got: 0, tot: 250000 },
      uv: { got: 0, tot: 220000 },
      idx: { got: 0, tot: 450000 },
      tier0: { got: 0, tot: tier0.bytes || 600000 },
    };
    const reportProg = () => {
      let got = 0, tot = 0;
      for (const p of Object.values(prog)) {
        got += p.got;
        tot += Math.max(p.tot, p.got);
      }
      const frac = tot > 0 ? Math.min(0.99, got / tot) : 0.1;
      const mb = (got / (1024 * 1024)).toFixed(2);
      const totMb = (tot / (1024 * 1024)).toFixed(2);
      setLoadStatus(`Loading cave & low modes… ${Math.round(frac * 100)}% (${mb} / ${totMb} MB)`, frac, false);
    };
    const track = (key) => (loaded, total) => {
      prog[key].got = loaded;
      if (total > 0) prog[key].tot = total;
      reportProg();
    };

    const texPromise = GL
      ? new THREE.TextureLoader().loadAsync('./data/' + mesh.tex_file).catch((err) => {
          console.warn('Texture load failed; using untextured granite fallback:', err);
          return null;
        })
      : Promise.resolve(null);

    const [maskBuf, posBuf, uvBuf, idxBuf, tier0Buf, tex] = await Promise.all([
      fetchDecompressed('./data/' + m.cellmap_mask, track('mask'), prog.mask.tot),
      fetchDecompressed('./data/' + mesh.pos_file, track('pos'), prog.pos.tot),
      fetchDecompressed('./data/' + mesh.uv_file, track('uv'), prog.uv.tot),
      fetchDecompressed('./data/' + mesh.idx_file, track('idx'), prog.idx.tot),
      fetchDecompressed('./data/' + tier0.file, track('tier0'), prog.tier0.tot),
      texPromise,
    ]);

    setLoadStatus('Building 3D cave & acoustics…', 0.99, false);

    S.cellmap = expandCellmapMask(maskBuf, m.shape);
    decodePsiTier(tier0Buf, S.psi, tier0.start, tier0.count, m.ncell);
    S.loadedModes = tier0.start + tier0.count;
    S.fmaxLoaded = tier0.fmax;

    // Validate default source/listener positions inside air grid before first render
    S.src.copy(findNearestAir(S.src));
    S.lis.copy(findNearestAir(S.lis));
    lastGood.src.copy(S.src);
    lastGood.lis.copy(S.lis);

    if (GL) {
      addCaveMesh(posBuf, uvBuf, idxBuf, tex);
      buildMap();
      buildCaveLabels();
      GL.srcMesh.position.copy(S.src);
      GL.lisMesh.position.copy(S.lis);
      GL.link.geometry.setFromPoints([S.src, S.lis]);
      GL.link.geometry.computeBoundingSphere();
    }

    bindUI();
    pick('src');
    const k34 = modeByRefFreq(34.5);
    MAP.singleIdx = k34;
    S.toneHz = modeFreq(k34);
    $('tone').value = hzToSlider(S.toneHz);
    $('toneVal').textContent = `${S.toneHz.toFixed(1)} Hz`;
    setMapFreq(S.toneHz, true);
    onMoved(true);

    $('start').disabled = false;
    syncAudioUI();
    drawSpectrumFrame(false);
    setLoadStatus('');
    requestRender();

    // Stream Tiers 1 and 2 in background without blocking interaction
    loadRemainingTiers();
  } catch (err) {
    console.error('Cave viewer load failed:', err);
    setLoadStatus(`Could not load cave model: ${err.message}`, null, true);
  } finally {
    S.loading = false;
  }
}

// ---------------------------------------------------------------- boot
async function main() {
  bindUI();
  initScene();
  window.__cave = {
    S,
    MAP,
    cellAt,
    psiAt,
    roomOf,
    modeFreq,
    checkLosOccluded,
    audio,
    requestRender,
  };
  await loadAll();
}

main().catch((err) => {
  console.error(err);
  setLoadStatus(`Initialization error: ${err.message}`, null, true);
});
