// Recipe Order mini-game — pure logic, no DOM, no Mystery Engine import.
// Reuses the same "correct answer -> earn a clue" hook as regular
// questions: on success the caller decides how many clues that's worth.
// Deliberately standalone (not imported by the engine, doesn't import it)
// so it stays a true plug-in, like a study module.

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

/** Picks a random recipe from the pool. */
function pickRecipe(recipes, rng = defaultRng) {
  return recipes[Math.floor(rng() * recipes.length)];
}

/** Turns a recipe's ordered steps into a shuffled, re-orderable list.
 * Each step keeps its correct-order index as `id` so progress can be
 * checked without re-reading the recipe. Guaranteed not to already be in
 * the correct order (so the player always has real reordering to do). */
function shuffleSteps(recipe, rng = defaultRng) {
  const correctOrder = recipe.steps.map((text, id) => ({ id, text }));
  if (correctOrder.length < 2) return correctOrder;

  let shuffled = shuffle(correctOrder, rng);
  let guard = 0;
  while (isCorrectOrder(shuffled) && guard < 20) {
    shuffled = shuffle(correctOrder, rng);
    guard += 1;
  }
  return shuffled;
}

/** True if the given step order matches the recipe's original order. */
function isCorrectOrder(steps) {
  return steps.every((step, i) => step.id === i);
}

export { pickRecipe, shuffleSteps, isCorrectOrder };
