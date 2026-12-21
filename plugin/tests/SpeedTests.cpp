#include "TestTools.h"
#include "../src/CaveReverb.h"
using namespace testtools;

// Separate test ("speed"), because other work on the computer can disturb it
struct SpeedTests : juce::UnitTest
{
    SpeedTests() : UnitTest ("Speed", "speed") {}

    void runTest() override
    {
        constexpr int block = 128, second = 48000 / block;
        const double blockMs = 1000.0 * block / 48000;
        juce::Random random (1);
        std::vector<float> in (block), side (block), l (block), r (block);

        auto measure = [&] (CaveReverb& cave)
        {
            for (auto* signal : { &in, &side })
                for (auto& v : *signal) v = random.nextFloat() - 0.5f;
            const auto start = juce::Time::getHighResolutionTicks();
            cave.process (in.data(), side.data(), l.data(), r.data(), block);
            return 1000 * juce::Time::highResolutionTicksToSeconds (juce::Time::getHighResolutionTicks() - start);
        };
        auto check = [&] (std::vector<double> times, double maxAverage)
        {
            const double average = std::accumulate (times.begin(), times.end(), 0.0) / (double) times.size();
            std::sort (times.begin(), times.end());
            const double slowest = times[(size_t) ((double) times.size() * 0.999)];
            logMessage ("average " + juce::String (100 * average / blockMs, 2) + "% of real time, slowest 0.1% of blocks from "
                        + juce::String (slowest, 3) + " ms, maximum " + juce::String (times.back(), 3) + " ms");
            expectLessThan (average, maxAverage * blockMs);
            expectLessThan (slowest, 0.50 * blockMs);
        };

        CaveReverb cave (echoFolder());
        cave.setOffline (true);               // no worker thread work in the middle of the measurement
        cave.request ({ Position::hall, 1.0f, 0.5f });
        cave.prepare (48000, block, true);

        beginTest ("getting ready is fast at every sample rate");
        for (double rate : { 44100.0, 48000.0, 96000.0 })
        {
            CaveReverb other (echoFolder());
            other.request ({ Position::hall, 1.0f, 0.5f });
            const auto start = juce::Time::getMillisecondCounterHiRes();
            other.prepare (rate, block, true);
            const auto ms = juce::Time::getMillisecondCounterHiRes() - start;
            logMessage (juce::String (rate) + " Hz: " + juce::String (ms, 0) + " ms");
            expectLessThan (ms, 200.0);
        }

        beginTest ("60 s of noise, 48 kHz, 128 samples per block");
        std::vector<double> times;
        for (int b = 0; b < 60 * second; ++b)
            times.push_back (measure (cave));
        check (times, 0.10);

        beginTest ("while the old echo rings out, two convolvers run");
        times.clear();
        for (int change = 0; change < 12; ++change)
        {
            cave.request ({ allPositions[(change + 1) % 3], 1.0f, 0.5f });
            measure (cave);                   // this block builds the new echo (only during export), so it does not count
            for (int b = 1; b < 2 * second - 1; ++b)
                times.push_back (measure (cave));
            for (int b = 0; b < second; ++b)  // finish the change
                measure (cave);
        }
        expectEquals (cave.getNumSwitches(), 12);
        check (times, 0.20);

        beginTest ("clearing the echo, as at the start of bypass, fits into one block");
        times.clear();
        for (int n = 0; n < 40; ++n)
        {
            for (int b = 0; b < second / 4; ++b)
                measure (cave);
            const auto start = juce::Time::getHighResolutionTicks();
            cave.reset();
            times.push_back (1000 * juce::Time::highResolutionTicksToSeconds (juce::Time::getHighResolutionTicks() - start));
        }
        check (times, 0.20);
    }
};
static SpeedTests speedTests;
