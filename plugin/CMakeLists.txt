cmake_minimum_required (VERSION 3.22)

set (CMAKE_OSX_DEPLOYMENT_TARGET "11.0" CACHE STRING "Oldest macOS version")
set (CMAKE_OSX_ARCHITECTURES "arm64;x86_64" CACHE STRING "Apple Silicon and Intel")

project (SudamaCave VERSION 1.0.0 LANGUAGES C CXX OBJC OBJCXX)

set (CMAKE_CXX_STANDARD 20)
set (CMAKE_CXX_STANDARD_REQUIRED ON)
set (CMAKE_CXX_EXTENSIONS OFF)

if (NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set (CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

# JUCE 9.0.7. For a local copy: -DFETCHCONTENT_SOURCE_DIR_JUCE=<folder>
include (FetchContent)
FetchContent_Declare (JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG ae9ad0d7bc5f7a96d11c69b23c1560132aadb99a)
FetchContent_MakeAvailable (JUCE)

enable_testing()

juce_add_console_app (SudamaCaveTests PRODUCT_NAME "SudamaCaveTests")
target_sources (SudamaCaveTests PRIVATE
    src/Echo.cpp
    src/CaveReverb.cpp
    src/TailConvolver.cpp
    tests/Main.cpp
    tests/EchoTests.cpp
    tests/CaveReverbTests.cpp
    tests/SpeedTests.cpp)
target_compile_definitions (SudamaCaveTests PRIVATE
    ECHO_FOLDER="${CMAKE_CURRENT_SOURCE_DIR}/resources"
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0)
target_link_libraries (SudamaCaveTests PRIVATE
    juce::juce_audio_formats
    juce::juce_dsp
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags)
add_test (NAME unit COMMAND SudamaCaveTests unit)
add_test (NAME speed COMMAND SudamaCaveTests speed)
set_tests_properties (speed PROPERTIES RUN_SERIAL TRUE)
