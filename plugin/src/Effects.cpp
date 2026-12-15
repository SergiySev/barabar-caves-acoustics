#include "Effects.h"

// ---------------------------------------------------------------- pre-delay
void PreDelay::prepare (double sampleRate)
{
    rate = sampleRate;
    fadeLength = juce::jmax (1, juce::roundToInt (0.05 * rate));
    memory.setSize (2, (int) std::ceil (maxMs * rate / 1000) + 1);
    reset();
}

void PreDelay::reset()
{
    memory.clear();
    writeAt = fadeLeft = 0;
    fresh = true;
}

void PreDelay::process (float* a, float* b, int numSamples, float ms) noexcept
{
    const int size = memory.getNumSamples();
    const int wanted = juce::jlimit (0, size - 1, juce::roundToInt (ms * rate / 1000));
    if (fresh)
        now = next = wanted;
    fresh = false;

    float* signals[] { a, b };
    for (int i = 0; i < numSamples; ++i)
    {
        if (fadeLeft == 0 && next != wanted)
        {
            next = wanted;
            fadeLeft = fadeLength;
        }

        const float old = (float) fadeLeft / (float) fadeLength;
        const int readNow = (writeAt - now + size) % size, readNext = (writeAt - next + size) % size;
        for (int c = 0; c < 2; ++c)
        {
            auto* m = memory.getWritePointer (c);
            m[writeAt] = signals[c][i];
            signals[c][i] = fadeLeft > 0 ? old * m[readNow] + (1.0f - old) * m[readNext] : m[readNext];
        }

        if (fadeLeft > 0)
            --fadeLeft;
        if (fadeLeft == 0)
            now = next;
        writeAt = (writeAt + 1) % size;
    }
}

// ---------------------------------------------------------------- filters
void CutFilters::prepare (double sampleRate)
{
    rate = sampleRate;
    for (auto* cut : { &low, &high })
    {
        cut->filter.prepare ({ rate, 512, 2 });
        cut->filter.setResonance (juce::MathConstants<float>::sqrt2 / 2);       // flat, no peak
    }
    low.filter.setType (juce::dsp::StateVariableTPTFilterType::highpass);
    high.filter.setType (juce::dsp::StateVariableTPTFilterType::lowpass);
    reset();
}

void CutFilters::reset()
{
    for (auto* cut : { &low, &high })
    {
        cut->filter.reset();
        cut->amount = 0;
    }
    fresh = true;
}

void CutFilters::process (float* l, float* r, int numSamples, float lowCutHz, float highCutHz) noexcept
{
    low.process (l, r, numSamples, lowCutHz, lowCutHz > lowCutOff, rate, fresh);
    high.process (l, r, numSamples, highCutHz, highCutHz < highCutOff, rate, fresh);
    fresh = false;
}

void CutFilters::Cut::process (float* l, float* r, int n, float wantedHz, bool on, double sampleRate, bool atOnce) noexcept
{
    const float highest = (float) (0.45 * sampleRate), target = on ? juce::jmin (wantedHz, highest) : hz;
    if (on && atOnce)
        amount = 1.0f;
    if (amount <= 0)
    {
        if (! on)
            return;
        filter.reset();
    }
    if (atOnce || amount <= 0)
    {
        hz = target;
        untilMove = 0;
    }

    const float amountStep = (float) (1.0 / (0.02 * sampleRate));
    constexpr int piece = 16;                           // a new pitch for the filter every 16 samples
    const float glide = (float) std::exp (-piece / (0.02 * sampleRate));

    for (int i = 0; i < n; ++i)
    {
        if (--untilMove <= 0)
        {
            untilMove = piece;
            hz = target * std::pow (hz / target, glide);
            filter.setCutoffFrequency (hz);
        }
        amount = juce::jlimit (0.0f, 1.0f, amount + (on ? amountStep : -amountStep));
        l[i] += amount * (filter.processSample (0, l[i]) - l[i]);
        r[i] += amount * (filter.processSample (1, r[i]) - r[i]);
    }
}

// ---------------------------------------------------------------- limiter
void SafetyLimiter::prepare (double sampleRate)
{
    partLength = juce::roundToInt (0.03 * sampleRate);      // half a wave of the deepest resonance (18 Hz) is 28 ms
    release = (float) std::exp (-1.0 / (0.2 * sampleRate));
    reset();
}

void SafetyLimiter::process (float* l, float* r, int numSamples) noexcept
{
    constexpr float knee = 0.7f, room = 1.0f - knee;    // from -3 dB on, the curve bends and never reaches 0 dB

    for (int i = 0; i < numSamples; ++i)
    {
        const float loudest = juce::jmax (std::abs (l[i]), r != nullptr ? std::abs (r[i]) : 0.0f);
        // The loudest peak of the last 30 to 60 ms: this part of time, and the part before
        peakNow = juce::jmax (peakNow, loudest);
        level = juce::jmax (peakNow, peakBefore, level * release);
        if (--partLeft <= 0)
        {
            peakBefore = peakNow;
            peakNow = 0;
            partLeft = partLength;
        }

        if (level > knee)
        {
            const float gain = (knee + room * (1.0f - std::exp ((knee - level) / room))) / level;
            l[i] *= gain;
            if (r != nullptr)
                r[i] *= gain;
        }
    }
}

void SafetyLimiter::reset()
{
    level = peakNow = peakBefore = 0;
    partLeft = partLength;
}
