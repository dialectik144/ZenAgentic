import { spawn, type ChildProcess } from "node:child_process";
import { findExecutable } from "./platform.js";

/**
 * Minimal Model Context Protocol client over stdio (newline-delimited
 * JSON-RPC), sufficient for initialize + tools/list + tools/call against a
 * locally configured MCP server command. Processes are spawned directly
 * (no shell), every request is timeout-bounded, and timeout/error paths
 * kill the child — there is no long-lived pooled process to leak.
 */

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: unknown;
  /** True only when the server declares annotations.readOnlyHint === true. Absent/false means not eligible for read-only task calls. */
  readOnly?: boolean;
}

export interface McpCallResult {
  content?: unknown;
  isError?: boolean;
  [key: string]: unknown;
}

export class McpError extends Error {
  readonly code?: number;
  constructor(message: string, code?: number) {
    super(message);
    this.name = "McpError";
    this.code = code;
  }
}

/**
 * Decide how to spawn on this platform. On Windows, `.cmd`/`.bat` launchers
 * (the usual `npx`-style shims) cannot be spawned directly by modern Node
 * without a shell, so they go through cmd.exe with a quoted command line;
 * everything else spawns directly with the argv array.
 */
export function mcpSpawnPlan(
  platform: string,
  exe: string,
  args: string[],
  comSpec = process.env.ComSpec || "cmd.exe",
): { command: string; args: string[] } {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(exe)) {
    const quote = (value: string) => `"${value.replace(/"/g, '\\"')}"`;
    return { command: comSpec, args: ["/d", "/s", "/c", [exe, ...args].map(quote).join(" ")] };
  }
  return { command: exe, args };
}

/** Split a configured command string into executable + argv (quote-aware, no shell). */
export function parseMcpCommand(command: string): { exe: string; args: string[] } {
  const tokens: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(command)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  const [exe = "", ...args] = tokens;
  return { exe, args };
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

export class McpStdioClient {
  private child: ChildProcess | null = null;
  private buffer = "";
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();
  private stderrTail = "";

  private constructor(
    private readonly command: string,
    private readonly env: Record<string, string>,
    private readonly timeoutMs: number,
  ) {}

  static async connect(
    command: string,
    opts: { env?: Record<string, string>; timeoutMs?: number } = {},
  ): Promise<McpStdioClient> {
    const client = new McpStdioClient(command, opts.env ?? {}, opts.timeoutMs ?? 5000);
    await client.start();
    return client;
  }

  private async start(): Promise<void> {
    const { exe, args } = parseMcpCommand(this.command);
    if (!exe) throw new McpError("No MCP executable command is configured.");
    const resolved = findExecutable(exe, { ...process.env, ...this.env }) ?? exe;
    const plan = mcpSpawnPlan(process.platform, resolved, args);
    const child = spawn(plan.command, plan.args, {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "", ...this.env },
      windowsHide: true,
    });
    this.child = child;
    child.on("error", (err) => this.failAll(new McpError(`MCP server failed to start: ${err.message}`)));
    child.on("exit", (code, signal) => {
      if (this.pending.size > 0) {
        this.failAll(
          new McpError(
            `MCP server exited early (code ${code ?? "null"}${signal ? `, signal ${signal}` : ""})${this.stderrTail ? `: ${this.stderrTail}` : ""}`,
          ),
        );
      }
    });
    child.stdout?.on("data", (chunk: Buffer) => this.onData(chunk));
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + String(chunk)).slice(-500);
    });
    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "zenagentic", version: "0.1.0" },
    });
    this.notify("notifications/initialized", {});
  }

  private onData(chunk: Buffer): void {
    this.buffer += chunk.toString("utf8");
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (!line) continue;
      let msg: { id?: unknown; result?: unknown; error?: { code?: number; message?: string } };
      try {
        msg = JSON.parse(line) as typeof msg;
      } catch {
        continue;
      }
      if (typeof msg.id !== "number") continue;
      const pending = this.pending.get(msg.id);
      if (!pending) continue;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error) {
        pending.reject(
          new McpError(msg.error.message ?? `MCP ${pending.method} failed`, msg.error.code),
        );
      } else {
        pending.resolve(msg.result);
      }
    }
  }

  private failAll(err: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(err);
    }
    this.pending.clear();
  }

  private send(payload: unknown): void {
    if (!this.child?.stdin) throw new McpError("MCP server process is not running.");
    this.child.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  private request(method: string, params: unknown, timeoutMs = this.timeoutMs): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // Timed-out stdio sessions are not reusable: kill the child.
        this.kill();
        reject(new McpError(`MCP ${method} timed out after ${timeoutMs} ms.`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.send({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err instanceof Error ? err : new McpError(String(err)));
      }
    });
  }

  async listTools(): Promise<McpToolInfo[]> {
    const result = (await this.request("tools/list", {})) as { tools?: unknown };
    if (!Array.isArray(result?.tools)) throw new McpError("MCP tools/list returned no tools array.");
    const tools: McpToolInfo[] = [];
    for (const entry of result.tools) {
      if (entry && typeof entry === "object") {
        const rec = entry as {
          name?: unknown;
          description?: unknown;
          inputSchema?: unknown;
          annotations?: { readOnlyHint?: unknown };
        };
        if (typeof rec.name === "string" && rec.name.length > 0) {
          tools.push({
            name: rec.name,
            ...(typeof rec.description === "string" ? { description: rec.description } : {}),
            ...(rec.inputSchema !== undefined ? { inputSchema: rec.inputSchema } : {}),
            ...(rec.annotations?.readOnlyHint === true ? { readOnly: true } : {}),
          });
        }
      }
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    const result = (await this.request("tools/call", { name, arguments: args })) as McpCallResult;
    if (result?.isError) {
      const text =
        Array.isArray(result.content) && result.content[0] && typeof result.content[0] === "object"
          ? String((result.content[0] as { text?: unknown }).text ?? "tool error")
          : "tool error";
      throw new McpError(text);
    }
    return result ?? {};
  }

  private kill(): void {
    const child = this.child;
    this.child = null;
    try {
      child?.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }

  close(): void {
    this.failAll(new McpError("MCP client closed."));
    try {
      this.child?.stdin?.end();
    } catch {
      /* ignore */
    }
    this.kill();
  }
}

/** Connect, handshake, list tools, and always close the child afterwards. */
export async function listMcpTools(
  command: string,
  opts: { env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<McpToolInfo[]> {
  const client = await McpStdioClient.connect(command, opts);
  try {
    return await client.listTools();
  } finally {
    client.close();
  }
}

/**
 * Call one tool only when a fresh tools/list in the same session declares
 * annotations.readOnlyHint === true for it. Anything else (undeclared,
 * write-capable, or unknown) is refused before any call is made.
 */
export async function callReadOnlyMcpTool(
  command: string,
  tool: string,
  args: Record<string, unknown>,
  opts: { env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<McpCallResult> {
  const client = await McpStdioClient.connect(command, opts);
  try {
    const tools = await client.listTools();
    const info = tools.find((t) => t.name === tool);
    if (!info) throw new McpError(`MCP tool "${tool}" was not discovered on this server.`);
    if (info.readOnly !== true) {
      throw new McpError(
        `MCP tool "${tool}" is not declared read-only (annotations.readOnlyHint) and will not be called for a task.`,
      );
    }
    return await client.callTool(tool, args);
  } finally {
    client.close();
  }
}

/** Connect, handshake, call one tool, and always close the child afterwards. */
export async function callMcpTool(
  command: string,
  tool: string,
  args: Record<string, unknown>,
  opts: { env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<McpCallResult> {
  const client = await McpStdioClient.connect(command, opts);
  try {
    return await client.callTool(tool, args);
  } finally {
    client.close();
  }
}
