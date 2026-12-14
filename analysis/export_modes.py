"""Calibrate the computed Sudama modes with the Chevalier measurements and export them
in compact v2 format for the web viewer.
usage: export_modes.py <sud_modes.npz> <out_dir> [fmax]

Input: output of sudama_modes.py (mode frequencies at c = 346.5 m/s and mode shapes on a voxel grid).
Output:
  - meta.json (v2 metadata; merges existing `mesh` block if present)
  - cellmap.mask.binz (gzipped 1-bit LSB-first occupancy mask in C-order, 2x downsampled grid)
  - modes_psi.t0.binz (<=100 Hz), t1.binz (100–150 Hz), t2.binz (>150 Hz):
    gzipped Int8 1D-delta per mode row
"""
import sys, os, json, gzip
import numpy as np
import scipy.ndimage as ndi
from scipy.optimize import linear_sum_assignment

sys.path.insert(0, os.path.dirname(__file__))
from modes import prune_crevices


def pack_mask_bitmask(mask):
    """Pack a 3D bool mask in C-order into LSB-first bytes."""
    flat = np.ascontiguousarray(mask, dtype=np.uint8).ravel()
    return np.packbits(flat, bitorder='little').tobytes()


def encode_delta1d_int8(q_rows):
    """Wraparound 1D-delta encode each row of a 2D Int8 array [K, ncell]."""
    u = q_rows.view(np.uint8)
    d = np.empty_like(u)
    d[:, 0] = u[:, 0]
    d[:, 1:] = (u[:, 1:] - u[:, :-1]) & 0xFF
    return d.view(np.int8).tobytes()


def compute_aperture_pos(mask, lo, h, cx, cz, r_dome):
    """Find the geometric center of the inner doorway passage between hall and dome."""
    ii, jj, kk = np.nonzero(mask)
    X = lo[0] + (ii + 0.5) * h
    Z = lo[2] + (kk + 0.5) * h
    in_dome = ((X - cx) ** 2 + (Z - cz) ** 2) < r_dome ** 2
    dome3 = np.zeros(mask.shape, bool)
    dome3[ii, jj, kk] = in_dome
    hall3 = mask & ~dome3
    struct6 = ndi.generate_binary_structure(3, 1)
    door = (dome3 & ndi.binary_dilation(hall3, structure=struct6)) | (
        hall3 & ndi.binary_dilation(dome3, structure=struct6)
    )
    di, dj, dk = np.nonzero(door)
    return [
        round(float(lo[0] + (di.mean() + 0.5) * h), 3),
        round(float(lo[1] + (dj.mean() + 0.5) * h), 3),
        round(float(lo[2] + (dk.mean() + 0.5) * h), 3),
    ]


def downsample_2x(mask, v_fine, h):
    """2x spatial block-majority downsampling (preserves `lo` exactly with `h_out = 2*h`)."""
    nx, ny, nz = mask.shape
    cx_n, cy_n, cz_n = nx // 2, ny // 2, nz // 2
    m_trim = mask[: 2 * cx_n, : 2 * cy_n, : 2 * cz_n]
    blk = m_trim.reshape(cx_n, 2, cy_n, 2, cz_n, 2)
    cnt = blk.sum(axis=(1, 3, 5))
    cmask = cnt >= 4
    struct6 = ndi.generate_binary_structure(3, 1)
    lab, n = ndi.label(cmask, structure=struct6)
    if n > 0:
        sizes = np.bincount(lab.ravel())
        sizes[0] = 0
        cmask = lab == int(np.argmax(sizes))
    nc_coarse = int(cmask.sum())
    K = v_fine.shape[1]
    v_coarse = np.empty((nc_coarse, K), dtype=np.float64)
    full3 = np.zeros(mask.shape, dtype=np.float64)
    inv_cnt = np.zeros_like(cnt, dtype=np.float64)
    inv_cnt[cmask] = 1.0 / cnt[cmask]
    for k in range(K):
        full3.fill(0.0)
        full3[mask] = v_fine[:, k]
        s = full3[: 2 * cx_n, : 2 * cy_n, : 2 * cz_n].reshape(cx_n, 2, cy_n, 2, cz_n, 2).sum(axis=(1, 3, 5))
        v_coarse[:, k] = s[cmask] * inv_cnt[cmask]
    return cmask, v_coarse, h * 2.0


def main():
    src, out = sys.argv[1], sys.argv[2]
    FMAX = float(sys.argv[3]) if len(sys.argv) > 3 else 250.0
    C_CALC = 346.5          # speed of sound used in the calculation
    T_REF = 21.5            # deg C, temperature estimated in the Chevalier report
    C_REF = 20.05 * np.sqrt(273.15 + T_REF)

    d = np.load(src)
    f, v, raw_mask, lo, h = d['f'], d['v'], d['mask'], d['lo'], float(d['h'])

    # Prune dead-end wall crevices (e.g. z < -3.0 entrance slot) if present in input
    mask = prune_crevices(raw_mask)
    if mask.sum() != raw_mask.sum():
        # Remap mode vectors onto pruned mask and drop crevice-trapped modes (>25% energy in pruned cells)
        keep_cells = mask[raw_mask]
        e_all = (v.astype(np.float64) ** 2).sum(0)
        e_rem = (v[~keep_cells].astype(np.float64) ** 2).sum(0)
        good_modes = (e_rem / np.maximum(e_all, 1e-30)) < 0.25
        print(f'pruned {int(raw_mask.sum() - mask.sum())} crevice cells, dropped {int((~good_modes).sum())} crevice-trapped modes')
        f = f[good_modes]
        v = v[keep_cells][:, good_modes]

    ncell_fine = int(mask.sum())
    vol_fine = ncell_fine * h ** 3
    print('modes', len(f), 'fine cells', ncell_fine, 'h', h, 'volume', round(vol_fine, 3))

    # fine cell centres for accurate dome/hall volumes and mode energy shares
    ii, jj, kk = np.nonzero(mask)
    X = lo[0] + (ii + 0.5) * h
    Z = lo[2] + (kk + 0.5) * h

    # dome region: round room on the +x side
    far = X > 5.0
    cx, cz = float(X[far].mean()), float(Z[far].mean())
    r_dome = 3.2
    dome = (X - cx) ** 2 + (Z - cz) ** 2 < r_dome ** 2
    vol_dome = float(dome.sum() * h ** 3)
    vol_hall = float((~dome).sum() * h ** 3)
    print('dome centre', round(cx, 2), round(cz, 2), 'dome volume', round(vol_dome, 2), 'hall volume', round(vol_hall, 2))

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
    # Dome threshold 0.12 allows hybrid hall/dome modes like 62.6 Hz (dome_share ~0.16) to pin cleanly.
    for lst, want_dome in ((MEAS_DOME, True), (MEAS_HALL, False)):
        name = 'dome' if want_dome else 'hall'
        cand = [j for j in range(len(f)) if j not in used and f[j] < 90 and ((wd[j] >= 0.12) if want_dome else (wd[j] < 0.5))]
        cost = np.full((len(lst), len(cand) + len(lst)), 2.0)
        for a, (fm, z) in enumerate(lst):
            for b, j in enumerate(cand):
                dfm = abs(f[j] - fm)
                cost[a, b] = dfm if dfm < 1.5 else 1e3
        rows, cols = linear_sum_assignment(cost)
        for a, b in zip(rows, cols):
            fm, z = lst[a]
            if b >= len(cand):
                print(f"  measured {fm:5.1f} Hz ({name}): no clear match, not pinned")
                continue
            j = cand[b]
            used.add(j)
            print(f"  measured {fm:5.1f} Hz ({name}) <- calculated {f[j]:6.2f} Hz, dome share {wd[j]:.2f}")
            room_ratio[want_dome].append(fm / f[j])
            f_out[j] = fm
            zeta[j] = z / 100
            measured[j] = True
    # the dome of the grid is a little too big: shift the other dome modes by the same ratio
    r_dome_fix = float(np.median(room_ratio[True])) / float(np.median(room_ratio[False]))
    print('extra factor for dome modes', round(r_dome_fix, 4))
    f_out[~measured] *= 1 + (r_dome_fix - 1) * wd[~measured]

    # reverberation time per third-octave band (Chevalier report, seconds; aligned with absorption.py)
    BANDS = [50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000]
    RT_HALL = [23, 25, 31, 22, 16, 14, 11, 10, 10, 8.0, 7.4, 6.8, 6.3, 6.0, 5.4, 4.8, 4.6, 4.1, 3.7, 3.1, 2.7, 2.2, 1.8, 1.3, 1.0, 0.76, 0.65]
    RT_DOME = [62, 54, 62, 40, 34, 28, 24, 21, 16, 12, 9.4, 8.2, 7.0, 5.9, 5.5, 4.8, 4.4, 4.0, 3.5, 3.1, 2.7, 2.2, 1.8, 1.4, 1.1, 0.81, 0.62]
    # Third-octave RT_DOME has a 62 s tail peak at 80 Hz while measured dome modes at 67–75 Hz decay
    # in 19–27 s and the 100 Hz band is 40 s. Smooth the <100 Hz dome modal envelope for unmeasured modes
    # so unmeasured 80 Hz dome modes do not jump above every measured mode in the cave.
    RT_DOME_MODAL = [46, 42, 35] + RT_DOME[3:]
    lb = np.log(BANDS)
    th = np.exp(np.interp(np.log(f_out), lb, np.log(RT_HALL)))
    td = np.exp(np.interp(np.log(f_out), lb, np.log(RT_DOME_MODAL)))
    t60 = 1 / ((1 - wd) / th + wd / td)
    m_meas = measured
    t60[m_meas] = 6.9078 / (zeta[m_meas] * 2 * np.pi * f_out[m_meas])

    order = np.argsort(f_out)
    f_out, t60, wd, measured, v = f_out[order], t60[order], wd[order], measured[order], v[:, order]
    sel = f_out <= FMAX
    f_out, t60, wd, measured, v = f_out[sel], t60[sel], wd[sel], measured[sel], v[:, sel]
    K = len(f_out)
    print('exported modes', K, 'measured', int(measured.sum()), 'up to', round(float(f_out[-1]), 1), 'Hz')

    aperture_pos = compute_aperture_pos(mask, lo, h, cx, cz, r_dome)

    # 2x spatial downsampling for compact viewer asset (h = 0.25 m)
    cmask, v_coarse, h_out = downsample_2x(mask, v, h)
    ncell = int(cmask.sum())

    # normalise: mean(psi^2) over the air volume = 1; soft-clip any outlier crest > 20
    v_coarse /= np.sqrt((v_coarse ** 2).mean(0, keepdims=True))
    v_coarse = np.clip(v_coarse, -20.0, 20.0)
    v_coarse /= np.sqrt((v_coarse ** 2).mean(0, keepdims=True))
    mx = np.abs(v_coarse).max(0)
    q = np.round(v_coarse / mx * 127).astype(np.int8)      # [ncell, K]
    q_rows = np.ascontiguousarray(q.T)                     # [K, ncell]

    os.makedirs(out, exist_ok=True)
    # 1-bit occupancy mask (gzipped)
    mask_bytes = gzip.compress(pack_mask_bitmask(cmask), compresslevel=9)
    with open(os.path.join(out, 'cellmap.mask.binz'), 'wb') as fp:
        fp.write(mask_bytes)

    # Mode-aligned frequency tiers (Int8 1D-delta, gzipped)
    t0_end = int(np.searchsorted(f_out, 100.0, side='right'))
    t1_end = int(np.searchsorted(f_out, 150.0, side='right'))
    tier_defs = [
        ('modes_psi.t0.binz', 0, t0_end),
        ('modes_psi.t1.binz', t0_end, t1_end),
        ('modes_psi.t2.binz', t1_end, K),
    ]
    psi_tiers = []
    for fname, start, end in tier_defs:
        raw_delta = encode_delta1d_int8(q_rows[start:end])
        gz = gzip.compress(raw_delta, compresslevel=9)
        with open(os.path.join(out, fname), 'wb') as fp:
            fp.write(gz)
        psi_tiers.append(dict(
            file=fname,
            start=int(start),
            count=int(end - start),
            fmax=round(float(f_out[end - 1]), 3) if end > start else 0.0,
            bytes=len(gz),
        ))

    meta_path = os.path.join(out, 'meta.json')
    existing_mesh = None
    if os.path.exists(meta_path):
        try:
            existing_mesh = json.load(open(meta_path)).get('mesh')
        except Exception:
            existing_mesh = None

    meta = dict(
        version=2,
        cave='Sudama',
        lo=[float(x) for x in lo],
        h=float(h_out),
        shape=[int(s) for s in cmask.shape],
        ncell=ncell,
        nmodes=K,
        volume=float(vol_fine),
        t_ref=T_REF,
        c_ref=float(C_REF),
        fmax=FMAX,
        dome=dict(cx=cx, cz=cz, r=r_dome, volume=vol_dome),
        hall=dict(volume=vol_hall),
        freq=[round(float(x), 3) for x in f_out],
        t60=[round(float(x), 2) for x in t60],
        dome_share=[round(float(x), 3) for x in wd],
        measured=[bool(x) for x in measured],
        psi_scale=[float(x / 127) for x in mx],
        bands=BANDS,
        rt_hall=RT_HALL,
        rt_dome=RT_DOME,
        aperture_area=1.45,
        cellmap_mask='cellmap.mask.binz',
        psi_encoding='int8_delta1d_gz',
        psi_tiers=psi_tiers,
        geometry=dict(aperture_pos=aperture_pos),
    )
    if existing_mesh is not None:
        meta['mesh'] = existing_mesh
    with open(meta_path, 'w') as fp:
        json.dump(meta, fp, separators=(',', ':'))
    print('written v2 modes to', out, 'tiers:', psi_tiers)


if __name__ == '__main__':
    main()
