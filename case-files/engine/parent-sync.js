// Parent visibility: a local answer log (works offline, same device) plus an
// optional push of every graded answer to the same Google Sheet/Apps Script
// backend the ELA Pastry Kitchen app already uses — so Kristina can also
// check from her own phone/computer without touching Kenley's device. Both
// are best-effort: a failed or unconfigured sync never blocks gameplay.

const SETTINGS_KEY = "root-and-bloom-case-files:parent-sync";
const LOG_KEY = "root-and-bloom-case-files:answer-log";
const MAX_LOCAL_LOG = 50;
const STUDENT = "kenley";

// Same Apps Script Web App the ELA Pastry Kitchen app itself uses (see its
// config.js) — baked in as the default so every device Kenley plays on
// syncs automatically, with no per-device setup. Still overridable below.
const DEFAULT_WEB_APP_URL = "https://script.google.com/macros/s/AKfycbzV1ftuxqDxkBbRelL0OoYRPGXTDSGwqN8-q290MF2kWHh5_X83RYWkkKZu_2fGqffH9g/exec";

function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // fall through to defaults
  }
  return { webAppUrl: DEFAULT_WEB_APP_URL, lastSyncAt: null, lastSyncOk: null };
}

function saveSettings(settings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // Settings just won't persist this session.
  }
}

function loadLocalLog() {
  try {
    const raw = localStorage.getItem(LOG_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveLocalLog(log) {
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(log));
  } catch {
    // Log just won't persist this session.
  }
}

/** Records one graded answer locally (always) and pushes it to the parent
 * Google Sheet if a Web App URL has been set (best-effort, never throws). */
function recordAnswer({ subject, word, question, givenAnswer, correctAnswer, wasCorrect }) {
  const entry = {
    timestamp: new Date().toISOString(),
    subject: subject || "",
    word,
    question: question || "",
    givenAnswer,
    correctAnswer,
    correct: wasCorrect,
  };

  const log = loadLocalLog();
  log.push(entry);
  while (log.length > MAX_LOCAL_LOG) log.shift();
  saveLocalLog(log);

  const settings = loadSettings();
  if (!settings.webAppUrl) return;
  fetch(settings.webAppUrl, {
    method: "POST",
    body: JSON.stringify({
      action: "logAnswer",
      student: STUDENT,
      game: "Case Files",
      subject: entry.subject,
      word: entry.word,
      question: entry.question,
      given_answer: entry.givenAnswer,
      correct_answer: entry.correctAnswer,
      correct: entry.correct,
    }),
  })
    .then(() => {
      settings.lastSyncOk = true;
      settings.lastSyncAt = new Date().toISOString();
      saveSettings(settings);
    })
    .catch(() => {
      settings.lastSyncOk = false;
      settings.lastSyncAt = new Date().toISOString();
      saveSettings(settings);
    });
}

function setWebAppUrl(url) {
  const settings = loadSettings();
  settings.webAppUrl = url.trim();
  saveSettings(settings);
}

function getRecentLog(n = MAX_LOCAL_LOG) {
  return loadLocalLog().slice(-n).reverse();
}

export { recordAnswer, setWebAppUrl, loadSettings, getRecentLog };
