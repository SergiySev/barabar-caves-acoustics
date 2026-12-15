#pragma once
#include "../src/Echo.h"
#include <juce_dsp/juce_dsp.h>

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

// The first two channels: the echo of the middle signal
inline juce::AudioBuffer<float> middleOf (const juce::AudioBuffer<float>& b, int first = 0)
{
    juce::AudioBuffer<float> out (2, b.getNumSamples());
    for (int c = 0; c < 2; ++c) out.copyFrom (c, 0, b, first + c, 0, b.getNumSamples());
    return out;
}

// Two channels of a 48 kHz echo, only above 500 Hz (4 filters of 12 dB per octave)
inline juce::AudioBuffer<float> highPart (const juce::AudioBuffer<float>& b, int first)
{
    auto out = middleOf (b, first);
    for (int c = 0; c < 2; ++c)
        for (int pass = 0; pass < 4; ++pass)
        {
            juce::IIRFilter filter;
            filter.setCoefficients (juce::IIRCoefficients::makeHighPass (48000, 500));
            filter.processSamples (out.getWritePointer (c), out.getNumSamples());
        }
    return out;
}

// getMagnitude() and jmax() do not see NaN, so look at every sample
inline bool allFinite (const juce::AudioBuffer<float>& b)
{
    for (int c = 0; c < b.getNumChannels(); ++c)
        for (int i = 0; i < b.getNumSamples(); ++i)
            if (! std::isfinite (b.getSample (c, i))) return false;
    return true;
}

// How loud pink noise gets in the middle echo of a 48 kHz echo, weighted like human hearing (ITU-R BS.1770). 0 dB = as loud as the noise.
inline double loudnessDb (const juce::AudioBuffer<float>& b)
{
    constexpr int order = 21;                                  // 43 s
    auto power = [] (std::array<double, 3> p, double w)
    {
        return std::norm (p[0] + p[1] * std::polar (1.0, -w) + p[2] * std::polar (1.0, -2 * w));
    };
    double in = 0, out = 0;
    for (int c = 0; c < 2; ++c)
    {
        std::vector<float> data ((size_t) 2 << order);
        std::copy_n (b.getReadPointer (c), b.getNumSamples(), data.begin());
        juce::dsp::FFT (order).performRealOnlyForwardTransform (data.data(), true);
        for (int i = (int) (20.0 * (1 << order) / 48000); i < (int) (20000.0 * (1 << order) / 48000); ++i)
        {
            const double w = juce::MathConstants<double>::twoPi * i / (1 << order);
            const double weight = power ({ 1.53512485958697, -2.69169618940638, 1.19839281085285 }, w) / power ({ 1, -1.69065929318241, 0.73248077421585 }, w)
                                * power ({ 1, -2, 1 }, w) / power ({ 1, -1.99004745483398, 0.99007225036621 }, w) / i;
            in += weight;
            out += weight * ((double) data[(size_t) (2 * i)] * data[(size_t) (2 * i)] + (double) data[(size_t) (2 * i + 1)] * data[(size_t) (2 * i + 1)]);
        }
    }
    return 10 * std::log10 (out / in);
}

struct Tone { double hz, db; };

// The steady tone below 200 Hz that gets the loudest in one channel of an echo. 0 dB = as loud as the input.
// Above 207 Hz the statistical part of the cave model starts to mix in, and Tame does not change that part.
inline Tone loudestLowTone (const Echo& echo, int channel)
{
    constexpr int order = 22;                                  // 0.011 Hz steps at 48 kHz
    std::vector<float> data ((size_t) 2 << order);
    std::copy_n (echo.samples.getReadPointer (channel), juce::jmin (echo.samples.getNumSamples(), 1 << order), data.begin());
    juce::dsp::FFT (order).performRealOnlyForwardTransform (data.data(), true);
    const double step = echo.sampleRate / (1 << order);
    Tone loudest { 0, -200 };
    for (int i = (int) (10 / step); i < (int) (200 / step); ++i)
    {
        const double db = 20 * std::log10 (std::hypot (data[(size_t) (2 * i)], data[(size_t) (2 * i + 1)]) + 1e-12);
        if (db > loudest.db) loudest = { i * step, db };
    }
    return loudest;
}
}
