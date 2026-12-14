"""Export a cave OBJ (Scaniverse) to compact binary files for the web viewer.
The mesh is rotated to the wall-aligned frame used by the acoustic grid.
usage: export_mesh.py <models_root> <model> <out_dir>"""
import sys, os, json
import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
from load import load, orient

root, model, out = sys.argv[1:4]
vs, vts, fa = [], [], []
with open(os.path.join(root, model, 'Scaniverse', 'Scaniverse.obj')) as f:
    for line in f:
        if line.startswith('v '):
            a = line.split()
            vs.append((float(a[1]), float(a[2]), float(a[3])))
        elif line.startswith('vt '):
            a = line.split()
            vts.append((float(a[1]), float(a[2])))
        elif line.startswith('f '):
            for t in line.split()[1:4]:
                p = t.split('/')
                fa.append((int(p[0]) - 1, int(p[1]) - 1 if len(p) > 1 and p[1] else 0))
V = np.array(vs)
VT = np.array(vts) if vts else np.zeros((1, 2))
FA = np.array(fa)
Vl, F = load(root, model)
R, th = orient(Vl, F)
Vr = V @ R.T
# one output vertex per (position, uv) pair
key = FA[:, 0].astype(np.int64) * (len(VT) + 1) + FA[:, 1]
uniq, first, inv = np.unique(key, return_index=True, return_inverse=True)
pos = Vr[FA[first, 0]].astype(np.float32)
uv = VT[FA[first, 1]].astype(np.float32)
index = inv.astype(np.uint32)
pos.tofile(os.path.join(out, 'mesh_pos.bin'))
uv.tofile(os.path.join(out, 'mesh_uv.bin'))
index.tofile(os.path.join(out, 'mesh_idx.bin'))
json.dump(dict(nvert=int(len(pos)), ntri=int(len(index) // 3),
               bbox=[pos.min(0).tolist(), pos.max(0).tolist()]),
          open(os.path.join(out, 'mesh.json'), 'w'))
print('verts', len(pos), 'tris', len(index) // 3, 'uv range', uv.min(0), uv.max(0))
