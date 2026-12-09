// Read-only queries on databases the bb server itself holds open (bb.db, a plugin's data.db),
// run in a child process.
//
// This plugin's server code runs inside the bb server process. Opening one of the server's
// databases there with node:sqlite puts a second SQLite library in that process. POSIX locks
// belong to the process, so that copy cannot see the server's locks: a normal open believes it
// is the only connection and resets the -shm file the server has memory-mapped (SIGBUS, oracle
// crash loop 2026-12-09). Even an immutable open is unsafe: closing any descriptor of a file
// drops every lock the process holds on it, the server's included. A child process has locks of
// its own, so it reads the database as any other WAL reader does.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

export interface Query {
  sql: string;
  params?: string[];
}

/** One query's rows, or its error message. */
export type QueryResult = { rows: Record<string, unknown>[] } | { error: string };

const TIMEOUT_MS = 30_000;
const MAX_STDOUT = 256 * 1024 * 1024;

const SCRIPT = `
const { DatabaseSync } = require("node:sqlite");
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { input += chunk; });
process.stdin.on("end", () => {
  const { file, queries } = JSON.parse(input);
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const out = queries.map((q) => {
      try {
        return { rows: db.prepare(q.sql).all(...(q.params || [])) };
      } catch (error) {
        return { error: error && error.message ? error.message : String(error) };
      }
    });
    process.stdout.write(JSON.stringify(out));
  } finally {
    db.close();
  }
});
`;

/**
 * Runs `queries` read-only on `file` in one child process, in order. Null when the file is
 * missing. A query that fails gives its error; a failed child (no node:sqlite, timeout) rejects.
 */
export function queryDb(file: string, queries: readonly Query[]): Promise<QueryResult[] | null> {
  if (!existsSync(file)) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    // The server may run in Electron, whose binary runs scripts as node only with this set.
    const child = spawn(process.execPath, ["-e", SCRIPT], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const out: Buffer[] = [];
    let size = 0;
    let err = "";
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() => reject(new Error(`database read of ${file} timed out`)));
    }, TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_STDOUT) {
        child.kill("SIGKILL");
        finish(() => reject(new Error(`database read of ${file} printed too much`)));
        return;
      }
      out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (err.length < 4096) err += chunk.toString("utf8");
    });
    child.on("error", (error) => finish(() => reject(error)));
    child.on("close", (code) =>
      finish(() => {
        if (code !== 0) {
          reject(new Error(`database read of ${file} exited ${code}: ${err.trim().split("\n").pop() ?? ""}`));
          return;
        }
        try {
          const parsed = JSON.parse(Buffer.concat(out).toString("utf8")) as QueryResult[];
          resolve(parsed);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      }),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ file, queries }));
  });
}

/** The rows of a query that succeeded; throws its error otherwise. */
export function rowsOf(result: QueryResult | undefined): Record<string, unknown>[] {
  if (result === undefined) return [];
  if ("error" in result) throw new Error(result.error);
  return result.rows;
}
