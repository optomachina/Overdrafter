#!/usr/bin/env bash
# Local or GitHub-hosted macOS. No developer account, device, archive or upload.
set -euo pipefail
cd "$(dirname "$0")"
command -v xcodebuild >/dev/null || { echo "Requires macOS with Xcode 16+ and an iOS 17+ Simulator runtime." >&2; exit 1; }
device="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
requested = sys.argv[1]
choices = []
for runtime, devices in json.load(sys.stdin)["devices"].items():
    if ".iOS-" not in runtime:
        continue
    version = tuple(map(int, runtime.split(".iOS-")[-1].split("-")))
    if version[0] < 17:
        continue
    for d in devices:
        if not d["name"].startswith("iPhone") or not d.get("isAvailable"):
            continue
        if requested and d["udid"] != requested:
            continue
        choices.append((d["state"] == "Booted", version, d["udid"]))
if not choices:
    sys.exit("No matching iPhone Simulator. Install an iOS 17+ runtime in Xcode.")
print(max(choices)[-1])
' "${1:-}")"
out="$(mktemp -d "${TMPDIR:-/tmp}/overdrafter-ios-check.XXXXXXXX")"
echo "Simulator $device • Results $out"
# The test host launches the SwiftUI shell. Never load the production workspace.
origin=https://127.0.0.1:4173
project=(-project OverDrafter.xcodeproj -scheme OverDrafter -destination "platform=iOS Simulator,id=$device"
  -derivedDataPath "$out/DerivedData" CODE_SIGNING_ALLOWED=NO "OVERDRAFTER_BASE_URL=$origin")
products="$out/DerivedData/Build/Products"
xcodebuild "${project[@]}" -configuration Debug build-for-testing
[[ "$(plutil -extract OverDrafterBaseURL raw "$products/Debug-iphonesimulator/OverDrafter.app/Info.plist")" == "$origin" ]]
xcodebuild "${project[@]}" -configuration Debug -resultBundlePath "$out/Routing.xcresult" test-without-building
xcrun xcresulttool get test-results summary --path "$out/Routing.xcresult" > "$out/summary.json"
python3 - "$out/summary.json" <<'PY'
import json, sys
with open(sys.argv[1]) as source:
    report = json.load(source)
count = report["totalTestCount"]
if (report["result"] != "Passed" or count < 1 or report["passedTests"] != count
        or report["failedTests"] or report["skippedTests"]):
    sys.exit("Expected a nonempty XCTest run with every case passing. Check the result bundle.")
print(f"{count} simulator tests passed")
PY
xcodebuild "${project[@]}" -configuration Release build
app="$products/Release-iphonesimulator/OverDrafter.app"
[[ -x "$app/OverDrafter" ]]
echo "Verified unsigned simulator build at $app"
