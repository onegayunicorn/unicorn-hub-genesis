# Android VR Overlay — native scaffold

This project hosts the deployed web app in a hardware-accelerated WebView and can draw over other apps only after the user grants **Display over other apps**. It does not request battery-optimization exemption, use accessibility APIs, record the screen, or access cleartext content.

## Build and test (Android 9–13)

1. Publish the complete web app to an HTTPS URL. The default is the repository's GitHub Pages URL.
2. Open `android/` in Android Studio with JDK 17 and Android SDK 34. Alternatively use a local Gradle 8.7 installation: `cd android && gradle assembleDebug` (wrapper JARs are intentionally not fabricated here).
3. Set another HTTPS URL if needed: `gradle assembleDebug -PVR_APP_URL=https://example.com/app/`.
4. Install: `adb install -r app/build/outputs/apk/debug/app-debug.apk`.
5. Launch the app, read the consent explanation, open system overlay settings, and explicitly allow display over other apps. Return and tap **Start VR overlay**.
6. Run `bash ../verification/adb-verify.sh`. Manually press Home, open another app, test the controller, revoke permission, and use both exit paths.

## Native loading and browser integration

The service loads `VR_APP_URL?nativeOverlay=1#overlay`, which opens the web app's **Overlay** screen. Tap **Enter browser VR overlay** in the WebView to start stereo rendering; fullscreen and sensor permission still depend on a user gesture and WebView support. Screen capture in an Android WebView is browser/version dependent and may be unavailable; the native wrapper does not silently grant or emulate it.

`AndroidInterface.exitVR()` stops the service on the main thread. The ongoing notification also has an **Exit VR** action. Web file/content access and cleartext traffic are disabled. Only the configured HTTPS page is loaded; no arbitrary JavaScript URL or bridge method is exposed.

## Store and version cautions

- Android 14+ requires declaration and Play Console review for the `specialUse` foreground-service type. This scaffold targets Android 9–13; review current policy before changing target SDK or distributing it.
- Overlay permission does not guarantee visibility over every secure, full-screen, picture-in-picture, or system surface. Test the intended devices.
- Foreground execution can still be restricted by OEM battery policy. Do not claim unconditional persistence.
- WebGL frame rate follows device/browser versusync; no 90 Hz guarantee is made.
- Gamepad support in WebView varies by Android/browser version. Keep the always-visible Exit VR button and notification action.
