#pragma once
#include <juce_audio_formats/juce_audio_formats.h>
#include <optional>

// Where the singer and the listener are. The order is the order of the "position" parameter.
enum class Position { hall, roundRoom, doorway };

// The sound of one click in the cave
struct Echo
{
    juce::AudioBuffer<float> samples;   // stereo
    double sampleRate = 0;
    double lowT60 = 0;                  // echo time of the low notes (below 100 Hz) in seconds
};

// Reads one echo file. Empty if the file is missing, damaged or not stereo.
std::optional<Echo> loadEcho (const juce::File& folder, Position);

// The folder with the echo files inside the plugin bundle
juce::File bundledEchoFolder();

// Extra loss (per second, for the amplitude) that shortens lowT60 to decay * lowT60
double extraDecayRate (double decay, double lowT60);

// Makes the echo shorter (decay 1 = the real cave), then scales it so every echo has the same energy
void shapeEcho (Echo&, double decay);
