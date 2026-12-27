# Atlas Bot – Android app

A self-contained Android app. The control panel and the WhatsApp bot server both run
inside the app; no Termux or other programs are needed.

```
Atlas Bot app
├── Node.js 18 runtime (nodejs-mobile, libnode.so)
├── Atlas Bot server (bundled into one file: server.mjs)
└── WebView → http://127.0.0.1:3000 (panel)
```

The server runs as a foreground service, so it keeps running when the panel is closed.

## Get the APK (no computer setup needed)

1. Put the whole repository on GitHub (the `android/` folder and `.github/workflows/` included).
2. Open the **Actions** tab, select **Build Android APK**, and wait for the run to finish.
3. Download the `atlas-bot-debug-apk` artifact and install `app-debug.apk` on the phone.
   Allow installing from unknown sources when Android asks.

Requires Android 10 (API 29) or newer, 64-bit ARM phone (almost all phones made after 2017).

## Build locally (optional)

Needs Node.js 22, JDK 17, Android SDK + NDK, and Gradle 8.9 (or Android Studio).

```sh
npm ci
bash android/scripts/prepare-android.sh    # builds the panel, bundles the server, fetches libnode.so
cd android && gradle assembleDebug         # → app/build/outputs/apk/debug/app-debug.apk
```

`prepare-android.sh` creates two generated folders, which are not committed:
`app/src/main/assets/atlas/` (the server) and `app/src/main/jniLibs/` (Node.js).

## Use it

1. Open **Atlas Bot**. The first start copies the server files (a few seconds). The panel opens automatically.
2. Connect WhatsApp in the Connection tab, as described in the main README.
3. Allow notifications when asked. The notification ("Sunucu çalışıyor") is what keeps the bot running.

## Notes

- Data (chats, settings, WhatsApp session) is stored in the app's private storage and is not visible to other apps.
  Uninstalling the app deletes it.
- The panel has no password. It listens only on `127.0.0.1` inside the phone and nothing else can connect to it.
- Downloads from the chat are saved to the **Downloads** folder.
- Some phones (Samsung, Xiaomi, etc.) stop background apps aggressively. Set Atlas Bot to "unrestricted" battery usage.
- Android 15 and newer may limit some background services; if the bot stops after a long time, check the battery settings above.
- Server messages may appear in Logcat (the app logs its own messages with the tag `AtlasBot`).
- This is an unofficial WhatsApp client (Baileys). WhatsApp may restrict accounts that use it. See the main README.
