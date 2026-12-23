#!/usr/bin/env bash
# Run from the project root with one Android device connected and adb on PATH.
# This script never grants overlay permission silently and never force-stops the app.
set -u
PACKAGE="com.onegayunicorn.vroverlay"
ACTIVITY="$PACKAGE/.MainActivity"
ARTIFACTS="${TMPDIR:-/tmp}/sovereign-vr-adb"
mkdir -p "$ARTIFACTS"

if ! command -v adb >/dev/null 2>&1; then
  echo "FAIL: adb is not installed or not on PATH"
  exit 1
fi
if [ "$(adb get-state 2>/dev/null)" != "device" ]; then
  echo "FAIL: connect one authorized Android device with USB debugging enabled"
  adb devices
  exit 1
fi
if [ "$(adb devices | awk 'NR > 1 && $2 == "device" { count++ } END { print count + 0 }')" -ne 1 ]; then
  echo "FAIL: exactly one authorized device is required"
  adb devices
  exit 1
fi

echo "== Device =="
adb shell getprop ro.build.version.release
adb shell getprop ro.product.model

echo "== Package =="
PACKAGE_PATH="$(adb shell pm path "$PACKAGE" 2>/dev/null | tr -d '\r')"
if [ -z "$PACKAGE_PATH" ]; then
  echo "FAIL: install the debug APK first (see android/README.md)"
  exit 1
fi
printf '%s\n' "$PACKAGE_PATH"

echo "== Overlay permission (manual consent required) =="
adb shell appops get "$PACKAGE" SYSTEM_ALERT_WINDOW || true
echo "If this is not 'allow', open the app and approve Display over other apps."

echo "== Launch =="
adb shell am start -W -n "$ACTIVITY"
sleep 2

echo "== Foreground service =="
adb shell dumpsys activity services "$PACKAGE" | grep -E "VrOverlayService|isForeground|foreground" || true

echo "== Overlay window =="
adb shell dumpsys window | grep -E "$PACKAGE|VrOverlay|TYPE_APPLICATION_OVERLAY" || true

echo "== Screenshot =="
adb exec-out screencap -p > "$ARTIFACTS/overlay.png"
echo "Saved $ARTIFACTS/overlay.png"

echo "== UI hierarchy =="
adb shell uiautomator dump /sdcard/sovereign-vr-window.xml >/dev/null 2>&1 || true
adb exec-out cat /sdcard/sovereign-vr-window.xml > "$ARTIFACTS/window.xml" 2>/dev/null || true
adb shell rm -f /sdcard/sovereign-vr-window.xml >/dev/null 2>&1 || true

echo "== Manual checks still required =="
echo "1. Press Home and open another app; the overlay should remain visible only after consent."
echo "2. Use the persistent notification Exit action and the on-screen Exit VR button."
echo "3. Connect a gamepad; verify panel, distortion, IPD and exit edges do not repeat."
echo "4. Revoke overlay permission and confirm the service exits without crashing."
echo "Artifacts: $ARTIFACTS"
