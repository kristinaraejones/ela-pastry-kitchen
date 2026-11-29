// Cross-case progress: cases solved, streaks, and a detective rank derived
// from them, plus the "still practicing" word list and Case Lab custom
// suspects/rooms. Persisted to localStorage so it survives a page reload —
// separate from any single case's state, which lives only in memory.

const STORAGE_KEY = "root-and-bloom-case-files:progress";

const PRACTICE_CAP = 20;
const CUSTOM_CAP = 4;

const DEFAULT_PROGRESS = {
  casesSolved: 0,
  casesAttempted: 0,
  currentStreak: 0,
  bestStreak: 0,
  practice: [], // missed words, most recent last
  custom: { who: [], where: [] }, // Case Lab names
};

const RANKS = [
  { minSolved: 0, title: "Rookie" },
  { minSolved: 1, title: "Line Cook" },
  { minSolved: 3, title: "Sous Detective" },
  { minSolved: 6, title: "Head Inspector" },
  { minSolved: 10, title: "Executive Inspector" },
  { minSolved: 15, title: "Master Detective" },
];

function freshProgress() {
  return { ...DEFAULT_PROGRESS, practice: [], custom: { who: [], where: [] } };
}

function loadProgress() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return freshProgress();
    const saved = JSON.parse(raw);
    const progress = { ...freshProgress(), ...saved };
    progress.practice = Array.isArray(saved.practice) ? saved.practice : [];
    progress.custom = {
      who: Array.isArray(saved.custom?.who) ? saved.custom.who : [],
      where: Array.isArray(saved.custom?.where) ? saved.custom.where : [],
    };
    return progress;
  } catch {
    // Corrupt data or localStorage unavailable (e.g. private browsing) —
    // fall back to a fresh start rather than breaking the game.
    return freshProgress();
  }
}

function saveProgress(progress) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
  } catch {
    // Progress just won't persist this session; the game still works.
  }
}

/** Records one case's outcome and returns the updated progress. */
function recordCaseResult(wasCorrect) {
  const progress = loadProgress();
  progress.casesAttempted += 1;
  if (wasCorrect) {
    progress.casesSolved += 1;
    progress.currentStreak += 1;
    progress.bestStreak = Math.max(progress.bestStreak, progress.currentStreak);
  } else {
    progress.currentStreak = 0;
  }
  saveProgress(progress);
  return progress;
}

function getRank(casesSolved) {
  return getRankInfo(casesSolved).title;
}

/** Current rank plus the next one up and how many more solved cases it
 * takes to get there (next is null at the top rank). */
function getRankInfo(casesSolved) {
  let index = 0;
  RANKS.forEach((tier, i) => {
    if (casesSolved >= tier.minSolved) index = i;
  });
  const next = RANKS[index + 1] || null;
  return {
    title: RANKS[index].title,
    next: next ? next.title : null,
    toNext: next ? next.minSolved - casesSolved : 0,
  };
}

/** Pure: the practice list after a word is missed (moved to the end, most
 * recent last) or answered right on the first try (dropped — it's been
 * practiced). Capped at PRACTICE_CAP, oldest out first. */
function updatePracticeList(list, word, missed) {
  const key = String(word).toLowerCase();
  const next = list.filter((w) => String(w).toLowerCase() !== key);
  if (missed) next.push(word);
  while (next.length > PRACTICE_CAP) next.shift();
  return next;
}

/** Records a word result against the saved practice list; returns progress. */
function recordWordResult(word, missed) {
  const progress = loadProgress();
  const updated = updatePracticeList(progress.practice, word, missed);
  if (updated.length === progress.practice.length && updated.every((w, i) => w === progress.practice[i])) {
    return progress;
  }
  progress.practice = updated;
  saveProgress(progress);
  return progress;
}

/** Saves the Case Lab lists (trimmed, deduped, at most CUSTOM_CAP each). */
function saveCustomEntries({ who, where }) {
  const clean = (list) => {
    const seen = new Set();
    const out = [];
    for (const raw of list) {
      const name = String(raw).trim().replace(/\s+/g, " ").slice(0, 30);
      const key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      out.push(name);
      if (out.length >= CUSTOM_CAP) break;
    }
    return out;
  };
  const progress = loadProgress();
  progress.custom = { who: clean(who), where: clean(where) };
  saveProgress(progress);
  return progress;
}

/** Resets rank/streak/cases solved back to a fresh start. The practice
 * list and Case Lab entries are kept — they're study data and the player's
 * own creations, not score. Returns the reset progress object. */
function clearProgress() {
  const kept = loadProgress();
  const progress = { ...freshProgress(), practice: kept.practice, custom: kept.custom };
  saveProgress(progress);
  return progress;
}

export {
  loadProgress,
  recordCaseResult,
  getRank,
  getRankInfo,
  updatePracticeList,
  recordWordResult,
  saveCustomEntries,
  clearProgress,
  RANKS,
  PRACTICE_CAP,
  CUSTOM_CAP,
};
