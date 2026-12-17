"""Makes the files we share outside of the plugin, from the echo files of the plugin (plugin/resources/*.flac).

1. A folder of echo files (impulse responses) for any convolution reverb: plain WAV, 48 kHz, 24 bit.
2. With a voice file: short dry/wet examples for the web page, all with the same loudness.

Run:
    uv run --with numpy --with scipy --with soundfile --with pyloudnorm python ir/share.py <out folder> [voice file]

<out folder> gets Sudama-Cave-IR-<version>/ and its zip. With a voice file, assets/demo/ gets the examples
(needs ffmpeg for AAC).
"""
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import pyloudnorm
import soundfile as sf
from scipy.signal import fftconvolve, lfilter

VERSION = "1.0"
FS = 48000
ROOT = Path(__file__).resolve().parent.parent
RESOURCES = ROOT / "plugin" / "resources"
POSITIONS = [  # file in the plugin, name in the pack, name on the page
    ("hall", "hall", "Hall"),
    ("round-room", "round-room", "Round room"),
    ("doorway", "doorway", "Doorway"),
]
ECHO_LOUDNESS = 2.5   # the same number as echoLoudness in plugin/src/Echo.cpp
PACK_PEAK = 10 ** (-1 / 20)   # -1 dBFS for the loudest file of the pack
PRESET_MIX = 0.45     # the "Real cave" presets in plugin/src/PluginProcessor.cpp
DEMO_LUFS = -18.0
DEMO_TAIL = 10.0      # seconds of echo after the voice ends
DEMO_FADE = 4.0


def weighted_energy(x):
    """Energy after the weighting of measureLoudness in plugin/src/Echo.cpp: pink noise, then K-weighting."""
    p = sum(lfilter([b], [1, -a], x) for a, b in ((0.99765, 0.0990460), (0.96300, 0.2965164), (0.57000, 1.0526913)))
    p = p + 0.1848 * x
    y = lfilter([1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585], p)
    z = lfilter([1, -2, 1], [1, -1.99004745483398, 0.99007225036621], y)
    return float(np.sum(z * z))


def load_echo(name):
    """The 4 channels of the plugin file at the loudness the plugin gives them (Decay 100%, Tame 0%).

    Channels 0, 1: echo of the middle signal (L+R)/2 in the left and right ear.
    Channels 2, 3: echo of the side signal (L-R)/2 in the left and right ear."""
    x, fs = sf.read(RESOURCES / f"{name}.flac", dtype="float64", always_2d=True)
    if fs != FS or x.shape[1] != 4:
        raise SystemExit(f"{name}.flac: expected 4 channels at {FS} Hz, got {x.shape[1]} at {fs}")
    click = np.zeros(FS)
    click[0] = 1
    noise = weighted_energy(click)
    loudness = (weighted_energy(x[:, 0]) + weighted_energy(x[:, 1])) / (2 * noise)
    return x * np.sqrt(ECHO_LOUDNESS / loudness)


def write_pack(out, echoes):
    """Stereo files (mono in, two ears out) and true-stereo pairs (one stereo file for each input side).

    In the plugin, the left input alone gives middle = side = L/2, so its echo is (middle + side) / 2.
    The right input alone gives (middle - side) / 2. A mono track gives the middle echo."""
    files = {}
    for name, pack_name, _ in POSITIONS:
        x = echoes[name]
        middle, side = x[:, 0:2], x[:, 2:4]
        files[f"stereo/sudama-{pack_name}.wav"] = middle
        files[f"true-stereo/sudama-{pack_name}-from-left.wav"] = (middle + side) / 2
        files[f"true-stereo/sudama-{pack_name}-from-right.wav"] = (middle - side) / 2

    # The loudness of the plugin: some reverbs do not scale the files, and a louder file would give a much louder echo.
    # Lower only if a file would clip, and then all files together, so the positions keep the same loudness.
    gain = min(1.0, PACK_PEAK / max(np.max(np.abs(v)) for v in files.values()))
    folder = out / f"Sudama-Cave-IR-{VERSION}"
    if folder.exists():
        shutil.rmtree(folder)
    for rel, v in files.items():
        path = folder / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(path, v * gain, FS, subtype="PCM_24")
    for doc in ("README.md", "LICENSE.md"):
        shutil.copy(ROOT / "ir" / "pack" / doc, folder / doc)

    archive = shutil.make_archive(str(folder), "zip", out, folder.name)
    print(f"pack: {len(files)} files, gain {20 * np.log10(gain):+.1f} dB, {Path(archive).stat().st_size / 1e6:.1f} MB -> {archive}")


def write_demo(voice_file, echoes):
    """The voice alone and the voice in each position, like the "Real cave" presets of the plugin."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(voice_file), "-ac", "1", "-ar", str(FS), "-f", "f32le", "-"],
                         check=True, capture_output=True).stdout
    voice = np.frombuffer(raw, dtype="<f4").astype(np.float64)

    length = len(voice) + int(DEMO_TAIL * FS)
    fade = np.ones(length)
    n = int(DEMO_FADE * FS)
    fade[-n:] = 0.5 + 0.5 * np.cos(np.pi * np.arange(n) / n)
    dry = np.zeros((length, 2))
    dry[: len(voice)] = voice[:, None]

    angle = PRESET_MIX * np.pi / 2
    tracks = [("dry", dry)]
    for name, _, _ in POSITIONS:
        middle = echoes[name][:, 0:2]
        wet = np.stack([fftconvolve(voice, middle[:, c])[:length] for c in range(2)], axis=1)
        tracks.append((name, (np.cos(angle) * dry + np.sin(angle) * wet) * fade[:, None]))

    meter = pyloudnorm.Meter(FS)
    out = ROOT / "assets" / "demo"
    out.mkdir(parents=True, exist_ok=True)
    for name, x in tracks:
        x = x * 10 ** ((DEMO_LUFS - meter.integrated_loudness(x)) / 20)
        peak = 20 * np.log10(np.max(np.abs(x)))
        if peak > -1:
            raise SystemExit(f"{name}: peak {peak:.1f} dBFS at {DEMO_LUFS} LUFS, lower DEMO_LUFS")
        target = out / f"voice-{name}.m4a"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "f32le", "-ar", str(FS), "-ac", "2", "-i", "-",
                        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(target)],
                       input=x.astype("<f4").tobytes(), check=True)
        print(f"demo {name}: peak {peak:.1f} dBFS, {target.stat().st_size / 1e3:.0f} kB -> {target.relative_to(ROOT)}")


def main():
    if len(sys.argv) not in (2, 3):
        raise SystemExit(__doc__)
    out = Path(sys.argv[1]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    echoes = {name: load_echo(name) for name, _, _ in POSITIONS}
    write_pack(out, echoes)
    if len(sys.argv) == 3:
        write_demo(Path(sys.argv[2]), echoes)


if __name__ == "__main__":
    main()
