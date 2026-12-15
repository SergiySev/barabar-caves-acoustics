#pragma once
#include "Echo.h"
#include "TailConvolver.h"
#include <juce_dsp/juce_dsp.h>
#include <array>
#include <atomic>

// Plays a mono signal in the cave and gives the stereo echo.
//
// A change of position or decay needs a new convolver, which takes too long for the audio thread.
// So a worker thread builds it and hands it over through an atomic pointer. Then the input moves to
// the new convolver, and the old one rings out for 2 seconds. The worker deletes the old one.
class CaveReverb : private juce::Thread
{
public:
    explicit CaveReverb (const juce::File& echoFolder);
    ~CaveReverb() override;

    bool isUsable() const noexcept { return usable; }       // all three echo files are loaded

    void request (Position, float decay) noexcept;          // from any thread, never waits
    void setOffline (bool isOffline) noexcept { offline = isOffline; }   // export: changes happen at the exact block

    void prepare (double sampleRate, int maxBlock);         // not while process() runs. The echo is ready after this.
    void process (const float* monoIn, float* wetL, float* wetR, int numSamples) noexcept;
    void reset();                                           // clears all ringing sound

    int getNumSwitches() const noexcept { return numSwitches; }   // changes heard since prepare()

private:
    using Key = juce::uint32;                               // position and decay in one number
    struct Voice
    {
        Voice (Key, const juce::AudioBuffer<float>& echo, const juce::dsp::ProcessSpec&, juce::dsp::ConvolutionMessageQueue&);
        const Key key;
        juce::dsp::Convolution start;                       // the first 8192 samples, without delay
        TailConvolver tail;                                 // the rest
    };

    void run() override;
    std::unique_ptr<Voice> build (Key);
    void switchIfReady();
    void processChunk (const float* monoIn, float* wetL, float* wetR, int numSamples);
    void deleteVoices();

    std::array<Echo, 3> echoes;
    bool usable = false;
    juce::dsp::ProcessSpec spec { 0, 0, 2 };
    juce::dsp::ConvolutionMessageQueue queue;

    std::atomic<Key> wanted;
    std::atomic<Key> active;                                // key of the current voice
    std::atomic<bool> offline { false };
    std::atomic<Voice*> ready { nullptr };                  // worker -> audio thread
    std::atomic<Voice*> retired { nullptr };                // audio thread -> worker
    std::atomic<int> numSwitches { 0 };

    // audio thread only
    std::unique_ptr<Voice> current, old;
    int samplesSinceSwitch = 0, crossfadeLength = 1, ringOutLength = 1;
    juce::AudioBuffer<float> input, output;
};
