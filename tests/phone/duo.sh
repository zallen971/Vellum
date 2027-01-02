#!/usr/bin/env bash
# Runs the test build on an iPhone Duo simulator.
set -uo pipefail
mkdir -p shots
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
xcrun simctl io "$id" enumerate > shots/screens.txt 2>&1
xcrun simctl ui "$id" > shots/ui.txt 2>&1
grep TOUR shots/log.txt | cut -c1-1800
cat shots/screens.txt shots/ui.txt
grep -q 'TOUR READY' shots/log.txt
