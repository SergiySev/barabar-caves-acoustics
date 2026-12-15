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
            expectEquals (window->getHeight(), 260);
            expect (! window->isResizable());
            expect (! shows (*window, problemText));
            expect (shows (*window, "3D scan: Benjamin Biard, CC BY-NC-SA 4.0"));

            auto* decay = find<juce::Slider> (*window, "Decay");
            auto* mix = find<juce::Slider> (*window, "Mix");
            expect (decay != nullptr && mix != nullptr);
            if (decay == nullptr || mix == nullptr) return;
            expectEquals (decay->getTextFromValue (decay->getValue()), juce::String ("100%"));
            expectEquals (mix->getTextFromValue (mix->getValue()), juce::String ("25%"));
            mix->setValue (0.5, juce::sendNotificationSync);
            expectWithinAbsoluteError (p.params.getRawParameterValue ("mix")->load(), 0.5f, 1e-4f);
            savePicture (*window, "window.png");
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
