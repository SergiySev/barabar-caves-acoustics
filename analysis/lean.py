"""Does the 3-degree inward lean of the long walls change the sound?

Test on the cross-section of Karan Chopar (laser sizes): floor width 4.275 m,
walls up to the "sight line" at 1.86 m, round vault, top at 3.343 m, length 10.22 m.
Two versions: walls leaning 2.7 degrees (as built) and vertical walls.

1) Resonances: 2-D finite-difference solve on the cross-section, then
   f = c/2pi * sqrt(k_cross^2 + (p*pi/L)^2).
2) Echo between the long walls: follow a horizontal ray.

Run:  python lean.py
"""
import numpy as np
import scipy.sparse as sp
from scipy.sparse.linalg import eigsh

C = 344.2
W, HW, HT, L = 4.275, 1.86, 3.343, 10.22


def section(lean_deg, h=0.02):
    """Boolean mask of the cross-section. x across, y up."""
    t = np.tan(np.radians(lean_deg))
    half_top = W / 2 - HW * t                       # half width at the sight line
    # vault: circle through the two wall tops and the apex
    rise = HT - HW
    R = (half_top ** 2 + rise ** 2) / (2 * rise)
    yc = HT - R
    x = np.arange(-W / 2 + h / 2, W / 2, h)
    y = np.arange(h / 2, HT, h)
    X, Y = np.meshgrid(x, y, indexing="ij")
    wall = (np.abs(X) < W / 2 - Y * t) & (Y <= HW)
    vault = (Y > HW) & (X ** 2 + (Y - yc) ** 2 < R ** 2)
    return wall | vault, h


def modes(mask, h, k=9):
    idx = -np.ones(mask.shape, int)
    idx[mask] = np.arange(mask.sum())
    n = int(mask.sum())
    rows, cols, vals = [], [], []
    diag = np.zeros(n)
    for ax in (0, 1):
        a = np.take(mask, range(0, mask.shape[ax] - 1), axis=ax) & np.take(mask, range(1, mask.shape[ax]), axis=ax)
        i = np.take(idx, range(0, mask.shape[ax] - 1), axis=ax)[a]
        j = np.take(idx, range(1, mask.shape[ax]), axis=ax)[a]
        rows += [i, j]; cols += [j, i]; vals += [-np.ones(len(i))] * 2
        np.add.at(diag, i, 1); np.add.at(diag, j, 1)
    A = sp.coo_matrix((np.concatenate(vals), (np.concatenate(rows), np.concatenate(cols))), shape=(n, n)).tocsr()
    A = (A + sp.diags(diag)) / h ** 2
    w, _ = eigsh(A, k=k, sigma=-0.01, which="LM")
    return np.sqrt(np.clip(np.sort(w), 0, None)), n * h * h


def ray(lean_deg, width, start_h=1.5):
    """Wall hits of a ray that starts level, in the middle, before it reaches the floor."""
    t = np.radians(lean_deg)
    if t == 0:
        return np.inf, np.inf
    y, ang, hits, path = start_h, 0.0, 0, width / 2
    while hits < 1000:
        hits += 1
        ang += 2 * t                                # each wall turns the ray down by twice the lean
        drop = width * np.tan(ang)
        if y - drop <= 0:
            path += y / np.sin(ang)
            return hits, path / C * 1000
        y -= drop
        path += width / np.cos(ang)
    return hits, path / C * 1000


if __name__ == "__main__":
    res = {}
    for name, lean in (("vertical walls", 0.0), ("leaning 2.7 deg", 2.7)):
        m, h = section(lean)
        k, area = modes(m, h)
        res[name] = (k, area)
        print(f"{name}: section area {area:.2f} m2, volume {area*L:.1f} m3")
    kv, kl = res["vertical walls"][0], res["leaning 2.7 deg"][0]
    print("\nLowest resonances [Hz]   vertical   leaning   change")
    rows = []
    for q in range(4):                               # cross-section mode number (0 = flat)
        for p in range(0, 5):
            if p == 0 and q == 0:
                continue
            fv = C / (2 * np.pi) * np.hypot(kv[q], p * np.pi / L)
            fl = C / (2 * np.pi) * np.hypot(kl[q], p * np.pi / L)
            rows.append((fv, fl, p, q))
    for fv, fl, p, q in sorted(rows)[:12]:
        print(f"  length order {p}, section mode {q}:   {fv:6.2f}    {fl:6.2f}   {100*(fl/fv-1):+5.2f} %")

    print("\nEcho of a level ray between two facing walls (start 1.5 m above the floor):")
    for name, lean, width in (("long walls, vertical", 0.0, W), ("long walls, lean 2.7 deg", 2.7, W),
                              ("end walls, lean 1.0 deg", 1.0, L), ("end walls, vertical", 0.0, L)):
        hits, ms = ray(lean, width)
        print(f"  {name:26s}: " + ("never leaves (flutter echo possible)" if hits == np.inf
                                    else f"reaches the floor after {hits} wall hits, {ms:.0f} ms"))
