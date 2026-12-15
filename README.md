# Barabar caves: what the measurements say

An independent re-check of the published measurements of the Barabar and Nagarjuni
rock-cut caves in Bihar, India (3rd century BCE).

The caves are famous for mirror-polished granite walls and a very long echo.
This project asks simple questions and answers them with numbers:

- Does the shape explain the sound?
- Is the shared resonance at 34.4 Hz a sign of acoustic tuning?
- Did the builders use one unit of length?
- Why do the walls lean by 3 degrees?
- Was the long echo wanted?
- Do the doors face the sun?

[![The 3D sound model of the Sudama cave](assets/viewer-preview.jpg)](https://sergiysev.github.io/barabar-caves-acoustics/viewer/)

## Read it online

- **Findings:** <https://sergiysev.github.io/barabar-caves-acoustics/>
- **3D sound model of Sudama:** <https://sergiysev.github.io/barabar-caves-acoustics/viewer/>

## What is here

| Path | What it is |
|---|---|
| [`index.html`](index.html) | **The findings.** One page with text, tables and charts. Start here. |
| [`viewer/`](viewer/) | An interactive 3D sound model of the Sudama cave. Move the sound source and the listener, sing, clap, or use your microphone. |
| [`analysis/`](analysis/) | The Python scripts behind every number. |
| [`plugin/`](plugin/) | A reverb plugin for music software (macOS, AU and VST3) with the echo of Sudama. |

## Main results

- **The sound is explained by the shape.** Resonances computed from phone 3D scans match the measured ones within 0.1 to 0.6 Hz.
- **The shared 34.4 Hz comes from a shared unit of length**, not from tuning. Twin caves with the same plan sound different.
- **All plan sizes are whole multiples of 0.849 m.** Laser data confirm a unit found earlier by H. Falk and R. Balasubramaniam.
- **Every door is the same**: about 1.83 m high and 0.87 m wide at the sill.
- **The lean of the walls copies a timber hut.** J. Fergusson predicted it in 1880.
- **The long ring was most likely not designed.** Dense rock, a closed shape and a small door give it. The polish adds little.
- **The doors do not face sunrise or sunset** on any day of the year.

The findings page also lists what is still open and what went wrong on the way.

## How to open it on your own computer

The pages load data files, so they need a small local web server. From the repository folder:

```bash
python3 -m http.server 8765
```

Then open <http://localhost:8765/> for the findings and <http://localhost:8765/viewer/> for the sound model.

The sound model loads about 10.6 MB of compact data in total (~2.6 MB on initial load to unlock the 3D scene and all resonances up to 100 Hz, then streaming 100–250 Hz in the background). Use headphones or speakers with good bass. Most of what happens is below 100 Hz.

## How to repeat the calculations

You need Python 3.10 or newer.

```bash
pip install -r requirements.txt
```

These scripts need no extra data. Their input numbers are inside the files:

| Script | What it does |
|---|---|
| `analysis/units.py` | Tests for a common unit of length (cosine quantogram and random trials). |
| `analysis/coincidence.py` | Tests how often caves share a resonance by chance. |
| `analysis/absorption.py` | Splits the measured sound loss into walls, door and air. |
| `analysis/lean.py` | Tests what the wall lean does to the sound. |
| `analysis/sun.py` | Computes when sunlight passes through each door. |
| `analysis/page_data.py` | Writes the chart data into `index.html`. |
| `analysis/satellite.html` | Shows the satellite image of the rock, north up. Click two points to get an azimuth. |

These scripts need the 3D scans (see the next section). `<scans>` is the folder with the unpacked models:

| Script | What it does |
|---|---|
| `analysis/walls.py <scans> <out>` | Turns each scan so that the walls line up with the axes. Run this first. |
| `analysis/measure.py <scans>` | Measures room sizes and wall lean. |
| `analysis/doors.py <scans>` | Measures the doors. |
| `analysis/run_modes.py <scans> 0.1` | Computes the lowest resonances of every cave, door closed and door open. |
| `analysis/sudama_modes.py <scans> 0.125 1150 modes.npz loose` | Computes 1150 resonances of Sudama. Needs about 16 GB of memory. |
| `analysis/export_mesh.py <scans> sudama viewer/data` | Writes the compact quantized mesh, 2048 px texture, and mesh metadata for the sound model. |
| `analysis/export_modes.py modes.npz viewer/data` | Tunes the resonances to the measured ones and writes the compact v2 tiered mode files for the sound model. |

## Data that is not in this repository

- **The 3D scans.** They were made by Benjamin Biard and are on Sketchfab under CC BY-NC-SA 4.0:
  [Sudama](https://sketchfab.com/3d-models/none-ba8533c124aa44f7a73a8b3bc42fd05b),
  [Karan Chopar](https://sketchfab.com/3d-models/none-62870c07045b4109b240ccbdfa9d3031),
  [Gopika](https://sketchfab.com/3d-models/none-53e4e9a5b23c4e05bce4d9737716abc9),
  [Vapiyaka & Vadathika](https://sketchfab.com/3d-models/none-593336c4e30f46838949c180b7e6602c),
  [Visvazopri](https://sketchfab.com/3d-models/none-e9300033ec4e4227a25c2c12783090c0).
  Download the OBJ version and unpack each one to `<scans>/<name>/Scaniverse/Scaniverse.obj`,
  with the names `sudama`, `karan-chopar`, `gopika`, `vapiyaka-vadathika`, `visvazopri`.
- **The measurement reports** made for the film project BAM (Jayan Films): geometry, surveying, acoustics,
  stone cutting and roughness. They are sold by the film makers. Only single numbers from them are quoted here.

Two things made from a scan are stored here: the reduced mesh of Sudama with the resonances computed from it,
in `viewer/data/`, and the echo files computed from these, in `plugin/resources/`. They keep the licence of the scan.

## Limits

- No field work was done. Everything rests on measurements by other people.
- The scripts and the text were written with the help of Claude, an AI model by Anthropic.
  No independent expert has checked them. Please treat the results as a careful amateur study.
- The sound model is exact only below 250 Hz. Above that it is a statistical estimate.
- If you find a mistake, please open an issue.

## Licences

- Code: MIT, see [LICENSE](LICENSE).
- Text and figures: CC BY 4.0.
- Cave data in `viewer/data/`: CC BY-NC-SA 4.0, scan by Benjamin Biard. See [viewer/data/LICENSE.md](viewer/data/LICENSE.md).

Details are in [LICENSES.md](LICENSES.md).
