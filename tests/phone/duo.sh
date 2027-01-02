#!/usr/bin/env bash
# Runs the test build on an iPhone Duo simulator.
set -uo pipefail
mkdir -p shots
trap 'kill $(jobs -p) 2>/dev/null' EXIT
id=$(xcrun simctl list devices available | grep -i 'iPhone Duo' | grep -oE '[0-9A-F-]{36}' | head -1)
if [ -z "$id" ]; then
  type=$(xcrun simctl list devicetypes | grep -i duo | grep -oE 'com\.apple[^)]*' | head -1)
  id=$(xcrun simctl create Duo "$type")
fi
echo "Simulator $id"
xcrun simctl bootstatus "$id" -b | tail -2
app=mobile/build/dd/Build/Products/Debug-iphonesimulator/App.app
bundle=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")
xcrun simctl install "$id" "$app"
xcrun simctl launch --console-pty "$id" "$bundle" > shots/log.txt 2>&1 &
done_shots=""
for _ in $(seq 120); do
  for s in $(grep -o 'TOUR SHOT [a-z]*' shots/log.txt | awk '{print $3}'); do
    case " $done_shots " in *" $s "*) ;; *) xcrun simctl io "$id" screenshot "shots/$s.png"; done_shots="$done_shots $s";; esac
  done
  grep -q 'TOUR READY' shots/log.txt && break
  sleep 1
done
grep TOUR shots/log.txt | cut -c1-1800
xcrun simctl io "$id" enumerate | tee shots/screens.txt | grep -iE 'screen|display|class|power|size|name|UUID' | head -80
# Apple offers no command that folds the simulator. Switching a screen's power
# is the nearest one, so see what the app is told then.
grep -oE 'Screen ID: *[0-9]+|screenID[^0-9]*[0-9]+' shots/screens.txt | grep -oE '[0-9]+$' | sort -u | while read -r n; do
  xcrun simctl io "$id" screenshot --display="$n" "shots/screen-$n.png"
done
before=$(grep -c TOUR shots/log.txt)
for state in off on; do
  xcrun simctl io "$id" screenConfig power $state; sleep 4
  xcrun simctl io "$id" screenshot "shots/power-$state.png"
done
tail -n +"$((before + 1))" <(grep TOUR shots/log.txt) | cut -c1-1800
for f in shots/*.png; do # small copies in the log
  sips -Z 640 -s format jpeg -s formatOptions 60 "$f" --out /tmp/p.jpg > /dev/null && echo "PIC $(basename "$f" .png) $(base64 -i /tmp/p.jpg | tr -d '\n')"
done
grep -q 'TOUR READY' shots/log.txt
