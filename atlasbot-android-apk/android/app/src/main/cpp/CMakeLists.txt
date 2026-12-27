cmake_minimum_required(VERSION 3.18)
project(atlasnode LANGUAGES CXX)

# libnode.so is placed in src/main/jniLibs/<abi>/ by android/scripts/prepare-android.sh
add_library(node SHARED IMPORTED)
set_target_properties(node PROPERTIES
    IMPORTED_LOCATION "${CMAKE_CURRENT_SOURCE_DIR}/../jniLibs/${ANDROID_ABI}/libnode.so")

add_library(atlasnode SHARED atlasnode.cpp)
target_link_libraries(atlasnode node log)
