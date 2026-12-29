import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, publicProviders } from "./config.js";
import type { AppConfig } from "./config.js";
import { chat, testProviderConnection } from "./providers.js";
import type { FetchLike } from "./providers.js";
import { isChatMessage, ProviderError } from "./types.js";
import type { ChatMessage } from "./types.js";

const MAX_BODY_BYTES = 1_000_000;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const DEFAULT_PUBLIC_DIR = resolve(
  fileURLToPath(new URL("..", import.meta.url)),
  "..",
  "public",
);

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY_BYTES) {
      throw new ProviderError("Request body too large", 413);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function serveStatic(
  res: ServerResponse,
  publicDir: string,
  urlPath: string,
): Promise<void> {
  const decoded = decodeURIComponent(urlPath);
  const rel = decoded === "/" ? "/index.html" : decoded;
  const root = resolve(publicDir);
  const target = resolve(root, `.${normalize(rel)}`);
  if (target !== root && !target.startsWith(root + sep)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  try {
    const data = await readFile(target);
    res.writeHead(200, {
      "content-type": MIME[extname(target).toLowerCase()] ?? "application/octet-stream",
      "content-length": data.length,
      "cache-control": "no-cache",
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: "Not found" });
  }
}

export function createApp(
  config: AppConfig,
  options: { publicDir?: string; fetchImpl?: FetchLike } = {},
): Server {
  const publicDir = options.publicDir ?? DEFAULT_PUBLIC_DIR;
  const fetchImpl = options.fetchImpl ?? fetch;

  return createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      if (err instanceof ProviderError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        const message = err instanceof Error ? err.message : String(err);
        sendJson(res, 500, { error: message });
      }
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    if (path === "/api/health" && method === "GET") {
      sendJson(res, 200, { ok: true, name: "ZenAgentic", version: "0.1.0" });
      return;
    }

    if (path === "/api/providers" && method === "GET") {
      sendJson(res, 200, {
        defaultProvider: config.defaultProvider,
        providers: publicProviders(config),
      });
      return;
    }

    const testMatch = /^\/api\/providers\/([^/]+)\/(test|status)$/.exec(path);
    if (testMatch && (method === "POST" || method === "GET")) {
      const providerId = decodeURIComponent(testMatch[1]!);
      const provider = config.providers.find((p) => p.id === providerId);
      if (!provider) {
        sendJson(res, 404, { error: `Unknown provider: ${providerId}` });
        return;
      }
      const result = await testProviderConnection(provider, fetchImpl);
      sendJson(res, 200, result);
      return;
    }

    if (path === "/api/chat" && method === "POST") {
      let payload: unknown;
      try {
        payload = JSON.parse(await readBody(req));
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        sendJson(res, 400, { error: "Invalid JSON body" });
        return;
      }
      if (typeof payload !== "object" || payload === null) {
        sendJson(res, 400, { error: "Body must be a JSON object" });
        return;
      }
      const body = payload as { provider?: unknown; messages?: unknown };
      const messages = body.messages;
      if (!Array.isArray(messages) || messages.length === 0 || !messages.every(isChatMessage)) {
        sendJson(res, 400, {
          error: 'Field "messages" must be a non-empty array of { role, content }',
        });
        return;
      }
      const providerId =
        typeof body.provider === "string" && body.provider.length > 0
          ? body.provider
          : config.defaultProvider;
      const provider = config.providers.find((p) => p.id === providerId);
      if (!provider) {
        sendJson(res, 400, { error: `Unknown provider: ${providerId}` });
        return;
      }
      try {
        const result = await chat(provider, messages as ChatMessage[], fetchImpl);
        sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        const message = err instanceof Error ? err.message : String(err);
        throw new ProviderError(`Provider request failed: ${message}`, 502);
      }
      return;
    }

    if (path.startsWith("/api/")) {
      sendJson(res, 404, { error: "Unknown API endpoint" });
      return;
    }

    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    await serveStatic(res, publicDir, path);
  }
}

const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const config = loadConfig();
  const server = createApp(config);
  server.listen(config.port, config.host, () => {
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : config.port;
    console.log(`ZenAgentic listening on http://${config.host}:${port}`);
    console.log(`Default provider: ${config.defaultProvider}`);
  });
  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
