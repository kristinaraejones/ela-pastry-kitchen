# Root & Bloom: Case Files — notes for Claude

A replayable Clue-style deduction game (who / where / what) for a homeschooled 7th grader (Kenley). Correct vocabulary/spelling answers earn clues. Plain static site: HTML + ES modules + JSON. **No build step, no framework, no backend, no dependencies.** Node is only used for the local dev server and tests.

Full background, hosting, connections and move instructions: `01-Handoff-Guide.md` and `02-Move-Checklist.md` in the `CaseFiles-Handoff` folder that came with this game. Original build brief: `reference/Case_Files_Build_Spec.md` in that folder. Feature list + file map: `README.md` (accurate; read it first).

## Where this game lives (changed 2026-11-29)
- The real copy is the **`case-files/` folder of the ELA Pastry Kitchen repo** (`github.com/kristinaraejones/ela-pastry-kitchen`), served by **GitHub Pages** at https://kristinaraejones.github.io/ela-pastry-kitchen/case-files/ . It used to be a separate Vercel deployment; commits `dcb5063` (copied in) and `bd3a62c` (links repointed) moved it.
- **Ship a change = commit + push `main` in that repo** (Pages rebuilds in a minute or two), then open the live address and actually play a question. **Ask before pushing**: it goes live to a child's real game. Do not deploy to Vercel.
- The old Vercel deployment (https://root-and-bloom-case-files.vercel.app) is a leftover fallback that nothing links to; it is not updated. An old standalone folder `APP\root-and-bloom-case-files` also exists on the old PC; both are stale, never edit them.
- The kid plays on an iPad from the public address, not localhost — a change isn't "done" until it's live there.

## Commands
- Run locally: `npm start` → http://localhost:5173 (needs http://, not file://, because of ES modules)
- Tests: `npm test` (12 tests, all passing 2026-12-17)
- Logic proof: `npm run simulate` (exits non-zero if the puzzle isn't uniquely solvable)
- **Playing locally syncs to the real Google Sheet** because the real Apps Script address is baked into `engine/parent-sync.js`. Don't generate fake answers against it; blank `DEFAULT_WEB_APP_URL` (don't commit that) when testing.

## Rules that matter
- **Architecture:** `engine/mystery-engine.js` (puzzle) never imports study content; `engine/question-engine.js` (questions) never imports mystery logic; `ui/*` only render and report via callbacks; `app.js` owns all state and screen flow. Keep that separation.
- **Study content is data, not code:** edit/add JSON in `study-modules/` and list it in `study-modules/module-index.json`. Vocab items can carry `blank` (fill-in), `opp` (opposite), `usage` (spot the liar) fields for the extra question types.
- **Service worker (`sw.js`):** network-first on purpose (a cache-first version once stopped fixes reaching devices). It precaches the exact list in `SHELL_ASSETS`. If you add, rename or delete a file, update that list — a listed file that 404s makes `cache.addAll` fail and breaks offline install. Bump `CACHE_NAME` when the shell changes.
- **Tone:** no-penalty, encouraging. Wrong answers get a gentle acknowledgement, not a punishment. Wrong-answer feedback should teach the *why* (what the word really means / what it's confused with), not just say "wrong". Where two answers are both valid, accept both.
- **Recipes** (Recipe Order bonus round) are plant-based.
- **Privacy:** the game uses no AI and no accounts; the only thing that leaves the browser is the optional parent-sync below (plus Google Fonts).
- `vercel.json` in this folder is only needed if the game is ever hosted on Vercel again (without it Vercel misdetects a Node project and 500s). It is harmless on GitHub Pages: leave it.

## Connections outside this folder (easy to break)
1. **Parent sync** — `engine/parent-sync.js` line ~15 has `DEFAULT_WEB_APP_URL`, a Google Apps Script Web App URL that belongs to the *ELA Pastry Kitchen* project (same one as `ela-pastry-kitchen/config.js`). Every graded answer is POSTed there (`action: "logAnswer"`, `game: "Case Files"`) so the parent can see them. Best-effort: failure never blocks play. Keep the game name exactly `Case Files`: the ELA app matches it.
2. **"Back to my kitchen" button** — `index.html` line 17 is the relative link `../beta.html` (same origin now). A `?kitchen=` return address passed by the ELA app overrides it, and is only accepted if it starts with `https://kristinaraejones.github.io/ela-pastry-kitchen/` (script at line ~38).
3. **The ELA app links *to* this game** at `https://kristinaraejones.github.io/ela-pastry-kitchen/case-files/`: `app.js` ~line 990 (weekly "Play Vocab Case Files" task; ~1113–1124 recognizes any address containing `case-files` or `word-bakery`), `apps-script/Setup.gs` ~211 (seed), and the live Google Sheet's Schedule rows, which `apps-script/FixVocabCaseFilesLink.gs` rewrote (already run; the live Sheet had no Vercel links on 2026-12-17). **If this game's address ever changes, all of those must be updated.**
4. **Progress lives in the browser** (localStorage, keys prefixed `root-and-bloom-case-files:` plus `caseFilesKitchenUrl`), per device and per web *origin*. It does not move between the Vercel and Pages addresses; a new address = a fresh start on that device. The game shares its origin (`kristinaraejones.github.io`) with the ELA app and Word Bakery; keep storage keys prefixed so they never collide.
