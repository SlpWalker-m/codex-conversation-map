#!/bin/zsh
set -eu
label=local.conversation-map.switch
domain="gui/$(id -u)"
plist="$HOME/Library/LaunchAgents/$label.plist"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
    launchctl bootout "$domain/$label"
fi
if [[ -f "$plist" ]]; then
    mv -f "$plist" "$HOME/Library/Application Support/CodexConversationMap/$label.disabled"
fi
echo '会话地图按钮已关闭，并已取消登录自启。原插件、应用和会话均保留。'
