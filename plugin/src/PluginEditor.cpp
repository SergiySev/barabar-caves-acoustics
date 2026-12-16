#include "PluginEditor.h"

static const juce::Colour stone (0xff1d1b1a), lightStone (0xff3a3532), text (0xffe8e2d9), quietText (0xffa39b90), accent (0xffd08c4b);

SudamaCaveEditor::Row::Row (SudamaCaveEditor& window, const char* id, const juce::String& helpText)
    : attachment (window.plugin.params, id, slider)
{
    const auto words = window.plugin.params.getParameter (id)->getName (100);
    window.addLabel (name, words, 16.0f, text);
    name.setAccessible (false);             // VoiceOver reads the title of the slider
    window.addAndMakeVisible (slider);       // first, so the text box gets our colours
    slider.setTitle (words);
    slider.setTooltip (helpText);
    slider.setSliderStyle (juce::Slider::LinearHorizontal);
    slider.setTextBoxStyle (juce::Slider::TextBoxRight, false, 72, 24);
}

SudamaCaveEditor::SudamaCaveEditor (SudamaCaveProcessor& p)
    : AudioProcessorEditor (p), plugin (p),
      positionAttachment (*p.params.getParameter ("position"),
                          [this] (float value)
                          {
                              positions[juce::jlimit (0, 2, juce::roundToInt (value))].setToggleState (true, juce::dontSendNotification);
                              showPreset();
                          })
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
    look.setColour (juce::ComboBox::backgroundColourId, lightStone);
    look.setColour (juce::ComboBox::textColourId, text);
    look.setColour (juce::ComboBox::arrowColourId, quietText);
    look.setColour (juce::PopupMenu::backgroundColourId, lightStone);
    look.setColour (juce::PopupMenu::textColourId, text);
    look.setColour (juce::PopupMenu::highlightedBackgroundColourId, accent);
    look.setColour (juce::PopupMenu::highlightedTextColourId, stone);
    setLookAndFeel (&look);

    addLabel (title, "Sudama Cave", 24.0f, text);
    addLabel (problem, p.problem(), 14.0f, accent);
    problem.setVisible (p.problem().isNotEmpty());
    addLabel (credit, "3D scan: Benjamin Biard, CC BY-NC-SA 4.0", 12.0f, quietText);

    for (int i = 0; i < p.getNumPrograms(); ++i)
        presetMenu.addItem (p.getProgramName (i), i + 1);
    presetMenu.setTitle ("Preset");
    presetMenu.setTooltip ("Ready settings. You can change them after that.");
    presetMenu.onChange = [this] { if (presetMenu.getSelectedId() > 0) plugin.choosePreset (presetMenu.getSelectedId() - 1); };
    addAndMakeVisible (presetMenu);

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

    for (auto [id, helpText] : { std::pair { "decay", "How long the echo rings. 100% is the real cave." },
                                 std::pair { "tame", "Makes the strongest deep notes of the cave quieter. 0% is the real cave." },
                                 std::pair { "predelay", "A gap before the echo. It keeps a voice clear." },
                                 std::pair { "lowcut", "Removes deep notes from the cave sound." },
                                 std::pair { "highcut", "Removes high notes from the cave sound." },
                                 std::pair { "mix", "0% is only your sound, 100% is only the cave." } })
    {
        rows.push_back (std::make_unique<Row> (*this, id, helpText));
        rows.back()->slider.onValueChange = [this] { showPreset(); };
    }
    showPreset();

    setOpaque (true);
    setResizable (false, false);
    setSize (480, 396);
}

SudamaCaveEditor::~SudamaCaveEditor() { setLookAndFeel (nullptr); }

void SudamaCaveEditor::showPreset()
{
    if (const int i = plugin.matchingPreset(); i >= 0)
        presetMenu.setSelectedId (i + 1, juce::dontSendNotification);
    else
        presetMenu.setText ("Custom", juce::dontSendNotification);
}

void SudamaCaveEditor::addLabel (juce::Label& label, const juce::String& words, float height, juce::Colour colour)
{
    label.setText (words, juce::dontSendNotification);
    label.setFont (juce::FontOptions (height));
    label.setColour (juce::Label::textColourId, colour);
    label.setBorderSize ({});
    addAndMakeVisible (label);
}

void SudamaCaveEditor::paint (juce::Graphics& g) { g.fillAll (stone); }

void SudamaCaveEditor::resized()
{
    auto area = getLocalBounds().reduced (24, 18);
    auto top = area.removeFromTop (30);
    presetMenu.setBounds (top.removeFromRight (210));
    title.setBounds (top);
    area.removeFromTop (12);

    auto buttons = area.removeFromTop (38);
    const int width = buttons.getWidth() / 3;
    for (auto& button : positions)
        button.setBounds (buttons.removeFromLeft (width));
    area.removeFromTop (14);

    for (auto& row : rows)
    {
        auto line = area.removeFromTop (34);
        row->name.setBounds (line.removeFromLeft (84));
        row->slider.setBounds (line);
    }

    credit.setBounds (area.removeFromBottom (16));
    problem.setBounds (area.removeFromBottom (20));
}
