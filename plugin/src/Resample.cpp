#include "Resample.h"
#include <numeric>
#include <vector>

// Windowed sinc filter. The filter values are computed once for each possible position between two input
// samples (147 for 48 -> 44.1 kHz). That makes it about 20 times faster than juce::WindowedSincInterpolator.
juce::AudioBuffer<float> resampleEcho (const juce::AudioBuffer<float>& in, double fromRate, double toRate)
{
    const int from = juce::roundToInt (fromRate), to = juce::roundToInt (toRate);
    if (from == to || from <= 0 || to <= 0)
        return in;

    const int divisor = std::gcd (from, to), step = from / divisor, phases = to / divisor;
    const double cutoff = juce::jmin (1.0, (double) to / from) * 0.96;   // relative to half the input rate
    constexpr int half = 48, taps = 2 * half;
    constexpr double beta = 9.0;                                         // Kaiser window

    auto bessel = [] (double x)
    {
        double sum = 1, term = 1;
        for (int k = 1; k < 40; ++k) { term *= (x / (2 * k)) * (x / (2 * k)); sum += term; }
        return sum;
    };

    std::vector<float> filters ((size_t) phases * taps);
    for (int p = 0; p < phases; ++p)
        for (int t = 0; t < taps; ++t)
        {
            const double x = t - (half - 1) - (double) p / phases;       // distance in input samples
            const double w = juce::jmax (0.0, 1.0 - (x / half) * (x / half));
            const double angle = juce::MathConstants<double>::pi * cutoff * x;
            const double sinc = std::abs (angle) < 1e-9 ? 1.0 : std::sin (angle) / angle;
            filters[(size_t) p * taps + (size_t) t] = (float) (cutoff * sinc * bessel (beta * std::sqrt (w)) / bessel (beta) * from / to);
        }

    const int inLength = in.getNumSamples();
    const int length = (int) (((juce::int64) inLength * phases + step - 1) / step);
    juce::AudioBuffer<float> out (in.getNumChannels(), length);
    std::vector<float> padded ((size_t) inLength + 2 * taps);            // silence before and after

    for (int c = 0; c < in.getNumChannels(); ++c)
    {
        std::copy_n (in.getReadPointer (c), inLength, padded.begin() + taps);
        auto* y = out.getWritePointer (c);
        juce::int64 position = 0;                                        // in 1/phases of an input sample
        for (int i = 0; i < length; ++i, position += step)
        {
            const float* x = padded.data() + taps - (half - 1) + position / phases;
            const float* f = filters.data() + (size_t) (position % phases) * taps;
            float sums[8] {};                                            // 8 sums: the compiler can use vector code
            for (int t = 0; t < taps; t += 8)
                for (int k = 0; k < 8; ++k)
                    sums[k] += x[t + k] * f[t + k];
            y[i] = std::accumulate (std::begin (sums), std::end (sums), 0.0f);
        }
    }
    return out;
}
