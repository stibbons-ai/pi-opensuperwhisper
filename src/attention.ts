import { execFile } from "node:child_process";

/** The parts of `hc get --json` this module reads. */
export interface HcTerminal {
  parent?: string | null;
  labels?: Record<string, string>;
}

/** Looks a Herdr terminal up by address; nothing when it doesn't exist. Rejects on failure. */
export type HcGet = (address: string) => Promise<HcTerminal | undefined>;

/**
 * Returns a check for whether crew-dispatch owns Whisper attention for this session, so it must
 * not open panels itself: `PI_OSW_ATTENTION_ONLY=1` (no lookup), or, inside Herdr, this terminal
 * or an ancestor (`parent`, else `crew.lead` label) carrying `dispatch.whisper=attention`.
 * A failed lookup counts as unmanaged. Only a confirmed owner is cached: ancestry never changes.
 */
export function attentionOwner(env: NodeJS.ProcessEnv = process.env, get: HcGet = hcGet): () => Promise<boolean> {
  let owned = env.PI_OSW_ATTENTION_ONLY === "1";
  return async () => {
    if (owned) return true;
    const self = env.HC_TERMINAL_ID;
    if (!self) return false;
    // Ask and Stop lookups can overlap: a failed one must not overwrite a confirmed owner.
    if (await markedAncestry(self, get).catch(() => false)) owned = true;
    return owned;
  };
}

async function markedAncestry(self: string, get: HcGet): Promise<boolean> {
  const seen = new Set<string>();
  let address: string | null | undefined = self;
  while (address && !seen.has(address)) {
    seen.add(address);
    const terminal = await get(address);
    if (!terminal) return false;
    if (terminal.labels?.["dispatch.whisper"] === "attention") return true;
    address = terminal.parent ?? terminal.labels?.["crew.lead"];
  }
  return false;
}

function hcGet(address: string): Promise<HcTerminal | undefined> {
  const { promise, resolve, reject } = Promise.withResolvers<HcTerminal | undefined>();
  execFile("hc", ["get", address, "--json"], { timeout: 5_000 }, (error, stdout) => {
    // Exit 3: not found.
    if (error) return error.code === 3 ? resolve(undefined) : reject(error);
    try {
      resolve(JSON.parse(stdout) as HcTerminal);
    } catch (e) {
      reject(e);
    }
  });
  return promise;
}
