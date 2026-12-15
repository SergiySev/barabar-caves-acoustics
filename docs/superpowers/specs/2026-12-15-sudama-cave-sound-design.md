# Sudama Cave plugin, better sound: design

Date: 2026-12-15. Sergiy chose this part ("do #1") from a list of possible improvements.
It changes the first design, [2026-12-15-sudama-cave-plugin-design.md](2026-12-15-sudama-cave-plugin-design.md).

## What and why

The plugin works, but it does not sound like a first class reverb yet. Five changes:

1. **No direct sound in the echo.** The echo files held the voice of the singer, about 10 ms late. Mixed with the
   track, this can sound hollow.
2. **Deep notes under control.** Some notes get 37 dB louder. A Tame control and a safety limiter.
3. **Low cut, High cut, Pre-delay.**
4. **True stereo.** The cave heard every track in mono.
5. **Better start settings.**

**Not in this part:** checks in other music apps, presets, meters, a new window design, sharing.

## Approaches

| Question | Chosen | Not chosen, and why |
|---|---|---|
| Stereo | Middle and side signal, each with its own stereo echo | Left and right singer: a mono track would no longer sound exactly like the model |
| Tame | The model knows each low resonance (pitch, length, strength). Subtract a part of the strong ones. | Equalizer or compressor: both also change other notes |
| Limiter | On the cave sound only, no delay | On everything: it would change the dry track |

## Echo files

`ir/render.mjs <work> plugin` and `ir/finish-plugin.mjs <work>` make them. For each position:

- `*.flac`, 4 channels: middle (left ear, right ear), side (left ear, right ear). 35 s, 48 kHz, 24 bit.
- `*.txt`: 644 low resonances: pitch, length, and strength for middle and side.
- The middle singer stands where the singer stood before. The side signal is half the difference of two singers,
  0.8 m to the left and right. The listener always looks at the middle.
- Above 250 Hz the late echo of the model does not depend on the place of the singer. Two real singers would get
  different late echoes. So the side signal gets its own late echo from the same network, with the same loudness.
- The direct sound is off above 250 Hz. Below that it is part of the resonances and stays.

A mono track uses only the middle echo and half the CPU.

## Controls

| Control | Values | Default | What it does |
|---|---|---|---|
| Position | as before | Hall | |
| Decay | 10% to 100% | **35%** (was 100%) | as before |
| Tame | 0% to 100% | 50% | Lowers low resonances that are more than 12 dB louder than the average note. 100% brings them down to +12 dB, 50% takes away half of the extra dB. |
| Pre-delay | 0 to 250 ms | 0 ms | A gap before the echo |
| Low cut | Off, 20 to 1000 Hz | Off | Removes deep notes from the cave sound, 12 dB per octave |
| High cut | 1 to 20 kHz, Off | Off | Removes high notes from the cave sound, 12 dB per octave |
| Mix | 0% to 100% | 25% | as before |

The loudness is set from the middle echo *before* Tame, so Tame can only make things quieter.

```
input ─┬──────────────────────────────────────────────────────────── dry gain ─┐
       └ middle/side ─ pre-delay ─ echo ─ low cut ─ high cut ─ wet gain ─ limiter ┴─ output
```

**Limiter:** starts softly at -6 dB, and the cave sound never goes above 0 dB. It does nothing below -6 dB.

**Old songs** open, and keep their Position, Decay and Mix. They will sound a little different.

## How we check it

1. One click at Tame 0% gives the echo file, for middle and for side (difference below -60 dB).
2. The direct sound is gone: a mono click has nothing at the time of the direct sound.
3. Tame 100%: no steady low tone is louder than +15 dB (12 dB, plus 3 dB for neighbours that add up).
   Tame 0% does not change the echo. Sounds above 500 Hz do not change.
4. Stereo: a mono track sounds the same as before in stereo and mono setups. Left and right input give different echoes
   with the same loudness.
5. Limiter: a long loud resonant tone stays at or below 0 dB. Quiet sound is not changed at all.
6. Pre-delay, filters and Tame can move while playing, without clicks.
7. Speed: below 10% of one core, and preparing takes less than 200 ms.
8. `auval` passes. Sergiy listens.
