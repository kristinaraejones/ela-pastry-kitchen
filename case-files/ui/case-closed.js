// Case-closed extras shown after a correct accusation: the Detective's
// Report (the solution told as a little story) and the written confession,
// where word chips light up live as this case's words get used. The
// confession is free writing — nothing here is graded or saved.

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches the word and its common forms: longer words by stem
 * ("detective" also catches "detectives"; "resilient" catches
 * "resilience"), short ones exactly, so "than" doesn't match "thank". */
export function wordPattern(word) {
  const lower = word.toLowerCase().replace(/[‘’]/g, "'");
  if (lower.length < 6) return new RegExp(`\\b${escapeRegExp(lower)}\\b`, "i");
  const stem = lower.slice(0, Math.max(5, lower.length - 2));
  return new RegExp(`\\b${escapeRegExp(stem)}[\\w']*`, "i");
}

/**
 * @param {HTMLElement} container
 * @param {{who: string, where: string, what: string, motive: string}} opts
 */
export function renderDetectiveReport(container, { who, where, what, motive }) {
  const report = el("div", "detective-report");
  report.appendChild(el("h3", "detective-report-title", "Detective's Report"));
  report.appendChild(
    el(
      "p",
      "detective-report-text",
      `${who} slipped into the ${where} after closing and took the ${what}. The reason? They ${motive}.`
    )
  );
  container.appendChild(report);
}

/**
 * @param {HTMLElement} container
 * @param {{words: string[]}} opts - this case's words, offered as chips
 */
export function renderConfession(container, { words }) {
  const box = el("div", "confession");
  const label = el("label", "confession-label", "Write the confession in 1–2 sentences. Use at least two of this case's words.");
  label.htmlFor = "confession-text";
  box.appendChild(label);

  const chips = el("ul", "chip-list");
  const chipEls = words.map((word) => {
    const chip = el("li", "chip", word);
    chips.appendChild(chip);
    return { word, chip, pattern: wordPattern(word) };
  });
  box.appendChild(chips);

  const textarea = el("textarea", "confession-text");
  textarea.id = "confession-text";
  textarea.rows = 3;
  textarea.placeholder = "It was me! I…";
  box.appendChild(textarea);

  const wizard = el("p", "word-wizard");
  wizard.setAttribute("aria-live", "polite");
  box.appendChild(wizard);

  textarea.addEventListener("input", () => {
    const text = textarea.value.replace(/[‘’]/g, "'");
    let used = 0;
    chipEls.forEach(({ word, chip, pattern }) => {
      const hit = pattern.test(text);
      if (hit) used += 1;
      chip.classList.toggle("chip-used", hit);
      chip.textContent = hit ? `✓ ${word}` : word;
    });
    wizard.textContent = used >= 2 ? `🪄 Word Wizard! You used ${used} of this case's words.` : "";
  });

  container.appendChild(box);
}
