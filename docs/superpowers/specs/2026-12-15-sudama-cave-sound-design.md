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
| Tame | 0% to 100% | 50% | Lowers the low resonances that make a steady tone more than 15 dB louder. 100% brings them down to +15 dB, 50% takes away half of the extra dB. |
| Pre-delay | 0 to 250 ms | 0 ms | A gap before the echo |
| Low cut | Off, 20 to 1000 Hz | Off | Removes deep notes from the cave sound, 12 dB per octave |
| High cut | 1 to 20 kHz, Off | Off | Removes high notes from the cave sound, 12 dB per octave |
| Mix | 0% to 100% | 25% | as before |

The loudness is set from the middle echo *before* Tame, so Tame can only make things quieter.

```
input ─┬──────────────────────────────────────────────────────────── dry gain ─┐
       └ middle/side ─ pre-delay ─ echo ─ low cut ─ high cut ─ wet gain ─ limiter ┴─ output
```

**Limiter:** starts softly at -3 dB, and the cave sound never goes above 0 dB. It does nothing below -3 dB.

**Old songs** open, and keep their Position, Decay and Mix. They will sound a little different.

## How we check it

1. One click at Tame 0% gives the echo file, for middle and for side (difference below -60 dB).
2. The direct sound is gone: a mono click has nothing at the time of the direct sound.
3. Tame 100%: no steady tone below 200 Hz is louder than +18 dB at Decay 35% or less, and +20.5 dB at Decay 100%
   (15 dB plus what the statistical part adds. Measured: 17.3 and 19.9 dB).
   *(Changed while building. The first limit was +12 dB. But the echo has peaks of 15 to 20 dB everywhere, so +12 dB
   would make the bass thinner than the rest. Above 207 Hz the statistical part of the model mixes in. Tame cannot
   change that part. Its peaks are up to 28 dB at Decay 100%, and the limiter is the protection there.)*
   Tame 0% does not change the echo. Sounds above 500 Hz do not change.
4. Stereo: a mono track sounds the same as before in stereo and mono setups. Left and right input give different echoes
   with the same loudness.
5. Limiter: a long loud resonant tone stays at or below 0 dB. Quiet sound is not changed at all.
6. Pre-delay, filters and Tame can move while playing, without clicks.
7. Speed: below 10% of one core, and preparing takes less than 200 ms.
8. `auval` passes. Sergiy listens.

## Changes after the review

- All copies of the plugin in one music app share the echo files in memory.
- During export, control moves in silence do not make new echoes. The first sound gets the newest setting.
- The echo is wide, but it does not follow the pan position: the middle echo is its own singer, so that a mono track
  stays exact. The dry track still gives the direction.

## Changes after the second review

- **Loudness:** the echo is scaled with pink noise, weighted like human hearing (ITU-R BS.1770), not with plain energy.
  With plain energy, Doorway was about 3 dB louder than Hall. Hall at the start settings did not change. All positions
  and all Decay values now give the same loudness: 4 dB above the same noise without a cave.
- **Mono output:** the left ear, not the sum of both ears. The sum lost 2.5 dB of the high notes.
- **Tame** no longer makes quiet resonances quieter. It also follows the fade at the end of the echo files.
- **Export:** at most 12 echoes ring at the same time. Only a position that changes all the time reaches this.
- `reset()` waits for the end of a running block.
- **Not changed, on purpose:** the limiter has no look-ahead (that needs a delay, and the cave sound grows slowly:
  about 1% extra distortion). The cave keeps listening during bypass. Deep notes have less width than high notes, as in the cave.

## Presets (version 2.1)

- Eight fixed presets in the window, and as programs for the music app. Each one sets all seven controls.
- A song saves the number of the last preset next to the control values. Opening a song never applies the preset again,
  so changes by hand stay. New presets go to the end of the list, because the numbers are saved.
- The first preset is the start settings: a music app shows it for a new plugin.
