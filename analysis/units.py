"""Test for a common unit of length in the Barabar / Nagarjuni caves.

Method: Kendall's cosine quantogram.
  phi(q) = sqrt(2/N) * sum(cos(2*pi*x_i/q))
A high phi(q) means the lengths x_i sit close to whole multiples of q.
Significance: the same search on random data (each length changed by a
random factor), so the "we tried many q" effect is included.

Run:  python units.py
"""
import numpy as np

rng = np.random.default_rng(1)

# ---- plan (horizontal) dimensions, metres ------------------------------
# Laser scans: Lazime report (mm values), cross-checked with AGP report.
# Twin caves (Vapiyaka = Vadathika) are counted once.
LASER = {
    "Vapiyaka/Vadathika length": 5.143,   # 5.145 and 5.141
    "Vapiyaka/Vadathika width":  3.430,
    "Karan Chopar length":       10.220,
    "Karan Chopar width":        4.275,
    "Gopika length":             13.619,
    "Gopika width":              5.841,
    "Sudama hall length":        11.008,
    "Sudama hall width":         5.960,
    "Sudama total length":       16.940,  # AGP
    "Sudama dome diameter":      6.006,
}
# Older tape values (Falk, as printed in Balasubramaniam 2009, Table 1).
OLD = {
    "Lomas Rishi length":  10.16,
    "Lomas Rishi width":   6.00,
    "Visvamitra length":   4.27,
    "Visvamitra width":    2.54,
}
# ---- vertical dimensions (AGP / Lazime) --------------------------------
VERT = {
    "Vapiyaka sight line":   1.46,
    "Vapiyaka max height":   2.242,
    "Vapiyaka door height":  1.83,
    "Vadathika max height":  2.36,
    "Karan Chopar sight line": 1.858,
    "Karan Chopar max height": 3.355,
    "Gopika sight line":     1.83,
    "Gopika max height":     3.19,
    "Sudama sight line":     2.05,
    "Sudama max height":     4.14,
    "Sudama entrance height": 1.89,
    "Sudama inner door height": 1.83,
}

Q = np.arange(0.40, 2.5001, 0.0005)          # candidate units, metres


def phi(x, q=Q):
    x = np.asarray(x)[:, None]
    return np.sqrt(2.0 / len(x)) * np.cos(2 * np.pi * x / q).sum(axis=0)


def null_max(x, spread, n=20000):
    """Max of phi over Q for data with each length scaled by 1+U(-s, s)."""
    x = np.asarray(x)
    out = np.empty(n)
    for i in range(n):
        out[i] = phi(x * (1 + rng.uniform(-spread, spread, len(x)))).max()
    return out


def report(name, data):
    x = np.array(list(data.values()))
    f = phi(x)
    k = np.argmax(f)
    print(f"\n=== {name}: {len(x)} lengths")
    print(f"best unit q = {Q[k]:.4f} m, phi = {f[k]:.2f}")
    order = np.argsort(f)[::-1]
    peaks = []
    for j in order:                       # list separate peaks
        if all(abs(Q[j] - p) > 0.03 for p in peaks):
            peaks.append(Q[j])
        if len(peaks) == 4:
            break
    print("top peaks:", ", ".join(f"{p:.3f} m (phi {phi(x, np.array([p]))[0]:.2f})" for p in peaks))
    for s in (0.10, 0.20):
        nm = null_max(x, s)
        print(f"random data (+-{int(s*100)}%): chance of phi >= {f[k]:.2f} is {np.mean(nm >= f[k])*100:.2f}%"
              f"   (typical random best phi {np.median(nm):.2f})")
    return Q[k]


def fit(name, q, data):
    x = np.array(list(data.values()))
    n = np.round(x / q)
    r = x - n * q
    print(f"  {name:32s} q={q:.4f} m: rms miss {np.sqrt(np.mean(r**2))*100:5.1f} cm, "
          f"mean miss {r.mean()*100:+5.1f} cm, worst {np.abs(r).max()*100:4.1f} cm")
    return n, r


if __name__ == "__main__":
    q1 = report("Plan sizes, laser only", LASER)
    both = {**LASER, **OLD}
    q2 = report("Plan sizes, laser + older tape values", both)

    # least-squares unit for fixed whole counts
    x = np.array(list(LASER.values()))
    n = np.round(x / q1)
    q_ls = (n * x).sum() / (n * n).sum()
    print(f"\nLeast-squares unit (laser, counts fixed): {q_ls:.4f} m  -> double unit {2*q_ls:.4f} m, "
          f"1/48 = {q_ls/48*1000:.2f} mm")
    # bootstrap error of the unit
    bs = []
    for _ in range(5000):
        i = rng.integers(0, len(x), len(x))
        bs.append((n[i] * x[i]).sum() / (n[i] * n[i]).sum())
    print(f"bootstrap spread of the unit: +-{np.std(bs)*1000:.1f} mm")

    print("\nHow well do the proposed units fit the laser plan sizes?")
    cands = {
        "this fit": q_ls,
        "Falk 'Ashokan yard' 0.855": 0.855,
        "Balasubramaniam 48 x 17.63 mm": 0.84624,
        "Lazime squares 1.715 / 2": 0.8575,
        "1.83 m (door height) as unit": 1.83,
        "1.83 / 2": 0.915,
    }
    for k, q in cands.items():
        fit(k, q, LASER)

    print(f"\nCounts with q = {q_ls:.4f} m:")
    for k, v in both.items():
        c = v / q_ls
        print(f"  {k:30s} {v:7.3f} m = {c:6.2f} units  (nearest {round(c):2d}, miss {100*(v-round(c)*q_ls):+5.1f} cm)")

    # out-of-sample: Gopika length was not known to Falk / Balasubramaniam
    xo = np.array([v for k, v in LASER.items() if not k.startswith("Gopika length")])
    no = np.round(xo / q_ls)
    qo = (no * xo).sum() / (no * no).sum()
    g = LASER["Gopika length"]
    print(f"\nUnit fitted without Gopika length: {qo:.4f} m. Gopika length = {g/qo:.2f} units "
          f"(miss {100*(g-round(g/qo)*qo):+.1f} cm from {round(g/qo)}).")

    report("Vertical sizes (heights)", VERT)
    print("\nHeights in the plan unit:")
    for k, v in VERT.items():
        print(f"  {k:28s} {v:5.3f} m = {v/q_ls:5.2f} units = {v/(q_ls/48):6.1f} small parts (1/48)")
