"""Export a cave OBJ (Scaniverse) to compact v2 binary files for the web viewer.
The mesh is rotated to the wall-aligned frame used by the acoustic grid.
usage: export_mesh.py <models_root> <model> <out_dir>"""
import sys, os, glob, json, gzip
import numpy as np
from PIL import Image

sys.path.insert(0, os.path.dirname(__file__))
from load import load, orient


def quantize_u16(arr):
    lo = arr.min(0).astype(np.float64)
    hi = arr.max(0).astype(np.float64)
    span = np.where(hi > lo, hi - lo, 1.0)
    q = np.clip(np.round((arr.astype(np.float64) - lo) / span * 65535.0), 0, 65535).astype('<u2')
    return q, [lo.tolist(), hi.tolist()]


def main():
    root, model, out = sys.argv[1:4]
    scan_dir = os.path.join(root, model, 'Scaniverse')
    vs, vts, fa = [], [], []
    with open(os.path.join(scan_dir, 'Scaniverse.obj')) as f:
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
    index = inv.astype('<u4')

    pos_q, bbox = quantize_u16(pos)
    uv_q, uv_bbox = quantize_u16(uv)

    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, 'mesh_pos.u16.binz'), 'wb') as fp:
        fp.write(gzip.compress(pos_q.tobytes(), compresslevel=9))
    with open(os.path.join(out, 'mesh_uv.u16.binz'), 'wb') as fp:
        fp.write(gzip.compress(uv_q.tobytes(), compresslevel=9))
    with open(os.path.join(out, 'mesh_idx.u32.binz'), 'wb') as fp:
        fp.write(gzip.compress(index.tobytes(), compresslevel=9))

    # Resize scan texture to 2048x2048 progressive JPEG if present
    tex_candidates = sorted(
        glob.glob(os.path.join(scan_dir, '*.jpg'))
        + glob.glob(os.path.join(scan_dir, '*.jpeg'))
        + glob.glob(os.path.join(scan_dir, '*.png'))
    )
    if tex_candidates:
        img = Image.open(tex_candidates[0]).convert('RGB')
        img = img.resize((2048, 2048), Image.Resampling.LANCZOS)
        img.save(os.path.join(out, 'texture.jpg'), format='JPEG', quality=75, optimize=True, progressive=True)

    mesh_meta = dict(
        nvert=int(len(pos)),
        ntri=int(len(index) // 3),
        bbox=bbox,
        uv_bbox=uv_bbox,
        pos_file='mesh_pos.u16.binz',
        uv_file='mesh_uv.u16.binz',
        idx_file='mesh_idx.u32.binz',
        tex_file='texture.jpg',
    )
    meta_path = os.path.join(out, 'meta.json')
    meta = json.load(open(meta_path)) if os.path.exists(meta_path) else {}
    meta['mesh'] = mesh_meta
    with open(meta_path, 'w') as fp:
        json.dump(meta, fp, separators=(',', ':'))
    print('verts', len(pos), 'tris', len(index) // 3, 'uv range', uv.min(0), uv.max(0))


if __name__ == '__main__':
    main()
