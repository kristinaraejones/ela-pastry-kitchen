import test from "node:test";
import assert from "node:assert/strict";
import {
  createQuestionEngine,
  nextQuestion,
  presentQuestion,
  checkAnswer,
  requeueItem,
} from "./question-engine.js";

const vocab = {
  moduleId: "v",
  subject: "vocabulary",
  active: true,
  items: ["alpha", "bravo", "charlie", "delta"].map((word, i) => ({
    id: `v${i}`,
    prompt: word,
    type: "multiple-choice",
    question: "What does this word mean?",
    correct: `meaning of ${word}`,
    distractors: ["x", "y", "z"],
    blank: `The ________ went here.`,
    opp: { answer: `not-${word}`, others: ["a", "b", "c"] },
    usage: { right: `Right ${word}.`, wrong: ["w1", "w2", "w3"] },
  })),
};

const spelling = {
  moduleId: "s",
  subject: "spelling",
  active: true,
  items: ["cat", "kitchen", "miscellaneous", "soap", "garnish", "icicle"].map((word, i) => ({
    id: `s${i}`,
    prompt: word,
    type: "dictation",
    question: "Type the word you hear.",
    correct: word,
    audioText: `${word}. A sentence with ${word}.`,
  })),
};

test("every vocab variant grades against its own answer", () => {
  const qe = createQuestionEngine([vocab]);
  const item = qe.itemsById.get("v0");
  const seen = new Set();
  for (let i = 0; i < 200; i++) {
    const q = presentQuestion(qe, item);
    seen.add(q.variant);
    assert.ok(q.options.includes(q.correct), `${q.variant} options include the answer`);
    assert.equal(q.options.length, 4);
    assert.ok(checkAnswer(q, q.correct));
    if (q.variant === "blank") assert.equal(q.correct, "alpha");
    if (q.variant === "opposite") assert.equal(q.correct, "not-alpha");
    if (q.variant === "usage") assert.equal(q.correct, "Right alpha.");
    if (q.variant === "meaning") assert.equal(q.correct, "meaning of alpha");
  }
  assert.deepEqual([...seen].sort(), ["blank", "meaning", "opposite", "usage"]);
});

test("items without the extra fields only get the meaning variant", () => {
  const plain = { ...vocab, items: vocab.items.map(({ blank, opp, usage, ...rest }) => rest) };
  const qe = createQuestionEngine([plain]);
  for (let i = 0; i < 50; i++) {
    assert.equal(presentQuestion(qe, qe.itemsById.get("v1")).variant, "meaning");
  }
});

test("checkAnswer ignores case, spaces and curly apostrophes", () => {
  assert.ok(checkAnswer({ correct: "didn't" }, "  Didn’t "));
  assert.ok(!checkAnswer({ correct: "then" }, "than"));
});

test("a missed item comes back after 2-3 other questions", () => {
  for (let run = 0; run < 30; run++) {
    const qe = createQuestionEngine([vocab, spelling]);
    const missed = nextQuestion(qe);
    requeueItem(qe, missed);
    requeueItem(qe, missed); // not queued twice
    assert.equal(qe.pending.length, 1);
    let gap = 0;
    let q = nextQuestion(qe);
    while (q.id !== missed.id) {
      gap += 1;
      q = nextQuestion(qe);
      assert.ok(gap <= 3, "came back within 3 questions");
    }
    assert.ok(gap >= 2, `waited at least 2 questions (got ${gap})`);
  }
});

test("lineup puts practice words first and flags the longest spelling word", () => {
  const qe = createQuestionEngine([vocab, spelling], undefined, {
    priorityPrompts: ["Soap", "delta"],
    lineupSize: 6,
  });
  assert.equal(qe.lineup.length, 6);
  const firstTwo = qe.lineup.slice(0, 2).map((i) => i.prompt).sort();
  assert.deepEqual(firstTwo, ["delta", "soap"]);
  assert.equal(new Set(qe.lineup.map((i) => i.id)).size, 6, "no duplicates");

  const longest = qe.lineup
    .slice(0, 3)
    .filter((i) => i.subject === "spelling")
    .reduce((a, b) => (b.prompt.length > a.prompt.length ? b : a));
  assert.equal(qe.specialId, longest.id);
  assert.ok(presentQuestion(qe, longest).special);

  const served = [nextQuestion(qe), nextQuestion(qe)].map((i) => i.prompt).sort();
  assert.deepEqual(served, ["delta", "soap"]);
});

test("subjectShares from module-index.json gives vocab its share of real cases", async () => {
  const { readFile } = await import("node:fs/promises");
  const load = async (f) => JSON.parse(await readFile(new URL(`../study-modules/${f}`, import.meta.url), "utf8"));
  const index = await load("module-index.json");
  const modules = await Promise.all(index.modules.map(load));

  let vocab = 0;
  let total = 0;
  for (let run = 0; run < 300; run++) {
    const qe = createQuestionEngine(modules, undefined, {
      lineupSize: 18,
      subjectShares: index.subjectShares,
    });
    assert.equal(qe.lineup.length, 18);
    qe.lineup.forEach((item, i) => {
      const recent = qe.lineup.slice(Math.max(0, i - 3), i);
      assert.ok(!recent.some((r) => r.id === item.id), "no word repeats within 3 questions");
    });
    vocab += qe.lineup.filter((i) => i.subject === "vocabulary").length;
    total += qe.lineup.length;
  }
  const share = vocab / total;
  assert.ok(share >= 1 / 3 && share <= 0.5, `vocab share ${share.toFixed(2)} should be ~0.4`);
});

test("without a lineup the engine behaves as before", () => {
  const qe = createQuestionEngine([vocab]);
  assert.equal(qe.lineup.length, 0);
  assert.equal(qe.specialId, null);
  assert.ok(nextQuestion(qe));
});
