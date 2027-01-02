#!/usr/bin/env bash
# Builds the phone app's web content with the test tour added.
set -euo pipefail
cd "$(dirname "$0")/../../mobile"
node build.js
cp ../tests/phone/tour.js www/tour.js
sed -i.bak 's#</body>#<script src="tour.js"></script></body>#' www/index.html && rm www/index.html.bak
grep -q tour.js www/index.html
