# Data-integrity regression suites

Three suites that protect how PRO-ORDER **writes** its menu to storage and
how it decides, from that data, what a category's availability is. The first
two exist because the read side normalizes and sorts data for screens, and
several writers once saved that normalized view back, quietly rewriting
records nobody had touched. The third (Phase 127.0) guards the single
category availability control, the Temporary Schedule Override, and the
Categories grid's drag-and-drop and Special slot payloads.

| Suite | File | Protects |
|---|---|---|
| Product write isolation (Phase 126.1e) | `product-write-isolation.harness.mjs` | `createMenuItem`, `updateMenuItem`, `deleteMenuItem` and the availability toggles |
| Category write isolation (Phase 126.2, 126.2a, 127.1) | `category-write-isolation.harness.mjs` | `createCategory`, `updateCategory`, `deleteCategory`, `checkCategoryDelete`, `reorderCategories`, `moveCategory`, `setCategoryVisible`, Special Category rules, and (127.1) `describeCategoryDelete`: the Delete Category dialog offers Delete only when deleting is possible |
| Category availability and arrangement (Phase 127.0) | `category-availability.harness.mjs` | the shared evaluator in `categoryVisibility.js` (catalog → manual → override → schedule, boundaries, overnight, timezones, DST, expiry), `changeCategoryAvailability` (Scenarios A, B, C; Admin vs Cashier), schedule edits ending an override, `arrangeCategories`, the grid payload builders in `categoryArrangement.js`, and the Phase 127.0 Category Editor payload |

## Running

From the repository root, after `npm install`:

```bash
npm run test:products       # product suite only
npm run test:categories     # category suite only
npm run test:availability   # availability / arrangement suite only
npm run test:integrity      # every suite; fails if any fails
npm run test:feedback       # Phase 128 Feedback management (read-only helpers)
npm run test:tables         # Phase 129 Tables and QR access
npm run test:reservations   # Phase 129.3 staff table reservations
npm run test:settings       # Phase 130.0 restaurant settings persistence
```

`test:feedback` (Phase 128, `feedback-management.harness.mjs`) is separate
from the three write-integrity suites: it protects the Admin Feedback
screen's pure helpers — the period windows (local calendar days, inclusive,
midnight, month/year rollover, a DST change, reversed / invalid / empty
custom ranges), the exact rating and comment filters, both sorts, the
summary of the visible set — and `findFeedbackOrder`, which matches an order
by exact id AND the current restaurant (other restaurant, missing,
ambiguous, corrupt and unreadable stores) and never exposes QR tokens,
identity keys or session details. It runs in `Europe/London` so a DST change
is crossed. Nothing it reads is written back.

`test:settings` (Phase 130.0, `settings.harness.mjs`) is separate from the
integrity runner. It imports the real settings stores (`settingsData.js`,
`kitchenAlertData.js`, `staffCallAlertData.js`), `alertPurposes.js`,
`permissions.js` and the Phase 130.0 `checkedStorage.js` / `settingsSave.js`
into Node with an in-memory `localStorage`, and protects:

- checked reads: missing (defaults shown, nothing seeded), readable (sparse
  legacy records normalised exactly as before: hours, JOD, coerced default
  language, `displayNameSet`, unknown fields visible) and unavailable
  (storage throws, malformed JSON, arrays, numbers, another restaurant's
  record) for all three stores, with stored bytes unchanged;
- the legacy write paths no longer lie: a thrown or unverified `setItem`
  returns no would-be record, sends no change event, and an unreadable
  record is never overwritten from fallback defaults;
- patch writes: only edited fields, unknown fields and other keys kept, a
  no-op writes nothing, a newer unrelated edit from another tab survives, a
  stale conflicting edit is refused, `displayNameSet` intent, legacy hours
  left untouched unless edited, overnight / 24h hours, restaurant isolation;
- one Save across three keys: preflight refuses before any write
  (unreadable store, conflict, final duplicate sound — paired swaps allowed),
  failed vs partial outcomes reported per store with verified records,
  guarded rollback of a lone kitchen write (refused if another write landed
  in between), retry, alert-only saves never touching the settings key, and
  Customer Assistance never written by Save;
- image references: only this session's unreferenced uploads are released,
  never a committed or still-drafted one, never on an unknown outcome;
- validation: edited phone / e-mail / image URLs refuse, unchanged legacy
  values are flagged without blocking, Google / language / HEX / sound rules
  unchanged, error → section mapping and section order; Admin-only
  `SETTINGS_MANAGE`.

Pointed at the 2c57b37 baseline with `--root` it reports the defects this
phase fixed (20 failures: silent write failures, seeding on read, overwriting unreadable data
and the missing checked boundary).

`test:reservations` (Phase 129.3, `reservations.harness.mjs`) is separate
from the integrity runner too. It imports the real reservation modules
(`reservationTime.js`, `reservationStore.js`, `reservationData.js`,
`reservationFilters.js`), `tableData.js` and `permissions.js`, and protects:

- restaurant-time conversion in named zones (Amman, London, New York,
  Tokyo): midnight, month and year boundaries, a 23-hour day, and refusal of
  nonexistent and ambiguous local times — independent of the process zone;
- read states: a missing key is an empty list (no demo seed); malformed,
  foreign, invalid or duplicated records make the store unavailable, never
  "no bookings", and are never rewritten;
- validation (guest, party size with no capacity model, phone keeping `+`
  and leading zeros, notes, tables, time span);
- create / edit / status: snapshots, revisions and stale edits, a no-op
  writes nothing, unknown fields survive, closed records are read-only, the
  only transitions are confirmed → arrived / cancelled / noShow and
  arrived → completed, and there is no delete;
- conflicts on half-open intervals: adjacency allowed, all-or-nothing across
  tables, terminal records never block, across midnight, no contact details
  in a conflict;
- the eight booking filters, AND with search and QR access, unique counts,
  history of deleted tables;
- `deleteTable` refusing a table with a live confirmed or arrived booking,
  or when reservations cannot be read, re-checked at delete time, with no
  cascade;
- isolation: reservation writes change only `pro_order_reservations:<slug>`;
  table edits, deactivation, QR regeneration and reorder never change a
  booking; another restaurant is never touched;
- permissions: `tableReservations.manage` for Admin and Cashier only, the
  shared Tables page, and every other permission and page identical to
  0e92c86.

A mutation run (delete guard removed, adjacency counted as overlap, stale
check removed) fails 15 checks, so the suite does detect those defects.

Phase 129.4 added scenario RS12:

- strict calendar ISO instants (no Feb 30, no hour 24, a real leap day
  accepted) for times and stored stamps;
- strict `tableSnapshots`: a non-array, `null` entries, an unknown,
  duplicated or missing id, or a wrongly typed number or name make the store
  unavailable instead of crashing the screen, with no repair or write;
- the toolbar stays reachable when readable history exists with no live
  tables (`showReservationControls`);
- status confirmations bound to `{id, next, expectedRevision}` at request
  time (`statusRequest` / `applyStatusRequest`): a newer revision, a missing
  revision, an unreadable store or a missing record is refused and writes
  nothing;
- guest-name search for the selected day: normalisation, Arabic names,
  multi-table bookings, booking-filter eligibility, other days and other
  restaurants excluded, unique counts, no writes;
- linked-table labels, durations and editor availability (free / conflict /
  unknown, never "free" when the schedule or store is invalid).

Run against the 836676a sources, the new suite fails 22 checks, all in
RS12.

Phase 129.5 added scenario RS13 (`src/lib/reservationSchedule.js` plus the
new helpers in `reservationFilters.js`):

- the duration presets (60 / 90 / 120 / 180, default 90) and the derived
  end: exact elapsed minutes, a late booking ending the next day, a DST
  gap refused as nonexistent, an overlap refused as ambiguous, real
  elapsed time across a clock change;
- legacy lengths: a stored 75-minute booking is offered 75 as an extra
  choice, never snapped; an unchanged schedule resubmits the stored
  instants byte-for-byte (seconds, and a start inside a DST overlap);
- preview = submission: the interval that marks a table booked is the one
  the save refuses (nothing written), adjacency stays free;
- the filter badge count, the default view Reset returns to, and bounded
  card previews (two, chronological, matches first, guest hits never
  hidden), all read-only;
- edit-session identity: unreadable → unavailable, gone → missing, newer
  revision → stale, only the same revision saves; the data layer refuses
  the first three without writing, and a missing record never becomes a
  new booking.

Run against the a09ff13 sources, RS13 fails (the module and helpers do not
exist there) while RS1–RS12 still pass 293 / 293.

Phase 129.5a added scenarios RS14 and RS15:

- RS14 — every booking save re-checks each selected table id against the
  restaurant's latest stored tables, including unchanged-assignment,
  time-only, notes-only and no-op saves. A deleted, duplicated (ambiguous)
  or foreign-restaurant table id, or an unreadable tables store, is refused
  with the existing reason (`unknown_tables`, `ambiguous_tables`,
  `tables_unavailable`) and the stored reservations stay byte-identical.
  Valid saves keep their snapshots (refreshed only on a real reassignment);
  stale, read-only and conflict refusals, create, history and status
  changes behave as before;
- RS15 — the picker helpers: 12-hour clock parts ↔ the 24-hour key for all
  1,440 minutes (12 AM, 12 PM, 11:59 PM), exact minutes kept beside the
  five-minute steps, invalid parts refused, localized wall time and AM/PM
  names in English and Arabic.

Run against the 330d1e8 sources with the RS14 checks added, the suite
fails 12 checks, all in RS14 (the deleted-table and unreadable-store
saves were accepted); RS1–RS13 still pass.

`test:tables` (Phase 129, `table-access.harness.mjs`) is also separate from
the integrity runner. It protects `src/lib/tableData.js`:

- reads never write (first-use seeding only); an empty list stays empty;
  unreadable or malformed storage is never overwritten and refuses every
  write;
- `createTable`, `updateTable`, `regenerateQrToken`, `deleteTable` and
  `reorderTables` change only their target record and only allowed fields,
  preserve unknown fields and raw positions, report honest failure reasons
  (including a full store), and a no-op writes nothing;
- the next suggested table number, two-restaurant scoping, and the Staff
  Ordering order following `sortOrder`;
- customer access is QR-only. Retired NFC tokens (seed `table-N-nfc`,
  generated `nfc-…`, or any stored `nfcToken`) are refused on the direct
  link and in an existing session, including a session that held a rotated
  NFC token. A guest seated through a QR keeps their session after the QR is
  regenerated (Phase 93.1), but only with positive QR provenance, and a new
  guest on the old link is refused. Unreadable storage authorises nothing.
- Phase 129.1: a token that two stored tables both carry as their current QR
  is ambiguous, not rotated away — it is refused directly and an old session
  naming either table is never rescued (all-active and mixed active state).
  Those session-aware checks fail on `4605471` and pass now.

Its NFC scenarios were confirmed against the Phase 128.1 tree with `--root`:
they fail there (NFC links and NFC sessions were accepted) and pass now.

`test:integrity` runs every suite even after one fails, then prints a
summary, so one run shows every broken check.

Each suite can also be run directly. All accept two options:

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
- Storage can be made full. The availability suite's stand-in has a `full`
  flag: reads still work and every `setItem` throws a quota error, the way a
  browser does when storage is exhausted. Section `WF` uses it to check that
  every category write reports `write_failed` (or, for the editor's create
  and update, returns no saved category) and leaves storage byte-identical,
  so the Admin screen can say the change was not saved instead of
  announcing a success.
- Clocks are fixed. The availability suite never waits for real time: every
  verdict is computed at an explicit instant, and the process runs in a
  device timezone (`Pacific/Kiritimati`, UTC+14) deliberately far from the
  restaurant's (`Asia/Amman`), so any accidental use of device time fails a
  check.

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
| Category write isolation | 52 | 386 / 386 |
| Category availability and arrangement | 39 | 356 / 356 |
| Tables and QR access (`test:tables`) | 13 | 169 / 169 |
| Table reservations (`test:reservations`) | 15 | 389 / 389 |
| Restaurant settings (`test:settings`) | 7 | 131 / 131 |

Phase 127.0 changed one category check, transparently: `C2` asserted that a
blank emoji defaulted to "🍽️". The owner discontinued category emoji, so
`createCategory` no longer invents one; `C2` now asserts that none is
invented, and a new `C1` check asserts that an emoji passed explicitly by a
legacy caller is still stored as given. The comment at `C2` records this.

Phase 127.1 added three category scenarios and changed none: `DP1`–`DP3`
check that the Delete Category dialog's view, built from the real
`checkCategoryDelete()` answer, offers Delete only for a deletable category
(not for one with products, a missing one, unreadable or inaccessible
storage, or any answer it does not recognise), that opening the dialog
writes nothing, and that a category which gains a product while the dialog
is open is still refused by `deleteCategory()` with nothing written.
(49 / 346 → 52 / 386.)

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
   suite; `assertOtherRestaurantAndOrders` in the product suite; `press`,
   `assertOthersUntouched` and `assertNothingElse` in the availability
   suite.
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
