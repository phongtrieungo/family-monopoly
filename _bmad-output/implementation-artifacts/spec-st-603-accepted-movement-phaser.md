---
title: 'ST-603 · Accepted movement in the Phaser table'
type: 'feature'
created: '2026-11-18'
status: 'done'
route: 'dispatch'
baseline_commit: '2c3234e864e83b32544a023953b216b7cb889a49'
review_loop_iteration: 0
context:
  - '{project-root}/specs/epics/EPIC-006.md'
  - '{project-root}/specs/features/phaser-table.feature'
  - '{project-root}/specs/ui-ux.md'
  - '{project-root}/_bmad-output/implementation-artifacts/spec-6-602-local-phaser-table.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The local Phaser table can animate a simple dice roll, but its current inferred route cannot faithfully present backward card movement or chained movement. Players should be able to follow accepted movement and understand its landing without presentation changing the match.

**Approach:** Record explicit route facts with accepted movement events, consume only complete newly accepted routes in the Phaser projection, and otherwise reconcile to the snapshot. Preserve route details and outcomes in readable text, with motion skippable and optional.

**Boundaries & Constraints**

**Always:** The reducer remains authoritative. Route facts are emitted as part of the accepted command result and persisted in its revision history. A complete route lists traversed cells in order and its final cell must equal the accepted snapshot position. New routes animate once; missing or malformed route history, refresh, duplicate delivery, a history gap or superseding state snaps to the accepted position. Existing saved matches need no migration: rows without route facts remain readable and never invent a route. Legal actions remain usable during motion; Skip, reduced motion, resize and teardown reconcile presentation only. Keep event ordering and requirement/scenario IDs.

**Never:** Send commands from animation callbacks, infer intermediate cells from card names or final positions, replay historical routes, change rules, or gate a decision on animation completion.

**I/O & Edge-Case Matrix**

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Chained movement | One accepted roll followed by a card move in the same revision | Ordered route segments render in event order; final token cell matches snapshot | If any segment is absent or inconsistent, snap to snapshot |
| Legacy history | Accepted row contains Rolled/CardDrawn but no route facts | Show accepted dice, reason and landing text; token stays at snapshot | Do not infer a route |
| Superseding revision | Route animates as newer snapshot arrives | Cancel old route and show newest accepted position | Discard old completion callback |

</frozen-after-approval>

## Code Map

- `src/domain/vn-original-turn.js` -- `move`, `jail`, and queued `move` tasks are the authoritative movement boundary; add immutable route facts without changing transition rules.
- `src/rooms/service.js` -- `record` persists reducer events by revision; preserve existing event order and receipt behavior.
- `src/web/local.js` -- `syncNow` currently infers movement from `Rolled` and snapshot delta; replace inference with validated route facts while retaining accepted text, Skip state, duplicate/gap reconciliation and local save behavior.
- `src/web/local-board.js` -- `createBoardView` owns disposable Phaser tokens and current tween; adapt it to ordered route segments and keep rendering logic presentation-only.
- `test/vn-original-turn.test.js` and `test/local-play.test.js` -- reducer and client regression coverage; add deterministic route and legacy-history cases.
- `scripts/local-play-acceptance.js` -- browser fixtures for motion, Skip, refresh and Phaser state; add ST-603 route/recovery acceptance mode.
- `specs/features/phaser-table.feature` and `specs/ui-ux.md` -- preserve AC-43/44 and document route facts, legacy fallback and landing text.

## Tasks & Acceptance

**Execution:**
- [x] `src/domain/vn-original-turn.js` -- emit ordered movement facts for dice, each chained card move, and direct jail transfers -- the view must not reconstruct paths from rules or snapshots.
- [x] `src/web/local.js` -- validate a newly accepted row against the before/after snapshots and enqueue only complete routes -- stale, duplicate and incomplete history must settle immediately.
- [x] `src/web/local-board.js` -- render route segments cell by cell, preserve dice/landing display, and make route cancellation idempotent -- animation is bounded and never disables decisions.
- [x] `test/vn-original-turn.test.js`, `test/local-play.test.js`, `scripts/local-play-acceptance.js` -- cover forward wrap, backward movement, chained movement, failed jail roll, direct jail, duplicate, gap, refresh, resize, Skip and reduced motion -- prove accepted position and zero commands from presentation.
- [x] `specs/features/phaser-table.feature`, `specs/ui-ux.md` -- retain scenario IDs and describe the movement facts and legacy fallback -- keep acceptance traceable.

**Acceptance Criteria:**
- Given a complete newly accepted route, when motion is enabled, then each traversed cell appears in order and the token ends at the accepted position without issuing a command.
- Given missing route facts or a refresh, gap, duplicate or newer snapshot, when the view reconciles, then it shows the accepted position and keeps legal decisions usable.
- Given reduced motion or Skip, when movement is accepted, then the same dice, named landing, reason and accepted awards remain available in text.

## Implementation Notes

Review patches corrected deferred roll text, hidden-at-arrival motion, and active-route supersession. Browser assertions now compare actual Phaser token coordinates with expected cell centers and accepted occupant offsets. ST-203 direct-transfer expectations were updated.

## Spec Change Log

## Review Triage Log

review_risk: high — additive persisted movement events and presentation reconciliation affect recovery and public event contracts; all three review layers ran.

| Finding | Verdict / route | Evidence |
| --- | --- | --- |
| Correctness: deferred jail roll retains destination 10 | medium / patch | `lastRoll` changes only on Rolled; SettleDebt movement has no Rolled, so retained dice text names the old cell. Update destination from the accepted deferred route. |
| Edge: hidden-at-arrival starts movement | medium / patch | The visibility listener cancels existing motion, but the start guard lacks `document.hidden`. Add the guard. |
| Edge: superseding route animates again | medium / patch | `syncNow` supplies new motion regardless of an active old tween. Suppress motion when replacing an active route. |
| Verification: route trace does not prove token position | medium / patch | Browser checks consume renderer-written trace and authoritative snapshots; inspect actual Phaser object coordinates, including completed backward and cancelled routes. |
| Verification: ST-203 awaits direct-transfer animation | medium / patch | The existing jail fixture waits for animating=true, while direct transfers now reconcile statically. Correct the obsolete assertion. |

## Verification

**Commands:**
- `bun test` -- expected: all existing and new reducer/client route tests pass.
- `bun run build:web` -- expected: Phaser bundle builds successfully.
- `CHROME_BIN='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' bun scripts/local-play-acceptance.js --st-603` -- expected: browser route trace and recovery scenarios pass at desktop viewport.
- `git diff --check` -- expected: no whitespace errors.

## Design Notes

- Add a public accepted movement event carrying `seatId`, `fromPosition`, ordered traversed `positions`, `toPosition`, and a reason/source identifier. Direct jail transfer is distinct from a traversed route; a failed jail roll emits no movement fact. For chained movement, each accepted movement is its own ordered event in the same revision. Legacy rows lacking the event are not migrated and are never animated.
- Preserve the current bounded timing (120 ms per cell, clamped to 500–1800 ms) until a reviewed ST-601 contract supersedes it. Reduced motion snaps immediately. Name the final space and accepted reason in the existing turn details and announce the outcome once, never each cell.

## Verification Evidence

Final parent verification after review patches passed: `bun test` (71 pass, 0 fail, 387 assertions), `bun run build:web`, Chrome `--st-603`, and `git diff --check`. The targeted worker `--st-203` check also passed. Changed-document file links resolve and AC-43/44 remain traceable. All five review findings were patched and rechecked; nothing was deferred. Matrix coverage: completed chained backward route with expected cell coordinates; route-free history snaps without animation; superseding revision cancels active motion and draws the expected accepted token cell. Manual screen-reader and physical-device checks remain open.


The implementation records `MovementAccepted` facts in the same reducer event list persisted by the existing room revision recorder. Traversed movement includes the starting cell, ordered cells, destination and reason; direct jail transfer is a separate fact with no traversed cells. The local projection validates route continuity and the final snapshot position before animating. Legacy or malformed history, a revision gap, duplicate delivery, refresh, reduced motion and direct transfer reconcile to accepted state. Failed jail attempts retain their dice and failure reason in text without a movement fact. Phaser route animation remains presentation-only.

| Command / check | Tested state | Environment | Outcome / coverage | Evidence |
| --- | --- | --- | --- | --- |
| `bun test` (repository root) | HEAD `2c3234e864e83b32544a023953b216b7cb889a49` plus content digest `6fe045d25bffa4db7e592098dadad21b3c71caafd9d5abad709179d1f53f52da` | Bun 1.4.4, macOS arm64 | Exit 0; 71 passed, 0 failed, 387 assertions across 9 files. Includes reducer routes, queued movement without a roll, jail failure and revision history persistence. | [bun-test.log](evidence/family-monopoly-st603-bun-test.log) |
| `bun run build:web` (repository root) | Same tested state digest | Bun 1.4.4 | Exit 0; browser Phaser bundle built (1.24 MB). | [build.log](evidence/family-monopoly-st603-build.log) |
| `CHROME_BIN='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' bun scripts/local-play-acceptance.js --st-603` (repository root) | Same tested state digest | Chrome 157.0.8103.52; 1280×720 CSS viewport; reduced motion toggled by fixture | Exit 0; clockwise wrap, chained backward card movement and queued movement without `Rolled`; per-cell route trace; direct jail; failed jail; Skip; reduced motion; synthetic hidden-page event; refresh mid-motion; resize; legacy, malformed, duplicate and gapped history. Accepted positions matched snapshots; 0 commands from presentation. | [browser.log](evidence/family-monopoly-st603-browser.log) |
| `git diff --check` (repository root) | Same working tree | Git in local repository | Exit 0; no whitespace errors. | [diff-check.log](evidence/family-monopoly-st603-diff-check.log) |

The final digest was recorded after status/review notes were updated; executable inputs match the parent verification. The digest covers all tracked repository inputs (including source, tests, scripts, config and dependencies), the untracked Epic 6 context input and the ST-603 spec content before this evidence section. It excludes only this evidence/status section and the untracked log files linked above. Reproduce it with:

```sh
(git ls-tree -rz --name-only 2c3234e864e83b32544a023953b216b7cb889a49 | xargs -0 shasum -a 256; shasum -a 256 _bmad-output/implementation-artifacts/epic-6-context.md; sed '/^## Verification Evidence$/,$d' _bmad-output/implementation-artifacts/spec-st-603-accepted-movement-phaser.md | shasum -a 256) | shasum -a 256
```

Manual screen-reader playback and physical-device accessibility checks were not part of this slice's automated verification.
