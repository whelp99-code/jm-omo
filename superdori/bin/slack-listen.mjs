#!/usr/bin/env bun
// SuperDori Slack socket. Same app token as the old Omonyang listener. Mentions go to the lead, not the Omonyang inbox.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOME = process.env.HOME ?? "/home/jm";
const STATE = process.env.SUPERDORI_SLACK_STATE || join(HOME, ".superagent");
const INBOX = join(STATE, "slack-inbox");
const THREADS = join(STATE, "slack-threads.json");
const SELF_USER = "U0C4SUMDD98";
const SELF_BOT = "B0C5MDKH4AU";
const SEND = process.env.SUPERDORI_SEND || join(HOME, ".local/bin/superdori");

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
  if (!existsSync(THREADS)) return new Set();
  const raw = JSON.parse(readFileSync(THREADS, "utf8"));
  return new Set(Array.isArray(raw) ? raw.filter((x) => typeof x === "string") : []);
};

const saveThreads = (threads) => {
  const list = [...threads].slice(-400);
  writeFileSync(THREADS, JSON.stringify(list), { mode: 0o600 });
};

const body = (e) => {
  const text = (e.text || "").replace(/\s+/g, " ").slice(0, 1200);
  return [
    `[SLACK ${e.channel}:${e.ts} thread=${e.thread_ts || "-"} user=${e.user || "-"}]`,
    text || "(no text)",
    "슈퍼도리 리드가 이 스레드에 답한다. 결재, 송금, 세무 전송, 외부 메일은 하지 않는다.",
  ].join("\n");
};

const sendLead = (text) =>
  new Promise((resolve) => {
    const child = Bun.spawn([SEND, "send", "lead", "--from", "slack"], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    });
    child.stdin.write(text);
    child.stdin.end();
    child.exited.then(async (code) => {
      const out = await new Response(child.stdout).text();
      const err = await new Response(child.stderr).text();
      resolve({ code, out: (out + err).trim() });
    });
  });

export const deliver = async (e, threads, { send = sendLead } = {}) => {
  if (!admit(e, threads)) return "DROP";
  mkdirSync(INBOX, { recursive: true });
  const file = join(INBOX, `${e.channel}-${e.ts}.json`);
  const sent = `${file}.sent`;
  if (existsSync(file) || existsSync(sent)) return "DUP";
  writeFileSync(file, JSON.stringify(e), { mode: 0o600 });
  const thread = e.thread_ts || e.ts;
  threads.add(`${e.channel}:${thread}`);
  saveThreads(threads);
  const result = await send(body(e));
  const queued = /QUEUED|kept in its inbox/.test(result.out);
  if (result.code !== 0 && !queued) {
    console.log(`SEND_FAIL ${keyOf(e)} ${result.out.slice(0, 200)}`);
    return "SEND_FAIL";
  }
  renameSync(file, sent);
  console.log(`DELIVERED ${keyOf(e)} ${result.out.slice(0, 120)}`);
  return "DELIVERED";
};

const replay = async (threads) => {
  if (!existsSync(INBOX)) return;
  for (const name of readdirSync(INBOX)) {
    if (!name.endsWith(".json")) continue;
    const file = join(INBOX, name);
    const e = JSON.parse(readFileSync(file, "utf8"));
    const result = await sendLead(body(e));
    if (result.code === 0) {
      renameSync(file, `${file}.sent`);
      console.log(`REPLAYED ${keyOf(e)}`);
    }
  }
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
  await replay(threads);
  const { SlackBotClient, SlackBotListener } = await import(
    "/home/jm/.nvm/versions/node/v24.19.0/lib/node_modules/agent-messenger/dist/src/platforms/slackbot/index.js"
  );
  const token = readFileSync(join(STATE, "slack-token"), "utf8").trim();
  const appToken = readFileSync(join(HOME, ".config/omonyang/slack-app-token"), "utf8").trim();
  const client = await new SlackBotClient().login({ token });
  const listener = new SlackBotListener(client, { appToken });
  listener.on("connected", () => console.log("SLACK_UP superdori socket"));
  listener.on("error", () => console.log("SLACK_ERROR transport_error"));
  const receive = async (args) => {
    try {
      await deliver(args.event, threads);
      await args.ack();
    } catch (error) {
      console.log(`SLACK_DELIVER_ERROR ${error instanceof Error ? error.message : "unknown"}`);
      await args.ack().catch(() => {});
    }
  };
  listener.on("message", receive);
  listener.on("app_mention", receive);
  await listener.start();
  await new Promise(() => {});
};

if (import.meta.main) {
  if (process.argv.includes("--once")) await once();
  else await listen();
}
