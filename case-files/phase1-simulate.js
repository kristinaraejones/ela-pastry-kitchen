// Phase 1 proof: exercises the Mystery Engine and Question Engine in
// isolation, with no UI, to prove the deduction is real before any pixel
// of interface is built. Logs a full simulated playthrough:
//   random solution -> generated clues -> solvability check ->
//   simulated correct answers revealing clues in order -> accusation check.
//
// Run: npm run simulate   (or: node phase1-simulate.js)

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  createCase,
  revealNextClue,
  hasMoreClues,
  checkAccusation,
  consistentSolutions,
} from "./engine/mystery-engine.js";
import { createQuestionEngine, nextQuestion, submitAnswer } from "./engine/question-engine.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

async function loadJson(relativePath) {
  const text = await readFile(join(__dirname, relativePath), "utf-8");
  return JSON.parse(text);
}

async function loadStudyModules() {
  const index = await loadJson("study-modules/module-index.json");
  return Promise.all(index.modules.map((file) => loadJson(`study-modules/${file}`)));
}

function line(char = "-", n = 60) {
  console.log(char.repeat(n));
}

function describeCombo(pools, combo) {
  const name = (key, id) => pools[key].find((e) => e.id === id).name;
  return `${name("suspects", combo.suspect)} / ${name("rooms", combo.room)} / ${name(
    "objects",
    combo.object
  )}`;
}

async function main() {
  const pools = await loadJson("data/mystery-pools.json");
  const modules = await loadStudyModules();

  console.log("=".repeat(60));
  console.log("ROOT & BLOOM: CASE FILES — Phase 1 engine proof");
  console.log("=".repeat(60));

  // 1. New case: random solution + validated, solvable clue queue.
  const kase = createCase(pools);

  console.log("\n[dev-only, never shown to player] hidden solution:");
  console.log("  " + describeCombo(pools, kase.solution));

  console.log(`\nGenerated a validated clue queue of ${kase.clueQueue.length} clues.`);
  console.log("Clue order (queued, not yet revealed):");
  kase.clueQueue.forEach((clue, i) => {
    console.log(`  ${i + 1}. [${clue.kind}/${clue.category}] ${clue.text}`);
  });

  // 2. Prove the solvability guarantee directly: fewer clues than the full
  // queue should leave more than one candidate; the full queue must leave
  // exactly one.
  line("=");
  console.log("SOLVABILITY CHECK");
  line("=");
  for (let n = 0; n <= kase.clueQueue.length; n++) {
    const prefix = kase.clueQueue.slice(0, n);
    const candidates = consistentSolutions(pools, prefix);
    console.log(`  after ${n} clue(s): ${candidates.length} combination(s) still consistent`);
  }
  const finalCandidates = consistentSolutions(pools, kase.clueQueue);
  if (finalCandidates.length !== 1) {
    throw new Error("FAIL: clue queue did not converge to a unique solution.");
  }
  if (describeCombo(pools, finalCandidates[0]) !== describeCombo(pools, kase.solution)) {
    throw new Error("FAIL: the unique consistent solution doesn't match the hidden solution.");
  }
  console.log("  PASS: exactly one combination remains, and it matches the hidden solution.\n");

  // 3. Simulated playthrough: answer questions, mostly correctly (with a
  // few deliberate misses to prove incorrect answers don't award a clue),
  // revealing clues one at a time as the spec requires.
  line("=");
  console.log("SIMULATED PLAYTHROUGH");
  line("=");

  const qe = createQuestionEngine(modules);
  let round = 0;
  let missCount = 0;

  while (hasMoreClues(kase)) {
    round += 1;
    const item = nextQuestion(qe);
    if (!item) throw new Error("FAIL: ran out of questions before clues ran out.");

    // Simulate the player: right most of the time, occasionally wrong,
    // just to prove wrong answers don't advance the clue queue.
    const simulateMiss = missCount < 2 && Math.random() < 0.25;
    const answer = simulateMiss ? "(a deliberately wrong answer)" : item.correct;
    const wasCorrect = submitAnswer(qe, item.id, answer);

    console.log(`\nRound ${round}: [${item.moduleId}] "${item.prompt}" — ${item.question}`);
    console.log(`  player answers: ${wasCorrect ? "correctly" : "incorrectly (simulated)"}`);

    if (wasCorrect) {
      const clue = revealNextClue(kase);
      console.log(`  -> clue revealed (${kase.revealedClues.length}/${kase.clueQueue.length}): ${clue.text}`);
    } else {
      missCount += 1;
      console.log("  -> no clue awarded. Gentle retry, no penalty.");
    }

    if (round > 100) throw new Error("FAIL: simulated playthrough ran away — check engine logic.");
  }

  console.log(`\nAll ${kase.clueQueue.length} clues revealed over ${round} rounds.`);

  // 4. Accusation: check both a correct and an incorrect guess, and confirm
  // the true solution is revealed either way.
  line("=");
  console.log("ACCUSATION");
  line("=");

  const correctGuess = { ...kase.solution };
  const correctResult = checkAccusation(kase, correctGuess);
  console.log(`Correct accusation (${describeCombo(pools, correctGuess)}):`);
  console.log(`  result: ${correctResult.correct ? "CASE SOLVED" : "WRONG"}`);
  console.log(`  revealed true solution: ${describeCombo(pools, correctResult.solution)}`);
  if (!correctResult.correct) throw new Error("FAIL: correct guess was not recognized as correct.");

  const wrongGuess = {
    suspect: pools.suspects.find((s) => s.id !== kase.solution.suspect).id,
    room: kase.solution.room,
    object: kase.solution.object,
  };
  const wrongResult = checkAccusation(kase, wrongGuess);
  console.log(`\nIncorrect accusation (${describeCombo(pools, wrongGuess)}):`);
  console.log(`  result: ${wrongResult.correct ? "CASE SOLVED" : "WRONG"}`);
  console.log(`  revealed true solution: ${describeCombo(pools, wrongResult.solution)}`);
  if (wrongResult.correct) throw new Error("FAIL: wrong guess was incorrectly marked correct.");

  line("=");
  console.log("ALL PHASE 1 CHECKS PASSED");
  line("=");
}

main().catch((err) => {
  console.error("\nPHASE 1 PROOF FAILED:", err.message);
  process.exitCode = 1;
});
