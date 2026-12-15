#include "Echo.h"

static constexpr double ln1000 = 6.907755278982137;   // a fall of 60 dB

std::optional<Echo> loadEcho (const juce::File& folder, Position position)
{
    struct Info { const char* file; double lowT60; };
    static constexpr Info infos[] { { "hall.flac", 38.0 }, { "round-room.flac", 30.1 }, { "doorway.flac", 30.5 } };
    const auto& info = infos[(int) position];

    auto stream = folder.getChildFile (info.file).createInputStream();
    if (stream == nullptr)
        return {};

    juce::FlacAudioFormat format;
    std::unique_ptr<juce::AudioFormatReader> reader (format.createReaderFor (stream.release(), true));
    if (reader == nullptr || reader->numChannels != 2 || reader->sampleRate <= 0
        || reader->lengthInSamples <= 0 || reader->lengthInSamples > 100 * 192000)
        return {};

    const auto length = (int) reader->lengthInSamples;
    Echo echo { juce::AudioBuffer<float> (2, length), reader->sampleRate, info.lowT60 };
    if (! reader->read (&echo.samples, 0, length, 0, true, true))
        return {};

    // The reader fills the missing part of a cut file with silence, but a real echo never stops early
    const int tail = length / 10;
    if (! (echo.samples.getMagnitude (length - 2 * tail, tail) > 0.0f))
        return {};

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
    const int channels = echo.samples.getNumChannels(), length = echo.samples.getNumSamples();
    const double step = std::exp (-extraDecayRate (juce::jlimit (0.1, 1.0, decay), echo.lowT60) / echo.sampleRate);

    double energy = 0;
    for (int c = 0; c < channels; ++c)
    {
        auto* x = echo.samples.getWritePointer (c);
        double gain = 1.0;
        for (int i = 0; i < length; ++i, gain *= step)
        {
            x[i] = (float) (x[i] * gain);
            energy += (double) x[i] * x[i];
        }
    }

    if (energy > 0)
        echo.samples.applyGain ((float) std::sqrt (channels / energy));
}
