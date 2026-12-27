// Minimal JNI bridge: starts Node.js (nodejs-mobile's libnode.so) on the calling thread.
// node::Start only returns when Node exits, so the Java side calls this from a background thread.
#include <jni.h>
#include <string>
#include <vector>

namespace node {
int Start(int argc, char* argv[]);
}

extern "C" JNIEXPORT jint JNICALL
Java_com_atlasbot_panel_NodeBridge_nativeStart(JNIEnv* env, jclass, jobjectArray jargs) {
    const jsize count = env->GetArrayLength(jargs);
    std::vector<std::string> storage;
    storage.reserve(static_cast<size_t>(count));
    for (jsize i = 0; i < count; ++i) {
        jstring item = static_cast<jstring>(env->GetObjectArrayElement(jargs, i));
        const char* chars = env->GetStringUTFChars(item, nullptr);
        storage.emplace_back(chars);
        env->ReleaseStringUTFChars(item, chars);
        env->DeleteLocalRef(item);
    }

    std::vector<char*> argv;
    argv.reserve(storage.size() + 1);
    for (std::string& arg : storage) {
        argv.push_back(&arg[0]);
    }
    argv.push_back(nullptr);

    return node::Start(static_cast<int>(storage.size()), argv.data());
}
