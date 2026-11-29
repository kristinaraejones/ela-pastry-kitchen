// Mystery Engine — the "Clue" logic. Content-agnostic: knows nothing about
// vocabulary, spelling, or any other study subject. It only knows suspects,
// rooms, objects, clues, and how to check a candidate solution against them.
//
// Public API:
//   createCase(pools, rng?)        -> Case
//   checkAccusation(kase, guess)   -> { correct, solution }
//
// Exposed for unit testing / inspection:
//   pickSolution, buildCluePool, countConsistentSolutions,
//   buildValidatedClueQueue

const CATEGORIES = ["suspect", "room", "object"];

// category name -> pools key
const POOL_KEY = { suspect: "suspects", room: "rooms", object: "objects" };

function defaultRng() {
  return Math.random();
}

function shuffle(list, rng) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function pickRandom(list, rng) {
  return list[Math.floor(rng() * list.length)];
}

/** Randomly selects one suspect, one room, and one object. This triple is
 * the hidden solution and is never shown to the player directly. */
function pickSolution(pools, rng = defaultRng) {
  return {
    suspect: pickRandom(pools.suspects, rng).id,
    room: pickRandom(pools.rooms, rng).id,
    object: pickRandom(pools.objects, rng).id,
  };
}

function entryName(pools, category, id) {
  const key = POOL_KEY[category];
  const entry = pools[key].find((e) => e.id === id);
  return entry ? entry.name : id;
}

function eliminationText(pools, category, id) {
  const name = entryName(pools, category, id);
  switch (category) {
    case "suspect":
      return `${name} has an alibi confirmed by two witnesses — nowhere near the scene all evening.`;
    case "room":
      return `The ${name} was searched and cleared. No sign anything happened there.`;
    case "object":
      return `The ${name} was accounted for elsewhere all night — it wasn't involved.`;
    default:
      throw new Error(`Unknown category: ${category}`);
  }
}

function confirmText(pools, category, id) {
  const name = entryName(pools, category, id);
  switch (category) {
    case "suspect":
      return `Witnesses describe someone matching ${name} lingering at the scene.`;
    case "room":
      return `Whoever did it was last seen near the ${name}.`;
    case "object":
      return `The evidence recovered was consistent with the ${name}.`;
    default:
      throw new Error(`Unknown category: ${category}`);
  }
}

/**
 * Builds the full pool of candidate clues for a solution: every possible
 * elimination clue (one per wrong entry per category) plus one positive
 * (confirm) clue per category. Every clue here is true given `solution` —
 * eliminations only ever reference wrong entries, confirms only ever
 * reference the real one — so a false clue cannot be constructed.
 */
function buildCluePool(pools, solution) {
  const eliminations = [];
  const positives = [];

  for (const category of CATEGORIES) {
    const key = POOL_KEY[category];
    const solutionId = solution[category];

    for (const entry of pools[key]) {
      if (entry.id === solutionId) continue;
      eliminations.push({
        kind: "eliminate",
        category,
        value: entry.id,
        text: eliminationText(pools, category, entry.id),
      });
    }

    positives.push({
      kind: "confirm",
      category,
      value: solutionId,
      text: confirmText(pools, category, solutionId),
    });
  }

  return { eliminations, positives };
}

/** A combo (suspect, room, object) is consistent with a clue if:
 *  - eliminate clue: the combo's value in that category is NOT the eliminated one
 *  - confirm clue:   the combo's value in that category IS the confirmed one
 */
function isConsistent(combo, clue) {
  if (clue.kind === "eliminate") return combo[clue.category] !== clue.value;
  if (clue.kind === "confirm") return combo[clue.category] === clue.value;
  throw new Error(`Unknown clue kind: ${clue.kind}`);
}

function allCombos(pools) {
  const combos = [];
  for (const s of pools.suspects) {
    for (const r of pools.rooms) {
      for (const o of pools.objects) {
        combos.push({ suspect: s.id, room: r.id, object: o.id });
      }
    }
  }
  return combos;
}

/** Given a list of clues, returns every (suspect, room, object) combination
 * still consistent with all of them. Cheap even at a few thousand combos —
 * scales with pools.suspects.length * pools.rooms.length * pools.objects.length. */
function consistentSolutions(pools, clues) {
  return allCombos(pools).filter((combo) =>
    clues.every((clue) => isConsistent(combo, clue))
  );
}

function countConsistentSolutions(pools, clues) {
  return consistentSolutions(pools, clues).length;
}

/**
 * Generates a clue set for `solution` and locks it in the moment exactly one
 * combination is consistent with the clues revealed so far.
 *
 * Starts from a randomly-sized partial seed of elimination clues (so no two
 * cases play out identically), then re-checks solvability and adds one more
 * clue at a time — preferring an unused positive (confirm) clue over another
 * elimination, per the spec's "prioritize a positive clue" rule — until
 * exactly one combination remains. Fully eliminating a category takes 5
 * clues; one confirm clue pins a category in a single clue, which is what
 * keeps most cases well short of the full 18-clue pool instead of requiring
 * 15 eliminations every time.
 */
function buildValidatedClueQueue(pools, solution, rng = defaultRng) {
  const { eliminations, positives } = buildCluePool(pools, solution);
  const shuffledEliminations = shuffle(eliminations, rng);
  const shuffledPositives = shuffle(positives, rng);

  const minSeed = Math.ceil(shuffledEliminations.length / 3);
  const maxSeed = Math.ceil((shuffledEliminations.length * 2) / 3);
  const seedSize = minSeed + Math.floor(rng() * (maxSeed - minSeed + 1));

  const queue = shuffledEliminations.slice(0, seedSize);
  let nextEliminationIndex = seedSize;
  let nextPositiveIndex = 0;

  while (countConsistentSolutions(pools, queue) !== 1) {
    if (nextPositiveIndex < shuffledPositives.length) {
      queue.push(shuffledPositives[nextPositiveIndex]);
      nextPositiveIndex += 1;
    } else if (nextEliminationIndex < shuffledEliminations.length) {
      queue.push(shuffledEliminations[nextEliminationIndex]);
      nextEliminationIndex += 1;
    } else {
      // With 3 confirm clues (one per category) and all 15 eliminations
      // available, the full pool always narrows to exactly one combo, so
      // this is unreachable.
      throw new Error("Failed to build a solvable clue set — this should never happen.");
    }
  }

  return queue;
}

/**
 * Creates a new case: picks a hidden solution and generates a validated,
 * solvable clue queue for it. Nothing about the solution is exposed except
 * through revealNextClue()/clueFeed as the player earns clues.
 */
function createCase(pools, rng = defaultRng) {
  const solution = pickSolution(pools, rng);
  const clueQueue = buildValidatedClueQueue(pools, solution, rng);

  return {
    pools,
    solution, // hidden — the UI layer must not display this before accusation
    clueQueue,
    nextClueIndex: 0,
    revealedClues: [],
  };
}

/** Reveals the next queued clue (called on a correct question answer).
 * Returns the clue, or null if the queue is exhausted. Mutates the case. */
function revealNextClue(kase) {
  if (kase.nextClueIndex >= kase.clueQueue.length) return null;
  const clue = kase.clueQueue[kase.nextClueIndex];
  kase.nextClueIndex += 1;
  kase.revealedClues.push(clue);
  return clue;
}

function hasMoreClues(kase) {
  return kase.nextClueIndex < kase.clueQueue.length;
}

/** Checks a final accusation against the actual hidden solution. Always
 * reveals the true solution, whether the accusation was right or not. */
function checkAccusation(kase, guess) {
  const correct =
    guess.suspect === kase.solution.suspect &&
    guess.room === kase.solution.room &&
    guess.object === kase.solution.object;

  return { correct, solution: kase.solution };
}

export {
  pickSolution,
  buildCluePool,
  countConsistentSolutions,
  consistentSolutions,
  buildValidatedClueQueue,
  createCase,
  revealNextClue,
  hasMoreClues,
  checkAccusation,
};
