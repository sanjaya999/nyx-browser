#!/usr/bin/env python3
"""Tap a UI element on the emulator by resource-id or visible text (uiautomator dump).

usage: ui_tap.py id=<resource-id> | text=<exact text> | textcontains=<substring>
Exits 1 if not found (after a few retries).
"""
import re, subprocess, sys, time, xml.etree.ElementTree as ET

def dump():
    subprocess.run(["adb", "shell", "uiautomator", "dump", "/sdcard/ui.xml"], capture_output=True)
    out = subprocess.run(["adb", "exec-out", "cat", "/sdcard/ui.xml"], capture_output=True).stdout
    return ET.fromstring(out) if out.strip().startswith(b"<") else None

def find(root, kind, value):
    for n in root.iter("node"):
        rid = n.get("resource-id", "")
        text = n.get("text", "") or n.get("content-desc", "")
        if kind == "id" and (rid == value or rid.endswith("/" + value) or rid.endswith(":id/" + value)):
            return n
        if kind == "text" and text.strip().lower() == value.lower():
            return n
        if kind == "textcontains" and value.lower() in text.lower():
            return n
    return None

kind, _, value = sys.argv[1].partition("=")
for attempt in range(6):
    root = dump()
    node = find(root, kind, value) if root is not None else None
    if node is not None:
        x1, y1, x2, y2 = map(int, re.findall(r"\d+", node.get("bounds")))
        subprocess.run(["adb", "shell", "input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2)])
        print(f"tapped {kind}={value} at {(x1 + x2) // 2},{(y1 + y2) // 2}")
        sys.exit(0)
    time.sleep(2)
print(f"not found: {kind}={value}")
sys.exit(1)
