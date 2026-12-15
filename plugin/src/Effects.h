#pragma once
#include <juce_dsp/juce_dsp.h>

// Small effects around the cave echo. All work on two channels, and none of them adds a delay to the track.

// A gap before the echo. A new length fades in over 50 ms, so it makes no click and no change of pitch.
class PreDelay
{
public:
    static constexpr float maxMs = 250.0f;

    void prepare (double sampleRate);
    void reset();                                       // silence, and the next length is used at once
    void process (float* a, float* b, int numSamples, float ms) noexcept;

private:
    juce::AudioBuffer<float> memory;
    double rate = 48000;
    int writeAt = 0, now = 0, next = 0, fadeLength = 1, fadeLeft = 0;
    bool fresh = true;
};

// Low cut and high cut, 12 dB per octave each
class CutFilters
{
public:
    static constexpr float lowCutOff = 20.0f, highCutOff = 20000.0f;     // these values switch a filter off

    void prepare (double sampleRate);
    void reset();
    void process (float* l, float* r, int numSamples, float lowCutHz, float highCutHz) noexcept;

private:
    struct Cut
    {
        juce::dsp::StateVariableTPTFilter<float> filter;
        float hz = 0;                                   // moves smoothly to the wanted value
        float amount = 0;                               // 0: off, 1: on
        int untilMove = 0;                              // samples until the filter gets its next pitch
        void process (float* l, float* r, int n, float wantedHz, bool on, double sampleRate, bool atOnce) noexcept;
    };
    Cut low, high;
    double rate = 48000;
    bool fresh = true;
};

// Keeps the sound at or below 0 dB. Below -3 dB it changes nothing. Loud peaks are turned down at once and come
// back slowly. The deep notes of the cave grow slowly, so this is very smooth for them.
class SafetyLimiter
{
public:
    void prepare (double sampleRate);
    void reset();
    void process (float* l, float* r, int numSamples) noexcept;   // r can be nullptr

private:
    float level = 0, peakNow = 0, peakBefore = 0, release = 0;
    int partLeft = 1, partLength = 1;
};
