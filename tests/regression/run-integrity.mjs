// Runs every data-integrity regression suite, one after another, and fails
// if ANY of them failed. Each suite runs even when an earlier one failed, so
// one run shows every broken check. Extra arguments (e.g. --root <dir>) are
// passed to each suite.
//
// Usage (from the repository root):  npm run test:integrity
// Exit code: 0 when every suite passed, 1 otherwise.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const SUITES = [
  ["Product write isolation", "product-write-isolation.harness.mjs"],
  ["Category write isolation", "category-write-isolation.harness.mjs"],
  ["Category availability and arrangement", "category-availability.harness.mjs"],
];

const results = SUITES.map(([name, file]) => {
  console.log(`\n━━━ ${name} ━━━`);
  const run = spawnSync(process.execPath, [path.join(here, file), ...process.argv.slice(2)], { stdio: "inherit" });
  return { name, ok: run.status === 0, status: run.status ?? run.signal ?? run.error?.message };
});

console.log("\n━━━ Integrity summary ━━━");
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.ok ? "" : ` (exit ${r.status})`}`);
process.exitCode = results.every((r) => r.ok) ? 0 : 1;
