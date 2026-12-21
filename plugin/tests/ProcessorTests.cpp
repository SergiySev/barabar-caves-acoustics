#include "TestTools.h"
#include "../src/PluginProcessor.h"
#include <thread>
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

// Only the cave, as the model makes it
void realCave (SudamaCaveProcessor& p) { set (p, "decay", 1); set (p, "tame", 0); set (p, "mix", 1); }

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
            expectWithinAbsoluteError (get (p, "decay"), 0.35f, 1e-6f);
            expectEquals (get (p, "tame"), 0.5f);
            expectEquals (get (p, "predelay"), 0.0f);
            expectEquals (get (p, "lowcut"), 20.0f);
            expectEquals (get (p, "highcut"), 20000.0f);
            expectEquals (get (p, "mix"), 0.25f);
            auto text = [&] (const char* id) { return p.params.getParameter (id)->getCurrentValueAsText(); };
            expectEquals (text ("tame"), juce::String ("50%"));
            expectEquals (text ("predelay"), juce::String ("0 ms"));
            expectEquals (text ("lowcut"), juce::String ("Off"));
            expectEquals (text ("highcut"), juce::String ("Off"));
            set (p, "lowcut", 120); set (p, "highcut", 6500);
            expectEquals (text ("lowcut"), juce::String ("120 Hz"));
            expectEquals (text ("highcut"), juce::String ("6.5 kHz"));
            auto typed = [&] (const char* id, const char* words) { auto* x = p.params.getParameter (id); return x->convertFrom0to1 (x->getValueForText (words)); };
            expectWithinAbsoluteError (typed ("lowcut", "120 Hz"), 120.0f, 0.5f);
            expectWithinAbsoluteError (typed ("highcut", "6.5 kHz"), 6500.0f, 1.0f);
            expectWithinAbsoluteError (typed ("highcut", "3000"), 3000.0f, 1.0f);
            for (auto* words : { "8", "8k", "8 kHz", "8000", "8000 Hz", "8,0 kHz" })
                expectWithinAbsoluteError (typed ("highcut", words), 8000.0f, 2.0f, words);
            expectWithinAbsoluteError (typed ("highcut", "1,5 kHz"), 1500.0f, 1.0f);
            expectWithinAbsoluteError (typed ("highcut", "50 Hz"), 1000.0f, 1.0f);     // the lowest value, not Off
            expectWithinAbsoluteError (typed ("predelay", "12,5 ms"), 12.5f, 0.01f);
            expectWithinAbsoluteError (typed ("decay", "35,5%"), 0.355f, 1e-4f);
            set (p, "highcut", 1000); set (p, "lowcut", 999.7f);
            expectEquals (text ("lowcut"), text ("highcut"));                        // not "1000 Hz"
            expectWithinAbsoluteError (typed ("lowcut", "80"), 80.0f, 0.5f);
            for (auto* words : { "", "abc" })
            {
                expectEquals (typed ("lowcut", words), 20.0f);
                expectEquals (typed ("highcut", words), 20000.0f);
            }
            expectEquals (typed ("lowcut", "off"), 20.0f);
            expectEquals (typed ("highcut", "Off"), 20000.0f);
            expectWithinAbsoluteError (typed ("predelay", "35 ms"), 35.0f, 0.01f);
            expectEquals (p.params.getParameterRange ("decay").start, 0.1f);
            expectEquals (p.params.getParameterRange ("decay").end, 1.0f);
            expectEquals (p.params.getParameter ("position")->getCurrentValueAsText(), juce::String ("Hall"));
            expectEquals (p.params.getParameter ("mix")->getCurrentValueAsText(), juce::String ("25%"));
            expectEquals (p.params.getParameter ("mix")->getValueForText ("40%"), 0.4f);
            expectEquals (p.problem(), juce::String());
            start (p);
            expectEquals (p.getTailLengthSeconds(), 35.25);       // the echo and the longest pre-delay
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

        beginTest ("stereo: the same sound on both sides gives the middle echo, left and right give different echoes");
        {
            auto click = [&] (float left, float right, bool monoTrack)
            {
                SudamaCaveProcessor p (echoFolder());
                if (monoTrack) expect (p.setBusesLayout (layout (mono, stereo)));
                realCave (p);
                start (p);
                juce::AudioBuffer<float> in (monoTrack ? 1 : 2, 96000);
                in.clear();
                in.setSample (0, 0, left);
                if (! monoTrack) in.setSample (1, 0, right);
                return play (p, in);
            };
            const auto monoTrack = click (1, 0, true), both = click (1, 1, false), left = click (1, 0, false), right = click (0, 1, false);
            auto differenceDb = [] (const juce::AudioBuffer<float>& a, const juce::AudioBuffer<float>& b)
            {
                auto d = a;
                for (int c = 0; c < 2; ++c) d.addFrom (c, 0, b, c, 0, b.getNumSamples(), -1.0f);
                return 10 * std::log10 (energy (d) / energy (a) + 1e-20);
            };
            expectLessThan (differenceDb (both, monoTrack), -60.0);
            expectGreaterThan (differenceDb (left, right), -3.0);
            expectWithinAbsoluteError (10 * std::log10 (energy (left) / energy (right)), 0.0, 1.5);
            auto sum = left;
            for (int c = 0; c < 2; ++c) sum.addFrom (c, 0, right, c, 0, 96000);
            expectLessThan (differenceDb (both, sum), -60.0);

            // left is middle + side, right is middle - side
            auto echo = *loadEcho (echoFolder(), Position::hall);
            shapeEcho (echo, 1.0);
            auto expected = [&] (float sideSign)
            {
                juce::AudioBuffer<float> e (2, 96000);
                for (int c = 0; c < 2; ++c)
                {
                    e.copyFrom (c, 0, echo.samples, c, 0, 96000);
                    e.addFrom (c, 0, echo.samples, 2 + c, 0, 96000, sideSign);
                }
                e.applyGain (0.5f);
                return e;
            };
            expectLessThan (differenceDb (left, expected (1)), -60.0);
            expectLessThan (differenceDb (right, expected (-1)), -60.0);
        }

        beginTest ("pre-delay moves only the echo");
        {
            auto render = [&] (float ms, float mix)
            {
                SudamaCaveProcessor p (echoFolder());
                realCave (p);
                set (p, "predelay", ms); set (p, "mix", mix);
                start (p);
                juce::AudioBuffer<float> in (2, 48000);
                in.clear();
                in.setSample (0, 0, 1);
                return play (p, in);
            };
            const auto now = render (0, 1), later = render (100, 1), mixed = render (100, 0.25f);
            float worst = 0;
            for (int i = 0; i < 4800; ++i) worst = juce::jmax (worst, std::abs (later.getSample (0, i)));
            expectLessThan (worst, 1e-6f);
            for (int i = 4800; i < 48000; ++i) worst = juce::jmax (worst, std::abs (later.getSample (0, i) - now.getSample (0, i - 4800)));
            expectLessThan (worst, 1e-5f);
            expectWithinAbsoluteError (mixed.getSample (0, 0), std::cos (0.25f * juce::MathConstants<float>::halfPi), 1e-5f);
        }

        beginTest ("the filters change only the cave sound");
        {
            auto levelDb = [&] (const char* id, float value, double hz)     // of a steady tone in the cave
            {
                SudamaCaveProcessor p (echoFolder());
                realCave (p);
                set (p, id, value);
                start (p);
                juce::AudioBuffer<float> in (2, 96000);
                for (int i = 0; i < 96000; ++i)
                    for (int c = 0; c < 2; ++c) in.setSample (c, i, 0.02f * (float) std::sin (juce::MathConstants<double>::twoPi * hz * i / 48000));
                const auto out = play (p, in);
                return juce::Decibels::gainToDecibels (out.getRMSLevel (0, 48000, 48000));
            };
            expectWithinAbsoluteError (levelDb ("highcut", 1000, 8000) - levelDb ("mix", 1, 8000), -36.0f, 3.0f);   // 3 octaves
            expectWithinAbsoluteError (levelDb ("lowcut", 800, 100) - levelDb ("mix", 1, 100), -36.0f, 3.0f);
            expectWithinAbsoluteError (levelDb ("lowcut", 100, 3000) - levelDb ("mix", 1, 3000), 0.0f, 0.3f);

            SudamaCaveProcessor p (echoFolder());
            set (p, "mix", 0); set (p, "lowcut", 1000); set (p, "highcut", 1000);
            start (p);
            const auto in = noise (2, 48000);
            const auto out = play (p, in);
            expect (same (out, 0, in, 0) && same (out, 1, in, 1));
        }

        beginTest ("the cave sound stays at or below 0 dB, and your sound is not limited");
        {
            SudamaCaveProcessor p (echoFolder());
            realCave (p);
            start (p);
            juce::AudioBuffer<float> in (2, 48000 * 12);
            for (int i = 0; i < in.getNumSamples(); ++i)
                for (int c = 0; c < 2; ++c) in.setSample (c, i, 0.9f * (float) std::sin (juce::MathConstants<double>::twoPi * 34.5 * i / 48000));
            const auto out = play (p, in);
            expectLessOrEqual (out.getMagnitude (0, in.getNumSamples()), 1.0f);
            expectGreaterThan (out.getMagnitude (0, in.getNumSamples()), 0.9f);

            set (p, "mix", 0);
            start (p);
            auto loud = in;
            loud.applyGain (4.0f);
            const auto dry = play (p, loud);
            expect (same (dry, 0, loud, 0));
        }

        beginTest ("moving every control while playing makes no click");
        {
            auto in = juce::AudioBuffer<float> (2, 48000 * 8);
            for (int i = 0; i < in.getNumSamples(); ++i)
                for (int c = 0; c < 2; ++c) in.setSample (c, i, 0.3f * (float) std::sin (juce::MathConstants<double>::twoPi * (c == 0 ? 220 : 330) * i / 48000));
            auto render = [&] (bool move)
            {
                SudamaCaveProcessor p (echoFolder());
                p.setNonRealtime (true);
                start (p);
                juce::Random random (6);
                juce::AudioBuffer<float> out (in);
                juce::MidiBuffer midi;
                for (int pos = 0, number = 0; pos < in.getNumSamples(); pos += 480, ++number)
                {
                    if (move && number > 100 && number % 10 == 0)
                        for (auto* id : { "position", "decay", "tame", "predelay", "lowcut", "highcut", "mix" })
                            if (random.nextInt (4) == 0) p.params.getParameter (id)->setValueNotifyingHost (random.nextFloat());
                    juce::AudioBuffer<float> part (out.getArrayOfWritePointers(), 2, pos, 480);
                    p.processBlock (part, midi);
                }
                float step = 0;
                for (int c = 0; c < 2; ++c)
                    for (int i = 1; i < out.getNumSamples(); ++i) step = juce::jmax (step, std::abs (out.getSample (c, i) - out.getSample (c, i - 1)));
                return step;
            };
            const float steady = render (false), moving = render (true);
            logMessage ("biggest step: steady " + juce::String (steady, 4) + ", moving " + juce::String (moving, 4));
            expectLessThan (moving, 4.0f * steady);       // the cave alone can be louder than the mix at 25%
        }

        beginTest ("mono and stereo tracks");
        {
            SudamaCaveProcessor p (echoFolder());
            expect (p.checkBusesLayoutSupported (layout (mono, mono)));
            expect (p.checkBusesLayoutSupported (layout (mono, stereo)));
            expect (p.checkBusesLayoutSupported (layout (stereo, stereo)));
            expect (! p.checkBusesLayoutSupported (layout (stereo, mono)));
            expect (! p.checkBusesLayoutSupported (layout (juce::AudioChannelSet::create5point1(), juce::AudioChannelSet::create5point1())));

            auto in = noise (1, 24000);
            in.applyGain (0.2f);              // below the limiter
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
                worst = juce::jmax (worst, std::abs (a.getSample (0, i) - b.getSample (0, i)));      // one ear: adding both ears would lose high notes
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
                set (p, "tame", 0.8f); set (p, "predelay", 30); set (p, "lowcut", 90); set (p, "highcut", 7000);
                p.getStateInformation (state);
            }
            SudamaCaveProcessor p (echoFolder());
            start (p);                        // some music apps prepare first and load the settings later
            p.setStateInformation (state.getData(), (int) state.getSize());
            expectEquals (get (p, "position"), 2.0f);
            expectWithinAbsoluteError (get (p, "decay"), 0.4f, 1e-4f);
            expectWithinAbsoluteError (get (p, "mix"), 1.0f, 1e-4f);
            expectWithinAbsoluteError (get (p, "tame"), 0.8f, 1e-4f);
            expectWithinAbsoluteError (get (p, "predelay"), 30.0f, 1e-2f);
            expectWithinAbsoluteError (get (p, "lowcut"), 90.0f, 0.1f);
            expectWithinAbsoluteError (get (p, "highcut"), 7000.0f, 1.0f);
            set (p, "predelay", 0); set (p, "lowcut", 20); set (p, "highcut", 20000);   // to compare with the echo file
            if (prepareAgain) start (p);
            else juce::Thread::sleep (1000);  // nothing plays yet: the worker thread gets the echo ready

            auto echo = *loadEcho (echoFolder(), Position::doorway);
            shapeEcho (echo, 0.4);
            tameEcho (echo, 0.8);
            juce::AudioBuffer<float> click (2, echo.samples.getNumSamples());
            click.clear();
            click.setSample (0, 0, 1); click.setSample (1, 0, 1);
            auto out = play (p, click);
            const double loud = energy (out);
            for (int c = 0; c < 2; ++c) out.addFrom (c, 0, echo.samples, c, 0, out.getNumSamples(), -1.0f);
            expectWithinAbsoluteError (loud / energy (middleOf (echo.samples)), 1.0, 1e-2);
            expectLessThan (10 * std::log10 (energy (out)), -60.0);

            const char junk[] = "this is not a saved state";
            p.setStateInformation (junk, sizeof (junk));
            expectEquals (get (p, "position"), 2.0f);
        }

        beginTest ("presets");
        {
            SudamaCaveProcessor p (echoFolder());
            auto all = [&]
            {
                juce::String text;
                for (auto* id : { "position", "decay", "tame", "predelay", "lowcut", "highcut", "mix" })
                    text << p.params.getParameter (id)->getCurrentValueAsText() << " | ";
                return text;
            };
            expectEquals (p.getNumPrograms(), 8);
            expectEquals (p.getCurrentProgram(), 0);
            expectEquals (p.matchingPreset(), 0);                // the first preset is the start settings
            const auto startSettings = all();

            juce::StringArray names, settings;
            for (int i = 0; i < p.getNumPrograms(); ++i)
            {
                p.setCurrentProgram (i);
                expectEquals (p.getCurrentProgram(), i);
                expectEquals (p.matchingPreset(), i);
                expect (p.getProgramName (i).isNotEmpty());
                names.addIfNotAlreadyThere (p.getProgramName (i));
                settings.addIfNotAlreadyThere (all());
            }
            expectEquals (names.size(), p.getNumPrograms());     // no two presets are the same
            expectEquals (settings.size(), p.getNumPrograms());
            p.setCurrentProgram (0);
            expectEquals (all(), startSettings);

            p.setCurrentProgram (1);
            expectEquals (p.getProgramName (1), juce::String ("Real cave: hall"));
            expectEquals (all(), juce::String ("Hall | 100% | 0% | 0 ms | Off | Off | 45% | "));

            for (int wrong : { -1, 8, 1000 })                    // a music app may ask for anything
            {
                p.setCurrentProgram (wrong);
                expectEquals (p.getCurrentProgram(), 1);
                expectEquals (p.getProgramName (wrong), juce::String());
            }
            expectEquals (p.matchingPreset(), 1);

            set (p, "decay", 0.8f);
            expectEquals (p.matchingPreset(), -1);               // changed by hand
            expectEquals (p.getCurrentProgram(), 1);
        }

        beginTest ("a saved song keeps changes made after a preset");
        {
            juce::MemoryBlock state;
            {
                SudamaCaveProcessor p (echoFolder());
                p.setCurrentProgram (3);
                set (p, "decay", 0.77f);
                p.getStateInformation (state);
            }
            SudamaCaveProcessor p (echoFolder());
            p.setStateInformation (state.getData(), (int) state.getSize());
            expectEquals (p.getCurrentProgram(), 3);             // so the music app does not choose the preset again
            expectWithinAbsoluteError (get (p, "decay"), 0.77f, 1e-4f);
            expectEquals (get (p, "position"), 2.0f);
            for (auto* bad : { "-1", "8", "abc", "99999999999" })
            {
                auto xml = juce::AudioProcessor::getXmlFromBinary (state.getData(), (int) state.getSize());
                xml->setAttribute ("preset", bad);
                juce::MemoryBlock damaged;
                juce::AudioProcessor::copyXmlToBinary (*xml, damaged);
                p.setStateInformation (damaged.getData(), (int) damaged.getSize());
                expect (juce::isPositiveAndBelow (p.getCurrentProgram(), p.getNumPrograms()), bad);
                expectWithinAbsoluteError (get (p, "decay"), 0.77f, 1e-4f);
            }
        }

        beginTest ("every preset sounds, and changing presets while playing makes no invalid numbers");
        {
            SudamaCaveProcessor p (echoFolder());
            start (p);
            for (int i = 0; i < p.getNumPrograms(); ++i)
            {
                p.setCurrentProgram (i);
                auto out = play (p, noise (2, 24000));
                expect (allFinite (out) && energy (out) > 1.0, p.getProgramName (i));
            }
        }

        beginTest ("a song from the first version opens");
        {
            juce::XmlElement old ("SudamaCave");
            for (auto [id, value] : { std::pair { "position", 1.0 }, std::pair { "decay", 0.6 }, std::pair { "mix", 0.4 } })
            {
                auto* x = old.createNewChildElement ("PARAM");
                x->setAttribute ("id", id);
                x->setAttribute ("value", value);
            }
            juce::MemoryBlock state;
            juce::AudioProcessor::copyXmlToBinary (old, state);
            SudamaCaveProcessor p (echoFolder());
            set (p, "tame", 1); set (p, "predelay", 99); set (p, "lowcut", 300); set (p, "highcut", 3000);
            p.setStateInformation (state.getData(), (int) state.getSize());
            expectEquals (get (p, "predelay"), 0.0f);
            expectEquals (get (p, "position"), 1.0f);
            expectWithinAbsoluteError (get (p, "decay"), 0.6f, 1e-4f);
            expectWithinAbsoluteError (get (p, "mix"), 0.4f, 1e-4f);
            expectEquals (get (p, "tame"), 0.5f);
            expectEquals (get (p, "lowcut"), 20.0f);
            expectEquals (get (p, "highcut"), 20000.0f);
        }

        beginTest ("a damaged song gives no invalid numbers");
        for (auto* bad : { "-5", "0", "nan", "inf", "1e30" })
        {
            juce::XmlElement song ("SudamaCave");
            for (auto* id : { "position", "decay", "tame", "predelay", "lowcut", "highcut", "mix" })
            {
                auto* x = song.createNewChildElement ("PARAM");
                x->setAttribute ("id", id);
                x->setAttribute ("value", bad);
            }
            juce::MemoryBlock state;
            juce::AudioProcessor::copyXmlToBinary (song, state);
            SudamaCaveProcessor p (echoFolder());
            p.setStateInformation (state.getData(), (int) state.getSize());
            for (auto* id : { "position", "decay", "tame", "predelay", "lowcut", "highcut", "mix" })
                expect (std::isfinite (get (p, id)), juce::String (id) + " " + bad);
            if (juce::String (bad) == "nan")
                expectEquals (get (p, "mix"), 0.25f);      // the default
            start (p);
            expect (allFinite (play (p, noise (2, 4800))), bad);
        }

        beginTest ("an impossible sample rate does no harm");
        {
            SudamaCaveProcessor p (echoFolder());
            start (p, 0, 0);
            const auto in = noise (2, 4800);
            expect (allFinite (play (p, in)));
            start (p);
            expect (allFinite (play (p, in)));
        }

        beginTest ("reset waits until the audio thread is done");
        {
            // Some music apps call reset() while a block is still running. They hold this lock for each block.
            SudamaCaveProcessor p (echoFolder());
            start (p);
            std::atomic<bool> done { false };
            std::thread other;
            {
                const juce::ScopedLock block (p.getCallbackLock());
                other = std::thread ([&] { p.reset(); done = true; });
                juce::Thread::sleep (200);
                expect (! done);
            }
            other.join();
            expect (done);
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

        beginTest ("after bypass there is no echo of what played during it");
        {
            SudamaCaveProcessor p (echoFolder());
            start (p);
            play (p, noise (2, 48000));
            play (p, noise (2, 48000), 512, true);
            juce::AudioBuffer<float> silence (2, 3 * 48000);
            silence.clear();
            const auto out = play (p, silence);
            expectEquals (out.getMagnitude (0, out.getNumSamples()), 0.0f);
        }

        beginTest ("after bypass the cave hears a running sound without a click");
        {
            // A deep tone runs all the time, and bypass ends at its highest point. A click would put high notes into the echo.
            SudamaCaveProcessor p (echoFolder());
            realCave (p);
            start (p);
            juce::AudioBuffer<float> deep (2, 48000);
            for (int c = 0; c < 2; ++c)
                for (int i = 0; i < 48000; ++i)
                    deep.setSample (c, i, 0.25f * (float) std::cos (juce::MathConstants<double>::twoPi * 100 * i / 48000));
            play (p, deep, 512, true);
            const auto high = highPart (play (p, deep), 0);
            const auto db = juce::Decibels::gainToDecibels (high.getRMSLevel (0, 4800, 24000), -200.0f);
            logMessage ("high notes after bypass: " + juce::String (db, 1) + " dB");
            expectLessThan (db, -70.0f);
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
            expect (allFinite (out) && out.getMagnitude (0, 44100) > 0.0f);
            juce::AudioBuffer<float> empty (2, 0);
            juce::MidiBuffer midi;
            p.processBlock (empty, midi);
        }
    }
};
static ProcessorTests processorTests;
