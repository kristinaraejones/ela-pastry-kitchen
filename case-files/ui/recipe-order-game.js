// Bonus Round: Kitchen Rush. Drag the shuffled steps back into order (or
// use the up/down arrows) before the 60-second clock runs out. Reuses the
// same "correct -> earn clues" hook as regular questions via onComplete.
//
// The clock only starts when the player taps "Start the clock"; until then
// the steps are dimmed and locked. Running out of time doesn't end the
// round — "Try again" reshuffles and restarts the clock.
//
// Self-contained: manages its own timer and reordering state without
// triggering a full app re-render on every move, so dragging/ticking don't
// get interrupted. Only calls back out once, on a successful plating.

import { pickRecipe, shuffleSteps, isCorrectOrder } from "../minigames/recipe-order.js";
import { play } from "./sfx.js";

const URGENT_SECONDS = 10;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {object[]} opts.recipes
 * @param {number} [opts.timeLimitSeconds]
 * @param {(success: boolean) => void} opts.onComplete
 */
export function renderRecipeOrder(container, { recipes, timeLimitSeconds = 60, onComplete }) {
  const recipe = pickRecipe(recipes);
  let order = shuffleSteps(recipe);
  let phase = "ready"; // ready | running | won | timeup
  let remaining = timeLimitSeconds;
  let dragIndex = null;
  let timerId = null;

  const card = el("section", "card recipe-order");
  card.appendChild(el("h2", null, "Bonus Round: Kitchen Rush"));
  card.appendChild(el("p", "recipe-name", recipe.name));
  card.appendChild(
    el(
      "p",
      "recipe-hint",
      `Put the steps in order before the ${timeLimitSeconds}-second clock runs out. Drag them, or use the arrows.`
    )
  );

  const timerBar = el("div", "timer-bar");
  const timerFill = el("div", "timer-fill");
  timerBar.appendChild(timerFill);
  card.appendChild(timerBar);
  const timerLabel = el("p", "timer-label");
  card.appendChild(timerLabel);

  const startRow = el("div", "rush-start-row");
  const startBtn = el("button", "primary-button", "⏱ Start the clock");
  startBtn.type = "button";
  startBtn.addEventListener("click", startClock);
  startRow.appendChild(startBtn);
  card.appendChild(startRow);

  const list = el("ol", "recipe-steps");
  card.appendChild(list);

  const feedback = el("p", "recipe-feedback");
  feedback.setAttribute("aria-live", "polite");
  card.appendChild(feedback);

  const retryRow = el("div", "rush-start-row");
  retryRow.hidden = true;
  const retryBtn = el("button", "primary-button", "Try again");
  retryBtn.type = "button";
  retryBtn.addEventListener("click", tryAgain);
  retryRow.appendChild(retryBtn);
  card.appendChild(retryRow);

  container.appendChild(card);

  function canMove() {
    return phase === "running";
  }

  function updateTimer() {
    const shown = Math.max(remaining, 0);
    timerLabel.textContent = phase === "ready" ? `${timeLimitSeconds}s on the clock` : `${shown}s remaining`;
    timerFill.style.width = `${(shown / timeLimitSeconds) * 100}%`;
    const urgent = phase === "running" && shown <= URGENT_SECONDS;
    timerBar.classList.toggle("timer-urgent", urgent);
    timerLabel.classList.toggle("timer-label-urgent", urgent);
  }

  function renderList() {
    list.innerHTML = "";
    list.classList.toggle("recipe-steps-locked", phase === "ready" || phase === "timeup");
    order.forEach((step, i) => {
      const li = el("li", "recipe-step");
      li.draggable = canMove();

      li.addEventListener("dragstart", () => {
        dragIndex = i;
      });
      li.addEventListener("dragover", (e) => e.preventDefault());
      li.addEventListener("drop", (e) => {
        e.preventDefault();
        if (dragIndex === null || dragIndex === i) return;
        moveStep(dragIndex, i);
        dragIndex = null;
      });

      li.appendChild(el("span", "drag-handle", "⠿"));
      li.appendChild(el("span", "step-text", step.text));

      const controls = el("span", "step-controls");
      const upBtn = el("button", "arrow-button", "↑");
      upBtn.type = "button";
      upBtn.setAttribute("aria-label", "Move step up");
      upBtn.disabled = !canMove() || i === 0;
      upBtn.addEventListener("click", () => moveStep(i, i - 1));
      const downBtn = el("button", "arrow-button", "↓");
      downBtn.type = "button";
      downBtn.setAttribute("aria-label", "Move step down");
      downBtn.disabled = !canMove() || i === order.length - 1;
      downBtn.addEventListener("click", () => moveStep(i, i + 1));
      controls.appendChild(upBtn);
      controls.appendChild(downBtn);
      li.appendChild(controls);

      list.appendChild(li);
    });
  }

  function moveStep(from, to) {
    if (!canMove() || to < 0 || to >= order.length) return;
    const [item] = order.splice(from, 1);
    order.splice(to, 0, item);
    play("blip");
    renderList();
    if (isCorrectOrder(order)) succeed();
  }

  function startClock() {
    phase = "running";
    remaining = timeLimitSeconds;
    startRow.hidden = true;
    retryRow.hidden = true;
    feedback.textContent = "";
    feedback.className = "recipe-feedback";
    renderList();
    updateTimer();
    clearInterval(timerId);
    timerId = setInterval(tick, 1000);
  }

  function tick() {
    // Guard against a stray tick after the player has navigated away —
    // the DOM this round rendered into may already be detached.
    if (!card.isConnected) {
      clearInterval(timerId);
      return;
    }
    remaining -= 1;
    updateTimer();
    if (remaining <= 0) {
      timeUp();
    } else if (remaining < URGENT_SECONDS) {
      play("tick");
    }
  }

  function succeed() {
    if (phase !== "running") return;
    phase = "won";
    clearInterval(timerId);
    renderList();
    updateTimer();
    feedback.textContent = "Perfectly plated! Bonus clues unlocked.";
    feedback.classList.add("feedback-correct");
    card.classList.add("card-flash-correct");
    play("correct");
    setTimeout(() => onComplete(true), 1000);
  }

  function timeUp() {
    if (phase !== "running") return;
    phase = "timeup";
    clearInterval(timerId);
    renderList();
    updateTimer();
    feedback.textContent = "Time's up! The kitchen's still standing — want another go?";
    feedback.classList.add("feedback-incorrect");
    retryRow.hidden = false;
    play("wrong");
  }

  function tryAgain() {
    order = shuffleSteps(recipe);
    startClock();
  }

  renderList();
  updateTimer();
}
