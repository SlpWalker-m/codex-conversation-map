#!/bin/zsh
set -eu
cd "${0:A:h}"
root="${1:-$HOME/Library/Application Support/CodexConversationMap}"
app="$root/会话地图.app/Contents"
mkdir -p "$app/MacOS" "$app/Resources/Map"
mkdir -p "$app/Resources/Map/vendor"
cp Map/vendor/* "$app/Resources/Map/vendor/"
cp Map/{conversation_map.py,map.js,map.css,index.html,bridge.py,store.py,canvas.js} "$app/Resources/Map/"
cp Info.plist "$app/"
/usr/bin/swiftc -target arm64-apple-macosx14.0 -swift-version 5 -O main.swift -o "$app/MacOS/MapSwitch" -framework WebKit -framework AppKit
/usr/bin/codesign --force -s - --timestamp=none "$root/会话地图.app"
/usr/bin/codesign --verify --strict "$root/会话地图.app"
