#include "TestTools.h"
#include "../src/PluginProcessor.h"
using namespace testtools;

struct EditorTests : juce::UnitTest
{
    EditorTests() : UnitTest ("Window", "unit") {}

    template <typename Type>
    static Type* find (juce::Component& parent, const juce::String& title)
    {
        for (auto* child : parent.getChildren())
            if (auto* match = dynamic_cast<Type*> (child); match != nullptr && child->getTitle() == title)
                return match;
        return nullptr;
    }

    static bool shows (juce::Component& parent, const juce::String& text)
    {
        for (auto* child : parent.getChildren())
            if (auto* label = dynamic_cast<juce::Label*> (child); label != nullptr && label->isVisible() && label->getText() == text)
                return true;
        return false;
    }

    static void savePicture (juce::Component& window, const juce::String& name)
    {
        const auto folder = juce::SystemStats::getEnvironmentVariable ("SUDAMA_PICTURES", {});
        if (folder.isEmpty()) return;
        juce::FileOutputStream file (juce::File (folder).getChildFile (name));
        file.setPosition (0);
        file.truncate();
        juce::PNGImageFormat().writeImageToStream (window.createComponentSnapshot (window.getLocalBounds(), true, 2.0f), file);
    }

    void runTest() override
    {
        const juce::String problemText ("Echo files not found. Please install the plugin again.");

        beginTest ("size and controls");
        {
            SudamaCaveProcessor p (echoFolder());
            std::unique_ptr<juce::AudioProcessorEditor> window (p.createEditor());
            expectEquals (window->getWidth(), 480);
            expectEquals (window->getHeight(), 396);
            expect (! window->isResizable());
            expect (! shows (*window, problemText));
            expect (shows (*window, "3D scan: Benjamin Biard, CC BY-NC-SA 4.0"));

            auto* decay = find<juce::Slider> (*window, "Decay");
            auto* mix = find<juce::Slider> (*window, "Mix");
            expect (decay != nullptr && mix != nullptr);
            if (decay == nullptr || mix == nullptr) return;
            expectEquals (decay->getTextFromValue (decay->getValue()), juce::String ("35%"));
            expectEquals (mix->getTextFromValue (mix->getValue()), juce::String ("25%"));
            mix->setValue (0.5, juce::sendNotificationSync);
            expectWithinAbsoluteError (p.params.getRawParameterValue ("mix")->load(), 0.5f, 1e-4f);
            savePicture (*window, "window.png");

            struct Control { const char* title; const char* id; const char* text; };
            for (auto [title, id, text] : { Control { "Tame", "tame", "50%" }, { "Pre-delay", "predelay", "0 ms" },
                                            { "Low cut", "lowcut", "Off" }, { "High cut", "highcut", "Off" } })
            {
                auto* slider = find<juce::Slider> (*window, title);
                expect (slider != nullptr, title);
                if (slider == nullptr) return;
                expect (shows (*window, title));
                for (auto* child : window->getChildren())     // VoiceOver reads the slider, so it must not read the label too
                    if (auto* label = dynamic_cast<juce::Label*> (child); label != nullptr && label->getText() == title)
                        expect (! label->isAccessible());
                expect (slider->getTooltip().isNotEmpty());
                expectEquals (slider->getTextFromValue (slider->getValue()), juce::String (text));
                const double middle = slider->proportionOfLengthToValue (0.5);
                slider->setValue (middle, juce::sendNotificationSync);
                expectWithinAbsoluteError ((double) p.params.getRawParameterValue (id)->load() / middle, 1.0, 0.01);
                expect (window->getLocalBounds().contains (slider->getBounds()) && slider->getWidth() > 200 && slider->getHeight() > 20);
            }
            savePicture (*window, "window-changed.png");
        }

        beginTest ("position buttons");
        {
            SudamaCaveProcessor p (echoFolder());
            std::unique_ptr<juce::AudioProcessorEditor> window (p.createEditor());
            auto* hall = find<juce::Button> (*window, "Hall");
            auto* round = find<juce::Button> (*window, "Round room");
            auto* doorway = find<juce::Button> (*window, "Doorway");
            expect (hall != nullptr && round != nullptr && doorway != nullptr);
            if (hall == nullptr || round == nullptr || doorway == nullptr) return;
            expect (hall->getToggleState() && ! round->getToggleState() && ! doorway->getToggleState());

            doorway->setToggleState (true, juce::sendNotificationSync);   // what a click does
            expectEquals (p.params.getRawParameterValue ("position")->load(), 2.0f);
            expect (doorway->getToggleState() && ! hall->getToggleState());

            auto* position = p.params.getParameter ("position");
            position->setValueNotifyingHost (position->convertTo0to1 (1));
            expect (round->getToggleState() && ! hall->getToggleState() && ! doorway->getToggleState());
            savePicture (*window, "window-round-room.png");
        }

        beginTest ("preset menu");
        {
            SudamaCaveProcessor p (echoFolder());
            std::unique_ptr<juce::AudioProcessorEditor> window (p.createEditor());
            auto* menu = find<juce::ComboBox> (*window, "Preset");
            auto* decay = find<juce::Slider> (*window, "Decay");
            auto* round = find<juce::Button> (*window, "Round room");
            expect (menu != nullptr && decay != nullptr && round != nullptr);
            if (menu == nullptr || decay == nullptr || round == nullptr) return;
            expectEquals (menu->getNumItems(), p.getNumPrograms());
            expectEquals (menu->getText(), p.getProgramName (0));
            expect (window->getLocalBounds().contains (menu->getBounds()) && menu->getWidth() > 150);
            for (auto* child : window->getChildren())
                expect (child == menu || ! child->isVisible() || ! child->getBounds().intersects (menu->getBounds()), child->getName());

            menu->setSelectedItemIndex (2, juce::sendNotificationSync);       // what a click does
            expectEquals (p.getCurrentProgram(), 2);
            expectEquals (decay->getTextFromValue (decay->getValue()), juce::String ("100%"));
            expect (round->getToggleState());
            expectEquals (menu->getText(), p.getProgramName (2));
            savePicture (*window, "window-preset.png");

            decay->setValue (0.6, juce::sendNotificationSync);
            expectEquals (menu->getText(), juce::String ("Custom"));
            menu->setSelectedItemIndex (2, juce::sendNotificationSync);       // the same preset again
            expectEquals (decay->getTextFromValue (decay->getValue()), juce::String ("100%"));
            expectEquals (menu->getText(), p.getProgramName (2));

            p.setCurrentProgram (4);                                          // chosen in the music app
            expectEquals (menu->getText(), p.getProgramName (4));
            auto* position = p.params.getParameter ("position");
            position->setValueNotifyingHost (position->convertTo0to1 (2));
            expectEquals (menu->getText(), juce::String ("Custom"));
        }

        beginTest ("missing echo files are explained");
        {
            SudamaCaveProcessor p (juce::File ("/nonexistent"));
            std::unique_ptr<juce::AudioProcessorEditor> window (p.createEditor());
            expect (shows (*window, problemText));
            savePicture (*window, "window-problem.png");
        }
    }
};
static EditorTests editorTests;
