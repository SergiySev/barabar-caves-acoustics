#include "PluginEditor.h"

static const juce::Colour stone (0xff1d1b1a), lightStone (0xff3a3532), text (0xffe8e2d9), quietText (0xffa39b90), accent (0xffd08c4b);

SudamaCaveEditor::SudamaCaveEditor (SudamaCaveProcessor& p)
    : AudioProcessorEditor (p),
      positionAttachment (*p.params.getParameter ("position"),
                          [this] (float value) { positions[juce::jlimit (0, 2, juce::roundToInt (value))].setToggleState (true, juce::dontSendNotification); }),
      decayAttachment (p.params, "decay", decay),
      mixAttachment (p.params, "mix", mix)
{
    look.setColour (juce::TextButton::buttonColourId, lightStone);
    look.setColour (juce::TextButton::buttonOnColourId, accent);
    look.setColour (juce::TextButton::textColourOffId, text);
    look.setColour (juce::TextButton::textColourOnId, stone);
    look.setColour (juce::ComboBox::outlineColourId, juce::Colours::transparentBlack);   // also the button border
    look.setColour (juce::Slider::backgroundColourId, lightStone);
    look.setColour (juce::Slider::trackColourId, accent);
    look.setColour (juce::Slider::thumbColourId, text);
    look.setColour (juce::Slider::textBoxTextColourId, text);
    look.setColour (juce::Slider::textBoxOutlineColourId, juce::Colours::transparentBlack);
    setLookAndFeel (&look);

    addLabel (title, "Sudama Cave", 24.0f, text);
    addLabel (decayLabel, "Decay", 16.0f, text);
    addLabel (mixLabel, "Mix", 16.0f, text);
    addLabel (problem, p.problem(), 14.0f, accent);
    problem.setVisible (p.problem().isNotEmpty());
    addLabel (credit, "3D scan: Benjamin Biard, CC BY-NC-SA 4.0", 12.0f, quietText);

    const auto names = p.params.getParameter ("position")->getAllValueStrings();
    for (int i = 0; i < 3; ++i)
    {
        auto& button = positions[i];
        button.setButtonText (names[i]);
        button.setTitle (names[i]);
        button.setRadioGroupId (1);
        button.setClickingTogglesState (true);
        button.setConnectedEdges ((i > 0 ? juce::Button::ConnectedOnLeft : 0) | (i < 2 ? juce::Button::ConnectedOnRight : 0));
        button.onClick = [this, i]
        {
            if (positions[i].getToggleState())
                positionAttachment.setValueAsCompleteGesture ((float) i);
        };
        addAndMakeVisible (button);
    }
    positionAttachment.sendInitialUpdate();

    addSlider (decay, "Decay");
    addSlider (mix, "Mix");

    setResizable (false, false);
    setSize (480, 260);
}

SudamaCaveEditor::~SudamaCaveEditor() { setLookAndFeel (nullptr); }

void SudamaCaveEditor::addLabel (juce::Label& label, const juce::String& words, float height, juce::Colour colour)
{
    label.setText (words, juce::dontSendNotification);
    label.setFont (juce::FontOptions (height));
    label.setColour (juce::Label::textColourId, colour);
    label.setBorderSize ({});
    addAndMakeVisible (label);
}

void SudamaCaveEditor::addSlider (juce::Slider& slider, const juce::String& name)
{
    addAndMakeVisible (slider);       // first, so the text box gets our colours
    slider.setTitle (name);
    slider.setSliderStyle (juce::Slider::LinearHorizontal);
    slider.setTextBoxStyle (juce::Slider::TextBoxRight, false, 56, 24);
}

void SudamaCaveEditor::paint (juce::Graphics& g) { g.fillAll (stone); }

void SudamaCaveEditor::resized()
{
    auto area = getLocalBounds().reduced (24, 18);
    title.setBounds (area.removeFromTop (30));
    area.removeFromTop (12);

    auto buttons = area.removeFromTop (38);
    const int width = buttons.getWidth() / 3;
    for (auto& button : positions)
        button.setBounds (buttons.removeFromLeft (width));
    area.removeFromTop (14);

    for (auto [label, slider] : { std::pair { &decayLabel, &decay }, std::pair { &mixLabel, &mix } })
    {
        auto row = area.removeFromTop (34);
        label->setBounds (row.removeFromLeft (64));
        slider->setBounds (row);
    }

    credit.setBounds (area.removeFromBottom (16));
    problem.setBounds (area.removeFromBottom (20));
}
