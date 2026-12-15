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
            expectEquals (e->samples.getNumChannels(), 2);
            expectEquals (e->samples.getNumSamples(), 35 * 48000);
            expectEquals (e->sampleRate, 48000.0);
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
            folder.deleteRecursively();
        }

        beginTest ("shaped echoes have equal energy");
        for (auto p : allPositions)
            for (double decay : { 1.0, 0.1 })
            {
                auto e = *loadEcho (echoFolder(), p);
                shapeEcho (e, decay);
                expectWithinAbsoluteError (energy (e.samples), 1.0, 1e-3);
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
            for (int c = 0; c < 2; ++c)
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
        }
    }
};
static EchoTests echoTests;
