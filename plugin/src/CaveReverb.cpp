#include "CaveReverb.h"
#include "Resample.h"

static constexpr double moveSeconds = 0.25;       // the input moves from the old to the new voice
static constexpr double ringOutSeconds = 2.0;     // the old echo fades out
static constexpr double decayPauseSeconds = 0.2;  // export: shortest time between two decay changes
static constexpr float loudestInput = 1000.0f;    // +60 dB. Anything above is an error of another plugin.

static juce::uint32 makeKey (Position position, float decay)
{
    return ((juce::uint32) position << 16) | (juce::uint32) juce::roundToInt (juce::jlimit (0.1f, 1.0f, decay) * 1000.0f);
}

CaveReverb::Voice::Voice (Key k, const juce::AudioBuffer<float>& echo, const juce::dsp::ProcessSpec& format)
    : key (k), tail (echo)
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
    voices.reserve (16);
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
    voices.clear();
}

void CaveReverb::request (Position position, float decay) noexcept
{
    wanted = makeKey (position, decay);
}

std::unique_ptr<CaveReverb::Voice> CaveReverb::build (Key key)
{
    auto echo = echoes[key >> 16];
    shapeEcho (echo, (key & 0xffff) / 1000.0);
    return std::make_unique<Voice> (key, resampleEcho (echo.samples, echo.sampleRate, spec.sampleRate), spec);
}

void CaveReverb::prepare (double sampleRate, int maxBlock)
{
    if (! usable)
        return;

    stopThread (-1);
    const auto blockSize = (juce::uint32) juce::jmax (1, maxBlock);
    const bool sameFormat = juce::approximatelyEqual (spec.sampleRate, sampleRate) && spec.maximumBlockSize == blockSize;

    // Music apps often prepare again with the same settings: then keep the voice
    std::unique_ptr<Voice> newest;
    if (sameFormat && ! voices.empty() && voices.back()->key == wanted)
        newest = std::move (voices.back());
    deleteVoices();

    spec = { sampleRate, blockSize, 2 };
    moveLength = juce::roundToInt (moveSeconds * sampleRate);
    ringOutLength = juce::roundToInt (ringOutSeconds * sampleRate);
    decayPause = juce::roundToInt (decayPauseSeconds * sampleRate);
    clean.setSize (1, (int) blockSize);
    input.setSize (2, (int) blockSize);
    output.setSize (2, (int) blockSize);
    share.resize (blockSize);

    voices.push_back (newest != nullptr ? std::move (newest) : build (wanted));
    active = voices.back()->key;
    reset();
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

// The voice for a change that can start now, or nothing. Never waits, except during export.
std::unique_ptr<CaveReverb::Voice> CaveReverb::nextVoice()
{
    const auto& newest = *voices.back();

    if (offline)
    {
        const Key key = wanted;
        if (key == newest.key)
            return {};
        // Every position change is on time. But a moving decay would need a new voice in every block.
        const bool samePosition = (key >> 16) == (newest.key >> 16);
        if (samePosition && hasHeardSound && voices.size() > 1 && newest.age < decayPause)
            return {};
        return build (key);
    }

    if (voices.size() > 1 || retired.load() != nullptr)
        return {};
    std::unique_ptr<Voice> next (ready.exchange (nullptr));
    if (next != nullptr && next->key == newest.key)
        retired = next.release();
    return next;
}

void CaveReverb::startNextVoice()
{
    auto next = nextVoice();
    if (next == nullptr)
        return;

    active = next->key;
    if (hasHeardSound)
    {
        voices.push_back (std::move (next));
        ++numSwitches;
    }
    else
    {
        // Nothing to ring out: the new voice simply takes the place, from the first sample
        next->age = voices.back()->age;
        std::swap (voices.back(), next);
        if (offline)
            next = nullptr;
        else
            retired = next.release();             // free: nextVoice() checked it
    }
}

void CaveReverb::process (const float* monoIn, float* wetL, float* wetR, int numSamples) noexcept
{
    const juce::ScopedNoDenormals noDenormals;

    if (voices.empty())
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
        startNextVoice();
        processChunk (monoIn + pos, wetL + pos, wetR + pos, n);
        pos += n;
    }
}

void CaveReverb::processChunk (const float* monoIn, float* wetL, float* wetR, int n)
{
    auto* in = clean.getWritePointer (0);
    for (int i = 0; i < n; ++i)
    {
        in[i] = std::abs (monoIn[i]) < loudestInput ? monoIn[i] : 0.0f;   // also removes NaN and infinity
        hasHeardSound = hasHeardSound || std::abs (in[i]) > 0.0f;
    }

    juce::FloatVectorOperations::clear (wetL, n);
    juce::FloatVectorOperations::clear (wetR, n);
    std::fill_n (share.begin(), n, 1.0f);

    // Newest first. Each voice takes its share of the input and leaves the rest to the older ones,
    // so all shares together are always 1.
    for (size_t v = voices.size(); v-- > 0;)
    {
        auto& voice = *voices[v];
        const bool oldest = v == 0, isNewest = v + 1 == voices.size();
        for (int i = 0; i < n; ++i)
        {
            const float taken = oldest ? 1.0f : juce::jmin (1.0f, (float) (voice.age + i) / (float) moveLength);
            const float x = in[i] * share[(size_t) i] * taken;
            input.setSample (0, i, x);
            input.setSample (1, i, x);
            share[(size_t) i] *= 1.0f - taken;
        }

        const auto inBlock = juce::dsp::AudioBlock<const float> (input).getSubBlock (0, (size_t) n);
        auto outBlock = juce::dsp::AudioBlock<float> (output).getSubBlock (0, (size_t) n);
        voice.start.process (juce::dsp::ProcessContextNonReplacing<float> (inBlock, outBlock));
        voice.tail.process (input.getReadPointer (0), output.getWritePointer (0), output.getWritePointer (1), n);

        // A voice fades out from the moment when the next one started
        const int sinceNext = isNewest ? 0 : voices[v + 1]->age;
        for (int i = 0; i < n; ++i)
        {
            const float fade = isNewest ? 1.0f : juce::jmax (0.0f, 1.0f - (float) (sinceNext + i) / (float) ringOutLength);
            wetL[i] += fade * output.getSample (0, i);
            wetR[i] += fade * output.getSample (1, i);
        }
    }

    for (auto& voice : voices)
        voice->age = juce::jmin (voice->age + n, 2 * ringOutLength);
    removeSilentVoices();
}

void CaveReverb::removeSilentVoices()
{
    while (voices.size() > 1 && voices[1]->age >= ringOutLength)
    {
        if (! offline)
        {
            if (retired.load() != nullptr)
                return;                           // the worker is busy: try again in the next block
            retired = voices.front().release();
        }
        voices.erase (voices.begin());
    }
}

void CaveReverb::reset()
{
    if (voices.empty())
        return;

    // Only the newest voice stays. The others count as finished, so they are removed without a sound.
    for (auto& voice : voices)
    {
        voice->age = 2 * ringOutLength;
        voice->start.reset();
        voice->tail.reset();
    }
    removeSilentVoices();
    hasHeardSound = false;
}
