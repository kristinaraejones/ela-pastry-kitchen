// Final accusation screen: pick one suspect, one room, one object.

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function buildSelect(label, entries) {
  const wrapper = el("label", "accusation-field");
  wrapper.appendChild(el("span", "accusation-label", label));
  const select = document.createElement("select");
  select.appendChild(new Option("Choose one...", "", true, true));
  entries.forEach((entry) => select.appendChild(new Option(entry.name, entry.id)));
  wrapper.appendChild(select);
  return { wrapper, select };
}

/**
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {object} opts.pools
 * @param {(guess: {suspect:string, room:string, object:string}) => void} opts.onSubmit
 * @param {() => void} opts.onCancel
 */
export function renderAccusationScreen(container, { pools, onSubmit, onCancel }) {
  const screen = el("section", "card accusation-screen");
  screen.appendChild(el("h2", null, "Make Your Accusation"));
  screen.appendChild(
    el("p", "accusation-intro", "Who did it, where, and with what? Choose carefully.")
  );

  const suspectField = buildSelect("Suspect", pools.suspects);
  const roomField = buildSelect("Room", pools.rooms);
  const objectField = buildSelect("Object", pools.objects);

  const form = el("form", "accusation-form");
  [suspectField, roomField, objectField].forEach((f) => form.appendChild(f.wrapper));

  const error = el("p", "accusation-error");

  const buttonRow = el("div", "button-row");
  const cancelBtn = el("button", "secondary-button", "Back to the case");
  cancelBtn.type = "button";
  cancelBtn.addEventListener("click", onCancel);
  const submitBtn = el("button", "primary-button", "Accuse");
  submitBtn.type = "submit";
  buttonRow.appendChild(cancelBtn);
  buttonRow.appendChild(submitBtn);
  form.appendChild(error);
  form.appendChild(buttonRow);

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const guess = {
      suspect: suspectField.select.value,
      room: roomField.select.value,
      object: objectField.select.value,
    };
    if (!guess.suspect || !guess.room || !guess.object) {
      error.textContent = "Pick all three before accusing someone.";
      return;
    }
    onSubmit(guess);
  });

  screen.appendChild(form);
  container.appendChild(screen);
}
