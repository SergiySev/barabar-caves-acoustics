#include "TestTools.h"
using namespace testtools;

struct EchoTests : juce::UnitTest
{
    EchoTests() : UnitTest ("Echo files", "unit") {}

    void runTest() override
    {
        beginTest ("every position loads");
        for (auto p : allPositions)
        {
            auto e = loadEcho (echoFolder(), p);
            expect (e.has_value());
            if (! e) return;
            expectEquals (e->samples.getNumChannels(), 4);
            expectEquals (e->samples.getNumSamples(), 35 * 48000);
            expectEquals (e->sampleRate, 48000.0);
            expectEquals ((int) e->resonances.size(), 644);
        }

        beginTest ("no direct sound, and middle and side are different echoes with the same loudness");
        for (auto p : allPositions)
        {
            const auto e = *loadEcho (echoFolder(), p);
            // 2 m: the direct sound would come 5.8 ms + 4.7 ms (filter delay of the model) after the click. In the
            // old files it was the loudest moment. Now nothing in the first 11 ms is near the loudest moment.
            if (p != Position::doorway)
                expectLessThan (highPart (e.samples, 0).getMagnitude (0, 528), 0.25f * highPart (e.samples, 0).getMagnitude (0, 48000));

            const auto middle = highPart (e.samples, 0), side = highPart (e.samples, 2);
            expectWithinAbsoluteError (10 * std::log10 (energy (side) / energy (middle)), 0.0, 1.0);
            for (int c = 0; c < 2; ++c)
            {
                double both = 0, a = 0, b = 0;
                for (int i = 0; i < middle.getNumSamples(); ++i)
                {
                    const double x = middle.getSample (c, i), y = side.getSample (c, i);
                    both += x * y; a += x * x; b += y * y;
                }
                expectLessThan (std::abs (both) / std::sqrt (a * b), 0.05);
            }
        }

        beginTest ("missing or damaged files are refused");
        {
            auto folder = juce::File::createTempFile ("echo");
            expect (! loadEcho (folder, Position::hall).has_value());
            folder.createDirectory();
            juce::MemoryBlock junk (100);
            juce::Random (1).fillBitsRandomly (junk.getData(), junk.getSize());
            folder.getChildFile ("hall.flac").replaceWithData (junk.getData(), junk.getSize());
            expect (! loadEcho (folder, Position::hall).has_value());

            // a download that stopped in the middle
            juce::MemoryBlock whole;
            echoFolder().getChildFile ("hall.flac").loadFileAsData (whole);
            folder.getChildFile ("hall.flac").replaceWithData (whole.getData(), whole.getSize() / 2);
            expect (! loadEcho (folder, Position::hall).has_value());

            // the list of resonances is missing, or damaged
            folder.getChildFile ("hall.flac").replaceWithData (whole.getData(), whole.getSize());
            expect (! loadEcho (folder, Position::hall).has_value());
            const auto list = echoFolder().getChildFile ("hall.txt").loadFileAsString();
            folder.getChildFile ("hall.txt").replaceWithText (list);
            expect (loadEcho (folder, Position::hall).has_value());
            for (auto* bad : { "", "# only a comment\n", "34.5 39 1 2\n", "34.5 0 1 2 3 4\n", "34.5 nan 1 2 3 4\n", "-5 39 1 2 3 4\n", "hello a b c d e\n" })
            {
                folder.getChildFile ("hall.txt").replaceWithText (bad);
                expect (! loadEcho (folder, Position::hall).has_value(), bad);
            }
            folder.deleteRecursively();
        }

        beginTest ("shaped echoes have equal energy");
        for (auto p : allPositions)
            for (double decay : { 1.0, 0.1 })
            {
                auto e = *loadEcho (echoFolder(), p);
                shapeEcho (e, decay);
                expectWithinAbsoluteError (energy (middleOf (e.samples)), 1.0, 1e-3);
            }

        beginTest ("decay 100% keeps the real echo");
        for (auto p : allPositions)
        {
            const auto original = *loadEcho (echoFolder(), p);
            auto e = original;
            shapeEcho (e, 1.0);
            const double gain = std::sqrt (energy (e.samples) / energy (original.samples));
            const double peak = original.samples.getMagnitude (0, original.samples.getNumSamples()) * gain;
            double worst = 0;
            for (int c = 0; c < 4; ++c)
                for (int i = 0; i < e.samples.getNumSamples(); ++i)
                    worst = juce::jmax (worst, std::abs (e.samples.getSample (c, i) - gain * original.samples.getSample (c, i)));
            expectLessThan (worst, 1e-5 * peak);
        }

        beginTest ("decay 50% halves the low echo time");
        for (auto p : allPositions)
        {
            const auto original = *loadEcho (echoFolder(), p);
            auto e = original;
            shapeEcho (e, 0.5);
            expectWithinAbsoluteError (measureLowT60 (e.samples, e.sampleRate) / measureLowT60 (original.samples, original.sampleRate), 0.5, 0.05);
            logMessage ("low echo time: " + juce::String (measureLowT60 (original.samples, original.sampleRate), 1) + " s");
        }

        beginTest ("tame 100% limits the strong resonances, tame 50% takes half of the extra");
        for (auto p : allPositions)
            for (double decay : { 1.0, 0.35, 0.1 })
            {
                auto whole = *loadEcho (echoFolder(), p);
                shapeEcho (whole, decay);
                auto untouched = whole, half = whole, full = whole;
                tameEcho (untouched, 0.0);
                tameEcho (half, 0.5);
                tameEcho (full, 1.0);

                bool same = true;
                for (int c = 0; c < 4; ++c)
                    for (int i = 0; i < whole.samples.getNumSamples(); ++i)
                        same = same && juce::exactlyEqual (whole.samples.getSample (c, i), untouched.samples.getSample (c, i));
                expect (same);

                for (int channel : { 0, 2 })
                {
                    const auto before = loudestLowTone (whole, channel), middle = loudestLowTone (half, channel), after = loudestLowTone (full, channel);
                    logMessage ("decay " + juce::String (decay, 2) + (channel == 0 ? " middle: " : " side:   ") + juce::String (before.db, 1) + " dB at "
                                + juce::String (before.hz, 1) + " Hz, tame 50%: " + juce::String (middle.db, 1) + " dB, tame 100%: " + juce::String (after.db, 1) + " dB at " + juce::String (after.hz, 1) + " Hz");
                    expectLessThan (after.db, 20.5);
                    if (decay < 0.5) expectLessThan (after.db, 18.0);
                    expectLessOrEqual (middle.db, before.db + 0.1);
                    if (before.db > 18)
                        expectWithinAbsoluteError (middle.db, 15 + (before.db - 15) / 2, 2.0);
                }

                // only the low notes change
                auto difference = highPart (full.samples, 0);
                const auto high = highPart (whole.samples, 0);
                for (int c = 0; c < 2; ++c) difference.addFrom (c, 0, high, c, 0, high.getNumSamples(), -1.0f);
                expectLessThan (10 * std::log10 (energy (difference) / energy (high)), -50.0);
            }
    }
};
static EchoTests echoTests;
