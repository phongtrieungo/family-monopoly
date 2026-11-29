# Epic 6 Context: Phaser canvas game table

<!-- Compiled from planning artifacts. Edit freely. Regenerate with compile-epic-context if planning docs change. -->

## Goal

Move the complete shared-browser local match into a Phaser canvas so families can play and follow the same accepted game state in one illustrated table. The table should keep the board, seats and current decision visible together, while preserving the existing deterministic, server-authoritative rules, saved-match recovery and accessible equivalents. Phaser presents accepted state; presentation and animation never determine or settle game outcomes.

## Stories

- Story 6.1: Define and validate the table and turn experience
- Story 6.2: Build the illustrated table, setup and inspection
- Story 6.3: Show the accepted movement cell by cell
- Story 6.4: Local decision migration (roll, jail, purchase and end turn)
- Story 6.5: Finish, restart and verify the complete canvas match
- Story 6.6–6.16: Migrate the remaining local decisions and history (see decision plan)

## Requirements & Constraints

- Every visible local-match screen, control, decision and outcome belongs in Phaser, including setup, handoff, inspection, status, errors, settings and victory. The private-room prototype is outside scope. The host page may provide nonvisual text-entry and assistive-technology bridges.
- Retain board order and space identities, and use original or cleared artwork with provenance recorded. Target landscape desktop layouts at 1920×1080, 2560×1440 and 3840×2160 displays, with at least 1280×720 CSS pixels. Confirm viewport and device pixel ratio independently; keep the board, seats and primary decision visible together.
- Preserve server authority, deterministic outcomes, saved sessions, actor and revision validation, idempotent retry receipts, and visibility/redaction. The browser sends commands only through the existing local client boundary. Motion must never send a command or settle a rule.
- Render accepted movement in route order, including wraparound, backward movement and chained roll/card movement. Distinguish direct transfers; a failed jail roll leaves the token in place. Use accepted movement facts and revision/event order. If current history cannot establish a route, define server-authored movement facts and compatibility with older saves before changing that contract. When route history is unavailable, show the accepted position.
- Route timing is bounded by the reviewed experience contract. Skip, refresh, reduced motion, event gaps and newer authoritative snapshots must reconcile presentation to the accepted position. Duplicate responses, resize and completed routes must not replay movement. Legal actions remain available during motion.
- Keep accepted dice, landing, card or transfer reason, and accepted awards available in turn details after motion is skipped or disabled. Announce the outcome, not every traversed cell. Verify clockwise wrap, backward movement, chained movement, direct jail transfer, failed jail roll, duplicate response, resize, Skip, reduced motion and refresh mid-move against final accepted positions and pending decisions.
- Preserve Vietnamese text composition, keyboard and mouse operation, visible focus, assistive announcements, equivalent readable space information, and reduced-motion behavior. Primary controls use 44 CSS-pixel targets. Maintain the Canvas renderer fallback.

## Technical Decisions

- The browser is a projection of committed snapshots and events. The server validates the actor and expected revision, serializes writes, and atomically commits state, revision, receipt and revisioned events. Identical retries return their original receipt; changed payload reuse is rejected.
- Discard duplicate events; on an event gap or reconnect, fetch an authorized snapshot. Animate only known accepted changes, and snap to authoritative state when history is incomplete. Keep hidden credentials, deck order, random state and internal work out of public projections.
- Maintain stable table positions while inspection is open. Preserve the same accepted state and pending decision across refresh and detail-sheet interactions. Motion callbacks and renderer events are presentation-only.
- Phaser 3.90.0 with Canvas fallback is the current pinned presentation stack. Keep equivalent information and controls available through nonvisual browser bridges as required for accessibility.

## UX & Interaction Patterns

Use a stable top-down board with a square perimeter of 40 spaces, compact seats in stable order and one decision area. Show each seat's name, token marker, cash and relevant status; use shapes, labels and contrast in addition to color. Distinguish turn owner, current actor and device holder. When another person must act, show a named handoff in place of commitment controls.

Keep details on demand: selected spaces and seats expose public details; turn details show the accepted sequence and prior history remains available. Cap the decision column for comfortable reading and use an in-canvas scrollable sheet for long details. Closing a sheet restores focus to its opener or the current decision. Provide a keyboard-operable space index. A landing is visibly marked and named in text, and the confirmed actor's legal choices remain accessible during movement.

## Cross-Story Dependencies

ST-601 establishes the reviewed presentation and timing contract; ST-602 builds the table and accepted-state projection before movement. Decision migration begins with ST-604 and its dependent decision slices. Complete ST-603 before ST-616 and ST-615; ST-605 closes migration after ST-603, ST-604 and ST-606–616. Keep the complete local match playable with documented interim surfaces at each checkpoint.
