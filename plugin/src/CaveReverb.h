#pragma once
#include "Echo.h"
#include "TailConvolver.h"
#include <juce_dsp/juce_dsp.h>
#include <array>
#include <atomic>

// Plays a sound in the cave and gives the stereo echo. The input is the middle signal (left + right) / 2
// and, for stereo tracks, the side signal (left - right) / 2. Each has its own echo.
//
// A change of position, decay or tame needs a new convolver ("voice"), which takes too long for the audio thread.
// So a worker thread builds it and hands it over through an atomic pointer. Then the input moves to
// the new voice, and the old one rings out for 2 seconds. The worker deletes the old one.
//
// During export there is no hurry: the audio thread builds the voices itself, so every change is on time.
struct CaveSettings
{
    Position position = Position::hall;
    float decay = 1.0f;                                     // 0.1 to 1: 1 is the real cave
    float tame = 0.0f;                                      // 0 to 1: see tameEcho()
};

class CaveReverb : private juce::Thread
{
public:
    explicit CaveReverb (const juce::File& echoFolder);
    ~CaveReverb() override;

    bool isUsable() const noexcept { return echoes != nullptr; }   // all three echo files are loaded
    bool sharesEchoesWith (const CaveReverb& other) const noexcept { return echoes != nullptr && echoes == other.echoes; }

    void request (const CaveSettings&) noexcept;            // from any thread, never waits
    void setOffline (bool isOffline) noexcept { offline = isOffline; }

    void prepare (double sampleRate, int maxBlock, bool stereoInput = false);   // not while process() runs. The echo is ready after this.
    // Uses the side signal only after prepare() with stereoInput. Then it must not be nullptr.
    void process (const float* middle, const float* side, float* wetL, float* wetR, int numSamples) noexcept;
    void reset();                                           // clears all ringing sound and ends a running change

    int getNumSwitches() const noexcept { return numSwitches; }   // changes heard since prepare()
    int getNumVoices() const noexcept { return (int) voices.size(); }   // not while process() runs

private:
    using Key = juce::uint32;                               // all settings in one number
    struct Voice
    {
        Voice (Key, const juce::AudioBuffer<float>& echo, const juce::dsp::ProcessSpec&);
        const Key key;
        juce::dsp::ConvolutionMessageQueue queue;           // one for each voice: JUCE allows one sending thread per queue
        std::vector<std::unique_ptr<juce::dsp::Convolution>> starts;   // the first 8192 samples, without delay. One for each input.
        TailConvolver tail;                                 // the rest
        int age = 0;                                        // samples since its start
    };

    void run() override;
    std::unique_ptr<Voice> build (Key);
    std::unique_ptr<Voice> nextVoice (bool soundNow);
    void startNextVoice (bool soundNow);                    // soundNow: the next samples are not silent
    void removeSilentVoices();
    void processChunk (const float* const* inputs, float* wetL, float* wetR, int numSamples);
    void deleteVoices();

    using Echoes = std::array<Echo, 3>;
    static std::shared_ptr<const Echoes> loadEchoes (const juce::File& folder);
    const std::shared_ptr<const Echoes> echoes;             // the same memory for all plugins in the music app (about 80 MB)
    juce::dsp::ProcessSpec spec { 0, 0, 2 };
    int numInputs = 1;                                      // 2: middle and side

    std::atomic<Key> wanted;
    std::atomic<Key> active;                                // key of the newest voice
    std::atomic<bool> offline { false };
    std::atomic<Voice*> ready { nullptr };                  // worker -> audio thread
    std::atomic<Voice*> retired { nullptr };                // audio thread -> worker
    std::atomic<int> numSwitches { 0 };

    // audio thread only
    std::vector<std::unique_ptr<Voice>> voices;             // oldest first. Live: at most 2.
    bool hasHeardSound = false;                             // the newest voice got a sound since its start or reset()
    int moveLength = 1, ringOutLength = 1, decayPause = 1;
    juce::AudioBuffer<float> clean, input, output, both;
    std::vector<float> share;                               // part of the input that is left for older voices
};
