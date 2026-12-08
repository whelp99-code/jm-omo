# 슈퍼도리 실행 환경. bin/superdori와 bin/superdori-ensure가 함께 쓴다. 기존 도리(~/.dori)와 겹치지 않는 경로만 쓴다.
SUPERDORI_SRC="${SUPERDORI_SRC:-$HOME/.local/share/superagent/src}"
SUPERDORI_BUN="${SUPERDORI_BUN:-$HOME/.local/share/mise/installs/bun/1.4.5/bin/bun}"
SUPERDORI_WORK="${SUPERDORI_WORK:-$HOME/superagent-work}"
# The harness spawns `bun` by name; it must be the pinned 1.4.5, not a mise shim or the system 1.4.2.
export PATH="$(dirname "$SUPERDORI_BUN"):$HOME/.local/bin:$HOME/.bun/bin:$PATH"
export DORI_HOME="${DORI_HOME:-$HOME/.superagent}"
export DORI_PROMPTS_DIR="$DORI_HOME/prompts-src"
export DORI_TELEMETRY=0
export DORI_CMD="$HOME/.local/bin/superdori"
export DORI_AGENT_CMD="${SUPERDORI_AGENT_CMD:-$HOME/.bun/bin/omo --model chatgpt-subscription/gpt-6.1-sol:medium}"
# Lanes share the chatgpt subscription with Dori and Omonyang: the hourly loop opens at most this many at once.
export DORI_MAX_LANES="${DORI_MAX_LANES:-2}"
