package com.atlasbot.panel;

/** Loads Node.js and the JNI bridge. */
final class NodeBridge {
    static {
        System.loadLibrary("node");
        System.loadLibrary("atlasnode");
    }

    private NodeBridge() {
    }

    /** Runs Node with the given arguments. Returns only when Node exits. */
    static native int nativeStart(String[] args);
}
