#include <juce_gui_basics/juce_gui_basics.h>
#include <iostream>

// Runs all juce::UnitTest classes of one category ("unit" by default). Returns 1 if something failed.
struct ConsoleRunner : juce::UnitTestRunner
{
    void logMessage (const juce::String& message) override { std::cout << message << std::endl; }
};

int main (int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI juceIsRunning;
    ConsoleRunner runner;
    runner.setAssertOnFailure (false);
    runner.runTestsInCategory (argc > 1 ? argv[1] : "unit");

    int failures = 0, passes = 0;
    for (int i = 0; i < runner.getNumResults(); ++i)
    {
        failures += runner.getResult (i)->failures;
        passes += runner.getResult (i)->passes;
    }

    std::cout << passes << " checks passed, " << failures << " failed" << std::endl;
    return failures > 0 || passes == 0 ? 1 : 0;
}
