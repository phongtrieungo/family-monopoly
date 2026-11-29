# UI and UX

## EPIC-005 visual proposal

The owner approved a cohesive illustrated 2.5D Vietnamese neighborhood table direction on 2026-11-08. ST-501 / B-18 produces the [design contract](design/game-ui/DESIGN.md), [experience contract](design/game-ui/EXPERIENCE.md), [cited research](design/game-ui/RESEARCH.md) and [isolated interactive mockup](../design/game-ui/index.html). The owner approved the mock on 2026-11-08. ST-502 brings the approved direction to shared-browser play. B-09 human gates remain open.

| View | Desktop | Mobile |
| --- | --- | --- |
| Entry and lobby | Create/join view with invite, seat list and ready controls | Single-column flow with share and copy controls |
| Match | Board beside turn prompt and player summaries | Board overview, accessible space list and persistent current-action area |
| Property and auction | Details and ledger next to board | Full-width panel with price, legal actions and status |
| Reconnecting | Keep last view with connection banner | Keep pending action visible and disable submission until synced |

The current actor, phase and required action appear together. Show price and consequence before buying or bidding. Confirm commitment via the server result and preserve context when an action is rejected. Show waiting status to other seats, announce accepted outcomes, and restore focus after dialogs. Use accessible names, clear focus indicators, keyboard operability and text or icons alongside colors. Support reduced motion. Use 360 CSS pixels and desktop widths as prototype review targets, with a 44 CSS pixel target for primary touch controls.

For ST-603, the reducer records each accepted traversed movement with its starting cell, ordered cells, destination and reason in the revision's event history. Direct jail transfers carry a distinct fact with no traversed cells. The Phaser projection animates only a complete, newly accepted route whose final cell matches the snapshot; it never derives a path from dice, card names or the final position. Legacy rows, malformed routes, refresh, duplicate delivery, gaps and superseding snapshots settle at the accepted position. Preserve dice, named landing, reason and awards in readable turn details. Skip and reduced motion reconcile immediately, legal actions stay usable during animation, and the outcome is announced once.

Vietnamese-first copy uses localization keys and Unicode with diacritics. Review terms for cash, rent, bid, decline and end turn with a fluent reader before wider testing. Use fixture values with a visible prototype label.

## B-05 prototype

The local browser client polls for an authorized snapshot and committed events by revision. It keeps the seat credential in session storage for refresh. A failed sync keeps the last board and action prompt visible while disabling submissions. Successful sync restores the controls. When an action disappears after a committed transition, focus moves to the turn heading. The activity list and live announcement describe accepted dice, purchases, rent, and auction outcomes in Vietnamese.

## B-10 shared-browser local client

The [B-09 review](playtest-review.md) records accessibility findings and remaining checks. The [local-play page](local-play.md) accepts 2–4 names, renders the authored board and offers full-match decisions. It names the person holding the device and requires an explicit handoff before their actions. Auctions and building demand expose a person selector. Debt and acquisition prompts identify the responsible seat. Property management and trade forms show amounts before submission. On narrow screens, the board sits above the internally scrollable decision sheet. Native dialogs provide the complete 40-space list and accepted history.

Session storage holds the local seat bundle, latest public snapshot and any unresolved command. Reload restores the pending decision and requires handoff again. The retry control submits the original command and actor after a lost response. Unrevealed deck order is never stored in the client.

## ST-502 local table

The oblique board projects accepted dice, movement, ownership and development. Seat summaries identify the active seat, cash and property count. The dock names the confirmed device holder or the person expected to receive the device. The purchase deed shows the full name, group, price, basic rent and resulting cash. Accepted purchase and rent remain visible as text. The native list identifies all 40 spaces and opens full deed or space details, including occupants and the active seat location. Escape or Close returns focus to the opener.

| Flow | Preserved scenario evidence |
| --- | --- |
| Setup, named handoff, accepted purchase and rent | [AC-33–34](features/local-play.feature), [AC-04/06](features/turn.feature) |
| Refresh, retry, receipt replay and handoff | [AC-36](features/local-play.feature) |
| Card, auction, trade, jail, building, debt, acquisition and finish | [AC-35/37](features/local-play.feature), [authored full-match cases](features/full-match.feature) |
| Keyboard, phone and authoritative result equivalents | [AC-38](features/local-play.feature), [AC-10](features/interface.feature) |

See the [ST-502 verification record](../_bmad-output/implementation-artifacts/spec-5-502-playable-table-and-core-turn.md#verification-evidence).

## ST-503 cards, auctions and transaction feedback

The shared local decision sheet shows published Vietnamese card text alongside the accepted result. Payment feedback names the parties, amount and cause when available and shows current synchronized balances. The auction deed identifies the item, leading bid or opening price, selected bidder and available cash. Bid and pass remain native actions gated by the existing device handoff. Accepted settlement or all-pass appears as a single result, and the existing activity dialog provides a readable event record.

| Flow | Existing scenario contract |
| --- | --- |
| Published cards and accepted payments | [AC-06](features/turn.feature), [AC-14–18 and AC-31](features/full-match.feature) |
| Property and final-building auctions, bidding and explicit device handoff | [AC-11–13 and AC-24–25](features/full-match.feature), [AC-35](features/local-play.feature) |
| Refresh, retry and native controls | [AC-36 and AC-38](features/local-play.feature) |

Implementation and unrun checks are recorded in the [ST-503 spec](../_bmad-output/implementation-artifacts/spec-5-503-cards-auctions-transaction-feedback.md#verification).

## ST-504 portfolio, trade and recovery

| Local UI surface | Existing acceptance |
| --- | --- |
| Selected property, full identity, ownership, group, mortgage and building state, bank stock and action previews | [AC-31–32](features/full-match.feature), [AC-37](features/local-play.feature) |
| Debt obligation and shortfall, settlement, liquidation proceeds and bankruptcy consequences | [AC-11, AC-19–20, AC-22–23, AC-25–26](features/full-match.feature), [AC-37](features/local-play.feature) |
| Two directional trade summaries, recipient handoff, cancellation and separate mortgage acquisition choices | [AC-21, AC-23, AC-30](features/full-match.feature), [AC-34, AC-36–37](features/local-play.feature) |
| Jail attempts, release card and fee, and a failed final attempt routed through debt | [AC-28–29](features/full-match.feature), [AC-37](features/local-play.feature) |
| Final-building reservation, responses, available targets, building offer and auction | [AC-24, AC-27](features/full-match.feature), [AC-34–35, AC-37](features/local-play.feature) |
| Rejection, saved command retry, reconnect, focus and responsive native controls | [AC-34, AC-36–38](features/local-play.feature) |

The existing ST-205 browser path in [local-play-acceptance.js](../scripts/local-play-acceptance.js) remains available. ST-504 implementation and pending checks are recorded in the [story spec](../_bmad-output/implementation-artifacts/spec-5-504-portfolio-trade-and-recovery.md#verification).

## ST-505 finish and complete-game acceptance

| Local UI surface | Existing acceptance |
| --- | --- |
| Confirmed winner after all mortgage decisions, final seat summaries, and retained history | [AC-23](features/full-match.feature), [AC-36–37](features/local-play.feature) |
| Optional sound, reduced motion, and reachable native controls | [AC-38](features/local-play.feature) |
| Shared-device complete-game checkpoint journeys for two and four seats | [AC-33–38](features/local-play.feature) |

See the [ST-505 story and verification plan](../_bmad-output/implementation-artifacts/spec-5-505-finish-and-complete-game-acceptance.md#verification).

## ST-604 core-turn canvas decision area

For ST-604, `coreTurnDecision` extracts `AwaitRoll` (including jail), `AwaitPurchase` and `AwaitEnd` into a DOM-free projection rendered by persistent Phaser `createPanelView` layers on `#local-core-decision`, `#local-purchase-actions` and `#local-retry`. Named handoff (`#local-handoff`) replaces commitment controls whenever `acknowledgedSeatId !== actorId`. Unmigrated surfaces (`Auction`, `AwaitDebt`, `AwaitAcquisition`, `BuildingDemand`, `BuildingOffer`, portfolio, construction, liquidation, trade, outcome feedback and victory) remain visible and operable on interim HTML.

| Local UI surface | Preserved scenario evidence |
| --- | --- |
| Core-turn roll, purchase deed, inspection and end turn | [AC-04](features/turn.feature), [AC-33–34](features/local-play.feature), [AC-41](features/phaser-table.feature) |
| Jail attempts, fee affordability, release cards and doubles | [AC-15, AC-17, AC-28–29](features/full-match.feature) |
| Wrong-holder handoff gating and reload retry | [AC-34, AC-36](features/local-play.feature) |

See the [ST-604 story and verification record](../_bmad-output/implementation-artifacts/spec-st-604-core-turn-canvas-decisions.md#verification-evidence).
