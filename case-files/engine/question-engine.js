// Question Engine — generic, content-agnostic question delivery and answer
// checking. Knows nothing about the Mystery Engine; it only reports whether
// an answer was correct. Whatever calls submitAnswer() decides what to do
// with that (e.g. the Mystery Engine reveals a clue on true).
//
// Study modules are plain data (see study-modules/*.json) implementing a
// common item shape: { id, prompt, type, question, correct, ... }.
// Vocabulary items may also carry `blank`, `opp` and `usage` fields, which
// unlock the extra question variants built by presentQuestion().
//
// Public API:
//   createQuestionEngine(modules, rng?, options?) -> QuestionEngine
//   nextQuestion(qe)                    -> item | null
//   presentQuestion(qe, item)           -> presented question (variant picked)
//   checkAnswer(presented, answer)      -> boolean
//   requeueItem(qe, item, gap?)         -> void (missed item comes back later)
//   submitAnswer(qe, itemId, answer)    -> boolean

const SUPPORTED_TYPES = ["multiple-choice", "dictation", "fill-in-blank", "matching"];

// Variants a multiple-choice vocabulary item can be asked as. "meaning" is
// the original "what does this word mean?" and is always available.
const VOCAB_VARIANTS = ["meaning", "blank", "opposite", "usage"];

const BLANK = "________";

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

// Curly apostrophes (iPad keyboards insert these by default) count the same
// as straight ones, so "didn’t" is accepted for "didn't".
function normalize(str) {
  return String(str).trim().toLowerCase().replace(/[‘’]/g, "'");
}

/**
 * Builds a question engine from a list of parsed study module objects.
 * Items from `active: true` modules form the primary pool; items from
 * `active: false` modules fold into a review pool that's drawn from less
 * often, rather than disappearing — same behavior described for the
 * existing vocab game.
 *
 * options.lineupSize > 0 pre-picks this case's first N questions, with any
 * item whose prompt is in options.priorityPrompts (the "still practicing"
 * words) placed first, and flags the longest spelling word in the lineup as
 * the case's Chef's Special. Past the lineup, draws continue as normal.
 *
 * options.subjectShares (e.g. { vocabulary: 0.4 }) sets the fraction of
 * draws each listed subject gets; see buildGroups().
 */
function createQuestionEngine(modules, rng = defaultRng, options = {}) {
  const activeItems = [];
  const reviewItems = [];

  for (const mod of modules) {
    const bucket = mod.active === false ? reviewItems : activeItems;
    for (const item of mod.items) {
      if (!SUPPORTED_TYPES.includes(item.type)) {
        throw new Error(`Unsupported question type "${item.type}" on item ${item.id}`);
      }
      bucket.push({
        ...item,
        moduleId: mod.moduleId,
        moduleName: mod.displayName || mod.moduleId,
        subject: mod.subject,
      });
    }
  }

  const qe = {
    rng,
    activeItems,
    reviewItems,
    groups: buildGroups(activeItems, reviewItems, options.subjectShares || {}),
    itemsById: new Map(
      [...activeItems, ...reviewItems].map((item) => [item.id, item])
    ),
    // Fraction of draws that come from the active pool when both pools have
    // items available. Review items still surface regularly, just less often.
    activeWeight: options.activeWeight ?? 0.8,
    lineup: [],
    pending: [], // missed items waiting to come back: { item, dueAt }
    served: 0,
    specialId: null,
  };

  if (options.lineupSize > 0) {
    qe.lineup = buildLineup(qe, options.lineupSize, options.priorityPrompts || []);
    qe.specialId = pickSpecial(qe.lineup);
  }

  return qe;
}

/**
 * Splits items into draw groups. options.subjectShares (e.g.
 * { vocabulary: 0.4 }) gives a subject its own group drawn that fraction
 * of the time, however few items it has; everything else shares the
 * remaining draws. With no shares there's one group — every item in one
 * bag, the original behavior.
 */
function buildGroups(activeItems, reviewItems, subjectShares) {
  const all = [...activeItems, ...reviewItems];
  const shared = Object.entries(subjectShares).filter(
    ([subject, share]) => share > 0 && all.some((item) => item.subject === subject)
  );
  const sharedSubjects = new Set(shared.map(([subject]) => subject));

  const group = (share, match) => ({
    share,
    activeItems: activeItems.filter(match),
    reviewItems: reviewItems.filter(match),
    activeBag: [],
    reviewBag: [],
  });

  const groups = shared.map(([subject, share]) => group(share, (item) => item.subject === subject));
  const usedShare = groups.reduce((sum, g) => sum + g.share, 0);
  const rest = group(Math.max(0, 1 - usedShare), (item) => !sharedSubjects.has(item.subject));
  if (rest.activeItems.length + rest.reviewItems.length > 0) groups.push(rest);
  return groups;
}

function drawFrom(qe, group, which) {
  const bagKey = `${which}Bag`;
  const itemsKey = `${which}Items`;
  if (group[bagKey].length === 0) group[bagKey] = shuffle(group[itemsKey], qe.rng);
  if (group[bagKey].length === 0) return null;
  return group[bagKey].pop();
}

function pickGroup(qe) {
  const { groups } = qe;
  if (groups.length <= 1) return groups[0] || null;
  const total = groups.reduce((sum, g) => sum + g.share, 0);
  let r = qe.rng() * total;
  for (const g of groups) {
    r -= g.share;
    if (r < 0) return g;
  }
  return groups[groups.length - 1];
}

/** One draw: pick a subject group by its share, then favor that group's
 * active pool, drawing from its review pool often enough that retired
 * content keeps resurfacing. */
function weightedDraw(qe) {
  return drawInGroup(qe, pickGroup(qe));
}

function drawInGroup(qe, group) {
  if (!group) return null;

  const hasActive = group.activeItems.length > 0;
  const hasReview = group.reviewItems.length > 0;

  if (!hasActive && !hasReview) return null;

  let fromActive;
  if (hasActive && hasReview) {
    fromActive = qe.rng() < qe.activeWeight;
  } else {
    fromActive = hasActive;
  }

  return drawFrom(qe, group, fromActive ? "active" : "review");
}

// A word may repeat within one case only once its whole group has been
// asked (small subjects like vocabulary need that to hit their share), and
// never within this many questions of its last appearance.
const REPEAT_GAP = 3;

function buildLineup(qe, size, priorityPrompts) {
  const wanted = new Set(priorityPrompts.map(normalize));
  const allItems = [...qe.activeItems, ...qe.reviewItems];
  const priority = shuffle(
    allItems.filter((item) => wanted.has(normalize(item.prompt))),
    qe.rng
  );

  const groupOf = (item) =>
    qe.groups.find((g) => g.activeItems.includes(item) || g.reviewItems.includes(item));
  const groupUnused = (group) =>
    [...group.activeItems, ...group.reviewItems].some((i) => !used.has(i.id));

  const lineup = [];
  const used = new Set();
  const acceptable = (item) =>
    item &&
    !lineup.slice(-REPEAT_GAP).some((i) => i.id === item.id) &&
    !(used.has(item.id) && groupUnused(groupOf(item)));
  const add = (item) => {
    if (lineup.length >= size || !acceptable(item)) return false;
    lineup.push(item);
    used.add(item.id);
    return true;
  };

  priority.forEach(add);
  let guard = 0;
  while (lineup.length < size && guard < size * 20) {
    guard += 1;
    // Pick the subject first, then retry within it, so a small subject
    // whose next draw would repeat too soon still gets its share.
    const group = pickGroup(qe);
    for (let tries = 0; tries < 8; tries++) {
      if (add(drawInGroup(qe, group))) break;
    }
  }
  return lineup;
}

/** The case's Chef's Special: the longest spelling word in the first half
 * of the lineup (streak bonuses often end a case before the whole lineup is
 * asked), or the longest word of any kind if there are no spelling words. */
function pickSpecial(lineup) {
  const early = lineup.slice(0, Math.ceil(lineup.length / 2));
  const spelling = early.filter((item) => item.subject === "spelling");
  const candidates = spelling.length > 0 ? spelling : early;
  let best = null;
  for (const item of candidates) {
    if (!best || item.prompt.length > best.prompt.length) best = item;
  }
  return best ? best.id : null;
}

/** Picks the next question: a missed item whose turn has come back around
 * first, then this case's lineup, then the normal weighted draw. */
function nextQuestion(qe) {
  const dueIndex = qe.pending.findIndex((p) => p.dueAt <= qe.served);
  if (dueIndex >= 0) {
    qe.served += 1;
    return qe.pending.splice(dueIndex, 1)[0].item;
  }

  if (qe.lineup.length > 0) {
    qe.served += 1;
    return qe.lineup.shift();
  }

  const isPending = (item) => qe.pending.some((p) => p.item.id === item.id);
  let item = weightedDraw(qe);
  for (let tries = 0; item && isPending(item) && tries < 5; tries++) {
    item = weightedDraw(qe);
  }
  if (item) qe.served += 1;
  return item;
}

/** Schedules a missed item to come back after `gap` more questions (2 or 3
 * by default). An item already waiting isn't queued twice. */
function requeueItem(qe, item, gap) {
  if (qe.pending.some((p) => p.item.id === item.id)) return;
  const wait = gap ?? 2 + Math.floor(qe.rng() * 2);
  qe.pending.push({ item: qe.itemsById.get(item.id) || item, dueAt: qe.served + wait });
}

function pickRandom(list, rng) {
  return list[Math.floor(rng() * list.length)];
}

function otherVocabWords(qe, item) {
  return [...qe.activeItems, ...qe.reviewItems]
    .filter((other) => other.subject === item.subject && other.id !== item.id)
    .map((other) => other.prompt);
}

function availableVariants(qe, item) {
  return VOCAB_VARIANTS.filter((variant) => {
    if (variant === "meaning") return true;
    if (variant === "blank") return Boolean(item.blank) && otherVocabWords(qe, item).length >= 2;
    if (variant === "opposite") return Boolean(item.opp && item.opp.answer && item.opp.others);
    if (variant === "usage") return Boolean(item.usage && item.usage.right && item.usage.wrong);
    return false;
  });
}

/**
 * Turns a raw item into what the question card shows: for a vocabulary
 * multiple-choice item, randomly one of meaning / fill-the-blank /
 * find-the-opposite / spot-the-liar (whichever its data supports). Options
 * are returned unshuffled; the card shuffles them on every render.
 *
 * `correct` is what this variant is graded against; `definition` keeps the
 * word's meaning so a wrong answer can still teach it.
 */
function presentQuestion(qe, item) {
  const base = {
    ...item,
    variant: "standard",
    definition: item.correct,
    special: item.id === qe.specialId,
  };
  if (item.type !== "multiple-choice") return base;

  const variant = pickRandom(availableVariants(qe, item), qe.rng);
  const word = item.prompt;

  if (variant === "blank") {
    const others = shuffle(otherVocabWords(qe, item), qe.rng).slice(0, 3);
    return {
      ...base,
      variant,
      question: "Which word fits in the blank?",
      sentence: item.blank,
      options: [word, ...others],
      correct: word,
      explanation: `"${word}" fits — it means ${item.correct}.`,
    };
  }
  if (variant === "opposite") {
    return {
      ...base,
      variant,
      question: "Which word means the opposite?",
      options: [item.opp.answer, ...item.opp.others],
      correct: item.opp.answer,
      explanation: `The opposite is "${item.opp.answer}", because ${word} means ${item.correct}.`,
    };
  }
  if (variant === "usage") {
    return {
      ...base,
      variant,
      question: "Only one witness used this word correctly. Which statement is true?",
      options: [item.usage.right, ...item.usage.wrong],
      correct: item.usage.right,
      explanation: `The honest one: "${item.usage.right}" — ${word} means ${item.correct}.`,
    };
  }
  return {
    ...base,
    variant: "meaning",
    options: [item.correct, ...(item.distractors || [])],
    explanation: `${word}: ${item.correct}`,
  };
}

/** Grades an answer against a presented question's `correct` value. */
function checkAnswer(presented, answer) {
  return normalize(answer) === normalize(presented.correct);
}

/** Checks an answer against the item's correct value. Case/whitespace
 * insensitive. Returns true/false; throws if the item id is unknown. */
function submitAnswer(qe, itemId, answer) {
  const item = qe.itemsById.get(itemId);
  if (!item) throw new Error(`Unknown item id: ${itemId}`);
  return normalize(answer) === normalize(item.correct);
}

export {
  createQuestionEngine,
  nextQuestion,
  presentQuestion,
  checkAnswer,
  requeueItem,
  submitAnswer,
  normalize,
  SUPPORTED_TYPES,
  VOCAB_VARIANTS,
  BLANK,
};
