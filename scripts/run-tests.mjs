import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Cross-platform test runner: enumerates compiled *.test.js files under
 * dist/test and passes them explicitly to `node --test`.
 *
 * Passing the directory (`node --test dist/test`) only discovers files on
 * Node 26; on Node 22/24 it fails with "Cannot find module '.../dist/test'"
 * (observed in GitHub Actions on Ubuntu and Windows). Explicit file lists
 * work identically on Node 22, 24 and 26, on Windows and Ubuntu, with no
 * shell glob expansion involved.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const testDir = join(root, "dist", "test");

function collect(dir) {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) return collect(full);
      return entry.isFile() && entry.name.endsWith(".test.js") ? [full] : [];
    })
    .sort();
}

let files;
try {
  files = collect(testDir);
} catch {
  console.error(`Compiled test directory not found: ${testDir} — run "npm run build" first.`);
  process.exit(1);
}
if (files.length === 0) {
  console.error(`No compiled test files (*.test.js) found under ${testDir} — run "npm run build" first.`);
  process.exit(1);
}

const result = spawnSync(process.execPath, ["--test", ...files], {
  cwd: root,
  stdio: "inherit",
});
process.exit(result.status ?? 1);
