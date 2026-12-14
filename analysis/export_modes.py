"""Calibrate the computed Sudama modes with the Chevalier measurements and export them for the web viewer.
usage: export_modes.py <sud_modes.npz> <out_dir> [fmax]

Input: output of sudama_modes.py (mode frequencies at c = 346.5 m/s and mode shapes on a voxel grid).
Output: meta.json, cellmap.bin (Int32), modes_psi.NNN.bin (Int8, one row per mode, split in 40 MB parts).
"""
import sys, os, json
import numpy as np

src, out = sys.argv[1], sys.argv[2]
FMAX = float(sys.argv[3]) if len(sys.argv) > 3 else 250.0
C_CALC = 346.5          # speed of sound used in the calculation
T_REF = 21.5            # deg C, temperature estimated in the Chevalier report
C_REF = 20.05 * np.sqrt(273.15 + T_REF)

d = np.load(src)
f, v, mask, lo, h = d['f'], d['v'], d['mask'], d['lo'], float(d['h'])
ncell = int(mask.sum())
print('modes', len(f), 'cells', ncell, 'h', h, 'volume', ncell * h ** 3)

# cell centres
ii, jj, kk = np.nonzero(mask)
X = lo[0] + (ii + 0.5) * h
Y = lo[1] + (jj + 0.5) * h
Z = lo[2] + (kk + 0.5) * h

# dome region: round room on the +x side
far = X > 5.0
cx, cz = X[far].mean(), Z[far].mean()
r_dome = 3.2
dome = (X - cx) ** 2 + (Z - cz) ** 2 < r_dome ** 2
print('dome centre', round(cx, 2), round(cz, 2), 'dome volume', dome.sum() * h ** 3, 'hall volume', (~dome).sum() * h ** 3)

# frequency at the reference temperature, with a small correction for grid dispersion
f = f * C_REF / C_CALC
kh = 2 * np.pi * f / C_REF * h
f = f * (1 + 0.6 * kh ** 2 / 24)

keep = f > 10.0
f, v = f[keep], v[:, keep]
e = v.astype(np.float64) ** 2
wd = e[dome].sum(0) / e.sum(0)                 # share of mode energy inside the dome

# measured modes (Chevalier report, 11-12 March 2020): frequency [Hz], damping [%]
MEAS_HALL = [(18.1, .24), (31.4, .24), (34.5, .08), (35.5, .57), (37.7, .06), (44.7, .20), (45.8, .15), (51.6, .30), (56.6, .07), (58.1, .08)]
MEAS_DOME = [(36.9, .06), (37.6, .10), (49.4, .05), (58.0, .08), (59.7, .04), (62.6, .15), (67.2, .06), (68.1, .08), (70.9, .08), (74.9, .06)]

# global scale from the three clearest hall modes
ratios = []
for fm in (18.1, 31.4, 34.5):
    c = np.where(wd < 0.5)[0]
    j = c[np.argmin(np.abs(f[c] - fm))]
    ratios.append(fm / f[j])
scale = float(np.median(ratios))
print('scale factor measured/calculated', round(scale, 4), np.round(ratios, 4))
f = f * scale

measured = np.zeros(len(f), bool)
zeta = np.full(len(f), np.nan)
f_out = f.copy()
used = set()
room_ratio = {False: [], True: []}
# A measured mode is pinned only to a calculated mode that lives in the same room.
# Dome list first: the dome modes are also heard in the hall (37.6 / 37.7 Hz is one mode).
from scipy.optimize import linear_sum_assignment
for lst, want_dome in ((MEAS_DOME, True), (MEAS_HALL, False)):
    name = 'dome' if want_dome else 'hall'
    cand = [j for j in range(len(f)) if j not in used and f[j] < 90 and ((wd[j] >= 0.2) if want_dome else (wd[j] < 0.5))]
    # best one-to-one pairing; a measured mode may stay unpaired (cost 2) if nothing is within 1.5 Hz
    cost = np.full((len(lst), len(cand) + len(lst)), 2.0)
    for a, (fm, z) in enumerate(lst):
        for b, j in enumerate(cand):
            dfm = abs(f[j] - fm)
            cost[a, b] = dfm if dfm < 1.5 else 1e3
    rows, cols = linear_sum_assignment(cost)
    for a, b in zip(rows, cols):
        fm, z = lst[a]
        if b >= len(cand):
            print(f"  measured {fm:5.1f} Hz ({name}): no clear match, not pinned"); continue
        j = cand[b]; used.add(j)
        print(f"  measured {fm:5.1f} Hz ({name}) <- calculated {f[j]:6.2f} Hz, dome share {wd[j]:.2f}")
        room_ratio[want_dome].append(fm / f[j])
        f_out[j] = fm; zeta[j] = z / 100; measured[j] = True
# the dome of the grid is a little too big: shift the other dome modes by the same ratio
r_dome_fix = float(np.median(room_ratio[True])) / float(np.median(room_ratio[False]))
print('extra factor for dome modes', round(r_dome_fix, 4))
f_out[~measured] *= 1 + (r_dome_fix - 1) * wd[~measured]

# reverberation time per third-octave band (Chevalier report, seconds)
BANDS = [50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000]
RT_HALL = [23, 25, 31, 22, 16, 14, 11, 10, 10, 8.3, 7.4, 6.8, 6.3, 6.0, 5.4, 4.8, 4.6, 4.1, 3.7, 3.1, 2.7, 2.2, 1.8, 1.3, 1.0, 0.76, 0.65]
RT_DOME = [62, 54, 62, 40, 34, 28, 24, 21, 16, 12, 9.4, 8.2, 7.0, 5.9, 5.5, 4.8, 4.4, 4.0, 3.5, 3.1, 2.7, 2.2, 1.8, 1.4, 1.1, 0.81, 0.62]
lb = np.log(BANDS)
th = np.exp(np.interp(np.log(f_out), lb, np.log(RT_HALL)))
td = np.exp(np.interp(np.log(f_out), lb, np.log(RT_DOME)))
t60 = 1 / ((1 - wd) / th + wd / td)
m = measured
t60[m] = 6.9078 / (zeta[m] * 2 * np.pi * f_out[m])

order = np.argsort(f_out)
f_out, t60, wd, measured, v = f_out[order], t60[order], wd[order], measured[order], v[:, order]
sel = f_out <= FMAX
f_out, t60, wd, measured, v = f_out[sel], t60[sel], wd[sel], measured[sel], v[:, sel]
K = len(f_out)
print('exported modes', K, 'up to', round(float(f_out[-1]), 1), 'Hz')

# normalise: mean(psi^2) over the air volume = 1, then store as Int8 with one scale per mode
v = v.astype(np.float64)
v /= np.sqrt((v ** 2).mean(0, keepdims=True))
mx = np.abs(v).max(0)
q = np.round(v / mx * 127).astype(np.int8)        # [ncell, K]
# one row per mode; written in parts of 40 MB because GitHub refuses files over 100 MB
raw = q.T.copy().tobytes()
PART = 40 * 1024 * 1024
psi_parts = []
for i in range(0, len(raw), PART):
    name = 'modes_psi.%03d.bin' % (i // PART)
    open(os.path.join(out, name), 'wb').write(raw[i:i + PART])
    psi_parts.append(name)
cellmap = -np.ones(mask.shape, np.int32)
cellmap[mask] = np.arange(ncell, dtype=np.int32)
cellmap.tofile(os.path.join(out, 'cellmap.bin'))      # C order: index = (i*ny + j)*nz + k

meta = dict(
    cave='Sudama', lo=[float(x) for x in lo], h=h, shape=[int(s) for s in mask.shape], ncell=ncell, nmodes=K,
    volume=ncell * h ** 3, t_ref=T_REF, c_ref=float(C_REF), fmax=FMAX,
    dome=dict(cx=float(cx), cz=float(cz), r=r_dome, volume=float(dome.sum() * h ** 3)),
    hall=dict(volume=float((~dome).sum() * h ** 3)),
    freq=[round(float(x), 3) for x in f_out], t60=[round(float(x), 2) for x in t60],
    dome_share=[round(float(x), 3) for x in wd], measured=[bool(x) for x in measured],
    psi_scale=[float(x / 127) for x in mx],
    bands=BANDS, rt_hall=RT_HALL, rt_dome=RT_DOME, aperture_area=0.89 * 1.83, psi_parts=psi_parts,
)
json.dump(meta, open(os.path.join(out, 'meta.json'), 'w'))
print('written to', out)
