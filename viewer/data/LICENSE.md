# Licence of the cave data

The files in this folder are made from the 3D scan **"Sudama"** by **Benjamin Biard (dbscans)**,
published on Sketchfab under the licence **CC BY-NC-SA 4.0**:
https://sketchfab.com/3d-models/none-ba8533c124aa44f7a73a8b3bc42fd05b

Changes made to the original scan:

- `mesh_*.bin`, `mesh.json`, `texture.jpg`: the mesh was rotated to line up with the walls,
  stored in a compact binary form, and the texture was reduced to 4096 px.
- `cellmap.bin`, `modes_psi.*.bin`, `meta.json`: the air volume inside the scan was turned into
  a grid of 12.5 cm cubes, and 645 resonances up to 250 Hz were computed on it. Eighteen of them
  were set to the frequencies and decay values measured by Marc Chevalier (acoustic report for
  Jayan Films, 2023).

Because the original licence is "ShareAlike", these files carry the same licence:
**Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International**
(https://creativecommons.org/licenses/by-nc-sa/4.0/).

You may share and adapt them for non-commercial use if you name Benjamin Biard as the author
of the scan, link to the licence, say what you changed, and share your version under the same licence.
