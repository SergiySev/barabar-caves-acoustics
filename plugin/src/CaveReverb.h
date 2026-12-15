#pragma once
#include "Echo.h"
#include "TailConvolver.h"
#include <juce_dsp/juce_dsp.h>
#include <array>
#include <atomic>

// Plays a mono signal in the cave and gives the stereo echo.
//
// A change of position or decay needs a new convolver ("voice"), which takes too long for the audio thread.
// So a worker thread builds it and hands it over through an atomic pointer. Then the input moves to
// the new voice, and the old one rings out for 2 seconds. The worker deletes the old one.
//
// During export there is no hurry: the audio thread builds the voices itself, so every change is on time.
class CaveReverb : private juce::Thread
{
public:
    explicit CaveReverb (const juce::File& echoFolder);
    ~CaveReverb() override;

    bool isUsable() const noexcept { return usable; }       // all three echo files are loaded

    void request (Position, float decay) noexcept;          // from any thread, never waits
    void setOffline (bool isOffline) noexcept { offline = isOffline; }

    void prepare (double sampleRate, int maxBlock);         // not while process() runs. The echo is ready after this.
    void process (const float* monoIn, float* wetL, float* wetR, int numSamples) noexcept;
    void reset();                                           // clears all ringing sound and ends a running change

    int getNumSwitches() const noexcept { return numSwitches; }   // changes heard since prepare()
    int getNumVoices() const noexcept { return (int) voices.size(); }   // not while process() runs

private:
    using Key = juce::uint32;                               // position and decay in one number
    struct Voice
    {
        Voice (Key, const juce::AudioBuffer<float>& echo, const juce::dsp::ProcessSpec&);
        const Key key;
        juce::dsp::ConvolutionMessageQueue queue;           // one for each voice: JUCE allows one sending thread per queue
        juce::dsp::Convolution start { queue };             // the first 8192 samples, without delay
        TailConvolver tail;                                 // the rest
        int age = 0;                                        // samples since its start
    };

    void run() override;
    std::unique_ptr<Voice> build (Key);
    std::unique_ptr<Voice> nextVoice();
    void startNextVoice();
    void removeSilentVoices();
    void processChunk (const float* monoIn, float* wetL, float* wetR, int numSamples);
    void deleteVoices();

    std::array<Echo, 3> echoes;
    bool usable = false;
    juce::dsp::ProcessSpec spec { 0, 0, 2 };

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
    juce::AudioBuffer<float> clean, input, output;
    std::vector<float> share;                               // part of the input that is left for older voices
};
