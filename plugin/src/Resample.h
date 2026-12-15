#pragma once
#include <juce_audio_basics/juce_audio_basics.h>

// Changes the sample rate of an echo. The loudness stays the same when the echo is used in a convolution.
juce::AudioBuffer<float> resampleEcho (const juce::AudioBuffer<float>&, double fromRate, double toRate);
