cmake_minimum_required (VERSION 3.22)

set (CMAKE_OSX_DEPLOYMENT_TARGET "11.0" CACHE STRING "Oldest macOS version")
set (CMAKE_OSX_ARCHITECTURES "arm64;x86_64" CACHE STRING "Apple Silicon and Intel")

project (SudamaCave VERSION 2.1.0 LANGUAGES C CXX OBJC OBJCXX)

set (CMAKE_CXX_STANDARD 20)
set (CMAKE_CXX_STANDARD_REQUIRED ON)
set (CMAKE_CXX_EXTENSIONS OFF)

if (NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set (CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

# JUCE hides its names in C++ files, but not in Objective-C++ files. On a Mac, JUCE itself is Objective-C++.
# Without this, two JUCE plugins in one music app could mix up their code.
set (CMAKE_OBJC_VISIBILITY_PRESET hidden)
set (CMAKE_OBJCXX_VISIBILITY_PRESET hidden)

# JUCE 9.0.7. For a local copy: -DFETCHCONTENT_SOURCE_DIR_JUCE=<folder>
include (FetchContent)
FetchContent_Declare (JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG ae9ad0d7bc5f7a96d11c69b23c1560132aadb99a)
FetchContent_MakeAvailable (JUCE)

set (PLUGIN_SOURCES
    src/CaveReverb.cpp
    src/Echo.cpp
    src/Effects.cpp
    src/PluginEditor.cpp
    src/PluginProcessor.cpp
    src/Resample.cpp
    src/TailConvolver.cpp)
set (JUCE_PARTS
    juce::juce_audio_utils
    juce::juce_dsp
    juce::juce_recommended_config_flags
    juce::juce_recommended_warning_flags)
set (JUCE_OPTIONS
    JUCE_WEB_BROWSER=0
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0)

# ---------------------------------------------------------------- plugin
juce_add_plugin (SudamaCave
    PRODUCT_NAME "Sudama Cave"
    COMPANY_NAME "SergiySev"
    BUNDLE_ID com.sergiysev.sudamacave
    PLUGIN_MANUFACTURER_CODE Sevs
    PLUGIN_CODE Suda
    FORMATS AU VST3 Standalone
    VST3_CATEGORIES Fx Reverb
    IS_SYNTH FALSE
    NEEDS_MIDI_INPUT FALSE
    NEEDS_MIDI_OUTPUT FALSE
    MICROPHONE_PERMISSION_ENABLED TRUE
    MICROPHONE_PERMISSION_TEXT "Sudama Cave plays your microphone in the cave."
    COPY_PLUGIN_AFTER_BUILD TRUE)
target_sources (SudamaCave PRIVATE ${PLUGIN_SOURCES})
target_compile_definitions (SudamaCave PUBLIC ${JUCE_OPTIONS})
target_link_libraries (SudamaCave PRIVATE ${JUCE_PARTS})

# The echo files are separate files in each bundle, because they have their own licence.
# PRE_LINK: they must be there before the bundle is signed. LINK_DEPENDS: a changed echo file starts this step again.
file (GLOB ECHO_FILES CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/resources/*")
foreach (format AU VST3 Standalone)
    set (target SudamaCave_${format})
    add_custom_command (TARGET ${target} PRE_LINK
        COMMAND ${CMAKE_COMMAND} -E copy_directory
            "${CMAKE_CURRENT_SOURCE_DIR}/resources" "$<TARGET_BUNDLE_CONTENT_DIR:${target}>/Resources"
        VERBATIM)
    set_property (TARGET ${target} APPEND PROPERTY LINK_DEPENDS ${ECHO_FILES})
endforeach()

# JUCE signs the AU and the VST3, but not the app
add_custom_command (TARGET SudamaCave_Standalone POST_BUILD
    COMMAND codesign --force --sign - "$<TARGET_BUNDLE_DIR:SudamaCave_Standalone>"
    VERBATIM)

# ---------------------------------------------------------------- tests
enable_testing()

juce_add_console_app (SudamaCaveTests PRODUCT_NAME "SudamaCaveTests")
target_sources (SudamaCaveTests PRIVATE
    ${PLUGIN_SOURCES}
    tests/Main.cpp
    tests/EchoTests.cpp
    tests/EditorTests.cpp
    tests/EffectsTests.cpp
    tests/CaveReverbTests.cpp
    tests/ProcessorTests.cpp
    tests/SpeedTests.cpp)
target_compile_definitions (SudamaCaveTests PRIVATE
    ECHO_FOLDER="${CMAKE_CURRENT_SOURCE_DIR}/resources"
    ${JUCE_OPTIONS})
target_link_libraries (SudamaCaveTests PRIVATE ${JUCE_PARTS})
add_test (NAME unit COMMAND SudamaCaveTests unit)
add_test (NAME speed COMMAND SudamaCaveTests speed)
set_tests_properties (speed PROPERTIES RUN_SERIAL TRUE)
