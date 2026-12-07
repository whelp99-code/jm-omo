# superdori

오모냥이 업무를 넘기면 슈퍼도리([sisyphuslabs/dori-superagent](https://github.com/sisyphuslabs/dori-superagent) 하네스)가 레인으로 나눠 처리하고 오모냥에게 보고한다. 기존 도리와 겹치지 않게 경로를 따로 쓴다.

| 항목 | 슈퍼도리 | 기존 도리 |
|---|---|---|
| 상태 | `~/.superagent` | `~/.dori` |
| 명령 | `superdori` | (`dori` 명령 설치 안 함) |
| 세션 작업 폴더 | `~/superagent-work` | `~/.dori` |
| herdr 작업공간 | `슈퍼도리` | `도리` |
| 메신저 | 없음, 오모냥 pane으로만 보고 | Slack, Kakao |

세션 작업 폴더 이름에 `dori`를 넣지 않는다. `~/.local/lib/dori-guard/token-monitor.py`는 폴더 이름에 `dori`가 들어간 세션을 도리로 센다.

## 설치와 가동

```sh
superdori/install.sh    # 하네스 8a505f5, bun 1.4.5, 프롬프트, ~/.local/bin 링크, superdori-ensure.timer 활성화
```

Slack 리스너는 오모냥의 Slack 봇 자격 증명과 `~/.config/omonyang/slack-app-token`을 사용한다. 기존 `~/.superagent/slack-token` 파일이 있으면 그 봇 토큰을 우선 사용한다.

가동은 `superdori-ensure.timer`가 맡는다(부팅 90초 뒤, 그 뒤 5분마다). `superdori-ensure`는 다음 중 하나를 한 줄로 남긴다.

| 출력 | 뜻 |
|---|---|
| `OK` | 네 역할이 모두 돌고 있음 |
| `UP` + `RENAMED` | 리드 pane이 없어서(재부팅, herdr 재시작, 작업공간 닫힘) `superdori up` 후 작업공간 이름을 `슈퍼도리`로 바꿈 |
| `RELAUNCH <role>` | 셸만 남은 pane에서 그 역할을 다시 실행 |
| `CLOSED` + `UP` | 일부 역할 pane이 없고 열린 레인이 없어서 작업공간을 새로 만듦 |
| `DEGRADED` (exit 1) | 일부 역할 pane이 없지만 열린 레인이 있어서 건드리지 않음 |
| `SKIP herdr-unreachable` | herdr가 응답하지 않음 |

환경(경로, 모델, 텔레메트리 끔, 동시 레인 상한 `DORI_MAX_LANES=2`)은 `env.sh` 한 곳에서 정한다. 모델은 `SUPERDORI_AGENT_CMD`로 바꾼다.

## 흐름

1. 오모냥: `superdori-handoff --title '제목' --brief 요청서.md [--cwd DIR] [--thread 원래스레드]`
2. 리드: `[OMONYANG-HANDOFF <id>]`를 받아 레인으로 나눠 `superdori start`
3. 레인: `superdori report`, `superdori ready ... --evidence`
4. 리드: `superdori-report <id> --status progress|question|blocked|done --text '보고'`가 오모냥 pane에 `[슈퍼도리 보고 <id>]`로 들어간다(오모냥이 한가할 때 전달). herdr가 그 pane의 agent를 못 보면(2026-11-25에 실제로 있었다) pane 큐는 전달되지 않으므로, omonyang-inbox-pump와 같은 오모냥 RPC 세션 중 유휴 세션에 `omo host session prompt`로 넣는다. 둘 다 안 되면 exit 4로 로그에만 남긴다
5. 오모냥: 사장님께 원래 스레드로 전달

기록: `~/.superagent/handoffs/<id>.md`(요청서), `<id>.log`(전달·보고 이력)

RPC 전송 결과가 불확실하면 보고문과 대상 세션을 로그에 남기고 exit 4로 종료한다. 다른 세션이나 pane으로 자동 재전송하지 않는다.

리드 규칙(`prompts/lead-omonyang.md`): 레인은 동시에 2개까지, progress 보고는 막혔거나 30분 동안 보고가 없을 때만, done은 위임마다 한 번이고 그 뒤로는 보내지 않는다.

## fleet에서 옮긴 백로그

2026-11-25에 오모냥 fleet 원장의 미완료 29건(모두 10/9~10/18 이후 멈춤)을 `f-*` 백로그 항목으로 옮기고 fleet에서는 closed로 처리했다. 항목마다 재개 여부 결정이 걸려 있어 자동으로 시작하지 않는다. hourly 루프가 올린 결정 질문은 리드가 `fleet-backlog` 위임 id로 한 번에 묶어 오모냥에게 보낸다. 대응표는 `~/.superagent/backlog-src/fleet/MAP.json`.
