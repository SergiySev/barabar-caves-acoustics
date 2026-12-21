#include "PluginProcessor.h"
#include "PluginEditor.h"

// "12,5 ms" is 12.5
static float numberIn (const juce::String& s) { return s.replaceCharacter (',', '.').getFloatValue(); }

static juce::AudioProcessorValueTreeState::ParameterLayout makeParameters()
{
    const auto percent = juce::AudioParameterFloatAttributes()
        .withStringFromValueFunction ([] (float v, int) { return juce::String (juce::roundToInt (v * 100)) + "%"; })
        .withValueFromStringFunction ([] (const juce::String& s) { return numberIn (s) / 100.0f; });

    const auto milliseconds = juce::AudioParameterFloatAttributes()
        .withStringFromValueFunction ([] (float v, int) { return juce::String (juce::roundToInt (v)) + " ms"; })
        .withValueFromStringFunction ([] (const juce::String& s) { return numberIn (s); });

    // "Off" at one end of a filter
    auto pitch = [] (float off)
    {
        return juce::AudioParameterFloatAttributes()
            .withStringFromValueFunction ([off] (float v, int)
            {
                return juce::exactlyEqual (v, off) ? juce::String ("Off")
                     : juce::roundToInt (v) < 1000 ? juce::String (juce::roundToInt (v)) + " Hz"
                     : juce::String (v / 1000, 1) + " kHz";
            })
            .withValueFromStringFunction ([off] (const juce::String& s)
            {
                const float number = numberIn (s);
                if (number <= 0)                                // "Off", or no number
                    return off;
                // "8" in High cut can only mean 8 kHz
                const bool kilo = s.containsIgnoreCase ("k")
                               || (juce::exactlyEqual (off, CutFilters::highCutOff) && number < 100 && ! s.containsIgnoreCase ("hz"));
                return kilo ? number * 1000 : number;
            });
    };
    auto pitchRange = [] (float from, float to)         // each octave gets the same space on the slider
    {
        return juce::NormalisableRange<float> (from, to,
            [] (float a, float b, float x) { return juce::jlimit (a, b, a * std::pow (b / a, x)); },
            [] (float a, float b, float v) { return std::log (v / a) / std::log (b / a); },
            [] (float a, float b, float v) { return juce::jlimit (a, b, v); });
    };

    // The second number is the plugin version that added the control. Logic needs it.
    return {
        std::make_unique<juce::AudioParameterChoice> (juce::ParameterID { "position", 1 }, "Position",
                                                      juce::StringArray { "Hall", "Round room", "Doorway" }, 0),
        std::make_unique<juce::AudioParameterFloat> (juce::ParameterID { "decay", 1 }, "Decay",
                                                     juce::NormalisableRange<float> (0.1f, 1.0f), 0.35f, percent),
        std::make_unique<juce::AudioParameterFloat> (juce::ParameterID { "mix", 1 }, "Mix",
                                                     juce::NormalisableRange<float> (0.0f, 1.0f), 0.25f, percent),
        std::make_unique<juce::AudioParameterFloat> (juce::ParameterID { "tame", 2 }, "Tame",
                                                     juce::NormalisableRange<float> (0.0f, 1.0f), 0.5f, percent),
        std::make_unique<juce::AudioParameterFloat> (juce::ParameterID { "predelay", 2 }, "Pre-delay",
                                                     juce::NormalisableRange<float> (0.0f, PreDelay::maxMs), 0.0f, milliseconds),
        std::make_unique<juce::AudioParameterFloat> (juce::ParameterID { "lowcut", 2 }, "Low cut",
                                                     pitchRange (CutFilters::lowCutOff, 1000.0f), CutFilters::lowCutOff, pitch (CutFilters::lowCutOff)),
        std::make_unique<juce::AudioParameterFloat> (juce::ParameterID { "highcut", 2 }, "High cut",
                                                     pitchRange (1000.0f, CutFilters::highCutOff), CutFilters::highCutOff, pitch (CutFilters::highCutOff))
    };
}

// Songs save the number of the preset: add new ones only at the end.
// The first one must be the start settings, because music apps show it for a new plugin.
static constexpr const char* presetControls[] { "position", "decay", "tame", "predelay", "lowcut", "highcut", "mix" };
static constexpr struct { const char* name; float values[std::size (presetControls)]; } presets[]
{
    { "Music (start settings)", { 0, 0.35f, 0.5f,  0, CutFilters::lowCutOff, CutFilters::highCutOff, 0.25f } },
    { "Real cave: hall",        { 0, 1.0f,  0.0f,  0, CutFilters::lowCutOff, CutFilters::highCutOff, 0.45f } },
    { "Real cave: round room",  { 1, 1.0f,  0.0f,  0, CutFilters::lowCutOff, CutFilters::highCutOff, 0.45f } },
    { "Real cave: doorway",     { 2, 1.0f,  0.0f,  0, CutFilters::lowCutOff, CutFilters::highCutOff, 0.45f } },
    { "Clear voice",            { 0, 0.2f,  0.8f, 40, 150.0f,                8000.0f,                0.2f } },
    { "Slow chant",             { 0, 0.7f,  0.6f,  0, 80.0f,                 CutFilters::highCutOff, 0.4f } },
    { "Distant singer",         { 2, 0.6f,  0.5f,  0, 100.0f,                6000.0f,                0.7f } },
    { "Soft background",        { 1, 0.5f,  0.8f, 20, 200.0f,                5000.0f,                0.3f } }
};

SudamaCaveProcessor::SudamaCaveProcessor (const juce::File& echoFolder)
    : AudioProcessor (BusesProperties().withInput ("Input", juce::AudioChannelSet::stereo())
                                       .withOutput ("Output", juce::AudioChannelSet::stereo())),
      params (*this, nullptr, "SudamaCave", makeParameters()),
      cave (echoFolder),
      position (*params.getRawParameterValue ("position")),
      decay (*params.getRawParameterValue ("decay")),
      tame (*params.getRawParameterValue ("tame")),
      preDelayMs (*params.getRawParameterValue ("predelay")),
      lowCutHz (*params.getRawParameterValue ("lowcut")),
      highCutHz (*params.getRawParameterValue ("highcut")),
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
    cave.request ({ (Position) juce::jlimit (0, 2, juce::roundToInt (position.load())), decay, tame });
}

void SudamaCaveProcessor::setGainTargets (bool bypassed)
{
    // Your sound and the echo are different signals, so these gains keep the loudness about equal
    const float amount = mix;
    const bool dryOnly = bypassed || ! cave.isUsable() || amount <= 0.0f;
    const bool wetOnly = ! dryOnly && amount >= 1.0f;
    const float angle = amount * juce::MathConstants<float>::halfPi;
    dryGain.setTargetValue (dryOnly ? 1.0f : wetOnly ? 0.0f : std::cos (angle));
    wetGain.setTargetValue (dryOnly ? 0.0f : wetOnly ? 1.0f : std::sin (angle));
}

void SudamaCaveProcessor::prepareToPlay (double sampleRate, int maxBlock)
{
    if (! (sampleRate > 0))
        return;

    cave.setOffline (isNonRealtime());
    sendRequest();
    cave.prepare (sampleRate, maxBlock, getTotalNumInputChannels() > 1);
    preDelay.prepare (sampleRate);
    filters.prepare (sampleRate);
    limiter.prepare (sampleRate);
    middleSide.setSize (2, juce::jmax (1, maxBlock));
    wet.setSize (2, juce::jmax (1, maxBlock));

    dryGain.reset (sampleRate, 0.02);
    wetGain.reset (sampleRate, 0.02);
    inputGain.reset (sampleRate, 0.02);
    inputGain.setCurrentAndTargetValue (1.0f);
    hasHeardSound = caveSleeps = false;
}

void SudamaCaveProcessor::clearCave()
{
    cave.reset();
    preDelay.reset();
    filters.reset();
    limiter.reset();
}

void SudamaCaveProcessor::reset()
{
    // Some music apps call this while a block is still running. JUCE holds this lock for each block.
    const juce::ScopedLock noBlockNow (getCallbackLock());
    clearCave();
    inputGain.setCurrentAndTargetValue (1.0f);
    hasHeardSound = caveSleeps = false;
}

void SudamaCaveProcessor::process (juce::AudioBuffer<float>& audio, bool bypassed)
{
    const juce::ScopedNoDenormals noDenormals;
    const bool stereoIn = getTotalNumInputChannels() > 1, stereoOut = getTotalNumOutputChannels() > 1;

    if (middleSide.getNumSamples() == 0)            // not prepared yet
        return;

    cave.setOffline (isNonRealtime());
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

    // Bypassed, and the echo has faded out: the cave sleeps. It needs no computer power,
    // and when it wakes up there is no echo of the sound that played in the meantime.
    const bool sleepNow = bypassed && ! dryGain.isSmoothing() && ! wetGain.isSmoothing();
    if (sleepNow && ! caveSleeps)
    {
        clearCave();
        inputGain.setCurrentAndTargetValue (0.0f);
    }
    caveSleeps = sleepNow;
    if (caveSleeps)
    {
        if (stereoOut && ! stereoIn)
            audio.copyFrom (1, 0, audio, 0, 0, audio.getNumSamples());
        return;
    }
    inputGain.setTargetValue (1.0f);

    for (int pos = 0; pos < audio.getNumSamples();)
    {
        const int n = juce::jmin (audio.getNumSamples() - pos, middleSide.getNumSamples());
        float* left = audio.getWritePointer (0, pos);
        float* right = stereoOut ? audio.getWritePointer (1, pos) : nullptr;
        if (stereoOut && ! stereoIn)
            juce::FloatVectorOperations::copy (right, left, n);

        // The cave hears the middle of the track and the difference between left and right
        float* middle = middleSide.getWritePointer (0);
        float* side = middleSide.getWritePointer (1);
        for (int i = 0; i < n; ++i)
        {
            const float gain = inputGain.getNextValue();
            middle[i] = gain * (stereoIn ? 0.5f * (left[i] + right[i]) : left[i]);
            side[i] = gain * (stereoIn ? 0.5f * (left[i] - right[i]) : 0.0f);
        }
        preDelay.process (middle, side, n, preDelayMs);

        float* wetL = wet.getWritePointer (0);
        float* wetR = wet.getWritePointer (1);
        cave.process (middle, side, wetL, wetR, n);
        filters.process (wetL, wetR, n, lowCutHz, highCutHz);

        for (int i = 0; i < n; ++i)
        {
            const float gain = wetGain.getNextValue();
            wetL[i] *= gain;
            wetR[i] *= gain;
        }
        // A mono output gets the left ear. Both ears together would lose 2.5 dB of the high notes.
        limiter.process (wetL, stereoOut ? wetR : nullptr, n);

        for (int i = 0; i < n; ++i)
        {
            const float gain = dryGain.getNextValue();
            left[i] = gain * left[i] + wetL[i];
            if (stereoOut)
                right[i] = gain * right[i] + wetR[i];
        }
        pos += n;
    }
}

int SudamaCaveProcessor::getNumPrograms() { return (int) std::size (presets); }

const juce::String SudamaCaveProcessor::getProgramName (int i)
{
    return juce::isPositiveAndBelow (i, getNumPrograms()) ? presets[i].name : "";
}

void SudamaCaveProcessor::setCurrentProgram (int i)
{
    if (! juce::isPositiveAndBelow (i, getNumPrograms()))
        return;
    preset = i;
    for (size_t k = 0; k < std::size (presetControls); ++k)
    {
        auto* control = params.getParameter (presetControls[k]);
        control->setValueNotifyingHost (control->convertTo0to1 (presets[i].values[k]));
    }
}

void SudamaCaveProcessor::choosePreset (int i)
{
    // The music app sees one change of each control, like a change by hand. So it can record and undo it.
    for (auto* id : presetControls) params.getParameter (id)->beginChangeGesture();
    setCurrentProgram (i);
    for (auto* id : presetControls) params.getParameter (id)->endChangeGesture();
    updateHostDisplay (ChangeDetails().withProgramChanged (true));
}

int SudamaCaveProcessor::matchingPreset() const
{
    for (int i = 0; i < (int) std::size (presets); ++i)
    {
        bool same = true;
        for (size_t k = 0; k < std::size (presetControls); ++k)
        {
            const auto* control = params.getParameter (presetControls[k]);
            same = same && std::abs (control->getValue() - control->convertTo0to1 (presets[i].values[k])) < 1e-3f;
        }
        if (same)
            return i;
    }
    return -1;
}

void SudamaCaveProcessor::getStateInformation (juce::MemoryBlock& block)
{
    if (auto xml = params.copyState().createXml())
    {
        xml->setAttribute ("preset", preset.load());
        copyXmlToBinary (*xml, block);
    }
}

void SudamaCaveProcessor::setStateInformation (const void* data, int size)
{
    if (auto xml = getXmlFromBinary (data, size); xml != nullptr && xml->hasTagName (params.state.getType()))
    {
        for (auto* control : xml->getChildIterator())       // a damaged number: use the default
            if (! std::isfinite (control->getDoubleAttribute ("value")))
                control->removeAttribute ("value");
        params.replaceState (juce::ValueTree::fromXml (*xml));
        const int saved = xml->getIntAttribute ("preset");
        preset = juce::isPositiveAndBelow (saved, getNumPrograms()) ? saved : 0;   // only the number: the controls stay as saved
    }
    sendRequest();                                // the echo gets ready before the song plays
}

juce::AudioProcessorEditor* SudamaCaveProcessor::createEditor()
{
    return new SudamaCaveEditor (*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new SudamaCaveProcessor(); }
