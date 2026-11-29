// The Case Board: a cork board with three pinned note-paper columns — WHO,
// WHERE, WHAT. Anything a revealed clue has eliminated is stamped CLEARED
// automatically (that's a fact the case has established); everything else
// is the player's own reasoning — she taps to cross off or circle.
// A clue that *confirms* the answer never auto-clears the rest: connecting
// that dot is still her job.
//
// Each uncleared card cycles on tap: neutral -> crossed off -> circled as a
// hunch -> neutral. The board redraws only itself on a tap (never the whole app), so
// crossing things off can't interrupt anything running beside it.

import { initialsFor, colorFor } from "./suspect-files.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";

const COLUMNS = [
  { category: "suspect", poolKey: "suspects", title: "Who", pin: "pin-red" },
  { category: "room", poolKey: "rooms", title: "Where", pin: "pin-blue" },
  { category: "object", poolKey: "objects", title: "What", pin: "pin-gold" },
];

const STATE_LABEL = { out: "crossed off", in: "circled as a hunch" };

/** The red string, sagging between the three column pins. */
function buildString() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "cork-string");
  svg.setAttribute("viewBox", "0 0 300 24");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M50 6 Q100 20 150 6 Q200 20 250 6");
  path.setAttribute("fill", "none");
  path.setAttribute("vector-effect", "non-scaling-stroke");
  svg.appendChild(path);
  return svg;
}

function buildCard(entry, category, mark, isCleared, onTap) {
  const item = el("li");
  const card = el("button", "board-card");
  card.type = "button";
  if (isCleared) {
    card.classList.add("board-card-cleared");
    card.disabled = true;
    card.setAttribute("aria-label", `${entry.name}, cleared by a clue`);
  } else {
    if (mark) card.classList.add(mark === "out" ? "board-card-out" : "board-card-in");
    card.setAttribute("aria-label", mark ? `${entry.name}, ${STATE_LABEL[mark]}` : entry.name);
  }

  if (category === "suspect") {
    const badge = el("span", "board-badge", initialsFor(entry.name));
    badge.style.background = colorFor(entry);
    badge.setAttribute("aria-hidden", "true");
    card.appendChild(badge);
  }
  card.appendChild(el("span", "board-card-name", entry.name));
  if (isCleared) {
    card.appendChild(el("span", "board-stamp", "Cleared"));
  } else if (mark) {
    const icon = el("span", "board-card-mark", mark === "out" ? "✗" : "✓");
    icon.setAttribute("aria-hidden", "true");
    card.appendChild(icon);
  }
  card.addEventListener("click", () => onTap(category, entry.id));
  item.appendChild(card);
  return item;
}

/**
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {object} opts.pools - this case's suspects/rooms/objects
 * @param {{suspect: object, room: object, object: object}} opts.marks - mutated in place
 * @param {Array<{kind: string, category: string, value: string}>} [opts.clues] - revealed clues
 * @param {(category: string, id: string) => void} [opts.onMark] - after a card changes
 */
export function renderCaseBoard(container, { pools, marks, clues = [], onMark }) {
  const cleared = new Set(
    clues.filter((c) => c.kind === "eliminate").map((c) => `${c.category}:${c.value}`)
  );
  const board = el("section", "cork-board");
  board.setAttribute("aria-label", "The Case Board");
  container.appendChild(board);

  function onTap(category, id) {
    cycleMark(marks, category, id);
    if (onMark) onMark(category, id);
    draw();
    const again = board.querySelector(`[data-key="${category}:${id}"]`);
    if (again) again.focus();
  }

  function draw() {
    board.innerHTML = "";
    const head = el("div", "cork-head");
    head.appendChild(el("h2", "cork-title", "The Case Board"));
    head.appendChild(el("p", "cork-hint", "Tap a card to cross it off"));
    board.appendChild(head);

    const columns = el("div", "cork-columns");
    columns.appendChild(buildString());
    COLUMNS.forEach(({ category, poolKey, title, pin }) => {
      const entries = pools[poolKey];
      const left = entries.filter(
        (e) => marks[category][e.id] !== "out" && !cleared.has(`${category}:${e.id}`)
      ).length;

      const column = el("div", `cork-column ${pin}`);
      column.appendChild(el("span", "cork-pin"));
      const columnHead = el("div", "cork-column-head");
      columnHead.appendChild(el("h3", "cork-column-title", title));
      columnHead.appendChild(el("span", "cork-column-count", `${left} left`));
      column.appendChild(columnHead);

      const list = el("ul", "cork-list");
      entries.forEach((entry) => {
        const isCleared = cleared.has(`${category}:${entry.id}`);
        const li = buildCard(entry, category, marks[category][entry.id], isCleared, onTap);
        li.firstChild.dataset.key = `${category}:${entry.id}`;
        list.appendChild(li);
      });
      column.appendChild(list);
      columns.appendChild(column);
    });
    board.appendChild(columns);
  }

  draw();
}

/** Fresh, all-neutral marks for a new case. */
export function createEmptyMarks(pools) {
  const empty = (list) => Object.fromEntries(list.map((e) => [e.id, null]));
  return {
    suspect: empty(pools.suspects),
    room: empty(pools.rooms),
    object: empty(pools.objects),
  };
}

const CYCLE = { null: "out", out: "in", in: null };

export function cycleMark(marks, category, id) {
  const current = marks[category][id];
  marks[category][id] = CYCLE[current === null || current === undefined ? "null" : current];
}
