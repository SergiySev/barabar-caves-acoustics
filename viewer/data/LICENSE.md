# Licence of the cave data

The files in this folder are made from the 3D scan **"Sudama"** by **Benjamin Biard (dbscans)**,
published on Sketchfab under the licence **CC BY-NC-SA 4.0**:
https://sketchfab.com/3d-models/none-ba8533c124aa44f7a73a8b3bc42fd05b

Changes made to the original scan:

- `mesh_pos.u16.binz`, `mesh_uv.u16.binz`, `mesh_idx.u32.binz`, `texture.jpg`: the mesh was rotated
  to line up with the walls, quantized and gzip-compressed in a compact binary form, and the
  texture was reduced to a 2048 px progressive JPEG.
- `cellmap.mask.binz`, `modes_psi.t0.binz`–`modes_psi.t2.binz`, `meta.json`: the air volume inside
  the scan was turned into a grid of 12.5 cm cubes (with dead-end entrance crevices pruned), and
  644 clean resonances up to 250 Hz were computed on it, downsampled 2× to a 25 cm export grid
  (20,320 air cells) and stored as a gzipped 1-bit occupancy mask plus three frequency-tiered
  1D-delta Int8 files (~10.6 MB total). Nineteen of them were set to the frequencies and decay
  values measured by Marc Chevalier (acoustic report for Jayan Films, 2023).

Because the original licence is "ShareAlike", these files carry the same licence:
**Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International**
(https://creativecommons.org/licenses/by-nc-sa/4.0/).

You may share and adapt them for non-commercial use if you name Benjamin Biard as the author
of the scan, link to the licence, say what you changed, and share your version under the same licence.
