#include "PluginProcessor.h"
#include "PluginEditor.h"

static juce::AudioProcessorValueTreeState::ParameterLayout makeParameters()
{
    const auto percent = juce::AudioParameterFloatAttributes()
        .withStringFromValueFunction ([] (float v, int) { return juce::String (juce::roundToInt (v * 100)) + "%"; })
        .withValueFromStringFunction ([] (const juce::String& s) { return s.getFloatValue() / 100.0f; });

    return {
        std::make_unique<juce::AudioParameterChoice> (juce::ParameterID { "position", 1 }, "Position",
                                                      juce::StringArray { "Hall", "Round room", "Doorway" }, 0),
        std::make_unique<juce::AudioParameterFloat> (juce::ParameterID { "decay", 1 }, "Decay",
                                                     juce::NormalisableRange<float> (0.1f, 1.0f), 1.0f, percent),
        std::make_unique<juce::AudioParameterFloat> (juce::ParameterID { "mix", 1 }, "Mix",
                                                     juce::NormalisableRange<float> (0.0f, 1.0f), 0.25f, percent)
    };
}

SudamaCaveProcessor::SudamaCaveProcessor (const juce::File& echoFolder)
    : AudioProcessor (BusesProperties().withInput ("Input", juce::AudioChannelSet::stereo())
                                       .withOutput ("Output", juce::AudioChannelSet::stereo())),
      params (*this, nullptr, "SudamaCave", makeParameters()),
      cave (echoFolder),
      position (*params.getRawParameterValue ("position")),
      decay (*params.getRawParameterValue ("decay")),
      mix (*params.getRawParameterValue ("mix"))
{
}

juce::String SudamaCaveProcessor::problem() const
{
    return cave.isUsable() ? juce::String() : "Echo files not found. Please install the plugin again.";
}

bool SudamaCaveProcessor::isBusesLayoutSupported (const BusesLayout& layouts) const
{
    const auto in = layouts.getMainInputChannelSet(), out = layouts.getMainOutputChannelSet();
    const auto mono1 = juce::AudioChannelSet::mono(), stereo = juce::AudioChannelSet::stereo();
    return (in == mono1 && (out == mono1 || out == stereo)) || (in == stereo && out == stereo);
}

void SudamaCaveProcessor::sendRequest()
{
    cave.setOffline (isNonRealtime());
    cave.request ((Position) juce::jlimit (0, 2, juce::roundToInt (position.load())), decay);
}

void SudamaCaveProcessor::setGainTargets (bool bypassed)
{
    // Your sound and the echo are different signals, so these gains keep the loudness about equal
    const bool dryOnly = bypassed || ! cave.isUsable() || mix <= 0.0f;
    const bool wetOnly = ! dryOnly && mix >= 1.0f;
    const float angle = mix * juce::MathConstants<float>::halfPi;
    dryGain.setTargetValue (dryOnly ? 1.0f : wetOnly ? 0.0f : std::cos (angle));
    wetGain.setTargetValue (dryOnly ? 0.0f : wetOnly ? 1.0f : std::sin (angle));
}

void SudamaCaveProcessor::prepareToPlay (double sampleRate, int maxBlock)
{
    sendRequest();
    cave.prepare (sampleRate, maxBlock);
    mono.setSize (1, juce::jmax (1, maxBlock));
    wet.setSize (2, juce::jmax (1, maxBlock));

    dryGain.reset (sampleRate, 0.02);
    wetGain.reset (sampleRate, 0.02);
    hasHeardSound = false;
}

void SudamaCaveProcessor::reset()
{
    cave.reset();
    hasHeardSound = false;
}

void SudamaCaveProcessor::process (juce::AudioBuffer<float>& audio, bool bypassed)
{
    const juce::ScopedNoDenormals noDenormals;
    const bool stereoIn = getTotalNumInputChannels() > 1, stereoOut = getTotalNumOutputChannels() > 1;

    if (mono.getNumSamples() == 0)            // not prepared yet
        return;

    sendRequest();
    setGainTargets (bypassed);

    // Before the first sound there is nothing to smooth: start with the right mix
    if (! hasHeardSound)
    {
        dryGain.setCurrentAndTargetValue (dryGain.getTargetValue());
        wetGain.setCurrentAndTargetValue (wetGain.getTargetValue());
        for (int c = 0; c < getTotalNumInputChannels(); ++c)
            hasHeardSound = hasHeardSound || audio.getMagnitude (c, 0, audio.getNumSamples()) > 0.0f;
    }

    for (int pos = 0; pos < audio.getNumSamples();)
    {
        const int n = juce::jmin (audio.getNumSamples() - pos, mono.getNumSamples());
        float* left = audio.getWritePointer (0, pos);
        float* right = stereoOut ? audio.getWritePointer (1, pos) : nullptr;
        if (stereoOut && ! stereoIn)
            juce::FloatVectorOperations::copy (right, left, n);

        // The cave has one sound source
        mono.copyFrom (0, 0, left, n);
        if (stereoIn)
        {
            mono.addFrom (0, 0, right, n);
            mono.applyGain (0, 0, n, 0.5f);
        }
        cave.process (mono.getReadPointer (0), wet.getWritePointer (0), wet.getWritePointer (1), n);

        const float* wetL = wet.getReadPointer (0);
        const float* wetR = wet.getReadPointer (1);
        for (int i = 0; i < n; ++i)
        {
            const float dry = dryGain.getNextValue(), w = wetGain.getNextValue();
            if (stereoOut)
            {
                left[i] = dry * left[i] + w * wetL[i];
                right[i] = dry * right[i] + w * wetR[i];
            }
            else
                left[i] = dry * left[i] + w * 0.5f * (wetL[i] + wetR[i]);
        }
        pos += n;
    }
}

void SudamaCaveProcessor::getStateInformation (juce::MemoryBlock& block)
{
    if (auto xml = params.copyState().createXml())
        copyXmlToBinary (*xml, block);
}

void SudamaCaveProcessor::setStateInformation (const void* data, int size)
{
    if (auto xml = getXmlFromBinary (data, size); xml != nullptr && xml->hasTagName (params.state.getType()))
        params.replaceState (juce::ValueTree::fromXml (*xml));
    sendRequest();                                // the echo gets ready before the song plays
}

juce::AudioProcessorEditor* SudamaCaveProcessor::createEditor()
{
    return new SudamaCaveEditor (*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new SudamaCaveProcessor(); }
