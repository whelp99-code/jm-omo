import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = import.meta.dir;
const handoff = join(root, "bin/superdori-handoff");
const report = join(root, "bin/superdori-report");

const fakeBin = (home, lead, pane) => {
  const bin = join(home, "bin");
  Bun.spawnSync(["mkdir", "-p", bin, join(home, ".dori")]);
  const sd = join(bin, "superdori");
  writeFileSync(
    sd,
    `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG"
if [ "$1" = status ]; then printf 'lead=%s\\n' "$FAKE_LEAD"; exit 0; fi
if [ "$1" = send ]; then cat >> "$FAKE_LOG"; printf 'QUEUED\\n'; exit 0; fi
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

const run = (cmd, args, env, stdin = "요청 본문\n") =>
  Bun.spawnSync([cmd, ...args], { env, stdin: Buffer.from(stdin), stdout: "pipe", stderr: "pipe" });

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
    const result = run(handoff, ["--title", "조사", "--cwd", join(home, "work")], env, "본문\n");
    expect(result.exitCode).toBe(0);
    const out = result.stdout.toString();
    expect(out).toContain("HANDOFF oh-");
    expect(out).toContain("QUEUED");
    const sent = readFileSync(log, "utf8");
    expect(sent).toContain("send lead --from omonyang");
    expect(sent).toContain("[OMONYANG-HANDOFF oh-");
  });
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
