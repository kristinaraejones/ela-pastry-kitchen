// The Chef's Notebook: every word worked on this case — its meaning, a tip,
// and whether it was cracked on the first try — then the clues earned so
// far and the "Still practicing" words. A passive log: it never marks
// anything off for the player; that's what the Case Board is for.

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function statusPill(entry) {
  if (entry.firstTry) return el("span", "word-pill pill-first", "First try");
  if (entry.cracked) return el("span", "word-pill pill-retry", "Cracked on a retry");
  return el("span", "word-pill pill-open", "Still working on it");
}

/**
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {Array<{word: string, subject: string, meaning: string, hint?: string, firstTry: boolean, cracked: boolean}>} opts.words
 *   this case's words, most recent first
 * @param {Array<{text: string}>} opts.clues - revealed clues, in reveal order
 * @param {number} opts.totalClues - length of the full clue queue for this case
 * @param {string[]} [opts.practice] - missed words still being practiced
 */
export function renderNotebook(container, { words, clues, totalClues, practice = [] }) {
  const book = el("section", "card notebook");
  const header = el("div", "panel-header");
  header.appendChild(el("h2", null, "Chef's Notebook"));
  const cracked = words.filter((w) => w.cracked).length;
  const firstTry = words.filter((w) => w.firstTry).length;
  header.appendChild(el("span", "panel-count", `${cracked} cracked · ${firstTry} on the first try`));
  book.appendChild(header);

  if (words.length === 0) {
    book.appendChild(el("p", "case-board-empty", "No words yet — head to Interrogation to crack your first one."));
  } else {
    const list = el("ul", "word-log");
    words.forEach((entry) => {
      const row = el("li", "word-entry");
      const top = el("div", "word-entry-top");
      top.appendChild(el("strong", "word-entry-word", entry.word));
      top.appendChild(el("span", "word-entry-subject", entry.subject));
      top.appendChild(statusPill(entry));
      row.appendChild(top);
      if (entry.meaning) row.appendChild(el("p", "word-entry-meaning", entry.meaning));
      if (entry.hint) row.appendChild(el("p", "word-entry-hint", entry.hint));
      list.appendChild(row);
    });
    book.appendChild(list);
  }

  const clueBox = el("div", "notebook-section");
  clueBox.appendChild(el("h3", "section-title", `Clues so far · ${clues.length} of ${totalClues}`));
  if (clues.length === 0) {
    clueBox.appendChild(el("p", "panel-hint", "Each word you crack earns a clue — they'll be listed here."));
  } else {
    const list = el("ol", "clue-list");
    clues.forEach((clue) => list.appendChild(el("li", "clue-item", clue.text)));
    clueBox.appendChild(list);
  }
  book.appendChild(clueBox);

  const practiceBox = el("div", "notebook-section");
  practiceBox.appendChild(el("h3", "section-title", "Still practicing"));
  if (practice.length === 0) {
    practiceBox.appendChild(
      el("p", "panel-hint", "Nothing yet — any word you miss lands here until you get it right.")
    );
  } else {
    const chips = el("ul", "chip-list");
    // Most recent miss first.
    practice
      .slice()
      .reverse()
      .forEach((word) => chips.appendChild(el("li", "chip", word)));
    practiceBox.appendChild(chips);
  }
  book.appendChild(practiceBox);

  container.appendChild(book);
}
