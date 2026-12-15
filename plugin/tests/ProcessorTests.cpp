#include "TestTools.h"
#include "../src/PluginProcessor.h"
using namespace testtools;

namespace
{
void set (SudamaCaveProcessor& p, const char* id, float value)
{
    auto* parameter = p.params.getParameter (id);
    parameter->setValueNotifyingHost (parameter->convertTo0to1 (value));
}

float get (SudamaCaveProcessor& p, const char* id) { return p.params.getRawParameterValue (id)->load(); }

juce::AudioProcessor::BusesLayout layout (const juce::AudioChannelSet& in, const juce::AudioChannelSet& out)
{
    juce::AudioProcessor::BusesLayout l;
    l.inputBuses.add (in);
    l.outputBuses.add (out);
    return l;
}

void start (SudamaCaveProcessor& p, double rate = 48000, int block = 512)
{
    p.setRateAndBufferSizeDetails (rate, block);
    p.prepareToPlay (rate, block);
}

juce::AudioBuffer<float> noise (int channels, int samples)
{
    juce::AudioBuffer<float> b (channels, samples);
    juce::Random random (9);
    for (int c = 0; c < channels; ++c)
        for (int i = 0; i < samples; ++i) b.setSample (c, i, random.nextFloat() - 0.5f);
    return b;
}

// Sends the whole buffer through the plugin in blocks
juce::AudioBuffer<float> play (SudamaCaveProcessor& p, const juce::AudioBuffer<float>& in, int block = 512, bool bypassed = false)
{
    const int channels = juce::jmax (p.getTotalNumInputChannels(), p.getTotalNumOutputChannels());
    juce::AudioBuffer<float> all (channels, in.getNumSamples());
    all.clear();
    for (int c = 0; c < in.getNumChannels(); ++c) all.copyFrom (c, 0, in, c, 0, in.getNumSamples());
    juce::MidiBuffer midi;
    for (int pos = 0; pos < all.getNumSamples(); pos += block)
    {
        juce::AudioBuffer<float> part (all.getArrayOfWritePointers(), channels, pos, juce::jmin (block, all.getNumSamples() - pos));
        if (bypassed) p.processBlockBypassed (part, midi); else p.processBlock (part, midi);
    }
    return all;
}

bool same (const juce::AudioBuffer<float>& a, int ca, const juce::AudioBuffer<float>& b, int cb)
{
    for (int i = 0; i < a.getNumSamples(); ++i)
        if (! juce::exactlyEqual (a.getSample (ca, i), b.getSample (cb, i))) return false;
    return true;
}
}

struct ProcessorTests : juce::UnitTest
{
    ProcessorTests() : UnitTest ("Plugin", "unit") {}

    void runTest() override
    {
        const auto mono = juce::AudioChannelSet::mono(), stereo = juce::AudioChannelSet::stereo();

        beginTest ("controls and defaults");
        {
            SudamaCaveProcessor p (echoFolder());
            expectEquals (get (p, "position"), 0.0f);
            expectEquals (get (p, "decay"), 1.0f);
            expectEquals (get (p, "mix"), 0.25f);
            expectEquals (p.params.getParameterRange ("decay").start, 0.1f);
            expectEquals (p.params.getParameterRange ("decay").end, 1.0f);
            expectEquals (p.params.getParameter ("position")->getCurrentValueAsText(), juce::String ("Hall"));
            expectEquals (p.params.getParameter ("mix")->getCurrentValueAsText(), juce::String ("25%"));
            expectEquals (p.params.getParameter ("mix")->getValueForText ("40%"), 0.4f);
            expectEquals (p.problem(), juce::String());
            start (p);
            expectEquals (p.getTailLengthSeconds(), 35.0);
            expectEquals (p.getLatencySamples(), 0);
        }

        beginTest ("mix 0% is only your sound");
        {
            SudamaCaveProcessor p (echoFolder());
            set (p, "mix", 0);
            start (p);
            const auto in = noise (2, 48000);
            const auto out = play (p, in);
            expect (same (out, 0, in, 0) && same (out, 1, in, 1));
        }

        beginTest ("mix 100% is only the cave, and the cave hears mono");
        {
            SudamaCaveProcessor p (echoFolder());
            set (p, "mix", 1);
            start (p);
            auto in = noise (2, 48000);
            in.copyFrom (1, 0, in, 0, 0, 48000);
            in.applyGain (1, 0, 48000, -1.0f);
            const auto out = play (p, in);
            expectEquals (out.getMagnitude (0, 48000), 0.0f);
        }

        beginTest ("mono and stereo tracks");
        {
            SudamaCaveProcessor p (echoFolder());
            expect (p.checkBusesLayoutSupported (layout (mono, mono)));
            expect (p.checkBusesLayoutSupported (layout (mono, stereo)));
            expect (p.checkBusesLayoutSupported (layout (stereo, stereo)));
            expect (! p.checkBusesLayoutSupported (layout (stereo, mono)));
            expect (! p.checkBusesLayoutSupported (layout (juce::AudioChannelSet::create5point1(), juce::AudioChannelSet::create5point1())));

            const auto in = noise (1, 24000);
            SudamaCaveProcessor wide (echoFolder()), narrow (echoFolder());
            expect (wide.setBusesLayout (layout (mono, stereo)));
            expect (narrow.setBusesLayout (layout (mono, mono)));
            for (auto* x : { &wide, &narrow })
            {
                set (*x, "mix", 1);
                start (*x);
            }
            const auto a = play (wide, in), b = play (narrow, in);
            expectGreaterThan (a.getMagnitude (0, 24000), 0.0f);
            float worst = 0;
            for (int i = 0; i < 24000; ++i)
                worst = juce::jmax (worst, std::abs (0.5f * (a.getSample (0, i) + a.getSample (1, i)) - b.getSample (0, i)));
            expectLessThan (worst, 1e-5f);

            set (wide, "mix", 0);             // the dry sound of a mono track is on both sides
            start (wide);
            const auto dry = play (wide, in);
            expect (same (dry, 0, in, 0) && same (dry, 1, in, 0));
        }

        beginTest ("a saved song opens with the same echo");
        for (bool prepareAgain : { true, false })
        {
            juce::MemoryBlock state;
            {
                SudamaCaveProcessor p (echoFolder());
                set (p, "position", 2); set (p, "decay", 0.4f); set (p, "mix", 1.0f);
                p.getStateInformation (state);
            }
            SudamaCaveProcessor p (echoFolder());
            start (p);                        // some music apps prepare first and load the settings later
            p.setStateInformation (state.getData(), (int) state.getSize());
            expectEquals (get (p, "position"), 2.0f);
            expectWithinAbsoluteError (get (p, "decay"), 0.4f, 1e-4f);
            expectWithinAbsoluteError (get (p, "mix"), 1.0f, 1e-4f);
            if (prepareAgain) start (p);
            else juce::Thread::sleep (1000);  // nothing plays yet: the worker thread gets the echo ready

            auto echo = *loadEcho (echoFolder(), Position::doorway);
            shapeEcho (echo, 0.4);
            juce::AudioBuffer<float> click (2, echo.samples.getNumSamples());
            click.clear();
            click.setSample (0, 0, 1); click.setSample (1, 0, 1);
            auto out = play (p, click);
            const double loud = energy (out);
            for (int c = 0; c < 2; ++c) out.addFrom (c, 0, echo.samples, c, 0, out.getNumSamples(), -1.0f);
            expectWithinAbsoluteError (loud, 1.0, 1e-2);
            expectLessThan (10 * std::log10 (energy (out)), -60.0);

            const char junk[] = "this is not a saved state";
            p.setStateInformation (junk, sizeof (junk));
            expectEquals (get (p, "position"), 2.0f);
        }

        beginTest ("without echo files your sound is not changed");
        {
            SudamaCaveProcessor p (juce::File ("/nonexistent"));
            expect (p.problem().isNotEmpty());
            const auto in = noise (2, 9600);
            for (float mix : { 0.0f, 0.5f, 1.0f })
            {
                set (p, "mix", mix);
                start (p);
                const auto out = play (p, in);
                expect (same (out, 0, in, 0) && same (out, 1, in, 1));
            }
        }

        beginTest ("bypass gives your sound on both sides");
        {
            SudamaCaveProcessor p (echoFolder());
            expect (p.setBusesLayout (layout (mono, stereo)));
            start (p);
            const auto in = noise (1, 48000);
            const auto out = play (p, in, 512, true);
            for (int i = 24000; i < 48000; ++i)
                if (! juce::exactlyEqual (out.getSample (0, i), in.getSample (0, i)) || ! juce::exactlyEqual (out.getSample (1, i), in.getSample (0, i)))
                {
                    expect (false, "sample " + juce::String (i));
                    break;
                }
        }

        beginTest ("sound before the plugin is prepared passes through");
        {
            SudamaCaveProcessor p (echoFolder());
            const auto in = noise (2, 512);
            const auto out = play (p, in);
            expect (same (out, 0, in, 0) && same (out, 1, in, 1));
        }

        beginTest ("blocks larger than announced, and empty blocks");
        {
            SudamaCaveProcessor p (echoFolder());
            start (p, 44100, 64);
            const auto out = play (p, noise (2, 44100), 1000);
            expect (std::isfinite (out.getMagnitude (0, 44100)));
            juce::AudioBuffer<float> empty (2, 0);
            juce::MidiBuffer midi;
            p.processBlock (empty, midi);
        }
    }
};
static ProcessorTests processorTests;
