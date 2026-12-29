import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";
import { ConversationStore } from "../src/store.js";

/**
 * Regression guard for the "Unknown API endpoint" incident: the running
 * server was a stale build while the browser loaded a fresh app.js, so
 * newer views (Agents/Calendar/Integrations/Settings/Devices) called
 * routes the old process did not have. This test inventories every
 * method+path the frontend can request and asserts each reaches a real
 * backend handler (any handler-specific response is fine; the catch-all
 * "Unknown API endpoint" 404 is not).
 */

async function listen(server: ReturnType<typeof createServer>): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

async function close(server: ReturnType<typeof createServer>): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/** Replace each ${...} (brace-depth aware) with PARAM; drop glued suffixes like /memories${query}. */
function normalizeTemplate(raw: string): string {
  let out = "";
  let i = 0;
  while (i < raw.length) {
    if (raw.charAt(i) === "$" && raw.charAt(i + 1) === "{") {
      let depth = 0;
      let j = i + 1;
      while (j < raw.length) {
        if (raw.charAt(j) === "{") depth++;
        else if (raw.charAt(j) === "}") {
          depth--;
          if (depth === 0) break;
        }
        j++;
      }
      const after = raw.charAt(j + 1);
      if (after === "/" || (after === "" && out.endsWith("/"))) out += "PARAM";
      // else: glued suffix (e.g. memories${query}) — drop the expression entirely
      i = j + 1;
    } else {
      out += raw.charAt(i);
      i++;
    }
  }
  return out.split("?")[0] ?? "";
}

function extractFrontendCalls(): Array<{ method: string; path: string }> {
  const src = readFileSync("public/app.js", "utf8");
  const calls: Array<{ method: string; path: string }> = [];
  const re = /api\(\s*(["`])((?:(?!\1)[\s\S])*)\1/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src)) !== null) {
    const rawPath = m[2]!;
    if (!rawPath.startsWith("/api/")) continue;
    const nextCall = src.indexOf("api(", m.index + 4);
    const tail = src.slice(m.index, nextCall === -1 ? m.index + 400 : Math.min(nextCall, m.index + 400));
    const method = tail.match(/method:\s*["']([A-Z]+)["']/)?.[1] ?? "GET";
    let path = normalizeTemplate(rawPath);
    // /api/providers/:id/:action — probe with a real action word
    if (/\/PARAM\/PARAM$/.test(path)) path = path.replace(/PARAM$/, "test");
    path = path.replaceAll("PARAM", "test-id");
    calls.push({ method, path });
  }
  return calls;
}

// Endpoints that perform live upstream checks are covered by dedicated
// provider/routing tests; probing them here would add real network calls.
const SKIP = new Set(["POST /api/providers/status", "POST /api/routing/select", "GET /api/routing/select"]);

test("frontend-routes: every app.js API call reaches a backend handler", async () => {
  const calls = extractFrontendCalls();
  const unique = new Map<string, { method: string; path: string }>();
  for (const c of calls) {
    const key = `${c.method} ${c.path}`;
    if (!SKIP.has(key)) unique.set(key, c);
  }
  assert.ok(unique.size >= 60, `expected a broad frontend inventory, got ${unique.size}`);

  const dir = mkdtempSync(join(tmpdir(), "zenagentic-routes-"));
  const config = loadConfig({ DATA_DIR: join(dir, "data") });
  const store = new ConversationStore(":memory:");
  const app = createApp(config, { store });
  const port = await listen(app);
  const base = `http://127.0.0.1:${port}`;
  try {
    const missing: string[] = [];
    for (const { method, path } of [...unique.values()].sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`))) {
      const init: RequestInit = { method, headers: {} };
      if (method !== "GET") {
        init.headers = { "content-type": "application/json" };
        init.body = "{}";
      }
      const res = await fetch(base + path, init);
      const text = await res.text();
      let error = "";
      try {
        error = (JSON.parse(text) as { error?: string }).error ?? "";
      } catch {
        error = "";
      }
      if (error === "Unknown API endpoint") missing.push(`${method} ${path}`);
    }
    assert.deepEqual(missing, [], `frontend calls with no backend handler: ${missing.join(", ")}`);
  } finally {
    await close(app);
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
