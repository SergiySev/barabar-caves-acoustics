#include "Echo.h"
#include "Resample.h"

static constexpr double ln1000 = 6.907755278982137;   // a fall of 60 dB

static constexpr double loudestResonanceDb = 15.0;    // for tame 100%. The rest of the echo has peaks of 15 to 20 dB.

// One resonance per line: Hz, seconds until -60 dB, middle cosine and sine, side cosine and sine
static std::vector<Resonance> loadResonances (const juce::File& file)
{
    std::vector<Resonance> list;
    for (const auto& line : juce::StringArray::fromLines (file.loadFileAsString()))
    {
        if (line.trim().isEmpty() || line.startsWithChar ('#'))
            continue;

        const auto words = juce::StringArray::fromTokens (line, false);
        double v[6] {};
        for (int i = 0; i < 6; ++i)
            v[i] = words[i].getDoubleValue();
        const bool allFinite = std::all_of (std::begin (v), std::end (v), [] (double x) { return std::isfinite (x); });
        if (words.size() != 6 || ! allFinite || v[0] <= 0 || v[0] > 400 || v[1] <= 0)
            return {};

        list.push_back ({ v[0], ln1000 / v[1], { v[2], v[3] }, { v[4], v[5] } });
    }
    return list;
}

static constexpr double loudnessStep = 0.05;          // seconds
static constexpr double echoLoudness = 2.5;           // +4 dB: pink noise gets this much louder in the cave

// Music has more deep than high notes, like pink noise, and we hear high notes better than deep ones (ITU-R BS.1770).
// With plain energy instead, Doorway would be 3 dB louder than Hall. The filter numbers are for 48 kHz.
static std::vector<double> measureLoudness (const juce::AudioBuffer<float>& samples, double sampleRate)
{
    struct Weighting
    {
        double p0 = 0, p1 = 0, p2 = 0, x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
        double next (double v)
        {
            p0 = 0.99765 * p0 + 0.0990460 * v;                      // pink: -3 dB per octave
            p1 = 0.96300 * p1 + 0.2965164 * v;
            p2 = 0.57000 * p2 + 1.0526913 * v;
            const double x = p0 + p1 + p2 + 0.1848 * v;
            const double y = 1.53512485958697 * x - 2.69169618940638 * x1 + 1.19839281085285 * x2 + 1.69065929318241 * y1 - 0.73248077421585 * y2;
            const double z = y - 2 * y1 + y2 + 1.99004745483398 * z1 - 0.99007225036621 * z2;
            x2 = x1; x1 = x; y2 = y1; y1 = y; z2 = z1; z1 = z;
            return z * z;
        }
    };

    double noise = 0;                                               // the same noise without a cave
    Weighting click;
    for (int i = 0; i < 48000; ++i)
        noise += click.next (i == 0 ? 1.0 : 0.0);

    const int step = juce::jmax (1, juce::roundToInt (loudnessStep * sampleRate));
    std::vector<double> steps ((size_t) (samples.getNumSamples() / step + 1));
    for (int c = 0; c < 2; ++c)
    {
        Weighting ear;
        const auto* x = samples.getReadPointer (c);
        for (int i = 0; i < samples.getNumSamples(); ++i)
            steps[(size_t) (i / step)] += ear.next (x[i]) / (2 * noise);
    }
    return steps;
}

std::optional<Echo> loadEcho (const juce::File& folder, Position position)
{
    struct Info { const char* name; double lowT60; };
    static constexpr Info infos[] { { "hall", 38.0 }, { "round-room", 30.1 }, { "doorway", 30.5 } };
    const auto& info = infos[(int) position];

    auto stream = folder.getChildFile (juce::String (info.name) + ".flac").createInputStream();
    if (stream == nullptr)
        return {};

    juce::FlacAudioFormat format;
    std::unique_ptr<juce::AudioFormatReader> reader (format.createReaderFor (stream.release(), true));
    if (reader == nullptr || reader->numChannels != 4 || reader->sampleRate <= 0
        || reader->lengthInSamples <= 0 || reader->lengthInSamples > 100 * 192000)
        return {};

    const auto length = (int) reader->lengthInSamples;
    Echo echo { juce::AudioBuffer<float> (4, length), reader->sampleRate, info.lowT60,
                loadResonances (folder.getChildFile (juce::String (info.name) + ".txt")), {} };
    if (echo.resonances.empty() || ! reader->read (echo.samples.getArrayOfWritePointers(), 4, 0, length))
        return {};

    // The reader fills the missing part of a cut file with silence, but a real echo never stops early
    const int tail = length / 10;
    if (! (echo.samples.getMagnitude (length - 2 * tail, tail) > 0.0f))
        return {};

    echo.loudness = measureLoudness (echo.samples, echo.sampleRate);
    return echo;
}

juce::File bundledEchoFolder()
{
    return juce::File::getSpecialLocation (juce::File::currentExecutableFile)
        .getParentDirectory().getSiblingFile ("Resources");
}

double extraDecayRate (double decay, double lowT60)
{
    return ln1000 * (1.0 / (decay * lowT60) - 1.0 / lowT60);
}

void shapeEcho (Echo& echo, double decay)
{
    const int length = echo.samples.getNumSamples();
    const double extra = extraDecayRate (juce::jlimit (0.1, 1.0, decay), echo.lowT60);
    const double step = std::exp (-extra / echo.sampleRate);

    for (int c = 0; c < echo.samples.getNumChannels(); ++c)
    {
        auto* x = echo.samples.getWritePointer (c);
        double gain = 1.0;
        for (int i = 0; i < length; ++i, gain *= step)
            x[i] = (float) (x[i] * gain);
    }

    double loudness = 0;
    for (size_t i = 0; i < echo.loudness.size(); ++i)
        loudness += echo.loudness[i] * std::exp (-2 * extra * loudnessStep * ((double) i + 0.5));
    const double gain = loudness > 0 ? std::sqrt (echoLoudness / loudness) : 1.0;
    echo.samples.applyGain ((float) gain);
    for (auto& r : echo.resonances)
    {
        r.decayRate += extra;
        for (auto* strength : { &r.middle, &r.side })
            *strength = { strength->cosine * gain, strength->sine * gain };
    }
}

// How much of each resonance to keep (1 = all), for the middle or the side signal.
// Neighbours add up, so we look at the loudness of all resonances together at each pitch.
static std::vector<double> tameFactors (const Echo& echo, Resonance::Strength Resonance::* signal, double amount)
{
    const auto& list = echo.resonances;
    const size_t n = list.size();
    std::vector<double> keep (n, 1.0), target (n);

    // Steady tone at the pitch of each resonance, in dB. Plain numbers instead of std::complex: this loop runs often.
    std::vector<double> cosine (n), sine (n), angle (n);
    for (size_t i = 0; i < n; ++i)
    {
        cosine[i] = (list[i].*signal).cosine;
        sine[i] = (list[i].*signal).sine;
        angle[i] = juce::MathConstants<double>::twoPi * list[i].hz;
    }
    auto toneDb = [&] (size_t at)
    {
        double re = 0, im = 0;
        for (size_t i = 0; i < n; ++i)
        {
            const double d = list[i].decayRate, w = angle[at] - angle[i], k = keep[i] / (d * d + w * w);
            re += k * (cosine[i] * d - sine[i] * w);
            im -= k * (sine[i] * d + cosine[i] * w);
        }
        return juce::Decibels::gainToDecibels (std::hypot (re, im) * echo.sampleRate / 2, -200.0);
    };

    for (size_t at = 0; at < n; ++at)
    {
        const double db = toneDb (at);
        // A quiet one may get a little louder when its neighbours go down, because they can hide it
        target[at] = juce::jmax (loudestResonanceDb, db - juce::jmin (1.0, amount) * (db - loudestResonanceDb));
    }
    for (int round = 0; round < 5; ++round)
        for (size_t at = 0; at < n; ++at)
            if (const double db = toneDb (at); db > target[at])
                keep[at] *= juce::Decibels::decibelsToGain (target[at] - db);
    return keep;
}

void tameEcho (Echo& echo, double amount)
{
    if (amount <= 0)
        return;

    // The part to remove has only low notes, so we make it at a low sample rate: 64 times less work
    constexpr double lowRate = 750.0;
    const double twoPi = juce::MathConstants<double>::twoPi, rateRatio = echo.sampleRate / lowRate;
    const int length = (int) (echo.samples.getNumSamples() / rateRatio);
    juce::AudioBuffer<float> remove (2, length);
    remove.clear();

    for (int signal = 0; signal < echo.samples.getNumChannels() / 2; ++signal)
    {
        const auto which = signal == 0 ? &Resonance::middle : &Resonance::side;
        const auto keep = tameFactors (echo, which, amount);
        for (size_t k = 0; k < keep.size(); ++k)
        {
            auto& r = echo.resonances[k];
            auto& strength = r.*which;
            if (keep[k] > 0.999)
                continue;
            const double scale = (1.0 - keep[k]) * rateRatio;     // resampleEcho() divides by the ratio

            // A turning pointer, a little shorter in each step
            const double angle = twoPi * r.hz / lowRate, shrink = std::exp (-r.decayRate / lowRate);
            const double stepX = shrink * std::cos (angle), stepY = shrink * std::sin (angle);
            double x = scale, y = 0;
            auto* out = remove.getWritePointer (signal);
            const int end = juce::jmin (length, (int) (lowRate * 1.5 * ln1000 / r.decayRate));   // until -90 dB
            for (int i = 0; i < end; ++i)
            {
                out[i] += (float) (strength.cosine * x + strength.sine * y);
                const double next = x * stepX - y * stepY;
                y = x * stepY + y * stepX;
                x = next;
            }
            strength = { strength.cosine * keep[k], strength.sine * keep[k] };
        }
    }

    // The filters of the cave model let a resonance start within about 8 ms, not at once
    const int rise = (int) (0.008 * lowRate);
    for (int i = 0; i < rise; ++i)
        remove.applyGain (i, 1, 0.5f - 0.5f * std::cos (juce::MathConstants<float>::pi * (float) i / (float) rise));

    // The echo files fade out over the last 3 seconds (see ir/finish-plugin.mjs)
    const int fade = juce::jmin (length, (int) (3.0 * lowRate));
    for (int rest = 1; rest <= fade; ++rest)
        remove.applyGain (length - rest, 1, 0.5f - 0.5f * std::cos (juce::MathConstants<float>::pi * (float) rest / (float) fade));

    const auto wide = resampleEcho (remove, lowRate, echo.sampleRate);
    const int n = juce::jmin (wide.getNumSamples(), echo.samples.getNumSamples());
    for (int c = 0; c < echo.samples.getNumChannels(); ++c)
        echo.samples.addFrom (c, 0, wide, c / 2, 0, n, -1.0f);
}
