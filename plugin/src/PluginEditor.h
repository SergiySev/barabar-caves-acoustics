#pragma once
#include "PluginProcessor.h"

// The window: three position buttons, two sliders, and the name of the scan author
class SudamaCaveEditor : public juce::AudioProcessorEditor
{
public:
    explicit SudamaCaveEditor (SudamaCaveProcessor&);
    ~SudamaCaveEditor() override;

    void paint (juce::Graphics&) override;
    void resized() override;

private:
    void addLabel (juce::Label&, const juce::String& text, float height, juce::Colour);
    void addSlider (juce::Slider&, const juce::String& title);

    juce::LookAndFeel_V4 look;
    juce::Label title, decayLabel, mixLabel, problem, credit;
    juce::TextButton positions[3];
    juce::Slider decay, mix;

    juce::ParameterAttachment positionAttachment;
    juce::AudioProcessorValueTreeState::SliderAttachment decayAttachment, mixAttachment;
};
