import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attentionOwner, type HcTerminal } from "../src/attention.ts";

const MARK = { "dispatch.whisper": "attention" };

/** A fake `hc get` over a fixed terminal table that records every lookup. */
function herdr(terminals: Record<string, HcTerminal>) {
  const lookups: string[] = [];
  const get = async (address: string) => {
    lookups.push(address);
    return terminals[address];
  };
  return { get, lookups };
}

describe("attentionOwner", () => {
  test("the env marker owns attention without any lookup", async () => {
    const { get, lookups } = herdr({});
    expect(await attentionOwner({ PI_OSW_ATTENTION_ONLY: "1", HC_TERMINAL_ID: "t1" }, get)()).toBe(true);
    expect(lookups).toEqual([]);
  });

  test("outside Herdr nothing is looked up and the session is unmanaged", async () => {
    const { get, lookups } = herdr({});
    expect(await attentionOwner({}, get)()).toBe(false);
    expect(lookups).toEqual([]);
  });

  test("a nested worker under a marked lead is managed through its parent chain", async () => {
    const { get } = herdr({ t9: { parent: "t5" }, t5: { parent: "t2" }, t2: { labels: MARK } });
    expect(await attentionOwner({ HC_TERMINAL_ID: "t9" }, get)()).toBe(true);
  });

  test("a crew-start worker without a parent is managed through its crew.lead label", async () => {
    const { get } = herdr({ t9: { parent: null, labels: { "crew.lead": "t2" } }, t2: { labels: MARK } });
    expect(await attentionOwner({ HC_TERMINAL_ID: "t9" }, get)()).toBe(true);
  });

  test("an unmarked manual crew is unmanaged", async () => {
    const { get } = herdr({ t9: { labels: { "crew.lead": "t2" } }, t2: { labels: { "dispatch.main": "/r" } } });
    expect(await attentionOwner({ HC_TERMINAL_ID: "t9" }, get)()).toBe(false);
  });

  test("a failed lookup counts as unmanaged and is retried next time", async () => {
    let fail = true;
    const get = async (): Promise<HcTerminal> => {
      if (fail) throw new Error("hc down");
      return { labels: MARK };
    };
    const owns = attentionOwner({ HC_TERMINAL_ID: "t9" }, get);
    expect(await owns()).toBe(false);
    fail = false;
    expect(await owns()).toBe(true);
  });

  test("a parent cycle ends unmanaged", async () => {
    const { get } = herdr({ t1: { parent: "t2" }, t2: { parent: "t1" } });
    expect(await attentionOwner({ HC_TERMINAL_ID: "t1" }, get)()).toBe(false);
  });

  test("a deep descendant is managed: only cycles end the walk", async () => {
    const chain: Record<string, HcTerminal> = { d0: { labels: MARK } };
    for (let i = 1; i < 50; i++) chain[`d${i}`] = { parent: `d${i - 1}` };
    const { get } = herdr(chain);
    expect(await attentionOwner({ HC_TERMINAL_ID: "d49" }, get)()).toBe(true);
  });

  test("confirmed ownership is cached", async () => {
    const { get, lookups } = herdr({ t2: { labels: MARK } });
    const owns = attentionOwner({ HC_TERMINAL_ID: "t2" }, get);
    await owns();
    await owns();
    expect(lookups).toEqual(["t2"]);
  });

  test("the real lookup reads `hc get --json` and treats exit 3 as not found", async () => {
    const bin = mkdtempSync(join(tmpdir(), "pi-osw-hc-"));
    writeFileSync(
      join(bin, "hc"),
      `#!/bin/sh\ncase "$2" in\n  t5) echo '{"parent":"t2","labels":{}}' ;;\n  t2) echo '{"parent":null,"labels":{"dispatch.whisper":"attention"}}' ;;\n  *) exit 3 ;;\nesac\n`,
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      expect(await attentionOwner({ HC_TERMINAL_ID: "t5" })()).toBe(true);
      expect(await attentionOwner({ HC_TERMINAL_ID: "t9" })()).toBe(false);
    } finally {
      process.env.PATH = path;
      rmSync(bin, { recursive: true, force: true });
    }
  });

  test("a failed lookup never overwrites a confirmed owner", async () => {
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    let calls = 0;
    const owns = attentionOwner({ HC_TERMINAL_ID: "t2" }, async () => {
      if (++calls > 1) return { labels: MARK };
      await gate;
      throw new Error("hc timed out");
    });
    // Overlapping lookups: the failing one settles after the confirming one.
    const failing = owns();
    expect(await owns()).toBe(true);
    release();
    await failing;
    expect(await owns()).toBe(true);
    expect(calls).toBe(2);
  });
});
