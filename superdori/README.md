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
superdori/install.sh                       # 하네스 395149b, bun 1.4.5, 프롬프트, ~/.local/bin 링크
superdori up --cwd ~/superagent-work       # herdr에 lead/duty/duty-loop/hourly-loop
herdr workspace rename <id> 슈퍼도리        # 하네스가 붙이는 이름 "dori"를 바꾼다
```

## 흐름

1. 오모냥: `superdori-handoff --title '제목' --brief 요청서.md [--cwd DIR] [--thread 원래스레드]`
2. 리드: `[OMONYANG-HANDOFF <id>]`를 받아 레인으로 나눠 `superdori start`
3. 레인: `superdori report`, `superdori ready ... --evidence`
4. 리드: `superdori-report <id> --status progress|question|blocked|done --text '보고'`가 오모냥 pane에 `[슈퍼도리 보고 <id>]`로 들어간다(오모냥이 한가할 때 전달)
5. 오모냥: 사장님께 원래 스레드로 전달

기록: `~/.superagent/handoffs/<id>.md`(요청서), `<id>.log`(전달·보고 이력)
