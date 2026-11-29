// Renders one interrogation question, then — once it's answered — the
// result: "Nailed it!" / "Not quite", the word's meaning, a detective's tip,
// the clue(s) it earned pinned up as a note, and a "Next interrogation"
// button. Knows about the study-module item shape, nothing about the mystery.
//
// The item is a *presented* question (engine/question-engine.js
// presentQuestion): a vocab item arrives already assigned a variant —
// meaning / blank / opposite / usage — with its options and the answer it's
// graded against. Per-question progress (spelling attempts, whether it's
// been answered, its outcome) is kept on that item object, so switching
// tabs and coming back doesn't reset tries, re-ask it, or lose the result.

import { checkAnswer, BLANK } from "../engine/question-engine.js";
import { play } from "./sfx.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function shuffle(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function speak(text) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.85;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  } catch (e) {
    // No speech synthesis — the transcript below is the fallback.
  }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The example sentence for a spelling item. audioText is authored as
 * "word. Sentence." — strip the leading word so it isn't said twice. */
function spellingSentence(item) {
  const audio = item.audioText || "";
  const lead = `${item.prompt}. `;
  return audio.toLowerCase().startsWith(lead.toLowerCase()) ? audio.slice(lead.length) : audio;
}

function blankOut(sentence, word) {
  return sentence.replace(new RegExp(`\\b${escapeRegExp(word)}\\b`, "gi"), BLANK);
}

const VARIANT_LABEL = {
  meaning: "Meaning",
  blank: "Fill the blank",
  opposite: "Find the opposite",
  usage: "Spot the liar",
};

/** "Vocabulary — Set A" -> "Set A" for the question's pill. */
function shortModuleName(name) {
  if (!name) return "";
  const parts = String(name).split(/\s+[—–-]\s+/);
  return parts[parts.length - 1];
}

function variantName(item) {
  if (item.type === "dictation") return "Spelling by ear";
  return VARIANT_LABEL[item.variant] || VARIANT_LABEL.meaning;
}

// How long the green/red answer flash shows before the result replaces it.
export const RESULT_DELAY_MS = 650;

/**
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {object} opts.item - the current presented question
 * @param {number} [opts.number] - which interrogation this is in the case
 * @param {number} [opts.run] - consecutive first-try correct answers so far
 * @param {(result: {earned: boolean, firstTry: boolean, given: string}) => {clues: Array<{number: number, text: string}>, bonus: (string|null)}} opts.onResult
 *   called once, the moment the question is settled; returns the clues it
 *   earned and any bonus message (e.g. a hot-streak reward) for the result
 */
export function renderQuestionCard(container, { item, number = 1, run = 0, onResult }) {
  const card = el("section", "card question-card");
  if (item.special) card.classList.add("question-special");

  const head = el("div", "question-head");
  head.appendChild(el("p", "interrogation-label", `Interrogation ${number}`));
  const moduleName = shortModuleName(item.moduleName);
  head.appendChild(
    el("span", "question-pill", moduleName ? `${variantName(item)} · ${moduleName}` : variantName(item))
  );
  card.appendChild(head);

  const badges = el("div", "question-badges");
  if (item.special) {
    badges.appendChild(el("span", "special-badge", "★ Chef's Special · worth 2 clues"));
  }
  if (run > 0) {
    badges.appendChild(el("span", "streak-badge", `🔥 ${run} in a row`));
  }
  if (badges.childNodes.length > 0) card.appendChild(badges);

  const feedback = el("p", "answer-feedback");
  feedback.setAttribute("aria-live", "polite");

  const correction = el("p", "answer-correction");
  correction.hidden = true;

  /** Records the outcome on the item; the caller redraws into the result
   * (renderQuestionResult) once the answer flash has had a moment. */
  function settle(result) {
    item.settled = true;
    const { clues, bonus } = onResult(result) || {};
    item.outcome = { ...result, clues: clues || [], bonus: bonus || null };
  }

  function flash(correct) {
    card.classList.remove("card-flash-correct", "card-flash-incorrect");
    // Force a reflow so the animation restarts on repeated tries.
    void card.offsetWidth;
    card.classList.add(correct ? "card-flash-correct" : "card-flash-incorrect");
  }

  if (item.type === "multiple-choice") {
    renderChoice();
  } else if (item.type === "dictation") {
    renderSpelling();
  } else {
    renderTyped();
  }

  card.appendChild(feedback);
  card.appendChild(correction);
  container.appendChild(card);

  function renderChoice() {
    card.appendChild(el("p", "question-prompt", item.question));
    // Fill-the-blank would give the answer away if the word were shown.
    if (item.variant === "blank") card.appendChild(el("p", "blank-sentence", item.sentence));
    else card.appendChild(el("h2", "question-word", item.prompt));

    const options = shuffle(item.options || [item.correct]);
    const optionsList = el("div", item.variant === "usage" ? "options options-sentences" : "options");
    const buttons = [];
    options.forEach((optionText) => {
      const btn = el("button", "option-button", optionText);
      btn.type = "button";
      btn.addEventListener("click", () => answerChoice(optionText, btn));
      buttons.push(btn);
      optionsList.appendChild(btn);
    });
    card.appendChild(optionsList);

    function answerChoice(optionText, chosenBtn) {
      if (item.settled) return;
      const correct = checkAnswer(item, optionText);
      buttons.forEach((btn) => {
        btn.disabled = true;
        if (checkAnswer(item, btn.textContent)) btn.classList.add("option-correct");
      });
      if (!correct) chosenBtn.classList.add("option-wrong");
      play(correct ? "correct" : "wrong");
      flash(correct);
      settle({ earned: correct, firstTry: correct, given: optionText });
    }
  }

  function renderSpelling() {
    const sentence = spellingSentence(item);
    const tape = `${item.prompt}. ${sentence} ${item.prompt}.`;

    card.appendChild(el("p", "question-prompt", "Play the tape, then type the word you hear."));

    const playRow = el("div", "dictation-row");
    const playBtn = el("button", "secondary-button tape-button", "▶ Play the tape");
    playBtn.type = "button";
    playBtn.addEventListener("click", () => speak(tape));
    playRow.appendChild(playBtn);
    card.appendChild(playRow);

    if (sentence) {
      const transcript = el("p", "tape-transcript");
      transcript.appendChild(el("span", "tape-transcript-label", "Transcript: "));
      transcript.appendChild(document.createTextNode(blankOut(sentence, item.prompt)));
      card.appendChild(transcript);
    }

    const form = el("form", "answer-form");
    const input = el("input", "text-input");
    input.type = "text";
    input.autocomplete = "off";
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("autocorrect", "off");
    input.spellcheck = false;
    input.placeholder = "Type the word";
    input.setAttribute("aria-label", "Your spelling");
    const submit = el("button", "primary-button", "Submit");
    submit.type = "submit";
    form.appendChild(input);
    form.appendChild(submit);
    card.appendChild(form);

    item.attempts = item.attempts || 0;
    if (item.revealed) showReveal();

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (item.settled || !input.value.trim()) return;
      const given = input.value;
      if (item.firstGiven === undefined) item.firstGiven = given;

      if (checkAnswer(item, given)) {
        input.disabled = true;
        submit.disabled = true;
        play("correct");
        flash(true);
        settle({ earned: true, firstTry: item.attempts === 0, given: item.firstGiven });
        return;
      }

      item.attempts += 1;
      play("wrong");
      flash(false);
      input.value = "";
      input.focus();
      feedback.className = "answer-feedback feedback-incorrect";
      if (item.revealed) {
        feedback.textContent = "Almost — copy the spelling above letter by letter.";
      } else if (item.attempts === 1) {
        feedback.textContent = "Not quite — play the tape again and give it one more try.";
      } else {
        item.revealed = true;
        feedback.textContent = "Here's how it's spelled. Type it yourself to earn the clue.";
        showReveal();
      }
    });

    function showReveal() {
      correction.textContent = "";
      correction.appendChild(document.createTextNode("Correct spelling: "));
      correction.appendChild(el("strong", "reveal-word", item.correct));
      if (item.hint) correction.appendChild(document.createTextNode(` — ${item.hint}`));
      correction.hidden = false;
    }

    // Read the tape automatically when the card appears (browsers that
    // need a tap first just wait for the button).
    speak(tape);
  }

  function renderTyped() {
    // Generic fallback for fill-in-blank / matching content not yet
    // authored — keeps the engine usable the moment such a module appears.
    card.appendChild(el("p", "question-prompt", item.question));
    card.appendChild(el("h2", "question-word", item.prompt));

    const form = el("form", "answer-form");
    const input = el("input", "text-input");
    input.type = "text";
    input.autocomplete = "off";
    input.placeholder = "Your answer";
    input.setAttribute("aria-label", "Your answer");
    const submit = el("button", "primary-button", "Submit");
    submit.type = "submit";
    form.appendChild(input);
    form.appendChild(submit);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (item.settled) return;
      const correct = checkAnswer(item, input.value);
      input.disabled = true;
      submit.disabled = true;
      play(correct ? "correct" : "wrong");
      flash(correct);
      settle({ earned: correct, firstTry: correct, given: input.value });
    });
    card.appendChild(form);
  }
}

/** The line under the word: its meaning, or for a miss the explanation. */
function resultMeaning(item, earned) {
  if (item.type === "dictation") return spellingSentence(item);
  if (!earned && item.explanation) return item.explanation;
  return item.definition || item.correct;
}

/**
 * The answered state: verdict, meaning, tip, earned clue note, and the
 * "Next interrogation" button. Also used by app.js to redraw a settled
 * question after a tab switch.
 *
 * @param {HTMLElement} container
 * @param {{item: object, onNext: () => void}} opts - item.outcome must be set
 */
export function renderQuestionResult(container, { item, onNext }) {
  const { earned, firstTry, clues = [], bonus } = item.outcome;

  const result = el("section", `card question-result ${earned ? "result-earned" : "result-missed"}`);
  const top = el("div", "result-top");
  top.appendChild(el("h2", "result-word", item.prompt));
  const verdict = earned ? (firstTry ? "Nailed it!" : "Got it!") : "Not quite";
  top.appendChild(el("span", "result-verdict", verdict));
  result.appendChild(top);

  result.appendChild(el("p", "result-meaning", resultMeaning(item, earned)));
  if (item.hint) {
    const tip = el("p", "result-tip");
    tip.appendChild(el("strong", null, "Detective's tip: "));
    tip.appendChild(document.createTextNode(item.hint));
    result.appendChild(tip);
  }
  if (!earned) {
    result.appendChild(el("p", "result-note", "No clue this time — this word will come back in a little while."));
  }
  if (bonus) result.appendChild(el("p", "answer-bonus", bonus));
  container.appendChild(result);

  if (clues.length > 0) {
    const note = el("div", "clue-note");
    note.appendChild(el("span", "clue-note-pin"));
    const first = clues[0].number;
    const last = clues[clues.length - 1].number;
    note.appendChild(el("p", "clue-note-title", first === last ? `Clue #${first}` : `Clues #${first}–${last}`));
    const lines = el("ul", "clue-note-lines");
    clues.forEach((clue) => lines.appendChild(el("li", null, clue.text)));
    note.appendChild(lines);
    container.appendChild(note);
    // Only the first time it's shown, not on a redraw after a tab switch.
    if (!item.outcome.stamped) {
      item.outcome.stamped = true;
      setTimeout(() => play("stamp"), 150);
    }
  }

  const nextRow = el("div", "next-row");
  const nextBtn = el("button", "next-button", "Next interrogation");
  nextBtn.type = "button";
  nextBtn.addEventListener("click", onNext);
  nextRow.appendChild(nextBtn);
  container.appendChild(nextRow);
  nextBtn.focus({ preventScroll: true });
}
