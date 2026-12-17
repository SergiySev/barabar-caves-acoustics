# Sudama Cave: impulse responses

The echo of the Sudama cave (Barabar Hills, Bihar, India, 3rd century BCE) as plain WAV files.
Load them into any convolution reverb: Space Designer (Logic), Hybrid Reverb (Ableton Live), ReaVerb (Reaper),
REVerence (Cubase), Fruity Convolver (FL Studio), or a free one.

These are the same echoes as in the free **Sudama Cave** plugin, with Decay 100% and Tame 0%:
the full echo of the cave.

Project page: https://sergiysev.github.io/barabar-caves-acoustics/
Source and plugin: https://github.com/SergiySev/barabar-caves-acoustics

## Files

48 kHz, 24 bit, 35 seconds each. All files have about the same loudness: the loudness of the plugin.
So they look quiet in an audio editor, but the echo they give is about as loud as your track.

| Position | What you hear |
|---|---|
| `hall` | The singer and you are in the main hall, 2 m apart |
| `round-room` | Both are in the round room, 2 m apart |
| `doorway` | One is in the hall, the other in the round room. The sound goes through the inner doorway. |

- `stereo/`: one stereo file for each position. Use these first. A mono or stereo track goes in, two ears come out.
- `true-stereo/`: two stereo files for each position, one for the left input and one for the right input.
  Use them if your reverb has a "true stereo" mode. Then a stereo track keeps more of its width.

The files have no direct sound of the singer: your track is the direct sound. Set the dry signal to 100%.

## Tips

- **Start with a wet level of about 40%.** The "Real cave" presets of the plugin use 45%.
- **Watch the deep notes.** The cave has strong low resonances. A long deep note can get up to 36 dB louder
  (34.5 Hz in the hall). For most music, cut the echo below 80 to 150 Hz.
- **Shorten the echo** if your reverb allows it. Low notes ring for more than 30 seconds in the real cave.
- For a clearer voice, add 20 to 40 ms of pre-delay.

## What these files are

They are not a recording. They come from a sound model of a 3D scan of the cave. The model is exact only below
250 Hz. Above that it is a statistical estimate. The project page explains the method and its limits.

## Licence

**CC BY-NC-SA 4.0.** You may share and change these files for **non-commercial** use, if you name the source
and share your changes under the same licence. See `LICENSE.md`.

The files are made from the 3D scan **"Sudama"** by **Benjamin Biard (dbscans)**, which has this licence.
We have asked him about commercial music releases. Until there is an answer, please do not use the files
in music you sell.

## How to cite

SergiySev (2026). Sudama Cave: impulse responses, version 1.0.
https://github.com/SergiySev/barabar-caves-acoustics
