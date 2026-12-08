import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliver, receive } from "./bin/slack-listen.mjs";

const root = import.meta.dir;
const handoff = join(root, "bin/superdori-handoff");
const report = join(root, "bin/superdori-report");
const slack = join(root, "bin/slack-listen.mjs");

const fakeBin = (home, lead, pane) => {
  const bin = join(home, "bin");
  Bun.spawnSync(["mkdir", "-p", bin, join(home, ".dori")]);
  const sd = join(bin, "superdori");
  writeFileSync(
    sd,
    `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG"
if [ "$1" = status ]; then printf 'lead=%s\\n' "$FAKE_LEAD"; exit 0; fi
if [ "$1" = send ]; then cat >> "$FAKE_LOG"; printf 'QUEUED\\n'; exit "\${FAKE_SEND_RC:-0}"; fi
echo unexpected >&2; exit 9
`,
  );
  chmodSync(sd, 0o755);
  const herdr = join(bin, "herdr");
  writeFileSync(
    herdr,
    `#!/bin/sh
if [ "$1" = workspace ]; then
  printf '%s\\n' '{"result":{"workspaces":[{"workspace_id":"w9","label":"오모냥"}]}}'
  exit 0
fi
if [ "$FAKE_PANE" = 1 ]; then
  printf '%s\\n' '{"result":{"panes":[{"workspace_id":"w9","pane_id":"w9:p9","agent":"omo"}]}}'
else
  printf '%s\\n' '{"result":{"panes":[]}}'
fi
`,
  );
  chmodSync(herdr, 0o755);
  return {
    env: {
      ...process.env,
      HOME: home,
      DORI_HOME: join(home, ".superagent"),
      SUPERDORI_BIN: sd,
      FAKE_LOG: join(home, "calls.log"),
      FAKE_LEAD: lead,
      FAKE_PANE: pane,
      PATH: `${bin}:${process.env.PATH}`,
      SUPERDORI_OMONYANG_RPC_SESSIONS: "",
    },
    log: join(home, "calls.log"),
  };
};

const run = (cmd, args, env, stdin = "요청 본문\n", cwd = root) =>
  Bun.spawnSync([cmd, ...args], { env, cwd, stdin: Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });

describe("superdori handoff guards", () => {
  test("rejects a Dori work directory before calling the lead", () => {
    const home = mkdtempSync(join(tmpdir(), "sd-"));
    const { env, log } = fakeBin(home, "w9:p1", "0");
    const result = run(handoff, ["--title", "t", "--cwd", join(home, ".dori")], env);
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("belongs to Dori");
    expect(() => readFileSync(log, "utf8")).toThrow();
  });

  test("exits 3 SUPERDORI_DOWN when no lead is registered", () => {
    const home = mkdtempSync(join(tmpdir(), "sd-"));
    const { env, log } = fakeBin(home, "-", "0");
    const result = run(handoff, ["--title", "t", "--cwd", join(home, "work")], env);
    expect(result.exitCode).toBe(3);
    expect(result.stderr.toString()).toContain("SUPERDORI_DOWN");
    expect(readFileSync(log, "utf8")).not.toContain("send");
  });

  test("records a handoff and queues it to the lead", () => {
    const home = mkdtempSync(join(tmpdir(), "sd-"));
    const { env, log } = fakeBin(home, "w9:p1", "0");
    const result = run(handoff, ["--title", "조사", "--cwd", "."], env, "본문\n", home);
    expect(result.exitCode).toBe(0);
    const out = result.stdout.toString();
    expect(out).toContain("HANDOFF oh-");
    expect(out).toContain("QUEUED");
    const sent = readFileSync(log, "utf8");
    expect(sent).toContain("send lead --from omonyang");
    expect(sent).toContain("[OMONYANG-HANDOFF oh-");
    expect(sent).toContain(`Work directory: ${home}`);
  });
});

test("Slack handoffs support reporting and quarantine uncertain sends across processes", () => {
  const home = mkdtempSync(join(tmpdir(), "sd-"));
  const { env, log } = fakeBin(home, "w9:p1", "1");
  const inbox = join(env.DORI_HOME, "slack-inbox");
  const requestText = "Slack request\n```\n  indented code\n```\n" + "x".repeat(1200) + "\nfinal requirement";
  const event = { channel: "D123", ts: "1.2", thread_ts: "1.1", text: requestText };
  const listen = (event, overrides = {}) =>
    run(process.execPath, [slack, "--once"], { ...env, ...overrides }, JSON.stringify(event));

  expect(listen(event, { FAKE_SEND_RC: "5" }).stdout.toString()).toContain("SEND_FAIL");
  expect(JSON.parse(readFileSync(join(inbox, "D123-1.2.json.attempted"), "utf8"))).toEqual(event);
  const attempted = readFileSync(log, "utf8");
  expect(listen(event).stdout.toString()).toContain("DUP");
  const legacy = { ...event, ts: "1.3" };
  writeFileSync(join(inbox, "D123-1.3.json"), JSON.stringify(legacy));
  expect(listen(legacy).stdout.toString()).toContain("DUP");
  expect(readFileSync(log, "utf8")).toBe(attempted);

  expect(listen({ ...event, ts: "1.4" }).stdout.toString()).toContain("DELIVERED");
  const [, id, request] = readFileSync(log, "utf8").slice(attempted.length)
    .match(/\[OMONYANG-HANDOFF (oh-[^\]]+)\][^\n]*\nRequest file: ([^\n]+)/);
  expect(readFileSync(request, "utf8")).toContain("- thread: D123:1.1");
  expect(readFileSync(request, "utf8")).toContain(requestText);
  expect(readFileSync(request, "utf8")).toContain(`Saved event payload: ${join(inbox, "D123-1.4.json.sent")}`);
  expect(run(report, [id, "--status", "question", "--text", "확인"], env).exitCode).toBe(0);

  const beforeAnswer = readFileSync(log, "utf8").length;
  expect(listen({ channel: "D123", ts: "1.4b", thread_ts: "1.1", user: "UOWNER", text: "1번으로 진행" }).stdout.toString()).toContain("DELIVERED");
  const answerSent = readFileSync(log, "utf8").slice(beforeAnswer);
  expect(answerSent).toContain(`[OMONYANG-ANSWER ${id}]`);
  expect(answerSent).not.toContain("[OMONYANG-HANDOFF ");
  const [, answerFile] = answerSent.match(/Answer file: ([^\n]+)/);
  expect(readFileSync(answerFile, "utf8")).toContain("1번으로 진행");

  expect(run(handoff, ["--answer", "oh-missing"], env, "답변\n").exitCode).toBe(2);

  expect(run(report, [id, "--status", "done", "--text", "완료"], env).exitCode).toBe(0);
  const afterDone = readFileSync(log, "utf8").length;
  expect(listen({ channel: "D123", ts: "1.4c", thread_ts: "1.1", user: "UOWNER", text: "후속 작업" }).stdout.toString()).toContain("DELIVERED");
  const followupSent = readFileSync(log, "utf8").slice(afterDone);
  expect(followupSent).toContain("[OMONYANG-HANDOFF ");
  expect(followupSent).not.toContain(`[OMONYANG-ANSWER ${id}]`);
});

test("Slack handoffs serialize concurrent deliveries on the same thread", async () => {
  const home = mkdtempSync(join(tmpdir(), "sd-"));
  const { env, log } = fakeBin(home, "w9:p1", "1");
  writeFileSync(
    env.SUPERDORI_BIN,
    `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG"
if [ "$1" = status ]; then printf 'lead=%s\\n' "$FAKE_LEAD"; exit 0; fi
if [ "$1" = send ]; then sleep 0.15; cat >> "$FAKE_LOG"; printf 'QUEUED\\n'; exit 0; fi
echo unexpected >&2; exit 9
`,
  );
  chmodSync(env.SUPERDORI_BIN, 0o755);
  const prevEnv = {
    SUPERDORI_SLACK_STATE: process.env.SUPERDORI_SLACK_STATE,
    SUPERDORI_SEND: process.env.SUPERDORI_SEND,
    FAKE_LOG: process.env.FAKE_LOG,
    FAKE_LEAD: process.env.FAKE_LEAD,
  };
  try {
    process.env.SUPERDORI_SLACK_STATE = env.DORI_HOME;
    process.env.SUPERDORI_SEND = env.SUPERDORI_BIN;
    process.env.FAKE_LOG = env.FAKE_LOG;
    process.env.FAKE_LEAD = env.FAKE_LEAD;
    const threads = new Map();
    const first = { channel: "C123", ts: "3.1", user: "UOWNER", text: "<@U0C4SUMDD98> 첫 요청" };
    const reply = { channel: "C123", ts: "3.2", thread_ts: "3.1", user: "UOWNER", text: "추가 제약사항" };
    const results = await Promise.all([deliver(first, threads), deliver(reply, threads)]);
    expect(results).toEqual(["DELIVERED", "DELIVERED"]);
    const sentLog = readFileSync(log, "utf8");
    const handoffIds = [...sentLog.matchAll(/\[OMONYANG-HANDOFF (oh-[^\]]+)\]/g)].map((m) => m[1]);
    expect(handoffIds).toHaveLength(1);
    expect(sentLog).toContain(`[OMONYANG-ANSWER ${handoffIds[0]}]`);
  } finally {
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  }
});

test("installer renders slack listener service paths from the checkout directory", () => {
  const unit = readFileSync(join(root, "systemd/superdori-slack-listen.service"), "utf8");
  const installer = readFileSync(join(root, "install.sh"), "utf8");
  expect(unit).toContain("WorkingDirectory=@SUPERDORI_DIR@");
  expect(unit).toContain("ExecStart=%h/.bun/bin/bun @SUPERDORI_DIR@/bin/slack-listen.mjs");
  expect(unit).not.toContain("/home/jm/jm-omo");
  expect(installer).toContain("s|@SUPERDORI_DIR@|$HERE|g");
});

test("Slack handoffs preserve attachment references and saved event path", () => {
  const home = mkdtempSync(join(tmpdir(), "sd-"));
  const { env, log } = fakeBin(home, "w9:p1", "1");
  const inbox = join(env.DORI_HOME, "slack-inbox");
  const event = {
    channel: "D123",
    ts: "1.5",
    thread_ts: "1.5",
    text: "첨부 사양서 검토 부탁",
    files: [{ name: "spec.pdf", mimetype: "application/pdf", size: 4096, url_private_download: "https://files.slack.com/spec.pdf" }],
  };
  const out = run(process.execPath, [slack, "--once"], env, JSON.stringify(event)).stdout.toString();
  expect(out).toContain("DELIVERED");
  const [, , request] = readFileSync(log, "utf8").match(/\[OMONYANG-HANDOFF (oh-[^\]]+)\][^\n]*\nRequest file: ([^\n]+)/);
  const body = readFileSync(request, "utf8");
  expect(body).toContain("spec.pdf");
  expect(body).toContain("application/pdf");
  expect(body).toContain("https://files.slack.com/spec.pdf");
  expect(body).toContain(`Saved event payload: ${join(inbox, "D123-1.5.json.sent")}`);
});

test("Slack listener avoids acking unpersisted failures and acks post-persistence failures", async () => {
  const home = mkdtempSync(join(tmpdir(), "sd-"));
  const blocker = join(home, "not-a-dir");
  writeFileSync(blocker, "file");
  const prev = process.env.SUPERDORI_SLACK_STATE;
  try {
    process.env.SUPERDORI_SLACK_STATE = blocker;
    let preAck = 0;
    await receive({ event: { channel: "D123", ts: "2.1", text: "요청" }, ack: async () => { preAck += 1; } }, new Map());
    expect(preAck).toBe(0);

    const state = join(home, "state");
    mkdirSync(state, { recursive: true });
    mkdirSync(join(state, "slack-threads.json"));
    process.env.SUPERDORI_SLACK_STATE = state;
    let postAck = 0;
    await receive({ event: { channel: "D123", ts: "2.2", text: "요청" }, ack: async () => { postAck += 1; } }, new Map());
    expect(postAck).toBe(1);
    expect(readFileSync(join(state, "slack-inbox", "D123-2.2.json.attempted"), "utf8")).toContain('"2.2"');
  } finally {
    if (prev === undefined) delete process.env.SUPERDORI_SLACK_STATE;
    else process.env.SUPERDORI_SLACK_STATE = prev;
  }
});

test("Slack listener cleans failed initial payload writes and replaces thread registry atomically", async () => {
  const home = mkdtempSync(join(tmpdir(), "sd-"));
  const { env } = fakeBin(home, "w9:p1", "1");
  const inbox = join(env.DORI_HOME, "slack-inbox");
  const prevEnv = {
    SUPERDORI_SLACK_STATE: process.env.SUPERDORI_SLACK_STATE,
    SUPERDORI_SEND: process.env.SUPERDORI_SEND,
    FAKE_LOG: process.env.FAKE_LOG,
    FAKE_LEAD: process.env.FAKE_LEAD,
  };
  try {
    process.env.SUPERDORI_SLACK_STATE = env.DORI_HOME;
    process.env.SUPERDORI_SEND = env.SUPERDORI_BIN;
    process.env.FAKE_LOG = env.FAKE_LOG;
    process.env.FAKE_LEAD = env.FAKE_LEAD;

    const event = { channel: "D123", ts: "4.1", user: "UOWNER", text: "요청" };
    let acked = 0;
    const partialFs = {
      writeFileSync(path, data, opts) {
        writeFileSync(path, String(data).slice(0, 12), opts);
        throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      },
      linkSync,
      unlinkSync,
      renameSync,
    };
    await receive(
      { event, ack: async () => { acked += 1; } },
      new Map(),
      (ev, threads) => deliver(ev, threads, partialFs),
    );
    expect(acked).toBe(0);
    expect(existsSync(join(inbox, "D123-4.1.json.attempted"))).toBe(false);
    expect(readdirSync(inbox).some((n) => n.includes(".tmp-"))).toBe(false);

    expect(await deliver(event, new Map())).toBe("DELIVERED");
    expect(existsSync(join(inbox, "D123-4.1.json.sent"))).toBe(true);

    const threadsPath = join(env.DORI_HOME, "slack-threads.json");
    const saved = readFileSync(threadsPath, "utf8");
    await expect(
      deliver(
        { channel: "D123", ts: "4.2", user: "UOWNER", text: "다음 요청" },
        new Map(),
        {
          writeFileSync(path, data, opts) {
            if (String(path).includes("slack-threads.json.tmp-")) {
              writeFileSync(path, "{", opts);
              throw Object.assign(new Error("EFBIG"), { code: "EFBIG" });
            }
            return writeFileSync(path, data, opts);
          },
          linkSync,
          unlinkSync,
          renameSync,
        },
      ),
    ).rejects.toThrow("EFBIG");
    expect(readFileSync(threadsPath, "utf8")).toBe(saved);
    expect(JSON.parse(readFileSync(threadsPath, "utf8"))).toEqual({ "D123:4.1": expect.any(String) });
  } finally {
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  }
});

test("Slack starts with the shared bot credentials when its token file is absent", () => {
  const home = mkdtempSync(join(tmpdir(), "sd-"));
  const configDir = join(home, ".config/omonyang");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, "slack-app-token"), "test-app-token\n");
  writeFileSync(join(home, "index.js"), `
export class SlackBotCredentialManager {
  getCredentials() { return { token: "test-bot-token" }; }
}
export class SlackBotClient {
  login({ token }) {
    if (token !== "test-bot-token") throw new Error("wrong bot token");
    return this;
  }
}
export class SlackBotListener {
  constructor(client, { appToken }) {
    if (appToken !== "test-app-token") throw new Error("wrong app token");
  }
  on() {}
  start() { process.exit(0); }
}
`);
  const result = run(process.execPath, [slack], {
    ...process.env,
    HOME: home,
    SUPERDORI_SLACK_STATE: join(home, ".superagent"),
    FLEET_AGENT_MESSENGER_CREDENTIAL_PATH: join(home, "credential-manager.js"),
  });
  expect(result.exitCode).toBe(0);
});

describe("superdori report guards", () => {
  const delivered = (home, env) => {
    const handed = run(handoff, ["--title", "조사", "--cwd", join(home, "work")], env, "본문\n");
    expect(handed.exitCode).toBe(0);
    return handed.stdout.toString().split(" ")[1];
  };

  test("rejects an unknown handoff id", () => {
    const home = mkdtempSync(join(tmpdir(), "sd-"));
    const { env } = fakeBin(home, "w9:p1", "0");
    const result = run(report, ["oh-missing", "--status", "done", "--text", "끝"], env);
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("unknown handoff");
  });

  test("keeps an uncertain RPC report without prompting another session or queuing to the pane", () => {
    const home = mkdtempSync(join(tmpdir(), "sd-"));
    const { env, log } = fakeBin(home, "w9:p1", "0");
    const id = delivered(home, env);
    const bunDir = join(home, ".bun/bin");
    mkdirSync(bunDir, { recursive: true });
    writeFileSync(join(bunDir, "bun"), `#!/bin/sh
if [ "$4" = state ]; then
  printf '%s\\n' '{"state":{"lifecycle":{"state":"done"}}}'
else
  printf '\\nprompt %s\\n' "$5" >> "$FAKE_LOG"
  printf '%s\\n' 'malformed response'
fi
`, { mode: 0o755 });
    writeFileSync(join(home, "bin/herdr"), `#!/bin/sh
if [ "$1" = workspace ]; then
  printf '%s\\n' '{"result":{"workspaces":[{"workspace_id":"w9","label":"오모냥"}]}}'
else
  printf '%s\\n' '{"result":{"panes":[{"workspace_id":"w9","pane_id":"w9:p9"}]}}'
fi
`);
    const result = run(report, [id, "--status", "done", "--text", "끝"], {
      ...env,
      SUPERDORI_OMONYANG_RPC_SESSIONS: "first,second",
    });
    expect(result.exitCode).toBe(4);
    expect(readFileSync(log, "utf8").match(/^prompt .*$/gm)).toEqual(["prompt first"]);
    expect(readFileSync(log, "utf8")).not.toContain("send herdr:");
    const reportLog = readFileSync(join(env.DORI_HOME, "handoffs", `${id}.log`), "utf8");
    expect(reportLog).toContain("via=rpc:first send=UNCERTAIN");
    expect(reportLog).toContain(`[슈퍼도리 보고 ${id}]`);
  });

  test("rejects a status outside the report set", () => {
    const home = mkdtempSync(join(tmpdir(), "sd-"));
    const { env } = fakeBin(home, "w9:p1", "0");
    const id = delivered(home, env);
    const result = run(report, [id, "--status", "nope", "--text", "x"], env);
    expect(result.exitCode).toBe(2);
  });

  test("keeps the report token in the log when no Omonyang pane exists", () => {
    const home = mkdtempSync(join(tmpdir(), "sd-"));
    const { env } = fakeBin(home, "w9:p1", "0");
    const id = delivered(home, env);
    const result = run(report, [id, "--status", "done", "--text", "끝"], env);
    expect(result.exitCode).toBe(4);
    const log = readFileSync(join(home, ".superagent", "handoffs", `${id}.log`), "utf8");
    expect(log).toContain(`[슈퍼도리 보고 ${id}]`);
    expect(log).toContain("UNDELIVERED");
  });

  test("queues [슈퍼도리 보고 id] to the labelled pane", () => {
    const home = mkdtempSync(join(tmpdir(), "sd-"));
    const { env, log } = fakeBin(home, "w9:p1", "1");
    const id = delivered(home, env);
    const result = run(report, [id, "--status", "done", "--text", "끝"], env);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain(`REPORT ${id} QUEUED herdr:w9:p9`);
    expect(readFileSync(log, "utf8")).toContain(`[슈퍼도리 보고 ${id}] 상태: done`);
  });
});
