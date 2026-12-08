#!/usr/bin/env bun
// SuperDori Slack socket. Same app token as the old Omonyang listener. Mentions go to the lead, not the Omonyang inbox.
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadFleetConfig } from "../../fleet/config.mjs";

const HOME = process.env.HOME ?? "/home/jm";
const stateDir = () => process.env.SUPERDORI_SLACK_STATE || process.env.DORI_HOME || join(HOME, ".superagent");
const inboxDir = () => join(stateDir(), "slack-inbox");
const threadsFile = () => join(stateDir(), "slack-threads.json");
const SELF_USER = "U0C4SUMDD98";
const SELF_BOT = "B0C5MDKH4AU";
const HANDOFF = fileURLToPath(new URL("./superdori-handoff", import.meta.url));

const keyOf = (e) => `${e.channel}:${e.ts}`;
const threadKey = (e) => (e.thread_ts ? `${e.channel}:${e.thread_ts}` : "");

export const admit = (e, threads) => {
  if (!e || typeof e !== "object") return false;
  if (!e.channel || !e.ts) return false;
  if (e.user === SELF_USER || e.bot_id === SELF_BOT) return false;
  if (["message_changed", "message_deleted"].includes(e.subtype)) return false;
  const text = e.text || "";
  if (text.includes(`<@${SELF_USER}>`) || text.includes("오모냥") || text.includes("슈퍼도리")) return true;
  if (String(e.channel).startsWith("D") || e.type === "app_mention") return true;
  const thread = threadKey(e);
  return !!thread && threads.has(thread);
};

const loadThreads = () => {
  const path = threadsFile();
  if (!existsSync(path)) return new Map();
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (Array.isArray(raw)) return new Map(raw.filter((x) => typeof x === "string").map((x) => [x, null]));
  if (raw && typeof raw === "object") {
    return new Map(
      Object.entries(raw).filter(([k, v]) => typeof k === "string" && (typeof v === "string" || v === null)),
    );
  }
  return new Map();
};

const saveThreads = (threads, fsOps = { writeFileSync, renameSync, unlinkSync }) => {
  const path = threadsFile();
  const entries = [...threads.entries()].slice(-400);
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  try {
    fsOps.writeFileSync(tmp, JSON.stringify(Object.fromEntries(entries)), { mode: 0o600, flag: "wx" });
    fsOps.renameSync(tmp, path);
  } catch (error) {
    try { fsOps.unlinkSync(tmp); } catch {}
    throw error;
  }
};

const activeHandoffId = (e, threads) => {
  if (!e.thread_ts) return null;
  const id = threads.get(threadKey(e));
  if (!id || !/^[A-Za-z0-9._-]+$/.test(id)) return null;
  const dir = join(stateDir(), "handoffs");
  if (!existsSync(join(dir, `${id}.md`))) return null;
  const log = join(dir, `${id}.log`);
  if (existsSync(log)) {
    const completed = readFileSync(log, "utf8").split(/\r?\n/);
    if (completed.some((line) => /\bREPORT status=done\b/.test(line) && (/\bsend=STARTED\b/.test(line) || /\bsend_rc=0\b/.test(line)))) {
      return null;
    }
  }
  return id;
};

const formatAttachments = (files) => {
  if (!Array.isArray(files) || files.length === 0) return [];
  const lines = ["Attachments:"];
  for (const file of files) {
    if (!file || typeof file !== "object") continue;
    const label = file.name || file.title || file.id || "attachment";
    const meta = [file.mimetype || file.filetype, typeof file.size === "number" ? `${file.size}B` : ""]
      .filter(Boolean)
      .join(", ");
    const ref = file.url_private_download || file.url_private || file.permalink || file.id || "";
    lines.push(`- ${label}${meta ? ` (${meta})` : ""}${ref ? `: ${ref}` : ""}`);
  }
  return lines.length > 1 ? lines : [];
};

const body = (e, eventPaths = {}) => {
  const attachments = formatAttachments(e.files);
  return [
    `[SLACK ${e.channel}:${e.ts} thread=${e.thread_ts || "-"} user=${e.user || "-"}]`,
    e.text || "(no text)",
    ...attachments,
    ...(eventPaths.sent ? [`Saved event payload: ${eventPaths.sent}`] : []),
    "결재, 송금, 세무 전송, 외부 메일은 하지 않는다.",
  ].join("\n");
};

const handoff = async (e, eventPaths = {}, answerId = null) => {
  const args = answerId
    ? ["--answer", answerId, "--title", `Slack ${keyOf(e)}`, "--thread", `${e.channel}:${e.thread_ts || e.ts}`]
    : ["--title", `Slack ${keyOf(e)}`, "--thread", `${e.channel}:${e.thread_ts || e.ts}`];
  const child = Bun.spawn([HANDOFF, ...args], {
    stdin: Buffer.from(body(e, eventPaths)),
    stdout: "pipe",
    stderr: "ignore",
    env: {
      ...process.env,
      DORI_HOME: stateDir(),
      SUPERDORI_BIN: process.env.SUPERDORI_SEND || process.env.SUPERDORI_BIN || join(HOME, ".local/bin/superdori"),
    },
  });
  const [code, out] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  const handoffMatch = out.match(/^HANDOFF\s+(\S+)/m);
  return { code, handoffId: handoffMatch ? handoffMatch[1] : null };
};

const threadQueues = new Map();

const serializeThread = (key, task) => {
  const prev = threadQueues.get(key) ?? Promise.resolve();
  const current = prev.then(task, task);
  const tail = current.catch(() => {});
  threadQueues.set(key, tail);
  return current.finally(() => {
    if (threadQueues.get(key) === tail) threadQueues.delete(key);
  });
};

const deliverInThread = async (e, threads, fsOps = { writeFileSync, linkSync, unlinkSync, renameSync }) => {
  if (!admit(e, threads)) return "DROP";
  const inbox = inboxDir();
  mkdirSync(inbox, { recursive: true });
  const file = join(inbox, `${e.channel}-${e.ts}.json`);
  const sent = `${file}.sent`;
  const attempted = `${file}.attempted`;
  // Legacy .json files also represent potentially attempted deliveries.
  if (existsSync(file) || existsSync(sent) || existsSync(attempted)) return "DUP";
  const staged = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  try {
    fsOps.writeFileSync(staged, JSON.stringify(e), { mode: 0o600, flag: "wx" });
    fsOps.linkSync(staged, attempted);
  } catch (error) {
    if (error.code === "EEXIST") return "DUP";
    throw error;
  } finally {
    try { fsOps.unlinkSync(staged); } catch {}
  }
  try {
    // The prior attempt may have completed after our first check.
    if (existsSync(sent)) {
      fsOps.unlinkSync(attempted);
      return "DUP";
    }
    const tKey = `${e.channel}:${e.thread_ts || e.ts}`;
    const existingId = activeHandoffId(e, threads);
    if (!threads.has(tKey)) threads.set(tKey, null);
    saveThreads(threads, fsOps);
    const { code, handoffId } = await handoff(e, { sent, attempted }, existingId);
    if (code !== 0) {
      console.log(`SEND_FAIL ${keyOf(e)} rc=${code}`);
      return "SEND_FAIL";
    }
    if (handoffId) {
      threads.set(tKey, handoffId);
      saveThreads(threads, fsOps);
    }
    fsOps.renameSync(attempted, sent);
    console.log(`DELIVERED ${keyOf(e)}`);
    return "DELIVERED";
  } catch (error) {
    if (error && typeof error === "object") error.persisted = true;
    throw error;
  }
};

export const deliver = async (e, threads, fsOps) => {
  if (!e || typeof e !== "object" || !e.channel || !e.ts) return "DROP";
  return serializeThread(`${e.channel}:${e.thread_ts || e.ts}`, () => deliverInThread(e, threads, fsOps));
};

export const receive = async (args, threads, deliverFn = deliver) => {
  try {
    await deliverFn(args.event, threads);
  } catch (error) {
    console.log(`SLACK_DELIVER_ERROR ${error instanceof Error ? error.message : "unknown"}`);
    if (error && typeof error === "object" && error.persisted) {
      await args.ack().catch(() => {});
    }
    return;
  }
  await args.ack().catch((error) => {
    console.log(`SLACK_ACK_ERROR ${error instanceof Error ? error.message : "unknown"}`);
  });
};

const once = async () => {
  const e = JSON.parse(await Bun.stdin.text() || "null");
  const threads = loadThreads();
  const dry = process.argv.includes("--dry");
  if (!admit(e, threads)) {
    console.log("DROP");
    return;
  }
  if (dry) {
    console.log("ADMIT");
    return;
  }
  console.log(await deliver(e, threads));
};

const listen = async () => {
  const threads = loadThreads();
  const sdk = new URL("./index.js", pathToFileURL(loadFleetConfig().agentMessengerCredentialPath));
  const { SlackBotClient, SlackBotCredentialManager, SlackBotListener } = await import(fileURLToPath(sdk));
  const tokenFile = join(stateDir(), "slack-token");
  let token;
  try {
    token = readFileSync(tokenFile, "utf8").trim();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    token = (await new SlackBotCredentialManager().getCredentials())?.token?.trim();
  }
  const appToken = readFileSync(join(HOME, ".config/omonyang/slack-app-token"), "utf8").trim();
  if (!token || !appToken) throw new Error("SLACK_NO_TOKEN");
  const client = await new SlackBotClient().login({ token });
  const listener = new SlackBotListener(client, { appToken });
  listener.on("connected", () => console.log("SLACK_UP superdori socket"));
  listener.on("error", () => console.log("SLACK_ERROR transport_error"));
  const handle = (args) => receive(args, threads);
  listener.on("message", handle);
  listener.on("app_mention", handle);
  await listener.start();
  await new Promise(() => {});
};

if (import.meta.main) {
  if (process.argv.includes("--once")) await once();
  else {
    try {
      await listen();
    } catch (error) {
      const code = error?.message === "SLACK_NO_TOKEN" ? "missing_token" : "startup_failed";
      console.error(`SLACK_ERROR ${code}`);
      process.exitCode = 1;
    }
  }
}
