#!/bin/bash
# Painel em tela cheia na TV. Chamado pelo ~/.bash_profile no login automático do tty1.

URL="http://localhost:8000/painel"
RESOLUCAO="${RESOLUCAO:-1280x720}"

export XCURSOR_THEME=default
export XCURSOR_SIZE=24
export LANG=pt_BR.UTF-8 LANGUAGE=pt_BR:pt

DIR="$(cd "$(dirname "$0")" && pwd)"
[ -f "$HOME/.icons/default/cursors/left_ptr" ] || python3 "$DIR/cursor_invisivel.py" "$HOME/.icons/default" >/dev/null

if [ "$1" = "--dentro" ]; then
  wlr-randr --output HDMI-A-1 --mode "$RESOLUCAO" >/dev/null 2>&1 || true
  exec chromium \
    --kiosk --noerrdialogs --disable-infobars --no-first-run --incognito \
    --lang=pt-BR --accept-lang=pt-BR \
    --autoplay-policy=no-user-gesture-required \
    --disable-features=Translate,TranslateUI,MediaRouter \
    --disable-pinch --overscroll-history-navigation=0 \
    --check-for-update-interval=31536000 --password-store=basic \
    --ozone-platform=wayland \
    "$URL"
fi

while true; do
  for _ in $(seq 1 60); do
    (exec 3<>/dev/tcp/127.0.0.1/8000) 2>/dev/null && break
    sleep 1
  done

  cage -s -- "$0" --dentro >/tmp/kiosk.log 2>&1

  sleep 3
done
