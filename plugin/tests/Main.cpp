#include <juce_gui_basics/juce_gui_basics.h>
#include <iostream>

// Runs all juce::UnitTest classes of one category ("unit" by default), or one class by its name. Returns 1 if something failed.
struct ConsoleRunner : juce::UnitTestRunner
{
    void logMessage (const juce::String& message) override { std::cout << message << std::endl; }
};

int main (int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI juceIsRunning;
    ConsoleRunner runner;
    runner.setAssertOnFailure (false);
    const juce::String wanted (argc > 1 ? argv[1] : "unit");        // a category, or the name of one test class
    juce::Array<juce::UnitTest*> tests;
    for (auto* test : juce::UnitTest::getAllTests())
        if (test->getCategory() == wanted || test->getName() == wanted)
            tests.add (test);
    runner.runTests (tests);

    int failures = 0, passes = 0;
    for (int i = 0; i < runner.getNumResults(); ++i)
    {
        failures += runner.getResult (i)->failures;
        passes += runner.getResult (i)->passes;
    }

    std::cout << passes << " checks passed, " << failures << " failed" << std::endl;
    return failures > 0 || passes == 0 ? 1 : 0;
}
