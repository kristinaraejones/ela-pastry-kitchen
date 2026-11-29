// Case Lab: the player adds up to 4 of their own suspects and 4 rooms,
// which get blended into the next case (engine/case-lab.js). This screen
// only edits the name lists; the caller saves them via progress.js.

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildList({ title, hint, placeholder, names, max, onChange }) {
  const section = el("div", "lab-section");
  section.appendChild(el("h3", "notebook-column-title", `${title} (${names.length}/${max})`));
  section.appendChild(el("p", "notebook-hint", hint));

  const list = el("ul", "lab-list");
  names.forEach((name, i) => {
    const row = el("li", "lab-row");
    row.appendChild(el("span", "lab-name", name));
    const remove = el("button", "secondary-button lab-remove", "Remove");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${name}`);
    remove.addEventListener("click", () => onChange(names.filter((_, j) => j !== i)));
    row.appendChild(remove);
    list.appendChild(row);
  });
  section.appendChild(list);

  if (names.length < max) {
    const form = el("form", "answer-form");
    const input = el("input", "text-input");
    input.type = "text";
    input.maxLength = 30;
    input.placeholder = placeholder;
    input.setAttribute("aria-label", `New ${title.toLowerCase().replace(/s$/, "")}`);
    const add = el("button", "primary-button", "Add");
    add.type = "submit";
    form.appendChild(input);
    form.appendChild(add);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) return;
      onChange([...names, name]);
    });
    section.appendChild(form);
  }
  return section;
}

/**
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {{who: string[], where: string[]}} opts.custom
 * @param {number} opts.max - per-category limit
 * @param {(custom: {who: string[], where: string[]}) => void} opts.onChange
 * @param {() => void} opts.onDone
 * @param {string} opts.doneLabel
 */
export function renderCaseLab(container, { custom, max, onChange, onDone, doneLabel }) {
  const screen = el("section", "card case-lab");
  screen.appendChild(el("h2", null, "Case Lab"));
  screen.appendChild(
    el(
      "p",
      "accusation-intro",
      "Write yourself into the mystery! Anyone or anywhere you add here joins your next case alongside the regular suspects and rooms."
    )
  );

  const grid = el("div", "lab-grid");
  grid.appendChild(
    buildList({
      title: "Suspects",
      hint: "A friend, a pet, a favorite character…",
      placeholder: "e.g. Uncle Bob",
      names: custom.who,
      max,
      onChange: (who) => onChange({ ...custom, who }),
    })
  );
  grid.appendChild(
    buildList({
      title: "Rooms",
      hint: "Anywhere a mystery could happen.",
      placeholder: "e.g. Treehouse",
      names: custom.where,
      max,
      onChange: (where) => onChange({ ...custom, where }),
    })
  );
  screen.appendChild(grid);

  const done = el("button", "primary-button", doneLabel);
  done.type = "button";
  done.addEventListener("click", onDone);
  const row = el("div", "button-row lab-done-row");
  row.appendChild(done);
  screen.appendChild(row);

  container.appendChild(screen);
}
