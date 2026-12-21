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

    // Presets. Music apps call them programs.
    int getNumPrograms() override;
    int getCurrentProgram() override { return preset; }          // the last chosen one, also after changes by hand
    void setCurrentProgram (int) override;
    const juce::String getProgramName (int) override;
    void changeProgramName (int, const juce::String&) override {}
    void choosePreset (int);                     // from our window: also tells the music app
    int matchingPreset() const;                  // the preset with exactly these settings, or -1

private:
    void sendRequest();                          // from any thread
    void setGainTargets (bool bypassed);
    void clearCave();                            // no echo, no delayed sound
    void process (juce::AudioBuffer<float>&, bool bypassed);

    std::atomic<int> preset { 0 };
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
    juce::SmoothedValue<float> inputGain;        // into the cave: rises when the cave wakes up, so a running sound makes no click
    bool hasHeardSound = false;                  // since prepareToPlay or reset
    bool caveSleeps = false;                     // bypassed, and the echo has faded out
    juce::AudioBuffer<float> middleSide, wet;
};
