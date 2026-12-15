#pragma once
#include "CaveReverb.h"
#include "Effects.h"
#include <juce_audio_utils/juce_audio_utils.h>

// The plugin: controls, saved settings, and the mix of your sound and the cave
class SudamaCaveProcessor : public juce::AudioProcessor
{
public:
    explicit SudamaCaveProcessor (const juce::File& echoFolder = bundledEchoFolder());

    juce::AudioProcessorValueTreeState params;   // see makeParameters()
    juce::String problem() const;                // text for the user, empty when all is well

    void prepareToPlay (double sampleRate, int maxBlock) override;
    void releaseResources() override {}
    void reset() override;
    bool isBusesLayoutSupported (const BusesLayout&) const override;
    using AudioProcessor::processBlock;
    using AudioProcessor::processBlockBypassed;
    void processBlock (juce::AudioBuffer<float>& audio, juce::MidiBuffer&) override { process (audio, false); }
    void processBlockBypassed (juce::AudioBuffer<float>& audio, juce::MidiBuffer&) override { process (audio, true); }

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }

    void getStateInformation (juce::MemoryBlock&) override;
    void setStateInformation (const void*, int) override;

    const juce::String getName() const override { return "Sudama Cave"; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override { return 35.0 + PreDelay::maxMs / 1000.0; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}

private:
    void sendRequest();                          // from any thread
    void setGainTargets (bool bypassed);
    void process (juce::AudioBuffer<float>&, bool bypassed);

    CaveReverb cave;
    std::atomic<float>& position;
    std::atomic<float>& decay;
    std::atomic<float>& tame;
    std::atomic<float>& preDelayMs;
    std::atomic<float>& lowCutHz;
    std::atomic<float>& highCutHz;
    std::atomic<float>& mix;
    PreDelay preDelay;
    CutFilters filters;
    SafetyLimiter limiter;
    juce::SmoothedValue<float> dryGain, wetGain;
    bool hasHeardSound = false;                  // since prepareToPlay or reset
    juce::AudioBuffer<float> middleSide, wet;
};
