# Verification

## Browser

Open **Overlay** in the app and select **Run browser checks**. The checks exercise WebGL context creation, secure-context capture availability, Gamepad API, orientation events, fullscreen, service-worker support and required overlay DOM. `info` is deliberately not a pass: system-wide persistence and the Android bridge cannot be proven by a normal web page.

For a manual capture test, use HTTPS or localhost, select **Start screen capture**, choose a tab/window/screen, then enter the overlay. The viewfinder and both eye views should show the selected source. Stop capture or exit VR; all media tracks must stop.

## Android / ADB

Build the debug APK from `android/` with Android Studio or Gradle, install it on an Android 9–13 device, then run:

```bash
bash verification/adb-verify.sh
```

The script reports the Android version, package, overlay permission, foreground service, overlay windows and saves a screenshot/UI hierarchy under the system temp directory. It does not grant permissions or force-stop the app. Complete the manual persistence, controller, exit and permission-revocation checks listed in its output. Android 14+ additionally requires Play Console declaration and review for the `specialUse` foreground-service type; this scaffold targets Android 9–13 behavior and must be reviewed before store distribution.
