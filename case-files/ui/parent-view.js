// Parent-facing report: what Kenley actually answered, right or wrong, plus
// the optional remote-sync setting. Reads local state only — the caller
// (app.js) owns persistence via engine/parent-sync.js.

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * @param {HTMLElement} container
 * @param {object} opts
 * @param {object} opts.settings - { webAppUrl, lastSyncAt, lastSyncOk }
 * @param {object[]} opts.log - recent answer-log entries, newest first
 * @param {(url: string) => void} opts.onSaveUrl
 */
export function renderParentView(container, { settings, log, onSaveUrl }) {
  const wrap = el("section", "card parent-view");
  wrap.appendChild(el("h2", null, "Parent Report"));
  wrap.appendChild(
    el(
      "p",
      "parent-view-intro",
      "Every question Kenley answers shows up here — right or wrong — so you can see what she's missing without playing yourself."
    )
  );

  const settingsBox = el("div", "parent-sync-settings");
  settingsBox.appendChild(el("h3", null, "Sync to your phone/computer (optional)"));
  settingsBox.appendChild(
    el(
      "p",
      "parent-view-hint",
      "Paste the same ELA Pastry Kitchen Apps Script Web App URL to also see her answers there, from any device."
    )
  );
  const form = el("form", "answer-form");
  const input = el("input", "text-input");
  input.type = "text";
  input.placeholder = "https://script.google.com/macros/s/XXXX/exec";
  input.value = settings.webAppUrl || "";
  const submit = el("button", "primary-button", "Save");
  submit.type = "submit";
  form.appendChild(input);
  form.appendChild(submit);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    onSaveUrl(input.value);
  });
  settingsBox.appendChild(form);

  if (settings.webAppUrl) {
    const statusText = settings.lastSyncOk === false
      ? "⚠️ Last sync failed — check the URL and your connection."
      : settings.lastSyncAt
        ? `✅ Last synced ${new Date(settings.lastSyncAt).toLocaleString()}`
        : "Not synced yet.";
    settingsBox.appendChild(el("p", "sync-status", statusText));
  }
  wrap.appendChild(settingsBox);

  wrap.appendChild(el("h3", null, "Recent answers"));
  if (log.length === 0) {
    wrap.appendChild(el("p", "case-board-empty", "No questions answered yet this session."));
  } else {
    const list = el("div", "parent-answer-list");
    log.forEach((entry) => {
      const row = el("div", `parent-answer-row ${entry.correct ? "answer-correct" : "answer-wrong"}`);
      row.appendChild(el("strong", null, `${entry.correct ? "✅" : "❌"} ${entry.word}`));
      const meta = el(
        "div",
        "meta",
        `${entry.subject || ""} · ${new Date(entry.timestamp).toLocaleString()}`
      );
      row.appendChild(meta);
      if (!entry.correct) {
        row.appendChild(
          el("div", "answer-detail", `Answered: "${entry.givenAnswer}" — Correct: "${entry.correctAnswer}"`)
        );
      }
      list.appendChild(row);
    });
    wrap.appendChild(list);
  }

  container.appendChild(wrap);
}
