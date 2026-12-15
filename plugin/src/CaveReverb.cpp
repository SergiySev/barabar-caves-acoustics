#include "CaveReverb.h"
#include "Resample.h"
#include <map>
#include <mutex>

static constexpr double moveSeconds = 0.25;       // the input moves from the old to the new voice
static constexpr double ringOutSeconds = 2.0;     // the old echo fades out
static constexpr double decayPauseSeconds = 0.2;  // export: shortest time between two decay changes
static constexpr size_t mostVoices = 12;          // export: more would need too much memory. A moving decay needs 11.
static constexpr float loudestInput = 1000.0f;    // +60 dB. Anything above is an error of another plugin.

// Bits 0 to 9: decay in steps of 0.1%. Bits 10 to 16: tame in steps of 1%. Bits 17 and 18: position.
static juce::uint32 makeKey (const CaveSettings& s)
{
    return ((juce::uint32) s.position << 17)
         | ((juce::uint32) juce::roundToInt (juce::jlimit (0.0f, 1.0f, s.tame) * 100.0f) << 10)
         | (juce::uint32) juce::roundToInt (juce::jlimit (0.1f, 1.0f, s.decay) * 1000.0f);
}

static Position positionOf (juce::uint32 key) { return (Position) (key >> 17); }
static double tameOf (juce::uint32 key) { return (double) ((key >> 10) & 127) / 100.0; }
static double decayOf (juce::uint32 key) { return (double) (key & 1023) / 1000.0; }

CaveReverb::Voice::Voice (Key k, const juce::AudioBuffer<float>& echo, const juce::dsp::ProcessSpec& format)
    : key (k), tail (echo)
{
    for (int signal = 0; signal < echo.getNumChannels() / 2; ++signal)
    {
        juce::AudioBuffer<float> first (2, juce::jmin (TailConvolver::tailStart, echo.getNumSamples()));
        for (int c = 0; c < 2; ++c)
            first.copyFrom (c, 0, echo, 2 * signal + c, 0, first.getNumSamples());

        auto& start = *starts.emplace_back (std::make_unique<juce::dsp::Convolution> (queue));
        start.loadImpulseResponse (std::move (first), format.sampleRate,
                                   juce::dsp::Convolution::Stereo::yes,
                                   juce::dsp::Convolution::Trim::no,
                                   juce::dsp::Convolution::Normalise::no);
        start.prepare (format);                   // finishes the loading
    }
}

std::shared_ptr<const CaveReverb::Echoes> CaveReverb::loadEchoes (const juce::File& folder)
{
    static std::mutex mutex;
    static std::map<juce::String, std::weak_ptr<const Echoes>> loaded;

    const std::scoped_lock lock (mutex);
    auto& entry = loaded[folder.getFullPathName()];
    if (auto inMemory = entry.lock())
        return inMemory;

    auto fresh = std::make_shared<Echoes>();
    for (auto p : { Position::hall, Position::roundRoom, Position::doorway })
    {
        auto echo = loadEcho (folder, p);
        if (! echo)
            return {};
        (*fresh)[(size_t) p] = std::move (*echo);
    }
    entry = fresh;
    return fresh;
}

CaveReverb::CaveReverb (const juce::File& echoFolder)
    : Thread ("Sudama Cave echo"), echoes (loadEchoes (echoFolder)), wanted (makeKey ({})), active (wanted.load())
{
    voices.reserve (mostVoices);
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

void CaveReverb::request (const CaveSettings& settings) noexcept
{
    wanted = makeKey (settings);
}

std::unique_ptr<CaveReverb::Voice> CaveReverb::build (Key key)
{
    const juce::ScopedNoDenormals noDenormals;
    // A mono track has no side signal: then take only the first two channels
    const auto& original = (*echoes)[(size_t) positionOf (key)];
    Echo echo { juce::AudioBuffer<float> (2 * numInputs, original.samples.getNumSamples()), original.sampleRate, original.lowT60, original.resonances, original.loudness };
    for (int c = 0; c < 2 * numInputs; ++c)
        echo.samples.copyFrom (c, 0, original.samples, c, 0, original.samples.getNumSamples());
    shapeEcho (echo, decayOf (key));
    tameEcho (echo, tameOf (key));
    return std::make_unique<Voice> (key, resampleEcho (echo.samples, echo.sampleRate, spec.sampleRate), spec);
}

void CaveReverb::prepare (double sampleRate, int maxBlock, bool stereoInput)
{
    if (! isUsable())
        return;

    stopThread (-1);
    const auto blockSize = (juce::uint32) juce::jmax (1, maxBlock);
    const bool sameFormat = juce::approximatelyEqual (spec.sampleRate, sampleRate) && spec.maximumBlockSize == blockSize
                         && numInputs == (stereoInput ? 2 : 1);

    // Music apps often prepare again with the same settings: then keep the voice
    std::unique_ptr<Voice> newest;
    if (sameFormat && ! voices.empty() && voices.back()->key == wanted)
        newest = std::move (voices.back());
    deleteVoices();

    spec = { sampleRate, blockSize, 2 };
    numInputs = stereoInput ? 2 : 1;
    moveLength = juce::roundToInt (moveSeconds * sampleRate);
    ringOutLength = juce::roundToInt (ringOutSeconds * sampleRate);
    decayPause = juce::roundToInt (decayPauseSeconds * sampleRate);
    clean.setSize (2, (int) blockSize);
    input.setSize (2, (int) blockSize);
    both.setSize (2, (int) blockSize);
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
std::unique_ptr<CaveReverb::Voice> CaveReverb::nextVoice (bool soundNow)
{
    const auto& newest = *voices.back();

    if (offline)
    {
        const Key key = wanted;
        if (key == newest.key || ! (hasHeardSound || soundNow))   // in silence, wait for the last change
            return {};
        // Every position change is on time. But a moving decay or tame would need a new voice in every block.
        const bool samePosition = positionOf (key) == positionOf (newest.key);
        if (samePosition && hasHeardSound && voices.size() > 1 && newest.age < decayPause)
            return {};
        if (voices.size() >= mostVoices)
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

void CaveReverb::startNextVoice (bool soundNow)
{
    auto next = nextVoice (soundNow);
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

void CaveReverb::process (const float* middle, const float* side, float* wetL, float* wetR, int numSamples) noexcept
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
        const float* inputs[] { middle + pos, numInputs > 1 ? side + pos : nullptr };
        bool soundNow = false;
        for (int k = 0; k < numInputs; ++k)
            for (int i = 0; i < n; ++i)
                soundNow = soundNow || std::abs (inputs[k][i]) > 0.0f;
        startNextVoice (soundNow);
        processChunk (inputs, wetL + pos, wetR + pos, n);
        pos += n;
    }
}

void CaveReverb::processChunk (const float* const* inputs, float* wetL, float* wetR, int n)
{
    for (int k = 0; k < numInputs; ++k)
    {
        auto* in = clean.getWritePointer (k);
        for (int i = 0; i < n; ++i)
        {
            in[i] = std::abs (inputs[k][i]) < loudestInput ? inputs[k][i] : 0.0f;   // also removes NaN and infinity
            hasHeardSound = hasHeardSound || std::abs (in[i]) > 0.0f;
        }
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
            for (int k = 0; k < numInputs; ++k)
                input.setSample (k, i, clean.getSample (k, i) * share[(size_t) i] * taken);
            share[(size_t) i] *= 1.0f - taken;
        }

        for (int c = 0; c < 2; ++c)
            output.clear (c, 0, n);
        for (int k = 0; k < numInputs; ++k)
        {
            // The same signal goes into both sides of a stereo echo
            const float* sides[] { input.getReadPointer (k), input.getReadPointer (k) };
            const juce::dsp::AudioBlock<const float> inBlock (sides, 2, (size_t) n);
            auto outBlock = juce::dsp::AudioBlock<float> (both).getSubBlock (0, (size_t) n);
            voice.starts[(size_t) k]->process (juce::dsp::ProcessContextNonReplacing<float> (inBlock, outBlock));
            for (int c = 0; c < 2; ++c)
                output.addFrom (c, 0, both, c, 0, n);
        }
        voice.tail.process (input.getArrayOfReadPointers(), output.getWritePointer (0), output.getWritePointer (1), n);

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
        for (auto& start : voice->starts)
            start->reset();
        voice->tail.reset();
    }
    removeSilentVoices();
    hasHeardSound = false;
}
