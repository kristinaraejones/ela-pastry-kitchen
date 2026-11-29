# Root & Bloom: Case Files

A replayable Clue-style deduction game. The mystery (who / where / what) is
picked at random each case and the clue set is generated and checked so the
puzzle is always genuinely, uniquely solvable — never scripted.

Build follows `Case_Files_Build_Spec.md`. All 5 phases are done: playable
start to finish in the browser, an interactive elimination notebook,
answer/clue feedback animations, the Recipe Order bonus round, a spelling
(dictation) module alongside vocabulary, and an expanded mystery (8 × 8 × 8
= 512 possible solutions). Plus post-spec engagement additions: a
randomized case title/intro per case, a persistent detective rank/streak,
and a confetti-and-sound moment on solving a case.

Feature-brief additions: Suspect Files (bios + SUSPECT/CLEARED stamps), four
vocab question types (meaning, fill the blank, find the opposite, spot the
liar — driven by `blank`/`opp`/`usage` fields on vocab items), spelling by
ear, missed-word replay plus a persistent "Still practicing" list, a Chef's
Special worth 2 clues, hot streaks and per-case stars, the Kitchen Rush clock
on the recipe round, new ranks, a Detective's Report + written confession on
a win, the Case Lab (custom suspects/rooms), and synthesized sound effects
with a mute button. `npm test` covers the new engine logic.

## Play it

```bash
npm start
```

Then open http://localhost:5173. `server.js` is just a static file server
for local dev (ES modules need http://, not file://) — the game itself has
no backend and no data leaves the browser.

## Run the Phase 1 proof

```bash
npm run simulate
```

This logs a full simulated playthrough — random solution, generated clue
queue, a step-by-step solvability check (proving the clue set narrows to
exactly one answer only once fully revealed), simulated correct/incorrect
answers revealing clues in order, and a final accusation check — and exits
non-zero if anything doesn't check out.

## How to add a new study module (no code required)

1. Copy an existing file in `study-modules/` (e.g. `vocab-set-a.json`) as a
   starting point.
2. Change `moduleId`, `displayName`, and the `items` list. Each item needs a
   unique `id`, a `type` (`multiple-choice`, `dictation`, `fill-in-blank`, or
   `matching`), a `question`, and a `correct` answer.
3. Add the new filename to `study-modules/module-index.json`.
4. To retire a module into the review pool instead of deleting it, set
   `"active": false` on it — its items keep showing up occasionally instead
   of disappearing.

## Project layout

- `engine/mystery-engine.js` — solution pick, clue generation, solvability
  check, accusation check. Never imports anything about study content.
- `engine/question-engine.js` — generic question delivery + answer checking.
  Never imports anything about the mystery/clue logic.
- `data/mystery-pools.json` — suspects / rooms / objects. Expand any time by
  adding entries — currently 8 of each (512 possible solutions). No engine
  code assumes a fixed count; it always reads pools.suspects/rooms/objects.length.
- `study-modules/` — content Kristina edits directly.
- `phase1-simulate.js` — the console-only proof described above.
- `ui/` — DOM rendering for the question card, case board, notebook, and
  accusation screen. Each just renders and reports back through callbacks;
  `app.js` owns all state and the screen-to-screen flow (briefing → playing
  → accusation → resolved → new case). The notebook (`ui/notebook.js`)
  tracks the player's own elimination marks per case — it's never written
  to by the engine, only read from; clue reveals and notebook marks are
  entirely independent state.
- `server.js` — static file server for local dev only.
- `data/recipes.json` — plant-based recipes for the Recipe Order bonus
  round. Content, not code — add a recipe by adding an entry with a `name`
  and ordered `steps` list.
- `minigames/recipe-order.js` — pure game logic (pick a recipe, shuffle its
  steps, check if they're back in order). No DOM, no engine import — a true
  plug-in, same as a study module.
- `ui/recipe-order-game.js` — the drag-and-drop (plus up/down arrow) UI and
  countdown timer for the bonus round. Unlocks as a tab once the player has
  earned roughly a third of the case's clues normally, and awards up to 3
  clues at once on success — same "correct answer earns a clue" hook as
  regular questions, just a bigger payout for a harder, timed task.
- `data/case-flavors.json` — randomized case titles/intro lines shown on
  the briefing screen and in the header while playing. Deliberately generic
  (never names a specific suspect/room/object) so it can never contradict
  or hint at the actual random solution.
- `engine/progress.js` — cross-case progress (cases solved, current/best
  streak, a detective rank derived from cases solved), persisted to
  `localStorage` under the key `root-and-bloom-case-files:progress`.
  Separate from any single case's in-memory state.
- `ui/celebration.js` — the payoff moment on a correct accusation: a
  confetti burst (plain DOM + CSS, no assets) and a short tune via the Web
  Audio API; a wrong accusation gets a gentler two-note acknowledgment
  instead, matching the game's no-penalty tone.
