#pragma once
#include <juce_audio_formats/juce_audio_formats.h>
#include <optional>
#include <vector>

// Where the singer and the listener are. The order is the order of the "position" parameter.
enum class Position { hall, roundRoom, doorway };

// One low resonance of the cave. After a click it sounds like
// exp (-decayRate * t) * (cosine * cos (2 pi hz t) + sine * sin (2 pi hz t)), the same in both ears.
struct Resonance
{
    struct Strength { double cosine, sine; };
    double hz = 0, decayRate = 0;       // decayRate in 1/s
    Strength middle {}, side {};
};

// The sound of one click in the cave
struct Echo
{
    // 4 channels: the echo of the middle signal (left ear, right ear), then the echo of the side signal
    juce::AudioBuffer<float> samples;
    double sampleRate = 0;
    double lowT60 = 0;                  // echo time of the low notes (below 100 Hz) in seconds
    std::vector<Resonance> resonances;  // they are part of the samples
    std::vector<double> loudness;       // of the middle echo, for each 50 ms: power of pink noise, weighted like hearing
};

// Reads one echo file and its list of resonances. Empty if a file is missing or damaged.
std::optional<Echo> loadEcho (const juce::File& folder, Position);

// The folder with the echo files inside the plugin bundle
juce::File bundledEchoFolder();

// Extra loss (per second, for the amplitude) that shortens lowT60 to decay * lowT60
double extraDecayRate (double decay, double lowT60);

// Makes the echo shorter (decay 1 = the real cave), then scales it so every middle echo is equally loud
void shapeEcho (Echo&, double decay);

// Lowers the resonances that make a steady tone more than 15 dB louder. amount 1: down to 15 dB, 0.5: half of the way.
// Use it after shapeEcho().
void tameEcho (Echo&, double amount);
