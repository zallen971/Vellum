#!/usr/bin/env bash
# Runs the test build on an Android emulator, including the Back button.
set -uo pipefail
mkdir -p shots
trap 'adb emu kill > /dev/null 2>&1; kill $(jobs -p) 2>/dev/null' EXIT # or the step waits for them
sdk=${ANDROID_HOME:?}
export PATH="$sdk/cmdline-tools/latest/bin:$sdk/platform-tools:$sdk/emulator:$PATH"
export ANDROID_AVD_HOME="$HOME/.android/avd" # both tools must agree on it
mkdir -p "$ANDROID_AVD_HOME"
sudo chmod 666 /dev/kvm
image='system-images;android-36;google_apis;x86_64'
yes | sdkmanager "$image" emulator platform-tools > /dev/null
echo no | avdmanager create avd -n phone -k "$image" -d pixel_7 > /dev/null
emulator -avd phone -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect -no-snapshot > shots/emulator.txt 2>&1 &
timeout 120 adb wait-for-device || { cat shots/emulator.txt; exit 1; }
timeout 300 adb shell 'while [ "$(getprop sys.boot_completed)" != 1 ]; do sleep 2; done'
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
adb shell dumpsys webviewupdate | grep -i 'current webview'
pkg=com.noteapp.mobile
adb logcat -c
adb logcat -v raw '*:S' Capacitor/Console:V Capacitor:E AndroidRuntime:E chromium:I > shots/log.txt &
adb shell monkey -p $pkg -c android.intent.category.LAUNCHER 1 > /dev/null
done_shots=""
for _ in $(seq 150); do
  for s in $(grep -o 'TOUR SHOT [a-z]*' shots/log.txt | awk '{print $3}'); do
    case " $done_shots " in *" $s "*) ;; *) adb exec-out screencap -p > "shots/$s.png"; done_shots="$done_shots $s";; esac
  done
  grep -q 'TOUR READY' shots/log.txt && break
  sleep 1
done
grep -E 'TOUR|FATAL|Exception' shots/log.txt | cut -c1-1500
grep -q 'TOUR READY' shots/log.txt || { tail -40 shots/log.txt; adb exec-out screencap -p > shots/stuck.png; exit 1; }
focus() { adb shell dumpsys activity activities | grep -m1 -i ResumedActivity; }
echo "Before Back: $(focus)"
adb shell input keyevent BACK; sleep 2
adb exec-out screencap -p > shots/after-back.png
echo "After Back: $(focus)"
grep TOUR shots/log.txt | tail -1 | grep -q "went to list" || { echo "Back did not return to the list"; exit 1; }
adb shell input keyevent BACK; sleep 2
echo "After Back on the list: $(focus)"
focus | grep -q $pkg && { echo "Back on the list did not leave the app"; exit 1; }
adb shell cmd uimode night yes; sleep 1; adb shell monkey -p $pkg -c android.intent.category.LAUNCHER 1 > /dev/null; sleep 8
adb exec-out screencap -p > shots/dark.png
sudo apt-get install -y -qq imagemagick > /dev/null 2>&1
for f in shots/*.png; do # small copies in the log
  convert "$f" -resize 360x -quality 60 /tmp/p.jpg && echo "PIC $(basename "$f" .png) $(base64 -w0 /tmp/p.jpg)"
done
