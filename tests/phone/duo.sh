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
# Display 1 is the outer screen, 3 the inner one.
shoot() { for d in 1 3; do xcrun simctl io "$id" screenshot --display=$d "shots/$1-$d.png" > /dev/null 2>&1 || echo "no picture of display $d"; done; }
xcrun simctl bootstatus "$id" -b | tail -2
app=mobile/build/dd/Build/Products/Debug-iphonesimulator/App.app
bundle=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")
xcrun simctl install "$id" "$app"
xcrun simctl launch --console-pty "$id" "$bundle" > shots/log.txt 2>&1 &
done_shots=""
for _ in $(seq 120); do
  for s in $(grep -o 'TOUR SHOT [a-z]*' shots/log.txt | awk '{print $3}'); do
    case " $done_shots " in *" $s "*) ;; *) shoot "$s"; done_shots="$done_shots $s";; esac
  done
  grep -q 'TOUR READY' shots/log.txt && break
  sleep 1
done
grep TOUR shots/log.txt | cut -c1-1800
# Apple offers no command that folds the simulator. Switching a screen's power
# is the nearest one, so see what the app is told then.
before=$(grep -c TOUR shots/log.txt)
xcrun simctl io "$id" screenConfig --display=1 power off; xcrun simctl io "$id" screenConfig --display=3 power on; sleep 5; shoot inner
xcrun simctl io "$id" screenConfig --display=3 power off; xcrun simctl io "$id" screenConfig --display=1 power on; sleep 5; shoot outer
echo "After switching screens:"
grep TOUR shots/log.txt | tail -n +"$((before + 1))" | cut -c1-1800
for f in shots/*.png; do # small copies in the log
  sips -Z 640 -s format jpeg -s formatOptions 60 "$f" --out /tmp/p.jpg > /dev/null && echo "PIC $(basename "$f" .png) $(base64 -i /tmp/p.jpg | tr -d '\n')"
done
grep -q 'TOUR READY' shots/log.txt
