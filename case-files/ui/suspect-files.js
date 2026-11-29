// Suspect Files: one card per suspect — initials badge, name, role, quirk —
// stamped SUSPECT until a revealed elimination clue clears them. Only
// explicit eliminations flip the stamp; a "confirm" clue doesn't auto-clear
// everyone else, since connecting those dots is the player's job.

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Kitchen titles that lead a name ("Sous Chef Adelyn") aren't initials.
const TITLE_WORDS = new Set(["chef", "sous", "pastry", "grill", "master"]);

const FALLBACK_COLORS = ["#a3431f", "#506339", "#2f5d7c", "#7a4f12", "#8a3f6b", "#3f6b5e"];

export function initialsFor(name) {
  const words = name.split(/\s+/).filter((w) => w && !TITLE_WORDS.has(w.toLowerCase()));
  // One word ("Kenley", "JustinCooksGood") -> its first letter.
  if (words.length === 1) return words[0][0].toUpperCase();
  const source = words.length > 0 ? words : name.split(/\s+/);
  return source
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

export function colorFor(suspect) {
  if (suspect.color) return suspect.color;
  let hash = 0;
  for (const ch of suspect.id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length];
}

/**
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {object[]} opts.suspects - this case's suspect pool
 * @param {object[]} opts.clues - revealed clues (same list the Case Board shows)
 */
const SVG_NS = "http://www.w3.org/2000/svg";

/** A little chef's toque that sits on top of each suspect's badge. */
function chefHat() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "suspect-hat");
  svg.setAttribute("viewBox", "0 0 40 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute(
    "d",
    "M10 22 V15 C4 15 3 7 9 6 C10 1 17 0 20 3 C23 0 30 1 31 6 C37 7 36 15 30 15 V22 Z"
  );
  svg.appendChild(path);
  const band = document.createElementNS(SVG_NS, "path");
  band.setAttribute("d", "M10 18 H30");
  svg.appendChild(band);
  return svg;
}

export function renderSuspectFiles(container, { suspects, clues }) {
  const cleared = new Set(
    clues
      .filter((clue) => clue.kind === "eliminate" && clue.category === "suspect")
      .map((clue) => clue.value)
  );

  const section = el("section", "suspect-files");
  section.appendChild(el("h2", "panel-title", "Suspect Files"));

  const grid = el("div", "suspect-grid");
  suspects.forEach((suspect) => {
    const isCleared = cleared.has(suspect.id);
    const file = el("article", isCleared ? "suspect-card suspect-cleared" : "suspect-card");

    const avatar = el("div", "suspect-avatar");
    avatar.setAttribute("aria-hidden", "true");
    avatar.appendChild(chefHat());
    const badge = el("div", "suspect-badge", initialsFor(suspect.name));
    badge.style.background = colorFor(suspect);
    avatar.appendChild(badge);
    file.appendChild(avatar);

    const info = el("div", "suspect-info");
    info.appendChild(el("h3", "suspect-name", suspect.name));
    if (suspect.role) info.appendChild(el("p", "suspect-role", suspect.role));
    if (suspect.quirk) info.appendChild(el("p", "suspect-quirk", suspect.quirk));
    file.appendChild(info);

    file.appendChild(el("span", isCleared ? "suspect-stamp stamp-cleared" : "suspect-stamp", isCleared ? "Cleared" : "Suspect"));
    grid.appendChild(file);
  });
  section.appendChild(grid);

  container.appendChild(section);
}
