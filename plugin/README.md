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
| **Mix** | How much cave you hear. 0% is only your sound, 100% is only the cave. |

Tips:

- For music, start with Mix at 10% to 25% and Decay at 20% to 50%.
- Deep notes can get very loud when they meet a resonance of the cave. Turn Mix or the low notes down if this happens.
- In the real cave, Doorway is about 9 dB quieter than Hall. Here all positions have about the same loudness.
- When you change Position or Decay, the old echo fades out over 2 seconds. While you play, the next change waits
  for this. In an export, every Position change is on time, and a moving Decay changes in steps of 0.2 seconds.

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
| `resources/*.flac` | The sound of one click in the cave, 35 s, for each position. Made with `ir/render.mjs` and `ir/finish.mjs`. |
| `src/Echo` | Loads the echo files and makes them shorter |
| `src/Resample` | Converts the echo files to the sample rate of the song |
| `src/TailConvolver` | Plays the late part of the echo with evenly spread work |
| `src/CaveReverb` | Plays the echo and changes it without clicks |
| `src/PluginProcessor`, `src/PluginEditor` | Controls, saved settings, window |

## Licences

- Our code: MIT, see [LICENSE](../LICENSE).
- The built plugin contains [JUCE](https://juce.com) under AGPLv3. If you share the built plugin, share its source code too.
- The echo files in `resources/`: CC BY-NC-SA 4.0, 3D scan by Benjamin Biard. See [resources/LICENSE.md](resources/LICENSE.md).

**Before you share the built plugin:** AGPLv3 allows commercial use, the echo files do not. They are separate files
with their own licence, but please check this question first.
