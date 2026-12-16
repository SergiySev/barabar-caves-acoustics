# Sudama Cave: a reverb plugin

Put it on a track, and the track sounds like it plays inside the Sudama cave (Bihar, India, 3rd century BCE).
It is an effect, not an instrument. It is for macOS 11 or newer.

The echo comes from the [sound model](../viewer/) in this repository. The model is exact only below 250 Hz.
Above that it is a statistical estimate.

## Controls

| Control | What it does |
|---|---|
| **Hall** | The singer and you are in the main hall, 2 m apart |
| **Round room** | Both are in the round room, 2 m apart |
| **Doorway** | One is in the hall, the other in the round room. The sound goes through the inner doorway. |
| **Decay** | Makes the echo shorter. 100% is the real cave: low notes ring for more than 30 seconds. |
| **Tame** | Makes the strongest deep notes of the cave quieter. 0% is the real cave. |
| **Pre-delay** | A gap of up to 250 ms before the echo. It keeps a voice clear. |
| **Low cut**, **High cut** | Remove deep or high notes from the cave sound. Your own sound does not change. |
| **Mix** | How much cave you hear. 0% is only your sound, 100% is only the cave. |

## Presets

Choose one in the menu at the top of the window. Many music apps also show them in their own preset menu.
After a change by hand, the menu shows "Custom". A preset sets all controls, also Mix.

| Preset | For |
|---|---|
| **Music (start settings)** | A shorter echo that fits most songs |
| **Real cave: hall**, **round room**, **doorway** | The full echo of the cave: Decay 100%, Tame 0%. Be careful with loud deep notes. |
| **Clear voice** | Speech and songs with many words: a short echo after a small gap |
| **Slow chant** | Long notes and slow singing |
| **Distant singer** | The singer is far away, behind the doorway |
| **Soft background** | A soft, dark echo behind an instrument |

## Tips

- The plugin starts with settings for music. For the real cave, choose one of the "Real cave" presets.
- The cave has strong resonances. Without Tame, a long deep note can get up to 36 dB louder (34.5 Hz in the Hall).
  A limiter keeps the cave sound at or below 0 dB. It works only on sound above -3 dB.
- A stereo track stays wide: left and right get different echoes. But the echo comes from all around, so it does not
  follow the pan position. A mono track uses half the CPU. A mono output gets the left ear.
- The echo has no direct sound of the singer, because your track is the direct sound.
- In the real cave, Doorway is about 9 dB quieter than Hall. Here all positions have about the same loudness.
- When you change Position, Decay or Tame, the old echo fades out over 2 seconds. While you play, the next change waits
  for this. In an export, every Position change is on time, and a moving Decay or Tame changes in steps of 0.2 seconds.

## Install

A ready build is on the [Releases page](https://github.com/SergiySev/barabar-caves-acoustics/releases).
The steps are in the [main README](../README.md#install).

## Build

You need Xcode and CMake (`brew install cmake`). The first run downloads JUCE 9.0.7.

```bash
cmake -S plugin -B plugin/build -DCMAKE_BUILD_TYPE=Release
```

```bash
cmake --build plugin/build --config Release -j 8
```

The build also installs the plugins for your user:

- `~/Library/Audio/Plug-Ins/Components/Sudama Cave.component` (AU: GarageBand, Logic)
- `~/Library/Audio/Plug-Ins/VST3/Sudama Cave.vst3` (VST3: most other music apps)

The standalone app is in `plugin/build/SudamaCave_artefacts/Release/Standalone/`.
To remove the plugin, delete these files. If your music app does not show it, close the app and open it again.

## Tests

```bash
ctest --test-dir plugin/build -C Release --output-on-failure
```

```bash
auval -v aufx Suda Sevs
```

## How it works

| File | Job |
|---|---|
| `resources/*.flac` | The sound of one click in the cave, 35 s, for each position: for the middle of the track, and for the difference between left and right |
| `resources/*.txt` | The low resonances of the cave: pitch, length and strength. Tame uses them. |
| `src/Echo` | Loads the echo files, makes them shorter, and lowers strong resonances |
| `src/Effects` | Pre-delay, filters and limiter |
| `src/Resample` | Converts the echo files to the sample rate of the song |
| `src/TailConvolver` | Plays the late part of the echo with evenly spread work |
| `src/CaveReverb` | Plays the echo and changes it without clicks |
| `src/PluginProcessor`, `src/PluginEditor` | Controls, saved settings, window |

To make the files in `resources/` again (needs Google Chrome; `<work>` is any empty folder):

```bash
node ir/render.mjs <work> plugin
```

```bash
node ir/finish-plugin.mjs <work>
```

## Licences

- Our code: MIT, see [LICENSE](../LICENSE).
- The built plugin contains [JUCE](https://juce.com) under AGPLv3. If you share the built plugin, share its source code too.
- The echo files in `resources/`: CC BY-NC-SA 4.0, 3D scan by Benjamin Biard. See [resources/LICENSE.md](resources/LICENSE.md).

**If you share the built plugin:** AGPLv3 allows commercial use, the echo files do not. They are separate files
with their own licence. Keep all licence texts with the plugin.
