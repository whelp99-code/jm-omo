#!/usr/bin/env bash
# 슈퍼도리를 기존 도리와 겹치지 않게 설치한다. 여러 번 실행해도 같은 결과가 된다.
set -euo pipefail
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
SRC="$HOME/.local/share/superagent/src"
PIN=8a505f52f419544bbc46ceefa38a9ad185e1bc7f
BUN="$HOME/.local/share/mise/installs/bun/1.4.5/bin/bun"
HOME_DIR="$HOME/.superagent"
[ -x "$BUN" ] || mise install bun@1.4.5
[ -d "$SRC/.git" ] || git clone -q https://github.com/sisyphuslabs/dori-superagent "$SRC"
git -C "$SRC" cat-file -e "$PIN^{commit}" 2>/dev/null || git -C "$SRC" fetch -q origin
git -C "$SRC" checkout -q --detach "$PIN"
mkdir -p "$HOME_DIR/prompts-src" "$HOME_DIR/handoffs" "$HOME/superagent-work" "$HOME/.local/bin"
cp "$SRC"/prompts/*.md "$HOME_DIR/prompts-src/"
if ! grep -q "This harness: SuperDori" "$HOME_DIR/prompts-src/lead.md"; then
  sed "s|@REPORT@|$HOME/.local/bin/superdori-report|g" "$HERE/prompts/lead-omonyang.md" >> "$HOME_DIR/prompts-src/lead.md"
fi
[ -f "$HOME_DIR/config.json" ] || cp "$HERE/config.json" "$HOME_DIR/config.json"
for b in superdori superdori-handoff superdori-report superdori-ensure; do
  chmod +x "$HERE/bin/$b"
  ln -sfn "$HERE/bin/$b" "$HOME/.local/bin/$b"
done
chmod +x "$HERE/bin/slack-listen.mjs"
mkdir -p "$HOME/.config/systemd/user"
for u in superdori-ensure.service superdori-ensure.timer; do
  ln -sfn "$HERE/systemd/$u" "$HOME/.config/systemd/user/$u"
done
rm -f "$HOME/.config/systemd/user/superdori-slack-listen.service"
sed "s|@SUPERDORI_DIR@|$HERE|g" "$HERE/systemd/superdori-slack-listen.service" > "$HOME/.config/systemd/user/superdori-slack-listen.service"
systemctl --user daemon-reload
systemctl --user enable --now superdori-ensure.timer >/dev/null
systemctl --user enable --now superdori-slack-listen.service >/dev/null
echo "INSTALLED src=$(git -C "$SRC" rev-parse --short HEAD) bun=$("$BUN" --version) home=$HOME_DIR"
