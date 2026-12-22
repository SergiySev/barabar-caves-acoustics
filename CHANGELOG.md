# Changelog

What changed in the plugin and in the shared echo files. The newest version is first.
Downloads are on the [Releases page](https://github.com/SergiySev/barabar-caves-acoustics/releases).

## Plugin 2.1.1, 22 December 2026

- Bypass: after you switch the plugin on again, there is no echo of the sound that played during bypass.
- A bypassed plugin needs almost no computer power.

## Echo files (impulse responses) 1.0, 17 December 2026

- The echo of the cave as plain WAV files for any convolution reverb, on any system.
- Three positions: hall, round room, doorway. Stereo files, and true-stereo pairs.
- The same echoes and loudness as the plugin with Decay 100% and Tame 0%.
- Made with `ir/share.py`. Licence CC BY-NC-SA 4.0, 3D scan by Benjamin Biard.
- On Zenodo since 22 December 2026, with a DOI for citing: [10.5281/zenodo.25331464](https://doi.org/10.5281/zenodo.25331464).

## Plugin 2.1.0, 16 December 2026

- Eight presets, from a short echo for a clear voice to the full echo of the cave.
- All positions have about the same loudness.
- A mono output gets the full echo.
- Safer reset, and exports on time.
- The echo files are loaded once and shared between plugin copies: less memory.
- Faster export of silent parts. Better typing of numbers in the controls.
- Install steps on the main page.

## Plugin 2.0.0, 15 December 2026

- Stereo echo: left and right get different echoes.
- New controls: Tame, Pre-delay, Low cut, High cut.
- A limiter keeps the cave sound at or below 0 dB.

## Plugin 1.0.0, 15 December 2026

- First version: AU, VST3 and a standalone app for macOS.
- Three positions in the Sudama cave, Decay and Mix.
