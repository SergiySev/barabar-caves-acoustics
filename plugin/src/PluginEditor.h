#pragma once
#include "PluginProcessor.h"

// The window: a preset menu, three position buttons, a slider for each other control, and the name of the scan author
class SudamaCaveEditor : public juce::AudioProcessorEditor
{
public:
    explicit SudamaCaveEditor (SudamaCaveProcessor&);
    ~SudamaCaveEditor() override;

    void paint (juce::Graphics&) override;
    void resized() override;

private:
    void showPreset();                          // its name, or "Custom" after a change by hand
    void addLabel (juce::Label&, const juce::String& text, float height, juce::Colour);

    juce::LookAndFeel_V4 look;
    juce::Label title, problem, credit;
    juce::ComboBox presetMenu;
    juce::TextButton positions[3];

    struct Row
    {
        Row (SudamaCaveEditor&, const char* id, const juce::String& help);
        juce::Label name;
        juce::Slider slider;
        juce::AudioProcessorValueTreeState::SliderAttachment attachment;
    };
    std::vector<std::unique_ptr<Row>> rows;
    juce::TooltipWindow help { this };

    SudamaCaveProcessor& plugin;
    juce::ParameterAttachment positionAttachment;
};
