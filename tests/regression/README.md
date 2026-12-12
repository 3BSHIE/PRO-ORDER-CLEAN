# Data-integrity regression suites

Two suites that protect how PRO-ORDER **writes** its menu to storage. They
exist because the read side normalizes and sorts data for screens, and
several writers once saved that normalized view back, quietly rewriting
records nobody had touched.

| Suite | File | Protects |
|---|---|---|
| Product write isolation (Phase 126.1e) | `product-write-isolation.harness.mjs` | `createMenuItem`, `updateMenuItem`, `deleteMenuItem` and the availability toggles |
| Category write isolation (Phase 126.2, 126.2a) | `category-write-isolation.harness.mjs` | `createCategory`, `updateCategory`, `deleteCategory`, `checkCategoryDelete`, `reorderCategories`, `moveCategory`, `setCategoryVisible`, Special Category rules |

## Running

From the repository root, after `npm install`:

```bash
npm run test:products     # product suite only
npm run test:categories   # category suite only
npm run test:integrity    # both suites; fails if either fails
```

`test:integrity` runs every suite even after one fails, then prints a
summary, so one run shows every broken check.

Each suite can also be run directly. Both accept two options:

```bash
node tests/regression/category-write-isolation.harness.mjs [--root <dir>] [--outcomes <file>]
```

- `--root <dir>` runs the suite against another copy of the source tree
  instead of this checkout. Example: extract an older commit with
  `git archive <commit> src | tar -x -C <dir>` and confirm the suite still
  detects the defect that commit had. Without `--root` the suite always
  tests the source currently checked out.
- `--outcomes <file>` also writes the recorded return values as JSON, to
  compare return shapes before and after a change.

Requirements: Node 20 or newer. No test framework and no extra dependency.
The suites import the real `src/lib/menuData.js` (and the real modules it
imports) as plain ES modules. Nothing is transpiled, mocked or copied.

## Isolation

- Storage is an in-memory `localStorage` stand-in, installed before the
  source is imported. No browser, no browser profile and no real restaurant
  data is ever read or written.
- Fixtures are fixed records declared inside each suite. They use test
  restaurant slugs (`qa-…`) and deliberately mix old and current record
  shapes: legacy string names, missing optional fields, unknown extra
  fields, Arabic-only and English-only names, ids out of display order.
- Nothing is written to disk unless `--outcomes` is given.

## Results and failures

Every check prints `PASS` or `FAIL` under its scenario heading. A failing
check also prints the evidence, usually the exact fields that changed. The
last line is the total, followed by the list of failed checks.

Exit code: `0` when every check passes, `1` when any check fails, `2` when
the suite cannot start (wrong `--root`, Node too old).

Expected baseline:

| Suite | Scenarios | Checks |
|---|---|---|
| Product write isolation | 11 | 149 / 149 |
| Category write isolation | 49 | 345 / 345 |

## How the comparisons work

Records are compared as **raw stored JSON**, per record, with
`JSON.stringify`. Never normalize either side before comparing: normalizing
both sides hides exactly the rewrite these suites exist to catch. A typical
check reads the raw stored list before and after one operation and asserts
that:

- the target record changed only in the fields the operation legitimately
  changes;
- every other record is byte-identical and keeps its position;
- no other storage key was written (other restaurants, products, labels,
  orders);
- exactly one change event fired, or none when the operation was refused.

## When to run them

Run `npm run test:integrity` before committing any change that touches:

- product or category persistence (`src/lib/menuData.js`);
- normalization of products or categories on read;
- ordering (`sortOrder`, reorder, move);
- storage keys, seeding, or how unreadable storage is handled;
- the Admin product or category screens' save, delete or reorder paths.

## Adding a scenario

1. Add a `section("…")` block in the relevant suite, next to related
   scenarios. Use a short, unique prefix (e.g. `RV16`) so failures are easy
   to find.
2. Start from a known state with `reset(...)`, or a variation of the shared
   fixtures. Never rely on state left behind by another scenario.
3. Capture the raw stored data before the operation (`dump()` in both
   suites; `rawCats(A)` / `storedCats(A)` or `raw()` / `stored()` for one
   list), perform one operation, and capture it again.
4. Assert on raw data with the suite's existing helpers instead of writing
   new comparison logic: `assertUntouched` and `assertNoWrite` in both
   suites; `assertOneEvent` and `assertNothingElseWritten` in the category
   suite; `assertOtherRestaurantAndOrders` in the product suite.
5. When the scenario guards against a specific defect, confirm it fails
   against a source tree that still has that defect (`--root`), then passes
   against the fix. Never weaken or delete an existing check to make a new
   change pass. If a check is genuinely wrong, fix it and explain why in
   the commit.
6. Update the expected baseline in this file.

## Limitations

- These suites test the persistence layer in Node. They do not render
  screens, so what the Admin interface displays (toasts, dialog text) still
  needs a browser check.
- The `localStorage` stand-in follows the Web Storage interface but is not
  a browser. Quota limits and cross-tab `storage` events are not simulated.
- One restaurant pair and one fixed fixture set per suite. They cover the
  record shapes known today; a new record shape needs a new fixture.
