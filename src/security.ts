import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

/** Lightweight HTTP security adapter used by the ZenAgentic server. */

export interface RequestSecurityOptions {
  authToken: string;
  allowNonLoopback: boolean;
}

export type RequestSecurityResult =
  | { ok: true }
  | { ok: false; status: number; error: string; headers?: Record<string, string> };

export function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "no-referrer");
  res.setHeader("permissions-policy", "geolocation=(), microphone=(), camera=()");
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

export function parseHostHeader(raw: string | undefined): string {
  if (!raw) return "";
  try {
    return new URL(`http://${raw}`).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    timingSafeEqual(bufA, bufA);
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Worker-authenticated routes are exempt from the single-user Mission Control
 * token: they authenticate with a per-worker token (validated in the server),
 * and enrolment uses a separate enrolment token. Host/origin checks still apply.
 */
export function isWorkerAuthPath(pathname: string): boolean {
  if (pathname === "/api/workers/register") return true;
  return /^\/api\/workers\/[^/]+\/(heartbeat|tasks\/lease|tasks\/[^/]+\/(events|result|cancel-check))$/.test(pathname);
}

/**
 * Pure request guard evaluated before API routing:
 * 1. Host allowlist (localhost unless ALLOW_NON_LOOPBACK=true)
 * 2. Origin / Sec-Fetch-Site checks for state-changing methods
 * 3. Optional bearer-token auth for /api/* when ZENAGENTIC_AUTH_TOKEN is set
 */
export function checkRequestSecurity(
  req: Pick<IncomingMessage, "method" | "url" | "headers">,
  options: RequestSecurityOptions,
): RequestSecurityResult {
  const method = req.method ?? "GET";
  let pathname = "/";
  try {
    pathname = new URL(req.url ?? "/", "http://localhost").pathname;
  } catch {
    pathname = "/";
  }

  const hostName = parseHostHeader(req.headers.host);
  if (!hostName || (!options.allowNonLoopback && !isLoopbackHostname(hostName))) {
    return { ok: false, status: 403, error: "Host not allowed (localhost only)" };
  }

  if (method === "POST" || method === "PATCH" || method === "PUT" || method === "DELETE") {
    const origin = req.headers.origin;
    if (typeof origin === "string") {
      let originHost = "";
      try {
        originHost = new URL(origin).host;
      } catch {
        originHost = "";
      }
      if (!originHost || originHost.toLowerCase() !== (req.headers.host ?? "").toLowerCase()) {
        return { ok: false, status: 403, error: "Cross-origin request rejected" };
      }
    }
    if (req.headers["sec-fetch-site"] === "cross-site") {
      return { ok: false, status: 403, error: "Cross-site request rejected" };
    }
  }

  if (options.authToken && pathname.startsWith("/api/") && !isWorkerAuthPath(pathname)) {
    const authHeader =
      typeof req.headers.authorization === "string" ? req.headers.authorization : "";
    const tokenHeader =
      typeof req.headers["x-zenagentic-token"] === "string"
        ? req.headers["x-zenagentic-token"]
        : "";
    let provided = "";
    if (authHeader.toLowerCase().startsWith("bearer ")) {
      provided = authHeader.slice(7).trim();
    } else if (tokenHeader) {
      provided = tokenHeader.trim();
    }
    if (!provided || !timingSafeEqualStrings(provided, options.authToken)) {
      return {
        ok: false,
        status: 401,
        error: "Authentication required",
        headers: { "www-authenticate": "Bearer" },
      };
    }
  }

  return { ok: true };
}
