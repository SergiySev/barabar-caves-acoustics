#pragma once
#include <juce_dsp/juce_dsp.h>

// Plays the late part of a long echo: everything from sample "tailStart" on.
//
// The echo is cut into parts of 4096 samples, and the convolution is done with FFTs (overlap-save).
// Because the late part starts two blocks after the input, there is always one whole block of time
// for the multiplications. They are spread evenly over this time, so no audio block has much more
// work than the others. (juce::dsp::Convolution does them all at once, which can cause dropouts.)
class TailConvolver
{
public:
    static constexpr int partSize = 4096;
    static constexpr int tailStart = 2 * partSize;

    // 2 channels (left, right) for one input signal, or 4 channels (left, right, left, right) for two input signals
    explicit TailConvolver (const juce::AudioBuffer<float>& wholeEcho);

    // inputs: one pointer for each input signal
    void process (const float* const* inputs, float* addToL, float* addToR, int numSamples) noexcept;
    void reset();

private:
    static constexpr int fftOrder = 13, fftSize = 1 << fftOrder, bins = fftSize / 2 + 1;
    static_assert (fftSize == 2 * partSize);

    // One spectrum: real parts, then imaginary parts
    using Spectra = std::vector<float>;
    static float* at (Spectra& s, int index) { return s.data() + (size_t) index * 2 * bins; }

    void transform (const float* timeSignal, float* spectrum);
    void multiplyParts (int upTo) noexcept;
    void finishBlock() noexcept;

    juce::dsp::FFT fft { fftOrder };
    int numParts = 0, numInputs = 1;
    Spectra echoSpectra;                  // all parts of channel 0, then of channel 1, ...
    Spectra inputSpectra;                 // for each input: ring of the last numParts blocks
    Spectra sum;                          // left and right result, while it is being computed
    std::vector<float> input;             // for each input: the block before, and the current block
    std::vector<float> work;
    juce::AudioBuffer<float> playing { 2, partSize };
    int newest = 0, position = 0, partsDone = 0;
};
