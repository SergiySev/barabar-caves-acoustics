#pragma once
#include "../src/Echo.h"

namespace testtools
{
inline juce::File echoFolder() { return juce::File (ECHO_FOLDER); }

inline constexpr Position allPositions[] { Position::hall, Position::roundRoom, Position::doorway };

// Mean over the channels of the sum of squares
inline double energy (const juce::AudioBuffer<float>& b)
{
    double sum = 0;
    for (int c = 0; c < b.getNumChannels(); ++c)
        for (int i = 0; i < b.getNumSamples(); ++i)
            sum += (double) b.getSample (c, i) * b.getSample (c, i);
    return sum / b.getNumChannels();
}

// Echo time (T60) below 100 Hz: Schroeder curve of the mono mix, -5 to -35 dB, times 2
inline double measureLowT60 (const juce::AudioBuffer<float>& b, double sampleRate)
{
    const auto n = (size_t) b.getNumSamples();
    std::vector<double> x (n);
    for (size_t i = 0; i < n; ++i)
        x[i] = 0.5 * (b.getSample (0, (int) i) + b.getSample (1, (int) i));

    const double w = juce::MathConstants<double>::twoPi * 100.0 / sampleRate, c = std::cos (w);
    const double alpha = std::sin (w) / juce::MathConstants<double>::sqrt2, a0 = 1 + alpha;
    const double g = (1 - c) / 2 / a0, a1 = -2 * c / a0, a2 = (1 - alpha) / a0;
    for (int pass = 0; pass < 2; ++pass)
    {
        double x1 = 0, x2 = 0, y1 = 0, y2 = 0;
        for (auto& v : x)
        {
            const double y = g * v + 2 * g * x1 + g * x2 - a1 * y1 - a2 * y2;
            x2 = x1; x1 = v; y2 = y1; y1 = y; v = y;
        }
    }

    std::vector<double> e (n + 1, 0.0);
    for (size_t i = n; i-- > 0;)
        e[i] = e[i + 1] + x[i] * x[i];
    auto timeAt = [&] (double db)
    {
        size_t i = 0;
        while (i < n && e[i] > e[0] * std::pow (10.0, -db / 10.0)) ++i;
        return (double) i / sampleRate;
    };
    return 2 * (timeAt (35) - timeAt (5));
}
}
