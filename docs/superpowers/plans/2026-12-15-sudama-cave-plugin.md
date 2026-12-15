# Sudama Cave Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a Mac reverb plugin (AU, VST3, standalone) that puts a track inside the Sudama cave.

**Architecture:** Three echo files are read from the plugin bundle, shaped (decay curve, then equal energy) and played with `juce::dsp::Convolution`. A worker thread builds a complete new convolver for each change and hands it to the audio thread through an atomic pointer. The old convolver rings out for 2 s.

**Tech Stack:** C++20, JUCE 9.0.7, CMake 4.5, CTest with `juce::UnitTest`.

**Spec:** `docs/superpowers/specs/2026-12-15-sudama-cave-plugin-design.md`

## Global Constraints

- JUCE is pinned to commit `ae9ad0d7bc5f7a96d11c69b23c1560132aadb99a` (9.0.7) with CMake `FetchContent`. A local copy is at `~/Library/Caches/sudama-cave/JUCE-9.0.7`; use it with `-DFETCHCONTENT_SOURCE_DIR_JUCE=<path>`.
- Formats `AU VST3 Standalone`; architectures `arm64;x86_64`; deployment target macOS 11.0.
- All plugin code is in `plugin/`. Do not change `index.html`, `viewer/`, `analysis/`.
- Controls: Position (Hall, Round room, Doorway; default Hall), Decay (10% to 100%; default 100%), Mix (0% to 100%; default 25%).
- The audio thread never waits, reads files, or allocates or frees memory. Exception: offline export (Task 2).
- Work on local branch `sudama-plugin`. Never push, and never commit the WAV or M4A files.
- Text in the window and README uses simple English.

## Review Focus

1. **Export of a song with automated Position or Decay:** export runs faster than real time, so a worker thread would be late. The change must happen at the right place every time. (Task 2)
2. **Echo files missing or damaged:** the dry track plays at full level, the window says what is wrong, no crash. (Tasks 1, 3, 4)
3. **Mono track:** works as mono to stereo and mono to mono. (Task 3)
4. **Invalid numbers (NaN, infinity) from another plugin:** they must not stay in a 35 s echo. They count as silence. (Task 2)
5. **Saved song opened again:** the saved position and decay are active from the first sample. (Task 3)

## Files

| File | Job |
|---|---|
| `plugin/CMakeLists.txt` | Build of plugin and tests |
| `plugin/resources/{hall,round-room,doorway}.flac`, `LICENSE.md` | Echo files and their licence |
| `plugin/src/Echo.h/.cpp` | Load and shape echo files |
| `plugin/src/CaveReverb.h/.cpp` | Convolvers, worker thread, switching |
| `plugin/src/PluginProcessor.h/.cpp` | Parameters, saved state, dry/wet mix |
| `plugin/src/PluginEditor.h/.cpp` | Window |
| `plugin/tests/*.cpp` | `juce::UnitTest` classes and a runner that returns 1 on failure |

Test command, called **TEST** below:
`cmake --build plugin/build --config Release --target SudamaCaveTests && ctest --test-dir plugin/build -C Release --output-on-failure`

---

### Task 1: Project and echo files

**Files:** Create `plugin/CMakeLists.txt`, `plugin/resources/*`, `plugin/src/Echo.h/.cpp`, `plugin/tests/Main.cpp`, `plugin/tests/EchoTests.cpp`. Modify `.gitignore`.

**Produces:**
```cpp
enum class Position { hall, roundRoom, doorway };
struct Echo { juce::AudioBuffer<float> samples; double sampleRate = 0; double lowT60 = 0; };
std::optional<Echo> loadEcho (const juce::File& folder, Position);   // nullopt if missing, damaged or not stereo
juce::File bundledEchoFolder();                                      // <bundle>/Contents/Resources
double extraDecayRate (double decay, double lowT60);                 // 6.907755 * (1/(decay*lowT60) - 1/lowT60)
void shapeEcho (Echo&, double decay);                                // decay curve, then scale to unit energy
```

- [ ] **Step 1:** Create branch `sudama-plugin`. Add `ir/*.wav`, `ir/*.m4a`, `plugin/build/` to `.gitignore`. Commit the design, this plan, and the `ir/` scripts with `ir/LICENSE.md`.
- [ ] **Step 2:** Make the FLAC files with `afconvert -f flac -d flac` from `ir/sudama-1-both-in-hall.wav` (hall), `ir/sudama-4-both-in-round-room.wav` (round-room), `ir/sudama-2-singer-hall-listener-round-room.wav` (doorway). Copy `ir/LICENSE.md` next to them and add: "Converted to FLAC for the plugin."
- [ ] **Step 3:** Write `CMakeLists.txt` with console target `SudamaCaveTests` only. Pass the resource folder as compile definition `ECHO_FOLDER`.
- [ ] **Step 4: Write failing tests**
```cpp
// loads: for every Position
expect (e.has_value()); expectEquals (e->samples.getNumSamples(), 35 * 48000); expectEquals (e->sampleRate, 48000.0);
// missing folder, and a folder where hall.flac holds 100 random bytes
expect (! loadEcho (badFolder, Position::hall).has_value());
// unit energy, for decay 1.0 and 0.1. energy() = mean over both channels of the sum of squares
expectWithinAbsoluteError (energy (e->samples), 1.0, 1e-3);
// decay 1.0 keeps the shape: after one common gain, max difference to the file < 1e-5 of its peak
// decay 0.5, every Position: T60 below 100 Hz (Schroeder curve, -5 to -35 dB, times 2)
expectWithinAbsoluteError (lowT60 (shaped) / lowT60 (original), 0.5, 0.05);
```
- [ ] **Step 5:** Run **TEST**. Expected: build fails, functions not defined.
- [ ] **Step 6:** Implement `Echo.cpp`. Measured `lowT60`: hall 38.0, round room 30.1, doorway 30.5. Read with `juce::FlacAudioFormat`.
- [ ] **Step 7:** Run **TEST**. Expected: pass. Commit: `Plugin: echo files and shaping`.

### Task 2: Reverb engine

**Files:** Create `plugin/src/CaveReverb.h/.cpp`, `plugin/tests/CaveReverbTests.cpp`.

**Consumes:** everything from Task 1.

**Produces:**
```cpp
class CaveReverb : private juce::Thread {
public:
    explicit CaveReverb (juce::File echoFolder);
    bool isUsable() const;                                  // all three echo files loaded
    void request (Position, float decay) noexcept;          // any thread, only writes atomics
    void setOffline (bool) noexcept;
    void prepare (double sampleRate, int maxBlock);         // returns when the requested echo is ready
    void process (const float* monoIn, float* wetL, float* wetR, int numSamples) noexcept;
    void reset();                                           // clears all ringing sound
};
```

**How switching works (decided):**
- The worker checks the request every 50 ms. It builds a new `juce::dsp::Convolution` with `NonUniform`, calls `loadImpulseResponse` (`Stereo::yes, Trim::no, Normalise::no`), then `prepare`. This order makes JUCE finish loading before `prepare` returns.
- It puts the result in `std::atomic<Convolution*> ready`. The audio thread takes it only when no switch is running. Old convolvers go back through `std::atomic<Convolution*> retired`; the worker deletes them.
- At a switch, the **input** moves from old to new with a 50 ms linear crossfade. The **output** of the old one fades to zero over 2 s, then it retires.
- If the request changes many times, only the last one is built.
- Offline: `process` builds the new convolver itself, at the block where the request changed.

- [ ] **Step 1: Write failing tests**
```cpp
// click: input {1, 0, 0, ...} at 48 kHz, block 512, decay 1.0, every Position
expect (errorDb (output, shapedEcho) < -60.0);              // RMS of difference / RMS of echo, full 35 s
// rates 44100, 48000, 96000 with blocks 32, 128, 2048, then 0, and one block of 2 * maxBlock:
//   all output finite; level of a 1 kHz tone after 3 s equal between rates within 0.5 dB
// switch: steady 220 Hz tone, request() every 0.3 s over all positions and decays 0.1 / 0.5 / 1.0, for 20 s
expect (allFinite (output)); expect (peakDuringSwitch <= 1.41f * juce::jmax (peakBefore, peakAfter));
expect (maxSampleStep (duringSwitch) <= 1.5f * maxSampleStep (steady));                       // no click
// ring-out: noise 5 s, stop input, switch. RMS 0.3 s after the switch is at most 6 dB below the RMS just before
// offline: setOffline (true), change Position at block 100; two runs give bit-identical output,
//   and the new echo starts in block 100
// NaN and infinity in one input block: every output sample is finite
// reset(): the next silent block gives exact zeros
```
- [ ] **Step 2:** Run **TEST**. Expected: build fails, `CaveReverb` not defined.
- [ ] **Step 3:** Implement `CaveReverb`. Start with head size 4096. Split blocks larger than `maxBlock`.
- [ ] **Step 4:** Run **TEST**. Expected: pass.
- [ ] **Step 5: Speed test** (separate CTest entry, Release only): 60 s of noise, 48 kHz, block 128. Assert average time < 10% of real time and the slowest 0.1% of blocks < 50% of one block (1.33 ms). Try head sizes 1024, 2048, 4096, 8192 and keep the one with the lowest slowest-block time. Write the numbers in a comment.
- [ ] **Step 6:** Commit: `Plugin: reverb engine with smooth echo switching`.

### Task 3: Plugin with parameters

**Files:** Create `plugin/src/PluginProcessor.h/.cpp`, `plugin/tests/ProcessorTests.cpp`. Modify `plugin/CMakeLists.txt`.

**Consumes:** `CaveReverb`. **Produces:** `class SudamaCaveProcessor : public juce::AudioProcessor` with public `juce::AudioProcessorValueTreeState params` and `juce::String problem() const` (empty when all is well). Constructor takes an optional echo folder for tests.

- [ ] **Step 1:** Add `juce_add_plugin (SudamaCave ...)`: product name `Sudama Cave`, company `SergiySev`, bundle id `com.sergiysev.sudamacave`, manufacturer code `Sevs`, plugin code `Suda`, not a synth, no MIDI, `COPY_PLUGIN_AFTER_BUILD TRUE`. Copy `resources/` into each bundle's `Contents/Resources` in a `PRE_LINK` step, so it happens before code signing.
- [ ] **Step 2: Write failing tests**
```cpp
// ids and defaults: "position" = 0, "decay" = 1.0 (range 0.1 to 1.0), "mix" = 0.25
// mix 0: output equals input exactly. mix 1: an input with L = -R gives silence (the cave hears mono)
// layouts: 1->1, 1->2, 2->2 accepted; 2->1 and 5.1 refused. 1->1 wet = (L + R) / 2
// state: set doorway / 0.4 / 0.6, save, load in a new processor, prepareToPlay, send a click:
//   the first output matches the doorway echo at decay 0.4 (error < -60 dB)
// broken folder: output equals input exactly at every mix value, problem() is not empty
expectEquals (p.getTailLengthSeconds(), 35.0); expectEquals (p.getLatencySamples(), 0);
```
- [ ] **Step 3:** Run **TEST**. Expected: build fails, `SudamaCaveProcessor` not defined.
- [ ] **Step 4:** Implement. Gains: dry `cos(mix * pi/2)`, wet `sin(mix * pi/2)`, exact 1 and 0 at the ends, both smoothed over 20 ms. Pass `isNonRealtime()` to `setOffline` in every block. Use `GenericAudioProcessorEditor` for now.
- [ ] **Step 5:** Run **TEST**, then build all and run `auval -v aufx Suda Sevs`. Expected: `AU VALIDATION SUCCEEDED`.
- [ ] **Step 6:** Commit: `Plugin: AU, VST3 and standalone with parameters`.

### Task 4: Window

**Files:** Create `plugin/src/PluginEditor.h/.cpp`, `plugin/tests/EditorTests.cpp`. Modify `PluginProcessor.cpp` (`createEditor`).

**Consumes:** `params`, `problem()`.

- [ ] **Step 1: Write failing tests:** editor is 480 x 260 and not resizable; clicking the "Doorway" button sets `position` to 2; setting `position` to 1 from outside selects "Round room"; with a broken folder a label shows "Echo files not found. Please install the plugin again."
- [ ] **Step 2:** Run **TEST**. Expected: fail.
- [ ] **Step 3:** Implement: title "Sudama Cave", three position buttons in one radio group, horizontal Decay and Mix sliders with a percent value, footer "3D scan: Benjamin Biard, CC BY-NC-SA 4.0". Dark stone background `#1d1b1a`, text `#e8e2d9`, accent `#d08c4b`. Every control has an accessibility title.
- [ ] **Step 4:** Run **TEST**. Expected: pass. Save the window as PNG with `createComponentSnapshot` at scale 2 and look at it: no cut or overlapping text.
- [ ] **Step 5:** Commit: `Plugin: window`.

### Task 5: Final check and README

**Files:** Create `plugin/README.md`. Modify `README.md` (one table row for `plugin/`), `LICENSES.md` (rows for `plugin/` code, built plugin, echo files).

- [ ] **Step 1:** Delete `plugin/build`, build everything again, run **TEST** and `auval`. Check both architectures with `lipo -archs`, and each bundle with `codesign --verify --deep`.
- [ ] **Step 2:** Write `plugin/README.md`: what it is, the controls, how to build, where files are installed, how to remove them, and licences: MIT for our code, AGPLv3 for the built plugin because of JUCE, CC BY-NC-SA 4.0 for the echo files. Say that the licence question must be looked at before the plugin is shared.
- [ ] **Step 3:** Commit: `Plugin: README and licences`.
- [ ] **Step 4:** Ask Sergiy to test it in GarageBand on a real track: each position, Decay while playing, save and open again, export. This is the final test from the design.
