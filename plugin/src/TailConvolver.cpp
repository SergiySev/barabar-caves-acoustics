#include "TailConvolver.h"

using Math = juce::FloatVectorOperations;

TailConvolver::TailConvolver (const juce::AudioBuffer<float>& echo)
{
    const int length = juce::jmax (0, echo.getNumSamples() - tailStart);
    numParts = (length + partSize - 1) / partSize;
    numInputs = echo.getNumChannels() / 2;
    work.resize (2 * fftSize);
    input.resize ((size_t) numInputs * fftSize);
    sum.resize (2 * 2 * bins);
    inputSpectra.resize ((size_t) (numInputs * numParts) * 2 * bins);
    echoSpectra.resize ((size_t) (2 * numInputs * numParts) * 2 * bins);

    std::vector<float> part (fftSize);
    for (int c = 0; c < 2 * numInputs; ++c)
        for (int p = 0; p < numParts; ++p)
        {
            std::fill (part.begin(), part.end(), 0.0f);
            const int start = tailStart + p * partSize;
            Math::copy (part.data(), echo.getReadPointer (c, start), juce::jmin (partSize, echo.getNumSamples() - start));
            transform (part.data(), at (echoSpectra, c * numParts + p));
        }
    reset();
}

void TailConvolver::reset()
{
    for (auto* v : { &inputSpectra, &sum, &input })
        std::fill (v->begin(), v->end(), 0.0f);
    playing.clear();
    newest = position = partsDone = 0;
}

void TailConvolver::transform (const float* timeSignal, float* spectrum)
{
    Math::copy (work.data(), timeSignal, fftSize);
    Math::clear (work.data() + fftSize, fftSize);
    fft.performRealOnlyForwardTransform (work.data(), true);
    for (int i = 0; i < bins; ++i)
    {
        spectrum[i] = work[(size_t) (2 * i)];
        spectrum[bins + i] = work[(size_t) (2 * i + 1)];
    }
}

void TailConvolver::process (const float* const* inputs, float* addToL, float* addToR, int numSamples) noexcept
{
    if (numParts == 0)
        return;

    for (int done = 0; done < numSamples;)
    {
        const int n = juce::jmin (numSamples - done, partSize - position);
        for (int k = 0; k < numInputs; ++k)
            Math::copy (input.data() + k * fftSize + partSize + position, inputs[k] + done, n);
        Math::add (addToL + done, playing.getReadPointer (0, position), n);
        Math::add (addToR + done, playing.getReadPointer (1, position), n);
        position += n;
        multiplyParts ((int) ((juce::int64) numParts * position / partSize));
        if (position == partSize)
            finishBlock();
        done += n;
    }
}

// sum += input spectrum * echo spectrum, for the parts up to this number
void TailConvolver::multiplyParts (int upTo) noexcept
{
    for (; partsDone < upTo; ++partsDone)
        for (int k = 0; k < numInputs; ++k)
        {
            const float* xr = at (inputSpectra, k * numParts + (newest - partsDone + numParts) % numParts);
            const float* xi = xr + bins;
            for (int c = 0; c < 2; ++c)
            {
                const float* hr = at (echoSpectra, (2 * k + c) * numParts + partsDone);
                const float* hi = hr + bins;
                float* yr = at (sum, c);
                float* yi = yr + bins;
                Math::addWithMultiply (yr, xr, hr, bins);
                Math::subtractWithMultiply (yr, xi, hi, bins);
                Math::addWithMultiply (yi, xr, hi, bins);
                Math::addWithMultiply (yi, xi, hr, bins);
            }
        }
}

// The result is ready to play in the next block, and the input block is full: start the next one
void TailConvolver::finishBlock() noexcept
{
    for (int c = 0; c < 2; ++c)
    {
        const float* yr = at (sum, c);
        Math::clear (work.data(), 2 * fftSize);
        for (int i = 0; i < bins; ++i)
        {
            work[(size_t) (2 * i)] = yr[i];
            work[(size_t) (2 * i + 1)] = yr[bins + i];
        }
        fft.performRealOnlyInverseTransform (work.data());
        playing.copyFrom (c, 0, work.data() + partSize, partSize);
    }

    newest = (newest + 1) % numParts;
    for (int k = 0; k < numInputs; ++k)
    {
        float* block = input.data() + k * fftSize;
        transform (block, at (inputSpectra, k * numParts + newest));
        Math::copy (block, block + partSize, partSize);
    }
    std::fill (sum.begin(), sum.end(), 0.0f);
    position = partsDone = 0;
}
