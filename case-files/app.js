import {
  createCase,
  revealNextClue,
  hasMoreClues,
  checkAccusation,
} from "./engine/mystery-engine.js";
import {
  createQuestionEngine,
  nextQuestion,
  presentQuestion,
  requeueItem,
} from "./engine/question-engine.js";
import { buildCasePools } from "./engine/case-lab.js";
import { renderQuestionCard, renderQuestionResult, RESULT_DELAY_MS } from "./ui/question-card.js";
import { renderCaseBoard, createEmptyMarks } from "./ui/case-board.js";
import { renderSuspectFiles } from "./ui/suspect-files.js";
import { renderAccusationScreen } from "./ui/accusation.js";
import { renderNotebook } from "./ui/notebook.js";
import { renderRecipeOrder } from "./ui/recipe-order-game.js";
import { renderCaseLab } from "./ui/case-lab.js";
import { renderDetectiveReport, renderConfession } from "./ui/case-closed.js";
import { celebrateSuccess, acknowledgeMiss } from "./ui/celebration.js";
import { play, isSoundOn, setSoundOn } from "./ui/sfx.js";
import {
  loadProgress,
  recordCaseResult,
  getRank,
  getRankInfo,
  recordWordResult,
  saveCustomEntries,
  clearProgress,
  CUSTOM_CAP,
} from "./engine/progress.js";
import { recordAnswer, setWebAppUrl, loadSettings, getRecentLog } from "./engine/parent-sync.js";
import { renderParentView } from "./ui/parent-view.js";

const appRoot = document.getElementById("app");

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

const MAX_STARS = 3;
const STREAK_TARGET = 3;

const state = {
  basePools: null, // mystery-pools.json as loaded; each case's pools live on state.kase.pools
  modules: null,
  subjectShares: {},
  recipes: null,
  caseFlavors: null,
  motives: null,
  caseFlavor: null,
  kase: null,
  qe: null,
  currentItem: null, // a presented question (see presentQuestion)
  questionNumber: 0, // "Interrogation N" within this case
  view: "loading", // loading | playing | resolved
  tab: "question", // question | suspects | notebook | bonus | lab | accuse | parent
  marks: null, // the player's own Case Board cross-offs
  bonusRoundUsed: false,
  progress: null,
  stars: MAX_STARS, // dims on a wrong answer; a hot streak wins one back
  run: 0, // consecutive first-try correct answers
  caseLog: [], // this case's words for the Chef's Notebook, most recent first
  missedThisCase: new Set(),
  lastGuess: null,
  lastResult: null,
  promotedTo: null,
  motive: null,
};

// Bonus round unlocks once the player has earned a modest fraction of this
// case's clues the normal way — a mid-case pick-me-up, not a shortcut from
// the very first question.
function bonusRoundUnlocked() {
  if (!state.kase) return false;
  const threshold = Math.max(2, Math.ceil(state.kase.clueQueue.length / 3));
  return state.kase.revealedClues.length >= threshold;
}

function bonusRoundAvailable() {
  return (
    state.view === "playing" && !state.bonusRoundUsed && bonusRoundUnlocked() && hasMoreClues(state.kase)
  );
}

async function loadJson(path) {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`Failed to load ${path}: ${res.status}`);
  return res.json();
}

async function loadStudyModules() {
  const index = await loadJson("study-modules/module-index.json");
  // How often each subject comes up, e.g. { "vocabulary": 0.4 } — tune in
  // module-index.json. Subjects not listed share whatever is left.
  state.subjectShares = index.subjectShares || {};
  return Promise.all(index.modules.map((file) => loadJson(`study-modules/${file}`)));
}

function pickRandom(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function startNewCase() {
  const pools = buildCasePools(state.basePools, state.progress.custom);
  state.kase = createCase(pools);
  // Line up a few more questions than there are clues, "still practicing"
  // words first; past that, questions keep drawing from the full pool.
  state.qe = createQuestionEngine(state.modules, undefined, {
    priorityPrompts: state.progress.practice,
    lineupSize: state.kase.clueQueue.length + 4,
    subjectShares: state.subjectShares,
  });
  state.currentItem = null;
  state.questionNumber = 0;
  state.marks = createEmptyMarks(pools);
  state.bonusRoundUsed = false;
  state.stars = MAX_STARS;
  state.run = 0;
  state.caseLog = [];
  state.missedThisCase = new Set();
  state.promotedTo = null;
  state.caseFlavor = pickRandom(state.caseFlavors);
  state.view = "playing";
  state.tab = "question";
  render();
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Builds a small inline SVG icon from trusted, hard-coded markup. */
function icon(className, viewBox, inner) {
  const span = el("span", className);
  span.setAttribute("aria-hidden", "true");
  span.innerHTML = `<svg viewBox="${viewBox}" focusable="false">${inner}</svg>`;
  return span;
}

const ICONS = {
  magnifier: '<circle cx="10" cy="10" r="5.5"/><path d="M14 14l5 5"/>',
  star: '<path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"/>',
  medal:
    '<circle cx="12" cy="14.5" r="5.5"/><path d="M9 3l3 6 3-6"/><path d="M12 12.2v4.6M10 14.5h4"/>',
  sound: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
};

function entryName(category, id) {
  const key = { suspect: "suspects", room: "rooms", object: "objects" }[category];
  return state.kase.pools[key].find((e) => e.id === id).name;
}

function starText(stars) {
  return "★".repeat(stars) + "☆".repeat(MAX_STARS - stars);
}

// ---------- Header ----------

function renderSoundButton() {
  const btn = el("button", "sound-button");
  btn.type = "button";
  const sync = () => {
    btn.innerHTML = "";
    btn.appendChild(icon("sound-icon", "0 0 24 24", isSoundOn() ? ICONS.sound : ICONS.mute));
    btn.setAttribute("aria-label", isSoundOn() ? "Mute sound effects" : "Turn sound effects on");
    btn.setAttribute("aria-pressed", String(!isSoundOn()));
  };
  sync();
  // Updates in place rather than re-rendering, so toggling sound never
  // interrupts a running Kitchen Rush clock.
  btn.addEventListener("click", () => {
    setSoundOn(!isSoundOn());
    sync();
    play("blip");
  });
  return btn;
}

function renderHeader(container) {
  const header = el("header", "app-header");

  const titleBlock = el("div", "header-title-block");
  titleBlock.appendChild(el("p", "header-kicker", "Root & Bloom: Case Files"));
  titleBlock.appendChild(el("h1", null, state.caseFlavor ? state.caseFlavor.title : "Case Files"));
  header.appendChild(titleBlock);

  if (state.kase) {
    const found = state.kase.revealedClues.length;
    const total = state.kase.clueQueue.length;
    const clueBlock = el("div", "header-clues");
    clueBlock.appendChild(el("p", "header-clues-label", `Clues · ${found} of ${total}`));
    const tokens = el("div", "clue-tokens");
    tokens.setAttribute("role", "img");
    tokens.setAttribute("aria-label", `${found} of ${total} clues found`);
    for (let i = 0; i < total; i++) {
      tokens.appendChild(icon(i < found ? "clue-token token-found" : "clue-token", "0 0 24 24", ICONS.magnifier));
    }
    clueBlock.appendChild(tokens);
    header.appendChild(clueBlock);

    const stars = el("div", "header-stars");
    stars.setAttribute("role", "img");
    stars.setAttribute("aria-label", `${state.stars} of ${MAX_STARS} stars`);
    for (let i = 0; i < MAX_STARS; i++) {
      stars.appendChild(icon(i < state.stars ? "star star-on" : "star", "0 0 24 24", ICONS.star));
    }
    header.appendChild(stars);
  }

  if (state.progress) {
    const rank = getRankInfo(state.progress.casesSolved);
    const pill = el("div", "rank-pill");
    pill.appendChild(icon("rank-medal", "0 0 24 24", ICONS.medal));
    const text = el("div", "rank-text");
    text.appendChild(el("strong", "rank-title", rank.title));
    const parts = [`${state.progress.casesSolved} solved`, `streak ${state.progress.currentStreak}`];
    parts.push(rank.next ? `${rank.toNext} to ${rank.next}` : "top rank!");
    text.appendChild(el("span", "rank-sub", parts.join(" · ")));
    pill.appendChild(text);
    header.appendChild(pill);
  }

  header.appendChild(renderSoundButton());
  container.appendChild(header);
}

// ---------- Left panel: Case Board + navigation ----------

function navButton(label, { key, className = "", disabled = false, onClick }) {
  const btn = el("button", `nav-button ${className}`.trim(), label);
  btn.type = "button";
  if (key && state.tab === key) {
    btn.classList.add("nav-active");
    btn.setAttribute("aria-current", "page");
  }
  btn.disabled = disabled;
  btn.addEventListener(
    "click",
    onClick ||
      (() => {
        state.tab = key;
        render();
      })
  );
  return btn;
}

function renderBoardPanel(container) {
  const panel = el("aside", "board-panel");
  const frame = el("div", "board-frame");
  renderCaseBoard(frame, {
    pools: state.kase.pools,
    marks: state.marks,
    clues: state.kase.revealedClues,
    onMark: () => play("mark"),
  });

  const closed = state.view === "resolved";
  const nav = el("nav", "board-nav");
  nav.setAttribute("aria-label", "Case sections");
  nav.appendChild(navButton(closed ? "Case closed" : "Interrogation", { key: "question" }));
  nav.appendChild(navButton("Suspect files", { key: "suspects" }));
  nav.appendChild(navButton("Notebook", { key: "notebook" }));

  let rushLabel = "Kitchen Rush";
  if (state.bonusRoundUsed) rushLabel = "Rush (done)";
  else if (!bonusRoundAvailable()) rushLabel = "Rush (locked)";
  nav.appendChild(
    navButton(rushLabel, {
      key: "bonus",
      className: bonusRoundAvailable() ? "" : "nav-locked",
      disabled: !bonusRoundAvailable(),
    })
  );
  nav.appendChild(navButton("Case Lab", { key: "lab" }));
  nav.appendChild(navButton("Accuse!", { key: "accuse", className: "nav-accuse", disabled: closed }));
  frame.appendChild(nav);
  panel.appendChild(frame);

  const parentLink = el("button", "parent-link", "Parent report");
  parentLink.type = "button";
  parentLink.addEventListener("click", () => {
    state.tab = "parent";
    render();
  });
  panel.appendChild(parentLink);

  container.appendChild(panel);
}

// ---------- Answer handling ----------

function logWord(item, { earned, firstTry }) {
  const existing = state.caseLog.find((w) => w.word === item.prompt);
  if (existing) {
    existing.cracked = existing.cracked || earned;
    // Move it to the top: it's the most recent word worked on.
    state.caseLog = [existing, ...state.caseLog.filter((w) => w !== existing)];
    return;
  }
  const meaning =
    item.type === "dictation"
      ? (item.audioText || "").replace(new RegExp(`^${item.prompt}\\.\\s*`, "i"), "")
      : item.definition || item.correct;
  state.caseLog.unshift({
    word: item.prompt,
    subject: item.subject,
    meaning,
    hint: item.hint,
    firstTry,
    cracked: earned,
  });
}

function revealClues(count) {
  const clues = [];
  for (let i = 0; i < count; i++) {
    const clue = revealNextClue(state.kase);
    if (!clue) break;
    clues.push({ number: state.kase.revealedClues.length, text: clue.text });
  }
  return clues;
}

/** Everything that follows a settled question: parent log, practice list,
 * clues, stars and the hot streak. Returns the clues earned and any bonus
 * message for the result card, then redraws into the result. */
function handleResult(item, { earned, firstTry, given }) {
  recordAnswer({
    subject: item.subject,
    word: item.prompt,
    question: item.sentence ? `${item.question} ${item.sentence}` : item.question,
    givenAnswer: given,
    correctAnswer: item.correct,
    wasCorrect: firstTry,
  });
  logWord(item, { earned, firstTry });
  // A word missed earlier this case stays on the practice list even when
  // its replay goes right — it graduates only when a later case gets it
  // right the first time, so it can carry into the next case.
  if (!firstTry) state.missedThisCase.add(item.prompt);
  if (!firstTry || !state.missedThisCase.has(item.prompt)) {
    state.progress = recordWordResult(item.prompt, !firstTry);
  }

  const clues = earned ? revealClues(item.special ? 2 : 1) : [];
  let bonus = null;

  if (!firstTry) {
    state.run = 0;
    state.stars = Math.max(0, state.stars - 1);
    requeueItem(state.qe, item);
  } else {
    state.run += 1;
    if (state.run >= STREAK_TARGET) {
      state.run = 0;
      setTimeout(() => play("streak"), 650);
      if (state.stars < MAX_STARS) {
        state.stars += 1;
        bonus = `🔥 Hot streak! ${STREAK_TARGET} in a row — you won back a star.`;
      } else if (hasMoreClues(state.kase)) {
        clues.push(...revealClues(1));
        bonus = `🔥 Hot streak! ${STREAK_TARGET} in a row — bonus clue!`;
      } else {
        bonus = `🔥 Hot streak! ${STREAK_TARGET} in a row!`;
      }
    }
  }

  // Let the green/red answer flash show for a moment, then redraw: the
  // result card, header tokens/stars and board stamps all update together.
  setTimeout(() => {
    if (state.currentItem === item && state.view === "playing" && state.tab === "question") render();
  }, RESULT_DELAY_MS);

  return { clues, bonus };
}

// ---------- Right panel content ----------

function renderIntro(container) {
  const intro = el("section", "intro-card");
  const p = el("p");
  p.appendChild(el("em", null, state.caseFlavor.intro));
  p.appendChild(document.createTextNode(" Answer questions to earn "));
  p.appendChild(el("strong", null, "clues"));
  p.appendChild(document.createTextNode(". Three first-try answers in a row starts a "));
  p.appendChild(el("strong", null, "hot streak"));
  p.appendChild(document.createTextNode(". Watch for the gold "));
  p.appendChild(el("strong", null, "Chef's Special"));
  p.appendChild(document.createTextNode(", which is worth double."));
  intro.appendChild(p);
  container.appendChild(intro);
}

function nextInterrogation() {
  state.currentItem = null;
  render();
}

function renderInterrogation(content) {
  // An answered question keeps showing its result until "Next interrogation".
  if (state.currentItem && state.currentItem.settled && state.currentItem.outcome) {
    renderQuestionResult(content, { item: state.currentItem, onNext: nextInterrogation });
    return;
  }

  if (!hasMoreClues(state.kase)) {
    const done = el("section", "card");
    done.appendChild(el("h2", null, "Every clue is in"));
    done.appendChild(
      el(
        "p",
        null,
        "You've earned every clue this case has to offer. Check the Case Board, then make your accusation when you're ready."
      )
    );
    const accuse = el("button", "primary-button accuse-now", "Accuse!");
    accuse.type = "button";
    accuse.addEventListener("click", () => {
      state.tab = "accuse";
      render();
    });
    done.appendChild(accuse);
    content.appendChild(done);
    return;
  }

  if (!state.currentItem || state.currentItem.settled) {
    const raw = nextQuestion(state.qe);
    state.currentItem = raw ? presentQuestion(state.qe, raw) : null;
    if (state.currentItem) state.questionNumber += 1;
  }
  if (!state.currentItem) {
    content.appendChild(el("p", "case-board-empty", "No more questions available."));
    return;
  }

  if (state.questionNumber === 1 && state.kase.revealedClues.length === 0) renderIntro(content);

  const item = state.currentItem;
  renderQuestionCard(content, {
    item,
    number: state.questionNumber,
    run: state.run,
    onResult: (result) => handleResult(item, result),
  });
}

function renderAccusation(content) {
  renderAccusationScreen(content, {
    pools: state.kase.pools,
    onCancel: () => {
      state.tab = "question";
      render();
    },
    onSubmit: (guess) => {
      state.lastGuess = guess;
      state.lastResult = checkAccusation(state.kase, guess);
      const rankBefore = getRank(state.progress.casesSolved);
      state.progress = recordCaseResult(state.lastResult.correct);
      const rankAfter = getRank(state.progress.casesSolved);
      state.promotedTo = rankAfter !== rankBefore ? rankAfter : null;
      state.motive = pickRandom(state.motives);
      if (state.lastResult.correct) celebrateSuccess();
      else acknowledgeMiss();
      state.view = "resolved";
      state.tab = "question";
      render();
    },
  });
}

/** Words for the confession: every word asked this case, vocabulary first;
 * topped up with vocabulary from the study pool if the case was short. */
function confessionWords() {
  const log = state.caseLog.slice().reverse();
  const words = [
    ...log.filter((w) => w.subject === "vocabulary"),
    ...log.filter((w) => w.subject !== "vocabulary"),
  ].map((w) => w.word);
  const vocab = state.qe.activeItems.filter((item) => item.subject === "vocabulary");
  for (const item of vocab) {
    if (words.length >= 4) break;
    if (!words.includes(item.prompt)) words.push(item.prompt);
  }
  return words.slice(0, 8);
}

function renderResolved(content) {
  const { correct, solution } = state.lastResult;
  const screen = el("section", "card resolved-screen");
  screen.appendChild(el("h2", null, correct ? "Case Solved!" : "Not Quite..."));

  if (state.promotedTo) {
    screen.appendChild(el("p", "promotion-badge", `🎖️ Promoted to ${state.promotedTo}!`));
  }

  screen.appendChild(
    el(
      "p",
      null,
      `Your accusation: ${entryName("suspect", state.lastGuess.suspect)}, in the ${entryName(
        "room",
        state.lastGuess.room
      )}, with the ${entryName("object", state.lastGuess.object)}.`
    )
  );
  screen.appendChild(
    el(
      "p",
      "reveal-solution",
      `The true solution: ${entryName("suspect", solution.suspect)}, in the ${entryName(
        "room",
        solution.room
      )}, with the ${entryName("object", solution.object)}.`
    )
  );

  if (correct) {
    renderDetectiveReport(screen, {
      who: entryName("suspect", solution.suspect),
      where: entryName("room", solution.room),
      what: entryName("object", solution.object),
      motive: state.motive,
    });
    renderConfession(screen, { words: confessionWords() });
  }

  const stats = el("div", "progress-summary");
  const rank = getRankInfo(state.progress.casesSolved);
  stats.appendChild(el("p", null, `🏅 Rank: ${rank.title}`));
  if (rank.next) {
    stats.appendChild(
      el("p", null, `${rank.toNext} more ${rank.toNext === 1 ? "case" : "cases"} to ${rank.next}`)
    );
  }
  stats.appendChild(el("p", null, `Stars this case: ${starText(state.stars)}`));
  stats.appendChild(el("p", null, `Cases solved: ${state.progress.casesSolved}`));
  stats.appendChild(
    el(
      "p",
      null,
      `Current streak: ${state.progress.currentStreak} · Best streak: ${state.progress.bestStreak}`
    )
  );
  screen.appendChild(stats);

  const row = el("div", "button-row");
  const labBtn = el("button", "secondary-button", "🧪 Case Lab");
  labBtn.type = "button";
  labBtn.addEventListener("click", () => {
    state.tab = "lab";
    render();
  });
  const newCaseBtn = el("button", "primary-button", "Start a New Case");
  newCaseBtn.type = "button";
  newCaseBtn.addEventListener("click", startNewCase);
  row.appendChild(labBtn);
  row.appendChild(newCaseBtn);
  screen.appendChild(row);

  content.appendChild(screen);
}

function renderLab(content) {
  renderCaseLab(content, {
    custom: state.progress.custom,
    max: CUSTOM_CAP,
    onChange: (custom) => {
      state.progress = saveCustomEntries(custom);
      render();
    },
    doneLabel: "Start a new case with these",
    onDone: () => {
      const midCase = state.view === "playing" && state.kase.revealedClues.length > 0;
      if (midCase && !window.confirm("Start a brand-new case? The clues from this one will be lost.")) return;
      startNewCase();
    },
  });
}

function renderParent(content) {
  renderParentView(content, {
    settings: loadSettings(),
    log: getRecentLog(),
    onSaveUrl: (url) => {
      setWebAppUrl(url);
      render();
    },
  });
  // Resetting rank lives here with the grown-up settings, not in the
  // game's header where it's one stray tap away.
  const resetRow = el("div", "reset-row");
  const resetBtn = el("button", "secondary-button", "Reset detective rank & streak");
  resetBtn.type = "button";
  resetBtn.addEventListener("click", () => {
    if (window.confirm("Reset the detective rank, streak, and cases solved? This can't be undone.")) {
      state.progress = clearProgress();
      render();
    }
  });
  resetRow.appendChild(resetBtn);
  content.appendChild(resetRow);
}

function renderContent(container) {
  const content = el("main", "content-panel");
  container.appendChild(content);

  const tab = state.tab;
  if (tab === "suspects") {
    renderSuspectFiles(content, { suspects: state.kase.pools.suspects, clues: state.kase.revealedClues });
  } else if (tab === "notebook") {
    renderNotebook(content, {
      words: state.caseLog,
      clues: state.kase.revealedClues,
      totalClues: state.kase.clueQueue.length,
      practice: state.progress.practice,
    });
  } else if (tab === "lab") {
    renderLab(content);
  } else if (tab === "parent") {
    renderParent(content);
  } else if (tab === "accuse" && state.view === "playing") {
    renderAccusation(content);
  } else if (tab === "bonus" && bonusRoundAvailable()) {
    renderRecipeOrder(content, {
      recipes: state.recipes,
      timeLimitSeconds: 60,
      onComplete: (success) => {
        if (success) {
          const remaining = state.kase.clueQueue.length - state.kase.nextClueIndex;
          revealClues(Math.min(3, remaining));
          play("stamp");
          state.bonusRoundUsed = true;
          state.tab = "notebook";
        }
        render();
      },
    });
  } else if (state.view === "resolved") {
    renderResolved(content);
  } else {
    renderInterrogation(content);
  }
}

/** Falls back to the first tab when the chosen one isn't open right now
 * (Rush used up or still locked, Accuse after the case closed). */
function normalizeTab() {
  const closedTab =
    (state.tab === "bonus" && !bonusRoundAvailable()) || (state.tab === "accuse" && state.view !== "playing");
  if (closedTab) state.tab = "question";
}

function render() {
  if (state.view === "loading") return;
  normalizeTab();
  appRoot.innerHTML = "";
  renderHeader(appRoot);
  const layout = el("div", "game-layout");
  renderBoardPanel(layout);
  renderContent(layout);
  appRoot.appendChild(layout);
}

async function init() {
  state.basePools = await loadJson("data/mystery-pools.json");
  state.modules = await loadStudyModules();
  state.recipes = (await loadJson("data/recipes.json")).recipes;
  const flavors = await loadJson("data/case-flavors.json");
  state.caseFlavors = flavors.flavors;
  state.motives = flavors.motives && flavors.motives.length > 0 ? flavors.motives : ["had their reasons"];
  state.progress = loadProgress();
  startNewCase();
}

init().catch((err) => {
  appRoot.innerHTML = "";
  appRoot.appendChild(el("p", "load-error", `Failed to start: ${err.message}`));
  console.error(err);
});
