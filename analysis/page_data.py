"""Collect the numbers for the charts of index.html and write them into the page.

The page keeps its data inline, between the markers
<script type="application/json" id="data"> ... </script>.

Run:  python analysis/page_data.py
"""
import json, os, re
import numpy as np
import units, absorption, sun

HERE = os.path.dirname(os.path.abspath(__file__))
PAGE = os.path.join(HERE, "..", "index.html")
out = {}

# --- unit of length ---------------------------------------------------
x = np.array(list(units.LASER.values()))
n = np.round(x / 0.849)
q = float((n * x).sum() / (n * n).sum())
rows = []
for src, d in (("laser", units.LASER), ("tape", units.OLD)):
    for k, v in d.items():
        c = v / q
        rows.append(dict(name=k, m=v, units=round(c, 3), count=int(round(c)),
                         miss_cm=round(100 * (v - round(c) * q), 1), source=src))
out["unit"] = dict(q=round(q, 4), rows=rows)
qq = np.arange(0.40, 2.5001, 0.004)
units.rng = np.random.default_rng(1)
null = units.null_max(x, 0.15, 5000)
out["quantogram"] = dict(q=[round(float(v), 3) for v in qq],
                         phi=[round(float(v), 3) for v in units.phi(x, qq)],
                         level99=round(float(np.quantile(null, 0.99)), 2),
                         peak_q=round(float(units.Q[np.argmax(units.phi(x))]), 3),
                         peak_phi=round(float(units.phi(x).max()), 2))

# --- what takes the sound away -----------------------------------------
A = 0.161 * absorption.V[None, :] / absorption.TR
m = absorption.air_m(absorption.F)
loss = []
for i, f in enumerate(absorption.F):
    if f < 630 or f > 6300:
        continue
    air = np.mean(4 * m[i] * absorption.V / A[i])
    door = np.mean(absorption.SD / A[i])
    loss.append(dict(f=int(f), air=round(100 * float(air), 1), door=round(100 * float(door), 1),
                     walls=round(100 * float(1 - air - door), 1)))
out["loss"] = loss

# --- sun in the doors ----------------------------------------------------
hours = np.arange(4, 20, 1 / 60)
doors = []
for name, A_, err, w, h, d in sun.DOORS:
    days = np.array([(sun.lit(A_, w, h, d, day, hours)[0] > 0.05).sum() / 60.0 for day in range(365)])
    on = days > 0
    segs, start = [], None
    for day in range(365):
        if on[day] and start is None:
            start = day
        if (not on[day] or day == 364) and start is not None:
            end = day if on[day] else day - 1
            segs.append([start, end]); start = None
    doors.append(dict(name=name, az=A_, err=err, segments=segs, days=int(on.sum()),
                      max_hours=round(float(days.max()), 1),
                      dates=[[sun.date_of(a), sun.date_of(b)] for a, b in segs]))
out["sun"] = doors

s = open(PAGE, encoding="utf-8").read()
s2, k = re.subn(r'(<script type="application/json" id="data">).*?(</script>)',
                lambda mo: mo.group(1) + json.dumps(out, separators=(",", ":")) + mo.group(2), s, flags=re.S)
assert k == 1, "data marker not found in index.html"
open(PAGE, "w", encoding="utf-8").write(s2)
print("unit", out["unit"]["q"], "peak", out["quantogram"]["peak_q"], out["quantogram"]["peak_phi"], "99% level", out["quantogram"]["level99"])
for r in loss: print(r)
for r in doors: print(r["name"], r["days"], r["dates"], r["max_hours"])
