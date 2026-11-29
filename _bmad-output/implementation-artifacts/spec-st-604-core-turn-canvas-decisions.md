---
title: 'ST-604 · Core-turn canvas decision area'
type: 'feature'
created: '2026-11-29'
status: 'done'
route: 'dispatch'
baseline_commit: '77a8098b6c86748c330987b96a029a6c85ef7777'
review_loop_iteration: 0
context:
  - '{project-root}/specs/epics/EPIC-006.md'
  - '{project-root}/specs/epics/EPIC-006-decisions.md'
  - '{project-root}/specs/adr/ADR-008-local-canvas-controls.md'
  - '{project-root}/_bmad-output/implementation-artifacts/spec-st-603-accepted-movement-phaser.md'
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Shared-browser setup, seats, movement, handoff and inspection dialogs paint in Phaser, while the active player's ordinary turn, jail choices and property purchase prompt still construct ad-hoc DOM inside `decisionControls()`. Families need a Phaser-rendered core-turn decision area explaining jail and landing consequences while keeping unmigrated decisions playable.

**Approach:** Extract `AwaitRoll` (including jail), `AwaitPurchase` and `AwaitEnd` into a DOM-free decision-data helper, project actor/holder/pending status into isolated Phaser-painted core-turn and retry surfaces backed by semantic controls, and dispatch `Roll`, `PayJail`, `UseReleaseCard`, `Buy`, `Decline` and `EndTurn` through the existing guarded boundary.

## Boundaries & Constraints

**Always:** Keep `src/domain/vn-original-turn.js` and `src/rooms/service.js` unchanged. Dispatch commitments solely via `submit()` / `sendPending()` in `src/web/local.js` with existing command IDs, `expectedRevision`, seat credentials and `sessionStorage` retry state. Attribute retries to `pending.actorId` even if the accepted phase or active seat changed. Paint core-turn prompts, facts, 44px choices, disabled reasons, inline pending/error status and retry via `createPanelView`, synchronized by stable choice IDs. Replace commitment controls with the named handoff whenever `acknowledgedSeatId !== actorId`. Keep unmigrated surfaces (`Auction`, `AwaitDebt`, `AwaitAcquisition`, `BuildingDemand`, `BuildingOffer`, portfolio, construction, liquidation, trade, outcome feedback and victory) visible and operable on interim HTML. Preserve `AC-04`, `AC-15`, `AC-17`, `AC-28–29`, `AC-33–34`, `AC-41`.

**Never:** Compute game outcomes in presentation callbacks, send commands on deed inspection or wrong-holder input, apply `.local-panel-painted` to containers holding unmigrated HTML forms, or duplicate commitment buttons.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----------|--------------|---------------------------|----------------|
| Unaffordable purchase | `AwaitPurchase`, `actor.cash < price` | Shows space, group/type, `Giá mua`, `Tiền đang có`, `'Không đủ tiền'`, base rent or service formula (`4 hoặc 10 lần tổng một lần gieo riêng`) and auction effect; `Buy` disabled with reason; `Decline` routes accepted state to interim `Auction` | Disabled `Buy` and `submit()` block dispatch; `#inspect-deed` opens modal with zero commands |
| Final jail attempt & cards | `AwaitRoll`, `actor.jailed`, `jailAttempts === 2`, retained `VN-C09`/`VN-M10` | Shows `1/3` attempts left, cash, `50 xu` fee, post-fee cash, eligible cards, and forced `50 xu` / debt warning before roll; wires `PayJail`, `UseReleaseCard { cardId }` and `Roll` | Disable `PayJail` with reason when `cash < 50`; ignore non-release card IDs |
| Wrong device holder | `acknowledgedSeatId !== actorId` in `AwaitRoll`, `AwaitPurchase` or `AwaitEnd` | Named Phaser handoff replaces core-turn commitment controls; `#local-controls` and `#local-purchase-actions` stay disabled | Pointer and keyboard attempts before handoff send zero commands and preserve revision |
| Lost `Buy` + reload retry | `Buy` response lost after commit; page reloads | Reload restores Phaser-painted retry attributed to `pending.actorId`; `#retry-command` replays exact `id` and `expectedRevision` | One purchase and charge; focus moves to `#handoff-heading` when gated or next prompt heading |

</frozen-after-approval>

## Code Map

- `src/web/local-controls.js` -- keep `auctionMinimum`, `mortgageAmounts`, `propertyOptions` (`test/local-play.test.js:86`) and interim branches (`AwaitDebt`, `AwaitAcquisition`, `Auction`, `BuildingDemand`, `BuildingOffer`, `assetControls`, `liquidationControls`, `tradeControls`); extract `AwaitRoll` (L86–104), `AwaitEnd` (L105) and `AwaitPurchase` (L106–135) into exported DOM-free `coreTurnDecision({ state, board, actorId, status })`.
- `src/web/local.js` -- project `turnOwnerId`, `actorId`, `confirmedHolderId`, `gated`, `busy`, `online`, `pending` and `errorCode` from `candidates()`, `preferred()`, `locks()`, `submit()` and `sendPending()`; mount persistent `createPanelView` instances on `#local-core-decision`, `#local-purchase-actions` and `#local-retry`; surface immediate pending status; restore focus to `#inspect-deed`, `#handoff-heading` or `#local-core-heading` / `#local-turn-heading`.
- `src/web/local-panel.js` -- distinguish `.secondary` vs primary buttons (`#f8f3e3` / `#8b8061` / dark ink vs `#245548` / light ink) and skip intrinsic `wordWrap` on `dt, dd` flex items.
- `src/web/local.html` & `src/web/style.css` -- add persistent `#local-core-decision`, keep `#local-purchase-actions` (`legend` `'Mua khu đất hoặc mở đấu giá'`) pinned in `#local-sheet`, and set `position: relative` on painted panels.
- `test/local-play.test.js`, `scripts/local-play-acceptance.js` & `specs/ui-ux.md` -- unit-test `coreTurnDecision`, add `--st-604` Chrome acceptance, and record ST-604 UI mapping.

## Tasks & Acceptance

**Execution:**
- [x] `src/web/local-controls.js` -- export DOM-free `coreTurnDecision({ state, board, actorId, status })` returning prompt, subtitle, facts, notes, optional `inspect` (`id: 'inspect-deed'`) and choices (`id`, `label`, `kind`, `enabled`, `disabledReason`, `command`), and render core-turn DOM from it -- decouples core-turn data from interim HTML forms.
- [x] `src/web/local-panel.js`, `src/web/local.html`, `src/web/style.css` -- paint `.secondary` buttons distinctly, prevent `dt, dd` wrap, and style isolated `#local-core-decision`, `#local-purchase-actions` and `#local-retry` paint containers -- keeps Phaser controls legible alongside interim HTML.
- [x] `src/web/local.js` -- wire persistent `createPanelView` mounts, status projection, handoff gating of commitment controls, immediate pending feedback, and focus restoration across `#inspect-deed`, transitions and retries -- preserves single-dispatcher and ST-602 focus guarantees.
- [x] `test/local-play.test.js` -- test `coreTurnDecision` for ordinary roll, jail attempts (`0..2`), fee affordability, release-card filtering, street/transit/service purchase facts, disabled `Buy` and off-turn `null` return -- covers matrix edge cases.
- [x] `scripts/local-play-acceptance.js` -- add `--st-604` exercising `assertPainted`, roll -> buy -> end turn, unaffordable decline -> auction, jail fee/card/failed roll, wrong-holder zero-command checks and reload retry -- verifies live HTTP/Phaser behavior while keeping existing modes green.
- [x] `specs/ui-ux.md` -- document ST-604 core-turn canvas behavior and scenario traceability -- keeps specs aligned.

**Acceptance Criteria:**
- Given a confirmed active player in `AwaitRoll`, `AwaitPurchase` or `AwaitEnd`, when rendered at target desktop viewports, then Phaser paints the prompt, facts, status and 44px choices, and pointer/keyboard activation dispatches once with immediate pending status until the accepted snapshot arrives.
- Given `Decline` into `Auction` or off-turn actor selection, when rendered, then interim HTML surfaces remain visible and operable with no duplicate core-turn controls.
- Given `#inspect-deed` opened and closed during `AwaitPurchase` (including across sync), then zero commands fire, the revision is unchanged, and focus returns to `#inspect-deed`.

## Implementation Notes

## Spec Change Log

## Review Triage Log

review_risk: high — actor/holder gating and command retry projection; all three review layers ran (correctness: clean, edge-case: clean, verification-gap: 1 finding).

| Finding | Verdict / route | Evidence |
| --- | --- | --- |
| Verification: offline and error status in core-turn decision panel lacks test assertions | medium / patch | Pre-verified by verification-gap layer: `test/local-play.test.js` only tests `status: { pending: true, busy: true }` and `scripts/local-play-acceptance.js --st-604` does not assert `#local-core-status`. Add unit assertions for `status.online === false` and `status.errorMessage`, plus `#local-core-status` assertion in `--st-604`. |

## Design Notes

- Mount persistent `createPanelView` instances once on `#local-core-decision`, `#local-purchase-actions` and `#local-retry` (toggling `hidden`) rather than recreating `Phaser.Game` per render or painting `#local-sheet-content` over interim siblings.
- Retain `[data-command]`, `.local-deed` fact order (`Giá mua`, `Tiền đang có`, `Còn lại nếu mua`, `Tiền thuê cơ bản`) and `#local-purchase-actions > legend` so `--st-203`, `--st-205`, `--st-206`, `--st-602`, `--st-603` and layout checks stay compatible.

## Verification

Full-suite ownership belongs to the story implementer in `step-03`, with parent inspection and post-patch reruns (`_bmad/custom/verification-evidence.md`). Scope: bounded UI slice; ambiguity: low; impact/`review_risk`: high.

**Commands:**
- `bun test` -- expected: all unit tests including `coreTurnDecision` pass.
- `bun run build:web` -- expected: `src/web/build/local-board.js` builds cleanly.
- `CHROME_BIN='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' bun scripts/local-play-acceptance.js --st-604` -- expected: ST-604 fixtures, `assertPainted`, wrong-holder and retry checks pass.
- `CHROME_BIN='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' bun scripts/local-play-acceptance.js --st-602` -- expected: ST-602 regression passes.
- `CHROME_BIN='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' bun scripts/local-play-acceptance.js --st-603` -- expected: ST-603 regression passes.
- `git diff --check` -- expected: zero whitespace errors.

**Manual checks (open human gates):**
- Real Vietnamese IME composition, screen-reader playback, physical-device display checks and fluent-reader copy review remain open under ST-601 / B-09.

## Verification Evidence

All automated verification commands passed after review patches (`422` assertions across `72` tests). Tested state: `HEAD 77a8098b6c86748c330987b96a029a6c85ef7777` plus working-tree tracked files (reproducible via `(git ls-files -z | xargs -0 shasum -a 256) | shasum -a 256`).

| Command / check | Tested state | Environment | Outcome / coverage | Evidence |
| --- | --- | --- | --- | --- |
| `bun test` (repository root) | `77a8098b6c86748c330987b96a029a6c85ef7777` + patched working tree | Bun 1.4.4, macOS arm64 | Exit 0; 72 passed, 0 failed, 422 assertions across 9 files, including `ST-604: coreTurnDecision` offline/error status assertions. | Direct stdout |
| `bun run build:web` (repository root) | Same tested state | Bun 1.4.4 | Exit 0; `src/web/build/local-board.js` bundled (1.24 MB). | Direct stdout |
| `CHROME_BIN='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' bun scripts/local-play-acceptance.js --st-604` | Same tested state | Chrome 157.0.8103.79, 1280×720 CSS viewport | Exit 0; `PASS` for `ST-604 / AC-04, AC-15, AC-17, AC-28–29, AC-33–34, AC-41`: `assertPainted` on `#local-core-decision`, `#local-purchase-actions`, `#local-handoff`, `#local-retry`; wrong-holder gate; roll -> inspect -> buy -> end turn; unaffordable decline -> auction; jail release card & failed roll; lost `Buy` `#local-core-status` + reload retry. | Direct stdout |
| `CHROME_BIN='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' bun scripts/local-play-acceptance.js --st-602` | Same tested state | Chrome 157.0.8103.79, 1280×720, 1920×1080, 2560×1440, 3840×2160 | Exit 0; 2- and 4-seat ST-602 table, handoff, inspection and reload checks passed. | Direct stdout |
| `CHROME_BIN='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' bun scripts/local-play-acceptance.js --st-603` | Same tested state | Chrome 157.0.8103.79, 1280×720 CSS viewport | Exit 0; `PASS` for `ST-603 / AC-43–44` movement and recovery checks (0 commands from presentation). | Direct stdout |
| `git diff --check` (repository root) | Same tested state | Git in local repository | Exit 0; zero whitespace errors. | Direct stdout |

Open human gates: real Vietnamese IME composition, screen-reader playback, physical-device display checks and fluent-reader copy review remain open under ST-601 / B-09.
