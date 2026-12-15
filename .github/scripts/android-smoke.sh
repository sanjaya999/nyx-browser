#!/usr/bin/env bash
# Emulator smoke test: install the built APK, open an adblock test page, capture evidence.
set -uo pipefail
mkdir -p smoke
APK=$(find apks -name '*.apk' -path '*apk-out*' | head -n1)
[ -n "$APK" ] || APK=$(find apks -name '*debug*.apk' | head -n1)
echo "Installing $APK"
adb install -r "$APK" || { echo "::error::adb install failed"; exit 1; }
adb shell pm grant com.nyx.browser android.permission.POST_NOTIFICATIONS
adb logcat -c
adb shell am start -W -n com.nyx.browser/.ui.MainActivity -a android.intent.action.VIEW -d "https://adblock.turtlecute.org/"
sleep 1
adb exec-out screencap -p > smoke/first-load.png
sleep 50
adb exec-out screencap -p > smoke/adblock-test.png
adb shell input swipe 540 1700 540 600 400; sleep 3
adb exec-out screencap -p > smoke/adblock-test-scrolled.png
adb emu network delay 1600
adb shell am start -W -n com.nyx.browser/.ui.MainActivity -a android.intent.action.VIEW -d "https://www.youtube.com/"
sleep 0.5
adb exec-out screencap -p > smoke/loading.png
adb emu network delay none
sleep 25
adb exec-out screencap -p > smoke/youtube.png
# Open the ⋮ menu (bottom-right of the bottom bar) and capture it.
read -r W H < <(adb shell wm size | grep -oE '[0-9]+x[0-9]+' | tail -n1 | tr 'x' ' ')
python3 .github/scripts/ui_tap.py id=btnMenu || exit 1; sleep 2
adb exec-out screencap -p > smoke/menu.png
python3 .github/scripts/ui_tap.py text=Settings || exit 1
sleep 1
adb exec-out screencap -p > smoke/settings.png
adb shell input keyevent KEYCODE_BACK; sleep 1
python3 .github/scripts/ui_tap.py id=etOmnibox || exit 1
adb shell input text turtlecute
sleep 1
adb exec-out screencap -p > smoke/suggestions.png
python3 .github/scripts/ui_tap.py id=suggestions || exit 1
sleep 1
# ---- Built-in password manager end-to-end -------------------------------------
LOGIN=https://the-internet.herokuapp.com/login
open_url() { adb shell am start -W -n com.nyx.browser/.ui.MainActivity -a android.intent.action.VIEW -d "$1" >/dev/null; }
open_url "$LOGIN"; sleep 12
python3 .github/scripts/ui_tap.py id=username && adb shell input text "nyxtester"
python3 .github/scripts/ui_tap.py id=password && adb shell input text "Nyx-Test-Pass-42"
adb shell input keyevent KEYCODE_ENTER; sleep 6
adb exec-out screencap -p > smoke/password-save-prompt.png
if python3 .github/scripts/ui_tap.py text=Save; then echo "PASSWORD_SAVE_PROMPT=ok"; else echo "::warning::Save-password prompt not found"; fi
sleep 2
open_url "$LOGIN"; sleep 6
adb exec-out screencap -p > smoke/password-fill-offer.png
if python3 .github/scripts/ui_tap.py text=Fill; then echo "PASSWORD_FILL_OFFER=ok"; else echo "::warning::Fill offer not found"; fi
sleep 3
adb exec-out screencap -p > smoke/password-filled.png
if python3 .github/scripts/ui_tap.py text=nyxtester; then echo "PASSWORD_FILLED=ok"; else echo "::warning::Username was not filled"; fi

# No server is listening on this emulator loopback port.
open_url "https://127.0.0.1:54321/"
sleep 4
adb exec-out screencap -p > smoke/page-error.png
adb shell uiautomator dump /sdcard/error.xml >/dev/null
adb exec-out cat /sdcard/error.xml > smoke/error.xml
python3 - <<'CHECK' || exit 1
import xml.etree.ElementTree as ET
nodes = {n.get("resource-id", "").split("/")[-1]: n.get("text", "") for n in ET.parse("smoke/error.xml").iter("node")}
assert "127.0.0.1" in nodes.get("etOmnibox", ""), "Wrong address after tab switch"
assert "suggestions" not in nodes, "Stale suggestions shown over error page"
CHECK
python3 .github/scripts/ui_tap.py id=errorRetry || exit 1
sleep 3
python3 .github/scripts/ui_tap.py id=errorBack || exit 1
sleep 2

# ---- Launcher icon (app drawer) ------------------------------------------------
adb shell input keyevent KEYCODE_HOME; sleep 2
adb shell input swipe $((W / 2)) $((H * 85 / 100)) $((W / 2)) $((H * 25 / 100)) 300; sleep 3
adb exec-out screencap -p > smoke/launcher-icon.png
adb shell input keyevent KEYCODE_HOME

adb logcat -d > smoke/logcat.txt || true
adb shell dumpsys meminfo com.nyx.browser > smoke/meminfo.txt || true
grep -E "TOTAL PSS|TOTAL RSS|Native Heap|Dalvik Heap" smoke/meminfo.txt | head -8 || true
if grep -q "FATAL EXCEPTION" smoke/logcat.txt; then
  echo "::error::App crashed"; grep -A40 "FATAL EXCEPTION" smoke/logcat.txt | head -80; exit 1
fi
grep -E "NyxApplication|nyx-ruleset" smoke/logcat.txt | head -20 || true
adb shell pidof com.nyx.browser >/dev/null || { echo "::error::App is not running"; exit 1; }
echo "Smoke test passed"
