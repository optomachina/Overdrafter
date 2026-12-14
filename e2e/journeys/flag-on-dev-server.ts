import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

// A second Vite dev server of the same app with build flags set. A `VITE_*` flag is read from
// import.meta.env, so it is fixed when a dev server starts: the default Playwright web server leaves
// every flag unset (flag OFF), and a journey spec that needs a flag ON starts one of these on its own
// port and stops it afterwards. Fixture mode only: no Supabase is reachable.

export const FLAG_ON_SERVER_START_TIMEOUT_MS = 120_000;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export type FlagOnServer = {
  readonly origin: string;
  start: () => Promise<void>;
  stop: () => Promise<void>;
};

const STOP_GRACE_MS = 5_000;

// True when anything accepts a TCP connection on the port, HTTP or not.
function isPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

export function createFlagOnServer(port: number, flags: Record<string, string>): FlagOnServer {
  const origin = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  // Set once our own Vite child prints its local URL. Vite prints it only after it has bound the
  // port, so another process that took the port between the probe and the bind cannot satisfy it.
  let childListening = false;
  // Set if the child could not be spawned; without a listener the 'error' event would crash the worker.
  let childError: Error | undefined;

  // Polls one step at a time (recursion, not a loop): each step must finish before the next starts.
  async function waitForServer(deadline = Date.now() + FLAG_ON_SERVER_START_TIMEOUT_MS): Promise<void> {
    if (childError) {
      throw new Error(`flag-on dev server failed to start: ${childError.message}`, { cause: childError });
    }
    // A child killed by a signal has a null exitCode, so check signalCode too.
    if (child && (child.exitCode !== null || child.signalCode !== null)) {
      const reason = child.signalCode ? `signal ${child.signalCode}` : `code ${child.exitCode}`;
      throw new Error(`flag-on dev server exited early with ${reason}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(`flag-on dev server did not answer at ${origin}`);
    }
    try {
      // The per-probe timeout keeps a server that accepts but never responds from outliving the deadline.
      if (childListening && (await fetch(origin, { signal: AbortSignal.timeout(2_000) })).ok) {
        return;
      }
    } catch {
      // not listening yet, or the probe timed out
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    return waitForServer(deadline);
  }

  return {
    origin,
    async start() {
      // Without this, the readiness poll below would accept whatever already answers on the port,
      // and the specs would run against a server with the wrong flags.
      if (await isPortInUse(port)) {
        throw new Error(
          `flag-on dev server cannot start: port ${port} is already in use. Stop whatever is listening on ${origin} and retry.`,
        );
      }
      child = spawn(
        process.execPath,
        ["node_modules/vite/bin/vite.js", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
        {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            VITE_ENABLE_FIXTURE_MODE: "1",
            VITE_ENABLE_ENGINEERING_WORKBENCH: "1",
            VITE_SUPABASE_URL: "http://127.0.0.1:9",
            VITE_SUPABASE_PUBLISHABLE_KEY: process.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "fixture-unused-publishable-key",
            ...flags,
          },
          stdio: ["ignore", "pipe", "ignore"],
        },
      );
      childListening = false;
      childError = undefined;
      child.once("error", (error) => {
        childError = error;
      });
      // Always drained, so a full pipe cannot block the child. A chunk can end mid-line, so the
      // text is kept until the URL shows up.
      let stdoutText = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        if (childListening) {
          return;
        }
        stdoutText += stripVTControlCharacters(chunk.toString());
        childListening = stdoutText.includes(`${origin}/`);
      });
      await waitForServer();
    },
    // Resolves once the child has exited, so a restarted worker does not race it for the port.
    async stop() {
      const exiting = child;
      child = undefined;
      // A child that failed to spawn has no pid and never emits 'exit'.
      if (exiting?.pid === undefined || exiting.exitCode !== null || exiting.signalCode !== null) {
        return;
      }
      await new Promise<void>((resolve) => {
        const forceKill = setTimeout(() => exiting.kill("SIGKILL"), STOP_GRACE_MS);
        exiting.once("exit", () => {
          clearTimeout(forceKill);
          resolve();
        });
        exiting.kill("SIGTERM");
      });
    },
  };
}
