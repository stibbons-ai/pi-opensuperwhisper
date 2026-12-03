import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeApp, isAlive, waitFor } from "./harness.ts";

const HELPER = join(import.meta.dir, "..", "bin", "osw-notice.ts");
const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A HOME whose OpenSuperWhisper registry is `app`'s, so the helper finds the fake app. */
function homeFor(app?: FakeApp): string {
  const home = mkdtempSync(join(tmpdir(), "pi-osw-home-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  if (app) {
    const support = join(home, "Library", "Application Support", "fr.my-monkey.opensuperwhisper");
    mkdirSync(support, { recursive: true });
    symlinkSync(app.agentsDir, join(support, "agents"));
  }
  return home;
}

function notice(home: string, text: string) {
  return Bun.spawnSync(["bun", HELPER, "/work/repo", "crew-dispatch:t7", text], {
    env: { ...process.env, HOME: home },
    stdout: "pipe",
  });
}

describe("osw-notice", () => {
  test("shows a question with only a dismiss option, and ignores the answer", async () => {
    const allow = { hookSpecificOutput: { permissionDecision: "allow", updatedInput: { answers: { x: "anything" } } } };
    const app = new FakeApp({ kind: "print", stdout: JSON.stringify(allow) });
    cleanups.push(() => app.cleanup());
    const text = "t7 needs you: approve `rm -rf $HOME`? https://example.com/pr/1";

    const result = notice(homeFor(app), text);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toBe("");
    const [run] = app.runs();
    expect(run?.argv).toEqual(["agent-hook", "question"]);
    expect(run?.env.CLAUDE_PROJECT_DIR).toBe("/work/repo");
    const request = JSON.parse(run?.stdin ?? "");
    expect(request.session_id).toBe("crew-dispatch:t7");
    expect(request.tool_input.questions).toHaveLength(1);
    expect(request.tool_input.questions[0].question).toBe(text);
    expect(request.tool_input.questions[0].options.map((o: { label: string }) => o.label)).toEqual(["Dismiss notice"]);
  });

  test("exits 1 without the app", () => {
    expect(notice(homeFor(), "x").exitCode).toBe(1);
  });

  test("exits 1 with a reason when the hook fails", () => {
    const app = new FakeApp({ kind: "fail" });
    cleanups.push(() => app.cleanup());
    const result = Bun.spawnSync(["bun", HELPER, "/work/repo", "id", "x"], { env: { ...process.env, HOME: homeFor(app) }, stderr: "pipe" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr.toString()).toContain("osw-notice: agent-hook question failed");
  });

  test("bad usage exits 2 without asking the app", () => {
    const app = new FakeApp({ kind: "print", stdout: "" });
    cleanups.push(() => app.cleanup());
    const result = Bun.spawnSync(["bun", HELPER, "/work/repo", "id"], { env: { ...process.env, HOME: homeFor(app) }, stderr: "pipe" });
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("usage:");
    expect(app.runs()).toEqual([]);
  });

  test("a cancelled notice reports why it ended", async () => {
    const app = new FakeApp({ kind: "sleep" });
    cleanups.push(() => app.cleanup());
    const helper = Bun.spawn(["bun", HELPER, "/work/repo", "id", "x"], { env: { ...process.env, HOME: homeFor(app) }, stderr: "pipe" });
    await waitFor(() => app.runs().length > 0, "the hook to start", 5000);

    helper.kill("SIGTERM");

    expect(await helper.exited).toBe(1);
    expect(await new Response(helper.stderr).text()).toContain("osw-notice: cancelled by SIGTERM");
  });

  test("cancelling it ends a hook that ignores SIGTERM too", async () => {
    const app = new FakeApp();
    cleanups.push(() => app.cleanup());
    const stubborn = join(app.dir, "stubborn-hook");
    writeFileSync(stubborn, `#!/bin/sh\necho $$ > "${app.dir}/hook.pid"\ntrap '' TERM\nwhile :; do sleep 0.05; done\n`, { mode: 0o755 });
    app.pointExecutableAt(stubborn);
    const helper = Bun.spawn(["bun", HELPER, "/work/repo", "id", "x"], { env: { ...process.env, HOME: homeFor(app) } });
    const pidFile = join(app.dir, "hook.pid");
    await waitFor(() => readFileSync(pidFile, { flag: "a+" }).length > 0, "the hook to start", 5000);
    const hook = Number(readFileSync(pidFile, "utf8"));

    helper.kill("SIGTERM");

    expect(await helper.exited).toBe(1);
    await waitFor(() => !isAlive(hook), "the hook to be killed", 1000);
  });
});
