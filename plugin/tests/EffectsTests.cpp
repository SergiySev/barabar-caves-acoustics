#include "TestTools.h"
#include "../src/Effects.h"

struct EffectsTests : juce::UnitTest
{
    EffectsTests() : UnitTest ("Effects", "unit") {}

    using Signal = std::vector<float>;

    static Signal tone (double hz, double rate, double seconds, float level = 1.0f)
    {
        Signal s ((size_t) (rate * seconds));
        for (size_t i = 0; i < s.size(); ++i)
            s[i] = level * (float) std::sin (juce::MathConstants<double>::twoPi * hz * (double) i / rate);
        return s;
    }

    static float peak (const Signal& s, size_t from = 0)
    {
        float p = 0;
        for (size_t i = from; i < s.size(); ++i) p = juce::jmax (p, std::abs (s[i]));
        return p;
    }

    static bool allFinite (const Signal& s) { return std::all_of (s.begin(), s.end(), [] (float v) { return std::isfinite (v); }); }

    static float biggestStep (const Signal& s)
    {
        float p = 0;
        for (size_t i = 1; i < s.size(); ++i) p = juce::jmax (p, std::abs (s[i] - s[i - 1]));
        return p;
    }

    // process (left, right, samples, block number) for the whole signal, in blocks of 100
    static void inBlocks (Signal& l, Signal& r, std::function<void (float*, float*, int, int)> process)
    {
        for (size_t pos = 0, number = 0; pos < l.size(); pos += 100, ++number)
            process (l.data() + pos, r.data() + pos, (int) juce::jmin ((size_t) 100, l.size() - pos), (int) number);
    }

    void runTest() override
    {
        beginTest ("pre-delay: exact length at every sample rate");
        for (double rate : { 44100.0, 48000.0, 96000.0 })
            for (float ms : { 0.0f, 20.0f, 250.0f })
            {
                PreDelay delay;
                delay.prepare (rate);
                Signal l ((size_t) rate), r ((size_t) rate);
                l[10] = 1.0f; r[10] = -0.5f;
                inBlocks (l, r, [&] (float* a, float* b, int n, int) { delay.process (a, b, n, ms); });
                const auto at = (size_t) (10 + juce::roundToInt (ms * rate / 1000));
                expectEquals (l[at], 1.0f);
                expectEquals (r[at], -0.5f);
                l[at] = 0;
                expectEquals (peak (l), 0.0f);
            }

        beginTest ("pre-delay: moving it makes no click");
        {
            PreDelay delay;
            delay.prepare (48000);
            auto l = tone (220, 48000, 4), r = l;
            const float steady = biggestStep (l);
            inBlocks (l, r, [&] (float* a, float* b, int n, int number) { delay.process (a, b, n, (float) ((number / 7) % 250)); });
            expectLessThan (biggestStep (l), 1.2f * steady);
            expectLessThan (peak (l), 1.01f);
            expect (l == r);
        }

        beginTest ("pre-delay: reset gives silence");
        {
            PreDelay delay;
            delay.prepare (48000);
            auto l = tone (220, 48000, 1), r = l;
            inBlocks (l, r, [&] (float* a, float* b, int n, int) { delay.process (a, b, n, 200); });
            delay.reset();
            Signal quietL (48000), quietR (48000);
            inBlocks (quietL, quietR, [&] (float* a, float* b, int n, int) { delay.process (a, b, n, 100); });
            expectEquals (peak (quietL), 0.0f);
        }

        beginTest ("filters: off changes nothing");
        {
            CutFilters filters;
            filters.prepare (48000);
            auto l = tone (50, 48000, 1), r = tone (9000, 48000, 1);
            const auto before = l, beforeR = r;
            inBlocks (l, r, [&] (float* a, float* b, int n, int) { filters.process (a, b, n, CutFilters::lowCutOff, CutFilters::highCutOff); });
            expect (l == before && r == beforeR);
        }

        beginTest ("filters: -3 dB at the set pitch, -12 dB one octave further");
        for (double rate : { 44100.0, 96000.0 })
        {
            auto level = [&] (double hz, float low, float high)
            {
                CutFilters filters;
                filters.prepare (rate);
                auto l = tone (hz, rate, 1), r = l;
                inBlocks (l, r, [&] (float* a, float* b, int n, int) { filters.process (a, b, n, low, high); });
                expect (l == r);
                return juce::Decibels::gainToDecibels (peak (l, l.size() / 2));
            };
            expectWithinAbsoluteError (level (200, 200, CutFilters::highCutOff), -3.0f, 0.2f);
            expectWithinAbsoluteError (level (100, 200, CutFilters::highCutOff), -12.3f, 0.5f);
            expectWithinAbsoluteError (level (2000, 200, CutFilters::highCutOff), 0.0f, 0.1f);
            expectWithinAbsoluteError (level (2000, CutFilters::lowCutOff, 2000), -3.0f, 0.2f);
            expectWithinAbsoluteError (level (4000, CutFilters::lowCutOff, 2000), -12.5f, 0.8f);
            expectWithinAbsoluteError (level (200, CutFilters::lowCutOff, 2000), 0.0f, 0.1f);
        }

        beginTest ("filters: moving and switching make no click");
        {
            CutFilters filters;
            filters.prepare (48000);
            auto l = tone (220, 48000, 4), r = l;
            const float steady = biggestStep (l);
            juce::Random random (4);
            float low = 20, high = 20000;
            inBlocks (l, r, [&] (float* a, float* b, int n, int number)
            {
                if (number % 40 == 39)
                {
                    low = random.nextBool() ? CutFilters::lowCutOff : 20 + 980 * random.nextFloat();
                    high = random.nextBool() ? CutFilters::highCutOff : 1000 + 19000 * random.nextFloat();
                }
                filters.process (a, b, n, low, high);
            });
            expectLessThan (biggestStep (l), 1.5f * steady);
            expectLessThan (peak (l), 1.5f);
        }

        beginTest ("filters: a move sounds the same in small and in large blocks");
        {
            auto render = [] (int block)
            {
                CutFilters filters;
                filters.prepare (48000);
                auto l = tone (220, 48000, 1), r = l;
                for (int pos = 0; pos < 48000; pos += block)
                    filters.process (l.data() + pos, r.data() + pos, block, pos < 24000 ? 50.0f : 900.0f, CutFilters::highCutOff);
                return l;
            };
            const auto large = render (480);
            for (int block : { 1, 10, 48 })
            {
                const auto small = render (block);
                float worst = 0;
                for (size_t i = 0; i < small.size(); ++i) worst = juce::jmax (worst, std::abs (small[i] - large[i]));
                expectLessThan (worst, 1e-4f);
            }
        }

        beginTest ("filters: safe at low sample rates");
        {
            CutFilters filters;
            filters.prepare (8000);
            auto l = tone (220, 8000, 1), r = l;
            inBlocks (l, r, [&] (float* a, float* b, int n, int) { filters.process (a, b, n, 1000, 19000); });
            expect (allFinite (l) && allFinite (r) && peak (l) < 1.5f);
        }

        beginTest ("limiter: quiet sound is not changed at all");
        {
            SafetyLimiter limiter;
            limiter.prepare (48000);
            auto l = tone (34.5, 48000, 1, 0.69f), r = tone (500, 48000, 1, 0.4f);
            const auto before = l, beforeR = r;
            inBlocks (l, r, [&] (float* a, float* b, int n, int) { limiter.process (a, b, n); });
            expect (l == before && r == beforeR);
        }

        beginTest ("limiter: never above 0 dB, and both sides get the same gain");
        {
            SafetyLimiter limiter;
            limiter.prepare (48000);
            juce::Random random (8);
            Signal l (48000), r (48000);
            for (size_t i = 0; i < l.size(); ++i) { l[i] = 100 * (random.nextFloat() - 0.5f) * (float) (i % 5000) / 5000; r[i] = 0.5f * l[i]; }
            inBlocks (l, r, [&] (float* a, float* b, int n, int) { limiter.process (a, b, n); });
            expectLessOrEqual (peak (l), 1.0f);
            float worst = 0;
            for (size_t i = 0; i < l.size(); ++i) worst = juce::jmax (worst, std::abs (r[i] - 0.5f * l[i]));
            expectLessThan (worst, 1e-6f);
        }

        beginTest ("limiter: a loud deep note stays clean");
        for (double hz : { 18.1, 34.5, 74.9 })
        {
            SafetyLimiter limiter;
            limiter.prepare (48000);
            auto l = tone (hz, 48000, 4, 8.0f), r = l;      // +18 dB
            inBlocks (l, r, [&] (float* a, float* b, int n, int) { limiter.process (a, b, n); });
            expectLessOrEqual (peak (l), 1.0f);
            expectGreaterThan (peak (l), 0.8f);
            // what is left after taking out the note itself, in the second half
            double c = 0, s = 0, all = 0;
            const size_t from = l.size() / 2;
            const auto periods = std::floor (hz * 2), count = std::round (periods * 48000 / hz);
            for (size_t i = from; i < from + (size_t) count; ++i)
            {
                const double angle = juce::MathConstants<double>::twoPi * hz * (double) i / 48000;
                c += l[i] * std::cos (angle); s += l[i] * std::sin (angle); all += (double) l[i] * l[i];
            }
            const double note = 2 * (c * c + s * s) / count;
            expectLessThan (10 * std::log10 (juce::jmax (1e-12, all - note) / all), -40.0);
        }

        beginTest ("limiter: the loudness comes back");
        {
            SafetyLimiter limiter;
            limiter.prepare (48000);
            auto l = tone (100, 48000, 3, 0.4f), r = l;
            l[1000] = 50.0f;
            const auto before = l;
            inBlocks (l, r, [&] (float* a, float* b, int n, int) { limiter.process (a, b, n); });
            bool same = true;
            for (size_t i = 96000; i < l.size(); ++i) same = same && juce::exactlyEqual (l[i], before[i]);
            expect (same);
        }
    }
};
static EffectsTests effectsTests;
