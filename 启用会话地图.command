#!/bin/zsh
set -eu
label=local.conversation-map.switch
domain="gui/$(id -u)"
bin="$HOME/Library/Application Support/CodexConversationMap/会话地图.app/Contents/MacOS/MapSwitch"
plist="$HOME/Library/LaunchAgents/$label.plist"
[[ -x "$bin" ]] || { echo '找不到本机会话地图，请用源码包重新安装。'; exit 1; }
mkdir -p "$HOME/Library/LaunchAgents"
/usr/bin/python3 -I - "$plist" "$label" "$bin" <<'PY'
import os,sys,plistlib,tempfile
dest,label,exe=sys.argv[1:]
settings=dict(Label=label,ProgramArguments=[exe],RunAtLoad=True,ProcessType="Interactive",LimitLoadToSessionType="Aqua",KeepAlive=dict(SuccessfulExit=False),ThrottleInterval=15,EnvironmentVariables=dict(PATH="/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",LANG="zh_CN.UTF-8"))
with tempfile.NamedTemporaryFile(dir=os.path.dirname(dest),delete=False) as f:
    plistlib.dump(settings,f)
os.replace(f.name,dest)
PY
/usr/bin/plutil -lint "$plist"
if launchctl print "$domain/$label" >/dev/null 2>&1; then
    launchctl kickstart -k "$domain/$label"
else
    launchctl bootstrap "$domain" "$plist"
fi
echo '会话地图已启用，登录后自动启动。请切回 Codex 查看顶部按钮。'
