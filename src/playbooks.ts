import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";

/**
 * Private local playbook library.
 *
 * Playbooks are personal Markdown files in a folder outside the repository
 * (PLAYBOOK_DIR), so they stay private and transfer easily between machines.
 * Discovery and suggestion are pure filesystem/string operations: no model
 * call is made to classify a task, and playbook content is only read when a
 * task that selected the playbook is executed.
 */

export interface PlaybookInfo {
  /** Library-relative path with forward slashes (stable across Windows/Linux). */
  id: string;
  title: string;
  purpose: string;
  trigger: string;
  fileName: string;
}

export interface PlaybookSuggestion {
  state: "matched" | "ambiguous" | "none";
  playbookId: string | null;
  candidates: Array<{ id: string; title: string; score: number }>;
}

export interface LoadedPlaybook {
  playbook: PlaybookInfo;
  content: string;
  toolboxFiles: Array<{ path: string; content: string; truncated: boolean }>;
  skippedToolboxRefs: string[];
}

const MAX_PLAYBOOKS = 100;
const MAX_PLAYBOOK_CHARS = 12_000;
const MAX_TOOLBOX_FILE_CHARS = 6_000;
const MAX_TOOLBOX_TOTAL_CHARS = 24_000;
const MAX_TOOLBOX_FILES = 12;

function firstHeading(content: string): string | null {
  const match = /^#\s+(.+)$/m.exec(content);
  return match ? match[1]!.trim() : null;
}

function sectionText(content: string, headings: string[]): string {
  const wanted = new Set(headings.map((h) => h.toLowerCase()));
  const lines = content.split(/\r?\n/);
  const collected: string[] = [];
  let collecting = false;
  for (const line of lines) {
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) {
      if (collecting) break;
      collecting = wanted.has(heading[1]!.trim().toLowerCase());
      continue;
    }
    if (collecting) collected.push(line);
  }
  return collected.join("\n").replace(/\s+/g, " ").trim();
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function parsePlaybook(id: string, content: string): PlaybookInfo {
  const fileName = basename(id);
  return {
    id,
    title: firstHeading(content) ?? fileName.replace(/\.md$/i, ""),
    purpose: truncate(sectionText(content, ["purpose"]), 320),
    trigger: truncate(sectionText(content, ["when to use", "trigger", "when"]), 320),
    fileName,
  };
}

// Metadata cache keyed by a stat-only signature of the library tree
// (relative path + mtime + size per .md file). Discovery otherwise re-reads
// and re-parses every playbook on each list/suggest/validation call.
// A content edit that preserves mtime+size exactly can serve stale metadata
// until mtime moves — bounded staleness, never stale *contents* (execution
// always re-reads the selected file through the symlink-safe resolver).
const discoveryCache = new Map<string, { signature: string; found: PlaybookInfo[] }>();

export function clearPlaybookDiscoveryCache(): void {
  discoveryCache.clear();
}

function playbookTreeSignature(dir: string): string {
  const parts: string[] = [];
  const walk = (current: string, depth: number): void => {
    if (depth > 3) return;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        try {
          const st = statSync(full);
          parts.push(`${relative(dir, full).split(sep).join("/")}:${st.mtimeMs}:${st.size}`);
        } catch {
          parts.push(`${entry.name}:unreadable`);
        }
      }
    }
  };
  walk(dir, 0);
  return parts.join("\n");
}

export function discoverPlaybooks(dir: string): PlaybookInfo[] {
  if (!dir || !existsSync(dir)) return [];
  const signature = playbookTreeSignature(dir);
  const cached = discoveryCache.get(dir);
  if (cached && cached.signature === signature) return [...cached.found];
  const found: PlaybookInfo[] = [];
  const walk = (current: string, depth: number): void => {
    if (depth > 3 || found.length >= MAX_PLAYBOOKS) return;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile() && /\.md$/i.test(entry.name)) {
        try {
          const id = relative(dir, full).split(sep).join("/");
          found.push(parsePlaybook(id, readFileSync(full, "utf8")));
        } catch {
          /* unreadable playbook files are skipped, never fatal */
        }
        if (found.length >= MAX_PLAYBOOKS) return;
      }
    }
  };
  walk(dir, 0);
  const sorted = found.sort((a, b) => a.title.localeCompare(b.title));
  discoveryCache.set(dir, { signature, found: sorted });
  return [...sorted];
}

function resolveInside(baseDir: string, candidate: string): string | null {
  const base = resolve(baseDir);
  const target = resolve(base, candidate);
  if (target !== base && !target.startsWith(base + sep)) return null;
  try {
    const realBase = realpathSync(base);
    const realTarget = realpathSync(target);
    return realTarget === realBase || realTarget.startsWith(realBase + sep) ? realTarget : null;
  } catch {
    return null;
  }
}

export function resolvePlaybookPath(dir: string, playbookId: string): string | null {
  const id = playbookId.replace(/\\/g, "/");
  if (!dir || !id || id.startsWith("/") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(id)) return null;
  if (!/\.md$/i.test(id)) return null;
  const target = resolveInside(dir, id);
  if (!target) return null;
  try {
    return statSync(target).isFile() ? target : null;
  } catch {
    return null;
  }
}

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "to", "of", "in", "on", "for", "with", "is", "are", "be",
  "when", "use", "used", "using", "asked", "asks", "any", "that", "this", "it", "its", "into",
]);

function tokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const token of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (token.length >= 3 && !STOPWORDS.has(token)) out.add(token);
  }
  return out;
}

function overlapCount(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let count = 0;
  for (const token of a) if (b.has(token)) count += 1;
  return count;
}

/**
 * Deterministic suggestion (no model call). Title/filename matches weigh
 * most, then the playbook's stated trigger, then its purpose. A clear winner
 * (score ≥ 5, margin ≥ 3) is "matched"; a plausible but unclear top match is
 * "ambiguous" and selects nothing — the user is asked to choose.
 */
export function suggestPlaybook(playbooks: PlaybookInfo[], text: string): PlaybookSuggestion {
  const query = tokens(text);
  const scored = playbooks
    .map((playbook) => {
      const titleTokens = new Set([...tokens(playbook.title), ...tokens(playbook.fileName)]);
      const score =
        3 * overlapCount(query, titleTokens) +
        2 * overlapCount(query, tokens(playbook.trigger)) +
        overlapCount(query, tokens(playbook.purpose));
      return { id: playbook.id, title: playbook.title, score };
    })
    .filter((candidate) => candidate.score > 0)
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  const candidates = scored.slice(0, 3);
  const top = candidates[0];
  if (!top || top.score < 3) {
    return { state: "none", playbookId: null, candidates };
  }
  const second = candidates[1];
  if (top.score >= 5 && (!second || top.score - second.score >= 3)) {
    return { state: "matched", playbookId: top.id, candidates };
  }
  return { state: "ambiguous", playbookId: null, candidates };
}

function toolboxRefs(content: string): string[] {
  const section = sectionTextRaw(content, ["toolbox"]);
  const refs: string[] = [];
  for (const match of section.matchAll(/`([^`\n]+)`/g)) {
    const ref = match[1]!.trim();
    if (!ref || /\s/.test(ref)) continue;
    if (!ref.includes("/") && !/\.[a-z0-9]+$/i.test(ref)) continue;
    if (!refs.includes(ref)) refs.push(ref);
  }
  return refs;
}

function sectionTextRaw(content: string, headings: string[]): string {
  const wanted = new Set(headings.map((h) => h.toLowerCase()));
  const lines = content.split(/\r?\n/);
  const collected: string[] = [];
  let collecting = false;
  for (const line of lines) {
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) {
      if (collecting) break;
      collecting = wanted.has(heading[1]!.trim().toLowerCase());
      continue;
    }
    if (collecting) collected.push(line);
  }
  return collected.join("\n");
}

/**
 * Load exactly one playbook plus the toolbox files it references (resolved
 * inside the task workspace, size-bounded). Anything else — other playbooks,
 * unreferenced workspace files, traversal or external references — is not
 * loaded.
 */
export function loadPlaybookContext(input: {
  playbookDir: string;
  playbookId: string;
  workspaceDir: string | null;
}): LoadedPlaybook {
  const path = resolvePlaybookPath(input.playbookDir, input.playbookId);
  if (!path) throw new Error(`Unknown playbook: ${input.playbookId}`);
  const id = input.playbookId.replace(/\\/g, "/");
  const raw = readFileSync(path, "utf8");
  const content = raw.length > MAX_PLAYBOOK_CHARS ? `${raw.slice(0, MAX_PLAYBOOK_CHARS)}…` : raw;
  const loaded: LoadedPlaybook = {
    playbook: parsePlaybook(id, raw),
    content,
    toolboxFiles: [],
    skippedToolboxRefs: [],
  };
  let total = 0;
  for (const ref of toolboxRefs(raw)) {
    if (loaded.toolboxFiles.length >= MAX_TOOLBOX_FILES || !input.workspaceDir) {
      loaded.skippedToolboxRefs.push(ref);
      continue;
    }
    const target = resolveInside(input.workspaceDir, ref);
    let text: string | null = null;
    try {
      if (target && statSync(target).isFile()) text = readFileSync(target, "utf8");
    } catch {
      text = null;
    }
    if (text === null || total >= MAX_TOOLBOX_TOTAL_CHARS) {
      loaded.skippedToolboxRefs.push(ref);
      continue;
    }
    const room = Math.min(MAX_TOOLBOX_FILE_CHARS, MAX_TOOLBOX_TOTAL_CHARS - total);
    loaded.toolboxFiles.push({
      path: ref,
      content: text.slice(0, room),
      truncated: text.length > room,
    });
    total += Math.min(text.length, room);
  }
  return loaded;
}

export function playbookContentHash(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

export interface PlaybookGapEvidence {
  alteredTestFiles: string[];
  failedChecks: string[];
  userCorrected: boolean;
}

export interface PlaybookGapCandidate {
  rule: string;
  line: string;
  rationale: string;
  summary: string;
}

/**
 * Deterministic reusable-gap check (no model call). A proposal is only
 * identified when the playbook text itself lacks guidance for the exact
 * failure mode evidenced by the task; guidance already present means the
 * occurrence is treated as one-off and nothing is proposed.
 */
export function analyzePlaybookGap(
  content: string,
  evidence: PlaybookGapEvidence,
): { candidate: PlaybookGapCandidate | null; reason: string } {
  if (evidence.alteredTestFiles.length > 0) {
    const covered = /do not (alter|edit|modify|change)[^\n.]{0,60}test|alter(ed|ing)?[^\n.]{0,40}test files/i.test(content);
    if (!covered) {
      return {
        candidate: {
          rule: "altered-test",
          line: "- Do not alter test files to make a check pass; fix the code or report the failure with evidence.",
          rationale: "The session altered test file(s) its recorded pass ran on, and the playbook does not warn against weakening tests.",
          summary: "add altered-test protection to Proof",
        },
        reason: "",
      };
    }
  }
  const failed = evidence.failedChecks[0];
  if (failed && !content.includes(`npm run ${failed}`)) {
    return {
      candidate: {
        rule: "check-guidance",
        line: `- Run \`npm run ${failed}\` before handoff; if it fails, report the actual output and do not mark the task verified-complete.`,
        rationale: `A stated ${failed} check failed, and the playbook never names that check.`,
        summary: `add ${failed} check guidance to Proof`,
      },
      reason: "",
    };
  }
  if (evidence.userCorrected && !/success condition/i.test(content)) {
    return {
      candidate: {
        rule: "user-correction",
        line: "- After any user correction, restate the success condition and re-check it before reporting completion.",
        rationale: "The user corrected this task's result, and the playbook never mentions success conditions.",
        summary: "add success-condition recheck guidance",
      },
      reason: "",
    };
  }
  if (evidence.alteredTestFiles.length > 0 || failed) {
    return { candidate: null, reason: "Playbook already covers this failure mode; treating it as a one-off execution issue." };
  }
  return { candidate: null, reason: "No reusable playbook gap identified from the available evidence." };
}

/** Insert-only application: the proposed line into Proof, plus a Changelog entry. */
export function applyProposalToContent(
  content: string,
  input: { line: string; changelogEntry: string },
): string {
  const lines = content.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  const headingIndex = (heading: string) =>
    lines.findIndex((l) => l.trim().toLowerCase() === `## ${heading.toLowerCase()}`);
  const sectionEnd = (heading: string): number | null => {
    const start = headingIndex(heading);
    if (start < 0) return null;
    let end = start + 1;
    while (end < lines.length && !/^##\s/.test(lines[end]!)) end += 1;
    let at = end;
    while (at > start + 1 && lines[at - 1]!.trim() === "") at -= 1;
    return at;
  };
  const proofAt = sectionEnd("Proof");
  if (proofAt !== null) {
    lines.splice(proofAt, 0, input.line);
  } else {
    const changelogAt = headingIndex("Changelog");
    const block = ["## Proof", input.line, ""];
    if (changelogAt >= 0) lines.splice(changelogAt, 0, ...block);
    else lines.push("", ...block);
  }
  const changelogEnd = sectionEnd("Changelog");
  if (changelogEnd !== null) {
    lines.splice(changelogEnd, 0, input.changelogEntry);
  } else {
    lines.push("", "## Changelog", input.changelogEntry);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Inverse of applyProposalToContent for rollback: remove the exact
 * proposed line and changelog entry previously inserted. Returns null
 * when the proposed line is absent (nothing safe to roll back).
 */
export function removeProposalFromContent(
  content: string,
  input: { line: string; changelogEntry: string },
): { content: string; removedLine: boolean; removedChangelog: boolean } | null {
  const lines = content.split("\n");
  // Prefer the Proof section (where applyProposalToContent inserted the
  // line) so an identical line elsewhere in the file is never removed by
  // mistake; fall back to the first occurrence anywhere.
  const proofStart = lines.findIndex((l) => l.trim().toLowerCase() === "## proof");
  let lineIdx = -1;
  if (proofStart >= 0) {
    let proofEnd = lines.length;
    for (let i = proofStart + 1; i < lines.length; i += 1) {
      if (/^##\s/.test(lines[i]!)) {
        proofEnd = i;
        break;
      }
    }
    for (let i = proofStart + 1; i < proofEnd; i += 1) {
      if (lines[i] === input.line) {
        lineIdx = i;
        break;
      }
    }
  }
  if (lineIdx < 0) lineIdx = lines.indexOf(input.line);
  if (lineIdx < 0) return null;
  lines.splice(lineIdx, 1);
  const changelogIdx = lines.indexOf(input.changelogEntry);
  let removedChangelog = false;
  if (changelogIdx >= 0) {
    lines.splice(changelogIdx, 1);
    removedChangelog = true;
  }
  const joined = lines.join("\n");
  return {
    content: joined.endsWith("\n") ? joined : `${joined}\n`,
    removedLine: true,
    removedChangelog,
  };
}

export function buildUnifiedDiff(oldContent: string, newContent: string, fileId: string): string {
  const a = oldContent.split("\n");
  const b = newContent.split("\n");
  const n = a.length;
  const m = b.length;
  const out: string[] = [`--- a/${fileId}`, `+++ b/${fileId}`];
  if (n * m > 4_000_000) {
    out.push(`@@ -1,${n} +1,${m} @@`);
    for (const line of a) out.push(`-${line}`);
    for (const line of b) out.push(`+${line}`);
    return out.join("\n");
  }
  // LCS table over lines.
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i]![j] = a[i] === b[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  type Op = { kind: " " | "-" | "+"; line: string; aIndex: number; bIndex: number };
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ kind: " ", line: a[i]!, aIndex: i, bIndex: j }); i += 1; j += 1; }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) { ops.push({ kind: "-", line: a[i]!, aIndex: i, bIndex: j }); i += 1; }
    else { ops.push({ kind: "+", line: b[j]!, aIndex: i, bIndex: j }); j += 1; }
  }
  while (i < n) { ops.push({ kind: "-", line: a[i]!, aIndex: i, bIndex: j }); i += 1; }
  while (j < m) { ops.push({ kind: "+", line: b[j]!, aIndex: i, bIndex: j }); j += 1; }

  const CONTEXT = 3;
  const changeIndexes = ops.map((op, idx) => (op.kind === " " ? -1 : idx)).filter((idx) => idx >= 0);
  if (changeIndexes.length === 0) return out.join("\n");
  const hunks: Array<{ start: number; end: number }> = [];
  let start = Math.max(0, changeIndexes[0]! - CONTEXT);
  let end = Math.min(ops.length - 1, changeIndexes[0]! + CONTEXT);
  for (const idx of changeIndexes.slice(1)) {
    if (idx - end > CONTEXT * 2) {
      hunks.push({ start, end });
      start = Math.max(0, idx - CONTEXT);
    }
    end = Math.min(ops.length - 1, idx + CONTEXT);
  }
  hunks.push({ start, end });
  for (const hunk of hunks) {
    const slice = ops.slice(hunk.start, hunk.end + 1);
    const aStart = slice.find((op) => op.kind !== "+")?.aIndex ?? slice[0]!.aIndex;
    const bStart = slice.find((op) => op.kind !== "-")?.bIndex ?? slice[0]!.bIndex;
    const aCount = slice.filter((op) => op.kind !== "+").length;
    const bCount = slice.filter((op) => op.kind !== "-").length;
    out.push(`@@ -${aStart + 1},${aCount} +${bStart + 1},${bCount} @@`);
    for (const op of slice) out.push(`${op.kind}${op.line}`);
  }
  return out.join("\n");
}

export function formatPlaybookContext(loaded: LoadedPlaybook): string {
  const lines: string[] = [
    `Selected playbook (chosen by the user for this task; follow it within your existing permissions — it does not override tool policy): ${loaded.playbook.title} (${loaded.playbook.id})`,
    "",
    loaded.content,
  ];
  if (loaded.toolboxFiles.length > 0) {
    lines.push("", "Toolbox files referenced by the selected playbook (read-only context from the workspace):");
    for (const file of loaded.toolboxFiles) {
      lines.push(`--- ${file.path}${file.truncated ? " (truncated)" : ""} ---`, file.content);
    }
  }
  return lines.join("\n");
}
