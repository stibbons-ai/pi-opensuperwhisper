#!/usr/bin/env bun
// Usage: osw-notice <cwd> <notice-id> <text>
// Shows a read-only notice in the OpenSuperWhisper panel as an `agent-hook question` with one
// "Dismiss notice" option. The answer is ignored: it never reaches a session, tool or tracker.
// Exits 0 once the panel closes, 1 when the app is unavailable or the hook failed.
import { type ChildProcess, spawn } from "node:child_process";
import { AGENTS_DIR, locateApp } from "../src/app.ts";

/** Safety net, as in the extension: the app's own wait ends at 590 s. */
const HARD_KILL_MS = 600_000;
/** How long a cancelled hook gets to close its panel before it is killed outright. */
const GRACE_MS = 2_000;

const [cwd, id, text] = process.argv.slice(2);
if (!cwd || !id || !text) {
  console.error("usage: osw-notice <cwd> <notice-id> <text>");
  process.exit(2);
}
// Handlers before the spawn: a signal in between would end us with the default action and leave the panel open.
let child: ChildProcess | undefined;
const kill = () => {
  if (!child) process.exit(1);
  child.kill("SIGTERM");
  setTimeout(() => {
    child?.kill("SIGKILL");
    process.exit(1);
  }, GRACE_MS);
};
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, kill);
setTimeout(kill, HARD_KILL_MS).unref();

const executable = locateApp(AGENTS_DIR);
if (!executable) process.exit(1);
const proc = spawn(executable, ["agent-hook", "question"], {
  env: { ...process.env, CLAUDE_PROJECT_DIR: cwd },
  stdio: ["pipe", "ignore", "ignore"],
});
child = proc;
proc.stdin.on("error", () => {});
proc.stdin.end(
  JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "AskUserQuestion",
    tool_input: {
      questions: [
        {
          question: text,
          header: "Needs you",
          options: [{ label: "Dismiss notice", description: "Answer, review or approve in the linked PR or terminal; this only closes the notice." }],
          multiSelect: false,
        },
      ],
    },
    session_id: id,
    cwd,
  }),
);
proc.on("error", () => process.exit(1));
proc.on("close", (code) => process.exit(code === 0 ? 0 : 1));
