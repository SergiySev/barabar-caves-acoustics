#include "CaveReverb.h"

static constexpr double crossfadeSeconds = 0.05;  // input moves from the old to the new convolver
static constexpr double ringOutSeconds = 2.0;     // the old echo fades out

static juce::uint32 makeKey (Position position, float decay)
{
    return ((juce::uint32) position << 16) | (juce::uint32) juce::roundToInt (juce::jlimit (0.1f, 1.0f, decay) * 1000.0f);
}

// Changes the sample rate. (The converter in juce::dsp::Convolution makes high notes too quiet.)
static juce::AudioBuffer<float> resample (const juce::AudioBuffer<float>& in, double fromRate, double toRate)
{
    if (juce::approximatelyEqual (fromRate, toRate))
        return in;

    using Interpolator = juce::Interpolators::WindowedSinc;
    const double ratio = fromRate / toRate;
    const int length = (int) std::ceil (in.getNumSamples() / ratio);
    const int delay = juce::roundToInt (Interpolator::getBaseLatency() / ratio);

    juce::AudioBuffer<float> longer (1, length + delay), out (in.getNumChannels(), length);
    for (int c = 0; c < in.getNumChannels(); ++c)
    {
        Interpolator interpolator;
        interpolator.process (ratio, in.getReadPointer (c), longer.getWritePointer (0), length + delay, in.getNumSamples(), 0);
        out.copyFrom (c, 0, longer, 0, delay, length);
    }
    out.applyGain ((float) ratio);                // the same loudness at every rate
    return out;
}

CaveReverb::Voice::Voice (Key k, const juce::AudioBuffer<float>& echo, const juce::dsp::ProcessSpec& format,
                          juce::dsp::ConvolutionMessageQueue& q)
    : key (k), start (q), tail (echo)
{
    juce::AudioBuffer<float> first (2, juce::jmin (TailConvolver::tailStart, echo.getNumSamples()));
    for (int c = 0; c < 2; ++c)
        first.copyFrom (c, 0, echo, c, 0, first.getNumSamples());

    start.loadImpulseResponse (std::move (first), format.sampleRate,
                               juce::dsp::Convolution::Stereo::yes,
                               juce::dsp::Convolution::Trim::no,
                               juce::dsp::Convolution::Normalise::no);
    start.prepare (format);                       // finishes the loading
}

CaveReverb::CaveReverb (const juce::File& echoFolder)
    : Thread ("Sudama Cave echo"), wanted (makeKey (Position::hall, 1.0f)), active (wanted.load())
{
    usable = true;
    for (auto p : { Position::hall, Position::roundRoom, Position::doorway })
    {
        if (auto echo = loadEcho (echoFolder, p))
            echoes[(size_t) p] = std::move (*echo);
        else
            usable = false;
    }
}

CaveReverb::~CaveReverb()
{
    stopThread (-1);
    deleteVoices();
}

void CaveReverb::deleteVoices()
{
    delete ready.exchange (nullptr);
    delete retired.exchange (nullptr);
    current = nullptr;
    old = nullptr;
}

void CaveReverb::request (Position position, float decay) noexcept
{
    wanted = makeKey (position, decay);
}

std::unique_ptr<CaveReverb::Voice> CaveReverb::build (Key key)
{
    auto echo = echoes[key >> 16];
    shapeEcho (echo, (key & 0xffff) / 1000.0);
    return std::make_unique<Voice> (key, resample (echo.samples, echo.sampleRate, spec.sampleRate), spec, queue);
}

void CaveReverb::prepare (double sampleRate, int maxBlock)
{
    if (! usable)
        return;

    stopThread (-1);
    deleteVoices();

    spec = { sampleRate, (juce::uint32) juce::jmax (1, maxBlock), 2 };
    crossfadeLength = juce::roundToInt (crossfadeSeconds * sampleRate);
    ringOutLength = juce::roundToInt (ringOutSeconds * sampleRate);
    input.setSize (2, (int) spec.maximumBlockSize);
    output.setSize (2, (int) spec.maximumBlockSize);

    current = build (wanted);
    active = current->key;
    samplesSinceSwitch = 0;
    numSwitches = 0;
    startThread (Priority::low);
}

void CaveReverb::run()
{
    while (! threadShouldExit())
    {
        delete retired.exchange (nullptr);

        if (! offline)
        {
            const Key key = wanted;
            // Take back a voice that waits for its turn: it may be out of date
            std::unique_ptr<Voice> waiting (ready.exchange (nullptr));
            if (key != active)
            {
                if (waiting == nullptr || waiting->key != key)
                    waiting = build (key);
                delete ready.exchange (waiting.release());
            }
        }

        wait (50);
    }
}

// Starts a change, if the last one is finished. Never waits, except during export.
void CaveReverb::switchIfReady()
{
    if (old != nullptr || retired.load() != nullptr)
    {
        if (old != nullptr || ! offline)
            return;
        delete retired.exchange (nullptr);
    }

    std::unique_ptr<Voice> next;
    if (offline)
    {
        if (wanted == current->key)
            return;
        next = build (wanted);
    }
    else
    {
        next.reset (ready.exchange (nullptr));
        if (next == nullptr)
            return;
        if (next->key == current->key)
        {
            retired = next.release();
            return;
        }
    }

    active = next->key;
    old = std::move (current);
    current = std::move (next);
    samplesSinceSwitch = 0;
    ++numSwitches;
}

void CaveReverb::process (const float* monoIn, float* wetL, float* wetR, int numSamples) noexcept
{
    const juce::ScopedNoDenormals noDenormals;

    if (current == nullptr)
    {
        if (numSamples > 0)
        {
            juce::FloatVectorOperations::clear (wetL, numSamples);
            juce::FloatVectorOperations::clear (wetR, numSamples);
        }
        return;
    }

    for (int pos = 0; pos < numSamples;)
    {
        const int n = juce::jmin (numSamples - pos, (int) spec.maximumBlockSize);
        switchIfReady();
        processChunk (monoIn + pos, wetL + pos, wetR + pos, n);
        pos += n;
    }
}

void CaveReverb::processChunk (const float* monoIn, float* wetL, float* wetR, int n)
{
    auto feed = [&] (Voice& voice, auto&& gainAt)
    {
        for (int i = 0; i < n; ++i)
        {
            const float x = std::isfinite (monoIn[i]) ? monoIn[i] * gainAt (samplesSinceSwitch + i) : 0.0f;
            input.setSample (0, i, x);
            input.setSample (1, i, x);
        }
        const auto in = juce::dsp::AudioBlock<const float> (input).getSubBlock (0, (size_t) n);
        auto out = juce::dsp::AudioBlock<float> (output).getSubBlock (0, (size_t) n);
        voice.start.process (juce::dsp::ProcessContextNonReplacing<float> (in, out));
        voice.tail.process (input.getReadPointer (0), output.getWritePointer (0), output.getWritePointer (1), n);
    };
    auto moved = [this] (int i) { return juce::jmin (1.0f, (float) i / (float) crossfadeLength); };

    if (old == nullptr)
    {
        feed (*current, [] (int) { return 1.0f; });
        juce::FloatVectorOperations::copy (wetL, output.getReadPointer (0), n);
        juce::FloatVectorOperations::copy (wetR, output.getReadPointer (1), n);
        return;
    }

    feed (*current, moved);
    juce::FloatVectorOperations::copy (wetL, output.getReadPointer (0), n);
    juce::FloatVectorOperations::copy (wetR, output.getReadPointer (1), n);

    feed (*old, [&] (int i) { return 1.0f - moved (i); });
    for (int i = 0; i < n; ++i)
    {
        const float fade = juce::jmax (0.0f, 1.0f - (float) (samplesSinceSwitch + i) / (float) ringOutLength);
        wetL[i] += fade * output.getSample (0, i);
        wetR[i] += fade * output.getSample (1, i);
    }

    samplesSinceSwitch += n;
    if (samplesSinceSwitch >= ringOutLength)
        retired = old.release();                  // the slot is free: only a switch start fills it, and it checks first
}

void CaveReverb::reset()
{
    for (auto* voice : { current.get(), old.get() })
        if (voice != nullptr)
        {
            voice->start.reset();
            voice->tail.reset();
        }
}
