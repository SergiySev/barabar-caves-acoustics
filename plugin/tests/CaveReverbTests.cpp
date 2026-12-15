#include "TestTools.h"
#include "../src/CaveReverb.h"
using namespace testtools;

namespace
{
using Signal = std::vector<float>;
struct Stereo { Signal l, r; };

// Feeds a whole signal in blocks. beforeBlock (block number) runs before each block.
Stereo run (CaveReverb& cave, const Signal& in, int block, std::function<void (int)> beforeBlock = {})
{
    Stereo out { Signal (in.size()), Signal (in.size()) };
    int number = 0;
    for (size_t pos = 0; pos < in.size(); pos += (size_t) block)
    {
        if (beforeBlock) beforeBlock (number++);
        cave.process (in.data() + pos, out.l.data() + pos, out.r.data() + pos, (int) juce::jmin ((size_t) block, in.size() - pos));
    }
    return out;
}

Signal tone (double hz, double rate, double seconds)
{
    Signal s ((size_t) (rate * seconds));
    for (size_t i = 0; i < s.size(); ++i)
        s[i] = (float) std::sin (juce::MathConstants<double>::twoPi * hz * (double) i / rate);
    return s;
}

float peak (const Signal& s, size_t from = 0)
{
    float p = 0;
    for (size_t i = from; i < s.size(); ++i) p = juce::jmax (p, std::abs (s[i]));
    return p;
}

float biggestStep (const Signal& s, size_t from = 1)
{
    float p = 0;
    for (size_t i = from; i < s.size(); ++i) p = juce::jmax (p, std::abs (s[i] - s[i - 1]));
    return p;
}

double rms (const Signal& s, size_t from, size_t to)
{
    double e = 0;
    for (size_t i = from; i < to; ++i) e += (double) s[i] * s[i];
    return std::sqrt (e / (double) (to - from));
}

bool allFinite (const Stereo& s)
{
    for (auto* x : { &s.l, &s.r })
        for (auto v : *x)
            if (! std::isfinite (v)) return false;
    return true;
}
}

struct CaveReverbTests : juce::UnitTest
{
    CaveReverbTests() : UnitTest ("Reverb engine", "unit") {}

    void runTest() override
    {
        beginTest ("one click gives the echo file");
        struct Case { Position position; int block; };
        for (auto [p, block] : { Case { Position::hall, 512 }, { Position::roundRoom, 512 }, { Position::doorway, 512 },
                                 { Position::hall, 37 }, { Position::hall, 5000 } })
        {
            auto echo = *loadEcho (echoFolder(), p);
            shapeEcho (echo, 1.0);
            CaveReverb cave (echoFolder());
            expect (cave.isUsable());
            cave.request (p, 1.0f);
            cave.prepare (48000, block);
            Signal click ((size_t) echo.samples.getNumSamples());
            click[0] = 1.0f;
            const auto out = run (cave, click, block);
            double difference = 0;
            for (size_t i = 0; i < click.size(); ++i)
                difference += std::pow (out.l[i] - echo.samples.getSample (0, (int) i), 2) + std::pow (out.r[i] - echo.samples.getSample (1, (int) i), 2);
            expectLessThan (10 * std::log10 (difference / 2 / energy (echo.samples)), -60.0);
        }

        beginTest ("same loudness at all sample rates and block sizes");
        for (double hz : { 1000.0, 10000.0 })
        {
            double reference = 0;
            for (double rate : { 48000.0, 44100.0, 96000.0 })
                for (int block : { 32, 128, 2048 })
                {
                    CaveReverb cave (echoFolder());
                    cave.request (Position::hall, 0.1f);
                    cave.prepare (rate, block);
                    auto in = tone (hz, rate, 4);
                    for (auto& v : in) v *= 0.5f;
                    const auto out = run (cave, in, block);
                    expect (allFinite (out));
                    const double level = rms (out.l, (size_t) (3 * rate), out.l.size());
                    if (reference <= 0) reference = level;
                    expectWithinAbsoluteError (20 * std::log10 (level / reference), 0.0, 0.5);

                    cave.process (in.data(), nullptr, nullptr, 0);
                    Stereo big { Signal ((size_t) (2 * block)), Signal ((size_t) (2 * block)) };
                    cave.process (in.data(), big.l.data(), big.r.data(), 2 * block);
                    expect (allFinite (big));
                    expectGreaterThan (peak (big.l, (size_t) block), 0.0f);
                }
        }

        beginTest ("changes while playing make no click and no jump");
        {
            const int block = 512;
            const auto in = tone (220, 48000, 20);
            float steadyPeak = 0, steadyStep = 0;
            for (auto p : allPositions)
                for (float decay : { 0.1f, 0.5f, 1.0f })
                {
                    CaveReverb cave (echoFolder());
                    cave.request (p, decay);
                    cave.prepare (48000, block);
                    const auto out = run (cave, in, block);
                    for (auto* x : { &out.l, &out.r })
                    {
                        steadyPeak = juce::jmax (steadyPeak, peak (*x));
                        steadyStep = juce::jmax (steadyStep, biggestStep (*x, 48000));
                    }
                }

            CaveReverb cave (echoFolder());
            cave.request (Position::hall, 1.0f);
            cave.prepare (48000, block);
            juce::Random random (5);
            const auto start = juce::Time::getMillisecondCounterHiRes();
            const auto out = run (cave, in, block, [&] (int number)
            {
                if (number % 28 == 27)   // every 0.3 s
                    cave.request (allPositions[random.nextInt (3)], std::array { 0.1f, 0.5f, 1.0f }[(size_t) random.nextInt (3)]);
                const auto due = start + number * block / 48.0;   // real time, so the worker thread can keep up
                while (juce::Time::getMillisecondCounterHiRes() < due) juce::Thread::sleep (1);
            });
            expect (allFinite (out));
            for (auto* x : { &out.l, &out.r })
            {
                expectLessOrEqual (peak (*x), 1.41f * steadyPeak);
                expectLessOrEqual (biggestStep (*x, 48000), 1.5f * steadyStep);
            }
            expectGreaterThan (cave.getNumSwitches(), 4);
        }

        beginTest ("the old echo rings on after a change");
        {
            Signal in (48000 * 6);
            juce::Random random (3);
            for (size_t i = 0; i < 48000 * 5; ++i) in[i] = 0.2f * (random.nextFloat() * 2 - 1);
            auto render = [&] (bool change)
            {
                CaveReverb cave (echoFolder());
                cave.setOffline (true);
                cave.request (Position::hall, 1.0f);
                cave.prepare (48000, 480);
                auto out = run (cave, in, 480, [&] (int number) { if (change && number == 510) cave.request (Position::doorway, 1.0f); });
                expectEquals (cave.getNumSwitches(), change ? 1 : 0);
                return out;
            };
            // the input is silent since 5.0 s, the change is at 5.1 s: 0.3 s later the fade is at 85% (-1.4 dB)
            const auto changed = render (true), unchanged = render (false);
            const size_t from = 510 * 480 + 14400 - 2400, to = from + 4800;
            expectWithinAbsoluteError (20 * std::log10 (rms (changed.l, from, to) / rms (unchanged.l, from, to)), -1.4, 0.3);
        }

        beginTest ("export changes at the exact block, the same every time");
        {
            const auto in = tone (330, 48000, 4);
            auto render = [&] (bool change)
            {
                CaveReverb cave (echoFolder());
                cave.setOffline (true);
                cave.request (Position::hall, 0.5f);
                cave.prepare (48000, 256);
                return run (cave, in, 256, [&] (int number) { if (change && number == 100) cave.request (Position::roundRoom, 0.5f); });
            };
            const auto a = render (true), b = render (true), unchanged = render (false);
            expect (a.l == b.l && a.r == b.r);
            size_t first = 0;
            while (first < a.l.size() && juce::exactlyEqual (a.l[first], unchanged.l[first])) ++first;
            expectGreaterOrEqual ((int) first, 100 * 256);
            expectLessThan ((int) first, 101 * 256 + 1024);   // the sound needs about 10 ms to reach the listener
        }

        beginTest ("invalid numbers do not stay in the echo");
        {
            CaveReverb cave (echoFolder());
            cave.request (Position::hall, 1.0f);
            cave.prepare (48000, 256);
            auto in = tone (220, 48000, 2);
            in[1000] = std::numeric_limits<float>::quiet_NaN();
            in[1001] = std::numeric_limits<float>::infinity();
            in[1002] = -std::numeric_limits<float>::infinity();
            const auto out = run (cave, in, 256);
            expect (allFinite (out));
            expectGreaterThan (peak (out.l), 0.0f);
        }

        beginTest ("reset gives silence");
        {
            CaveReverb cave (echoFolder());
            cave.setOffline (true);
            cave.request (Position::hall, 1.0f);
            cave.prepare (48000, 256);
            run (cave, tone (220, 48000, 2), 256, [&] (int n) { if (n == 300) cave.request (Position::doorway, 1.0f); });
            cave.reset();
            const auto out = run (cave, Signal (48000), 256);
            expectEquals (peak (out.l), 0.0f);
            expectEquals (peak (out.r), 0.0f);
        }

        beginTest ("without echo files it is silent and does not crash");
        {
            CaveReverb cave (juce::File ("/nonexistent"));
            expect (! cave.isUsable());
            cave.prepare (48000, 256);
            cave.request (Position::doorway, 0.5f);
            Stereo out { Signal (256, 1.0f), Signal (256, 1.0f) };
            const auto in = tone (220, 48000, 0.1);
            cave.process (in.data(), out.l.data(), out.r.data(), 256);
            expectEquals (peak (out.l) + peak (out.r), 0.0f);
            cave.reset();
        }
    }
};
static CaveReverbTests caveReverbTests;
