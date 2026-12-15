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
        cave.process (in.data() + pos, nullptr, out.l.data() + pos, out.r.data() + pos, (int) juce::jmin ((size_t) block, in.size() - pos));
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

    // Sends a click and compares the result with the echo file. RMS of the difference, relative to the echo.
    static double clickErrorDb (CaveReverb& cave, Position p, double decay)
    {
        auto echo = *loadEcho (echoFolder(), p);
        shapeEcho (echo, decay);
        Signal click ((size_t) echo.samples.getNumSamples());
        click[0] = 1.0f;
        const auto out = run (cave, click, 512);
        double difference = 0;
        for (size_t i = 0; i < click.size(); ++i)
            difference += std::pow (out.l[i] - echo.samples.getSample (0, (int) i), 2) + std::pow (out.r[i] - echo.samples.getSample (1, (int) i), 2);
        return 10 * std::log10 (difference / 2 / energy (middleOf (echo.samples)));
    }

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
            cave.request ({ p, 1.0f });
            cave.prepare (48000, block);
            Signal click ((size_t) echo.samples.getNumSamples());
            click[0] = 1.0f;
            const auto out = run (cave, click, block);
            double difference = 0;
            for (size_t i = 0; i < click.size(); ++i)
                difference += std::pow (out.l[i] - echo.samples.getSample (0, (int) i), 2) + std::pow (out.r[i] - echo.samples.getSample (1, (int) i), 2);
            expectLessThan (10 * std::log10 (difference / 2 / energy (middleOf (echo.samples))), -60.0);
        }

        beginTest ("the side signal has its own echo");
        for (auto p : allPositions)
        {
            auto echo = *loadEcho (echoFolder(), p);
            shapeEcho (echo, 1.0);
            CaveReverb cave (echoFolder());
            cave.request ({ p, 1.0f });
            cave.prepare (48000, 512, true);
            const auto length = (size_t) echo.samples.getNumSamples();
            Signal silence (length), click (length);
            click[100] = 1.0f;
            Stereo out { Signal (length), Signal (length) };
            for (size_t pos = 0; pos < length; pos += 512)
                cave.process (silence.data() + pos, click.data() + pos, out.l.data() + pos, out.r.data() + pos, (int) juce::jmin ((size_t) 512, length - pos));
            double difference = 0;
            for (size_t i = 100; i < length; ++i)
                difference += std::pow (out.l[i] - echo.samples.getSample (2, (int) i - 100), 2) + std::pow (out.r[i] - echo.samples.getSample (3, (int) i - 100), 2);
            expectLessThan (10 * std::log10 (difference / 2 / energy (middleOf (echo.samples, 2))), -60.0);
        }

        beginTest ("tame changes the echo, also while playing");
        {
            auto echo = *loadEcho (echoFolder(), Position::hall);
            shapeEcho (echo, 1.0);
            auto tamed = echo;
            tameEcho (tamed, 1.0);
            CaveReverb cave (echoFolder());
            cave.setOffline (true);
            cave.request ({ Position::hall, 1.0f, 0.0f });
            cave.prepare (48000, 512);
            cave.request ({ Position::hall, 1.0f, 1.0f });
            Signal click ((size_t) echo.samples.getNumSamples());
            click[0] = 1.0f;
            const auto out = run (cave, click, 512);
            double difference = 0, wrong = 0;
            for (size_t i = 0; i < click.size(); ++i)
            {
                difference += std::pow (out.l[i] - tamed.samples.getSample (0, (int) i), 2);
                wrong += std::pow (out.l[i] - echo.samples.getSample (0, (int) i), 2);
            }
            expectLessThan (10 * std::log10 (difference), -60.0);
            expectGreaterThan (10 * std::log10 (wrong), -20.0);
        }

        beginTest ("same loudness at all sample rates and block sizes");
        for (double hz : { 1000.0, 10000.0 })
        {
            double reference = 0;
            for (double rate : { 48000.0, 44100.0, 96000.0 })
                for (int block : { 32, 128, 2048 })
                {
                    CaveReverb cave (echoFolder());
                    cave.request ({ Position::hall, 0.1f });
                    cave.prepare (rate, block);
                    auto in = tone (hz, rate, 4);
                    for (auto& v : in) v *= 0.5f;
                    const auto out = run (cave, in, block);
                    expect (allFinite (out));
                    const double level = rms (out.l, (size_t) (3 * rate), out.l.size());
                    if (reference <= 0) reference = level;
                    expectWithinAbsoluteError (20 * std::log10 (level / reference), 0.0, 0.5);

                    cave.process (in.data(), nullptr, nullptr, nullptr, 0);
                    Stereo big { Signal ((size_t) (2 * block)), Signal ((size_t) (2 * block)) };
                    cave.process (in.data(), nullptr, big.l.data(), big.r.data(), 2 * block);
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
                    cave.request ({ p, decay });
                    cave.prepare (48000, block);
                    const auto out = run (cave, in, block);
                    for (auto* x : { &out.l, &out.r })
                    {
                        steadyPeak = juce::jmax (steadyPeak, peak (*x));
                        steadyStep = juce::jmax (steadyStep, biggestStep (*x, 48000));
                    }
                }

            CaveReverb cave (echoFolder());
            cave.request ({ Position::hall, 1.0f });
            cave.prepare (48000, block);
            juce::Random random (5);
            const auto start = juce::Time::getMillisecondCounterHiRes();
            const auto out = run (cave, in, block, [&] (int number)
            {
                if (number % 28 == 27)   // every 0.3 s
                    cave.request ({ allPositions[random.nextInt (3)], std::array { 0.1f, 0.5f, 1.0f }[(size_t) random.nextInt (3)] });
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

        beginTest ("a change is not louder than a new note");
        {
            // Compared with the steady tone before and after the change, and with the start of the same tone
            // in the new setting: a change is like a new note in a new room. Limit: 3 dB above the loudest of them.
            struct Setting { Position position; float decay; };
            std::vector<Setting> settings;
            for (auto p : allPositions)
                for (float decay : { 0.1f, 1.0f }) settings.push_back ({ p, decay });
            float worst = -100;
            for (double hz : { 82.0, 220.0, 440.0 })
            {
                const auto in = tone (hz, 48000, 6);
                auto render = [&] (Setting from, Setting to)
                {
                    CaveReverb cave (echoFolder());
                    cave.setOffline (true);
                    cave.request ({ from.position, from.decay });
                    cave.prepare (48000, 480);
                    return run (cave, in, 480, [&] (int number) { if (number == 300) cave.request ({ to.position, to.decay }); });
                };
                std::vector<float> whole, steady;
                for (auto s : settings)
                {
                    const auto out = render (s, s);
                    whole.push_back (juce::jmax (peak (out.l), peak (out.r)));
                    steady.push_back (juce::jmax (peak (Signal (out.l.begin() + 96000, out.l.begin() + 144000)), peak (Signal (out.r.begin() + 96000, out.r.begin() + 144000))));
                }
                for (size_t a = 0; a < settings.size(); ++a)
                    for (size_t b = 0; b < settings.size(); ++b)
                        if (a != b)
                        {
                            const auto out = render (settings[a], settings[b]);
                            const float during = juce::jmax (peak (out.l, 144000), peak (out.r, 144000));
                            worst = juce::jmax (worst, juce::Decibels::gainToDecibels (during / juce::jmax (steady[a], whole[b])));
                        }
            }
            logMessage ("loudest change: " + juce::String (worst, 1) + " dB");
            expectLessThan (worst, 3.0f);
        }

        beginTest ("a new setting before the first sound is used at once");
        for (bool offline : { true, false })
        {
            CaveReverb cave (echoFolder());
            cave.setOffline (offline);
            cave.request ({ Position::hall, 1.0f });
            cave.prepare (48000, 512);
            run (cave, Signal (5120), 512);                   // silence does not count as sound
            cave.request ({ Position::doorway, 0.4f });
            if (! offline) juce::Thread::sleep (1000);        // time for the worker thread
            expectLessThan (clickErrorDb (cave, Position::doorway, 0.4), -60.0);
        }

        beginTest ("reset ends a running change");
        {
            CaveReverb cave (echoFolder());
            cave.setOffline (true);
            cave.request ({ Position::hall, 1.0f });
            cave.prepare (48000, 512);
            run (cave, tone (220, 48000, 1), 512, [&] (int n)
            {
                if (n == 60) cave.request ({ Position::roundRoom, 1.0f });
                if (n == 92) cave.request ({ Position::doorway, 1.0f });
            });
            cave.reset();
            expectEquals (cave.getNumVoices(), 1);
            expectLessThan (clickErrorDb (cave, Position::doorway, 1.0), -60.0);
        }

        beginTest ("export: position changes that follow quickly are all on time");
        {
            const auto in = tone (330, 48000, 4);
            auto render = [&] (int changes)
            {
                CaveReverb cave (echoFolder());
                cave.setOffline (true);
                cave.request ({ Position::hall, 0.5f });
                cave.prepare (48000, 480);
                return run (cave, in, 480, [&] (int number)
                {
                    if (number == 100 && changes > 0) cave.request ({ Position::roundRoom, 0.5f });
                    if (number == 102 && changes > 1) cave.request ({ Position::doorway, 0.5f });
                    if (number == 150 && changes > 2) cave.request ({ Position::hall, 0.5f });
                });
            };
            std::vector<Stereo> outputs;
            for (int changes = 0; changes < 4; ++changes) outputs.push_back (render (changes));
            const int blocks[] { 100, 102, 150 };
            for (size_t c = 0; c < 3; ++c)
            {
                int first = 0;
                while (first < (int) in.size() && juce::exactlyEqual (outputs[c].l[(size_t) first], outputs[c + 1].l[(size_t) first])) ++first;
                expectGreaterOrEqual (first, blocks[c] * 480);
                expectLessThan (first, (blocks[c] + 1) * 480 + 1024);
            }
            expect (allFinite (outputs[3]));
        }

        beginTest ("export: a moving decay makes at most 5 new echoes per second");
        {
            CaveReverb cave (echoFolder());
            cave.setOffline (true);
            cave.request ({ Position::hall, 1.0f });
            cave.prepare (48000, 480);
            const auto out = run (cave, tone (330, 48000, 2), 480, [&] (int number) { cave.request ({ Position::hall, 1.0f - 0.004f * (float) number }); });
            expect (allFinite (out));
            expectGreaterThan (cave.getNumSwitches(), 7);
            expectLessThan (cave.getNumSwitches(), 11);
        }

        beginTest ("export: a position that changes all the time does not fill the memory");
        {
            CaveReverb cave (echoFolder());
            cave.setOffline (true);
            cave.prepare (48000, 480);
            int most = 0;
            run (cave, tone (330, 48000, 0.3), 480, [&] (int number)
            {
                cave.request ({ allPositions[number % 3], 0.5f });
                most = juce::jmax (most, cave.getNumVoices());
            });
            expectLessOrEqual (most, 12);
        }

        beginTest ("export: moving controls in silence costs nothing, and the first sound gets the newest setting");
        {
            CaveReverb cave (echoFolder());
            cave.setOffline (true);
            cave.request ({ Position::hall, 1.0f });
            cave.prepare (48000, 480);
            const auto start = juce::Time::getMillisecondCounterHiRes();
            run (cave, Signal (48000), 480, [&] (int number) { cave.request ({ Position::hall, 1.0f - 0.005f * (float) number }); });
            expectLessThan (juce::Time::getMillisecondCounterHiRes() - start, 500.0);
            cave.request ({ Position::doorway, 0.4f });
            expectLessThan (clickErrorDb (cave, Position::doorway, 0.4), -60.0);
        }

        beginTest ("all plugins share the echo files in memory");
        {
            CaveReverb a (echoFolder());
            const auto start = juce::Time::getMillisecondCounterHiRes();
            CaveReverb b (echoFolder());
            expectLessThan (juce::Time::getMillisecondCounterHiRes() - start, 5.0);     // loading takes much longer
            expect (a.isUsable() && b.isUsable());
            expect (a.sharesEchoesWith (b));
            CaveReverb missing (juce::File ("/nonexistent"));
            expect (! missing.isUsable() && a.isUsable());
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
                cave.request ({ Position::hall, 1.0f });
                cave.prepare (48000, 480);
                auto out = run (cave, in, 480, [&] (int number) { if (change && number == 510) cave.request ({ Position::doorway, 1.0f }); });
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
                cave.request ({ Position::hall, 0.5f });
                cave.prepare (48000, 256);
                return run (cave, in, 256, [&] (int number) { if (change && number == 100) cave.request ({ Position::roundRoom, 0.5f }); });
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
            cave.request ({ Position::hall, 1.0f });
            cave.prepare (48000, 256);
            auto in = tone (220, 48000, 2);
            in[1000] = std::numeric_limits<float>::quiet_NaN();
            in[1001] = std::numeric_limits<float>::infinity();
            in[1002] = -std::numeric_limits<float>::infinity();
            in[1003] = 1e30f;                 // a broken filter passes through such numbers before it reaches infinity
            in[1004] = -3e38f;
            in[1005] = 1e10f;
            const auto out = run (cave, in, 256);
            expect (allFinite (out));
            expectGreaterThan (peak (out.l), 0.0f);
            expectLessThan (peak (out.l), 100.0f);
        }

        beginTest ("reset gives silence");
        {
            CaveReverb cave (echoFolder());
            cave.setOffline (true);
            cave.request ({ Position::hall, 1.0f });
            cave.prepare (48000, 256);
            run (cave, tone (220, 48000, 2), 256, [&] (int n) { if (n == 300) cave.request ({ Position::doorway, 1.0f }); });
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
            cave.request ({ Position::doorway, 0.5f });
            Stereo out { Signal (256, 1.0f), Signal (256, 1.0f) };
            const auto in = tone (220, 48000, 0.1);
            cave.process (in.data(), nullptr, out.l.data(), out.r.data(), 256);
            expectEquals (peak (out.l) + peak (out.r), 0.0f);
            cave.reset();
        }
    }
};
static CaveReverbTests caveReverbTests;
