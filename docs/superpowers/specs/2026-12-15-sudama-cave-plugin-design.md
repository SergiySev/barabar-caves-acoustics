# Sudama Cave reverb plugin: design

Date: 2026-12-15. Status: approved by Sergiy on 2026-12-15.

## What and why

A free reverb effect for music software. You put it on a track, and the track sounds like it plays
inside the Sudama cave. It uses echo files made with the sound model in `viewer/`.

**Goals**
- It works in GarageBand on Sergiy's Mac, and in other Mac music apps that load AU or VST3.
- It is simple: one position choice and two sliders.
- At the default decay it sounds like the web sound model.

**Not in this version**
- MIDI or an instrument (VSTi)
- Free positions, a 3D view, temperature control
- Windows and Linux builds, Apple code signing, an installer
- Selling it (the cave data licence does not allow that)

**It would be a failure if** it clicks or drops out while playing, or if a change of position makes the
sound jump to a dangerous level.

## Approaches

| Approach | Good | Bad |
|---|---|---|
| **A. Play echo files (chosen)** | Small code. The echo files are already checked against the model. | No temperature, no free positions. |
| B. Rewrite the sound engine in C++ | Everything can move live. | Much more code. Hard to keep equal to the web version. |
| C. Only give out WAV files | Already done. | Needs another plugin. GarageBand has none built in, as far as we know. |

Sergiy chose fixed positions to keep it simple, then agreed to a reverb with three positions, Mac first.
With fixed positions, B gives little more than A.

## Controls

| Control | Values | Default | What it does |
|---|---|---|---|
| Position | Hall, Round room, Doorway | Hall | Selects the echo file |
| Decay | 10% to 100% | 100% | Makes the echo shorter. 100% is the real cave. |
| Mix | 0% to 100% | 25% | 0% is only your sound, 100% is only the cave |

All three can be automated and are saved with the song.

```
┌──────────── Sudama Cave ────────────┐
│  [ Hall ]  [ Round room ]  [ Doorway ]  │
│   Decay  ───────────●   100%        │
│   Mix    ───●────────    25%        │
│   Scan: Benjamin Biard, CC BY-NC-SA │
└─────────────────────────────────────┘
```

The window uses normal JUCE controls with dark stone colours. The size is fixed, about 480 x 260.

## Sound

**Echo files.** Three 24-bit, 48 kHz stereo files, 35 s each, stored as FLAC (smaller, no quality loss):

| Position | Source file in `ir/` |
|---|---|
| Hall | `sudama-1-both-in-hall.wav` |
| Round room | `sudama-4-both-in-round-room.wav` |
| Doorway | `sudama-2-singer-hall-listener-round-room.wav` (file 3 has almost the same loudness and decay, so it is not used) |

**Signal path**

```
input ─┬───────────────────────────── dry gain ─┐
       └─ mix to mono ─ echo (stereo) ─ wet gain ┴─ output
```

- The cave part gets a mono mix of the track, because the model has one sound source. The dry part stays stereo.
- Echo: `juce::dsp::Convolution` plays the first 8192 samples, and our own `TailConvolver` plays the rest.
  *Changed while building:* JUCE alone does the work for a long echo in short bursts, which can cause dropouts.
  It also makes high notes 3.6 dB too quiet (at 10 kHz) in 44.1 kHz songs, so we convert the sample rate ourselves.
- **Loudness:** each echo file is scaled to the same total energy. In the real cave, Doorway is about 9 dB
  quieter than Hall. Here it is made equal, so Mix works the same in all positions.
- **Decay:** the echo file is multiplied by a falling curve. For decay `p` and the echo time `T` of the low notes
  (under 100 Hz, measured per file), the extra loss is `6.91 * (1/(p*T) - 1/T)` per second.
  Long low notes get much shorter, high notes change less. Loudness is scaled again after this.
- **Changes while playing:** a background thread prepares the new echo file. The audio thread never waits,
  reads files or allocates memory. The change must be smooth, without a click. Mix is smoothed over 20 ms.
  *Added after approval:* JUCE alone drops the old echo within 50 ms, which leaves a hole. So the old echo
  fades out over 2 s while the new one starts. During these 2 s the plugin uses about twice the CPU.
  *Added after the review:* before the first sound, a new setting is used at once, without a fade. During export,
  every Position change is on time, and a moving Decay makes at most 5 new echoes per second.
- The plugin tells the music app that its tail is 35 s, so the end of a song is not cut off.

**Known effect:** the echo files include the direct sound, about 10 ms late. Together with the dry track this
colours the sound a little at middle Mix values. We keep it, because it is part of the cave. If it sounds bad,
we can render the files again without it.

## Build

- JUCE 9.0.7 (C++), fixed to this version, with CMake. CMake is not installed yet: `brew install cmake`.
- Formats: AU, VST3, standalone app. For Apple Silicon and Intel, macOS 11 or newer.
- All code goes in a new folder, `plugin/`. The web pages and `viewer/` do not change.
- The build copies the plugins to `~/Library/Audio/Plug-Ins/` for this user only.

## Licences

- Our plugin code: MIT, like the rest of the code.
- JUCE is used under AGPLv3, so the built plugin is shared under AGPLv3 with its source code.
- The echo files stay CC BY-NC-SA 4.0. They are separate files inside the plugin bundle, with their own licence note.
- The plugin window and the README name Benjamin Biard as the author of the scan.
- Open point, only before sharing: AGPLv3 allows commercial use and the cave data does not. Keeping them as
  separate files is our answer, but this is not legal advice. For private use it does not matter.

## How we check it

1. **Same sound:** send one click through the plugin at 100% mix and 100% decay. The result must match the
   echo file (after the loudness scaling) with a difference below -60 dB.
2. **Decay:** at 50%, the measured echo time of the low notes must be half, within 10%.
3. **Safety:** change position and decay many times while sound plays. No clicks, no invalid numbers. A change is
   at most 3 dB louder than the steady sound before it or a new note in the new setting. *(Changed after the review:
   the first version compared only with the steady level. But every new note in the cave starts louder than that.)*
4. **Different settings:** 44.1, 48 and 96 kHz, and block sizes from 32 to 2048 samples.
5. **Speed:** less than 10% of one CPU core at 48 kHz with 128-sample blocks.
6. **AU check:** Apple's `auval` tool must pass.
7. **By ear:** Sergiy tries it in GarageBand on a real track. This is the final test.

## Left to the builder

Colours and exact layout, file names inside `plugin/`, the head size of the convolution, and the test tool.
