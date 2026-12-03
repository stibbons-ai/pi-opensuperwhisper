#!/usr/bin/env bun
// Usage: osw-notice <cwd> <notice-id> <text>
// Shows a read-only notice in the OpenSuperWhisper panel as an `agent-hook question` with one
// "Dismiss notice" option. The answer is ignored: it never reaches a session, tool or tracker.
// Exits 0 once the panel closes; 1 when the app is unavailable, the hook failed, or the helper
// was cancelled or timed out; 2 on bad usage. Failures print a one-line reason on stderr.
import { AGENTS_DIR, locateApp } from "../src/app.ts";
import { HARD_KILL_MS, type HookProcess, runHook } from "../src/hook.ts";
import { toQuestionRequest } from "../src/question.ts";

/** How long a cancelled hook gets to close its panel before it is killed outright. */
const GRACE_MS = 2_000;

const [cwd, id, text] = process.argv.slice(2);
if (!cwd || !id || !text) {
  console.error("usage: osw-notice <cwd> <notice-id> <text>");
  process.exit(2);
}
function fail(reason: string): never {
  console.error(`osw-notice: ${reason}`);
  process.exit(1);
}
// Handlers before the spawn: a signal in between would end us with the default action and leave the panel open.
let hook: HookProcess | undefined;
let cancelReason: string | undefined;
const cancel = (reason: string) => {
  if (!hook) fail(reason);
  cancelReason ??= reason;
  hook.kill();
  setTimeout(() => {
    hook?.kill("SIGKILL");
    fail(reason);
  }, GRACE_MS);
};
for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => cancel(`cancelled by ${signal}`));
setTimeout(() => cancel(`timed out after ${HARD_KILL_MS / 1000} s`), HARD_KILL_MS).unref();

const executable = locateApp(AGENTS_DIR) ?? fail("OpenSuperWhisper is not running");
const request = toQuestionRequest(
  {
    questions: [
      {
        id: "notice",
        question: text,
        header: "Needs you",
        options: [{ label: "Dismiss notice", description: "Answer, review or approve in the linked PR or terminal; this only closes the notice." }],
      },
    ],
  },
  id,
  cwd,
) ?? fail("the notice can't be shown as a panel question");
hook = runHook(executable, "question", request);
const stdout = await hook.stdout;
if (stdout === undefined) fail(cancelReason ?? "agent-hook question failed or was killed");
process.exit(0);
