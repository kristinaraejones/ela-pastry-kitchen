// The ELA Pastry Kitchen — frontend
// Ports the validated mockup's rendering/interaction logic against the
// Apps Script + Google Sheet API instead of localStorage. See
// apps-script/Code.gs for the API contract this file talks to.

const SUBJECT_ORDER = ["vocab", "spelling", "grammar", "reading", "writing"];
const CHILD_META = {
  kenley: { name: "Kenley", subtitle: "GRADE 7 · ELA · FALL TERM" },
  adelyn: { name: "Adelyn", subtitle: "GRADE 4 · ELA · FALL TERM" }
};
const TAG_ABBREV = {
  "Prepositional": "PREP", "Appositive": "APP", "Participial": "PART",
  "Subject": "S", "Verb": "V", "Direct Object": "DO", "Indirect Object": "IO", "Subject Complement": "SC",
  "Action Verb": "AV", "Linking Verb": "LV"
};

let API_URL = "";
let currentChild = "kenley";
let currentView = "kenley";
let openStation = null;
let posPopupOpen = null;
let conceptPopupOpen = null;
let phraseRangeStart = null;
let pendingPhraseRange = null;
let parentNavWeek = null;      // parent-only week browser; null = not yet landed on current week
let exportControlsReady = false; // guards one-time default-fill of the export range inputs
let chefNoteOpen = null;       // { key, id } — the read-and-acknowledge overlay for a chef's note on a past week's task

let DATA = null;   // current child's { subjectKey: {name, tag, tasks:[...]} }
let state = null;  // current child's { subjectKey: { tasks: { taskId: {...} } } }
let settings = { weeks: { kenley: 1, adelyn: 1 }, termFinalsUnlocked: false, monthlyTestOverride: null, vocabGameSynced: { kenley: "", adelyn: "" }, allowAhead: { kenley: false, adelyn: false }, treatsEarned: { kenley: [], adelyn: [] } };

const childrenCache = {};   // { kenley: {DATA, state} }
const reviewPoolCache = {}; // { kenley: [ {word,timesMissed,...} ] }
const answerLogCache = {}; // { kenley: [ {timestamp,game,subject,word,question,givenAnswer,correctAnswer,correct} ] }
const markersCache = {};    // { kenley: {vocab: 3, ...} }
const burnLogCache = {};    // { kenley: [ {...} ] }
const banksCache = {};      // { kenley: {vocab:[...], spelling:[...], ...} }

// ---------- API layer ----------

function resolveApiUrl() {
  const stored = localStorage.getItem("elaApiUrl");
  if (stored) return stored;
  if (typeof DEFAULT_API_URL !== "undefined" && DEFAULT_API_URL) {
    // Persist it on first successful use so every load after this one is
    // independent of config.js loading/executing correctly at all — a
    // device that saw it once can never hit the "connect the kitchen"
    // screen again, regardless of what caused config.js to come back
    // empty that one time.
    try { localStorage.setItem("elaApiUrl", DEFAULT_API_URL); } catch (e) {}
    return DEFAULT_API_URL;
  }
  return "";
}

const BOOTSTRAP_CACHE_PREFIX = "elaBootstrapCache_";

async function apiGetBootstrap(student) {
  try {
    const res = await fetch(`${API_URL}?action=bootstrap&student=${encodeURIComponent(student)}`);
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || "Bootstrap failed");
    try { localStorage.setItem(BOOTSTRAP_CACHE_PREFIX + student, JSON.stringify(json)); } catch (e) {}
    return json;
  } catch (err) {
    const cached = localStorage.getItem(BOOTSTRAP_CACHE_PREFIX + student);
    if (!cached) throw err;
    const parsed = JSON.parse(cached);
    parsed._offline = true;
    applyQueuedWritesToBootstrap(parsed, student);
    return parsed;
  }
}

// Reconciles the last-known-good bootstrap snapshot with any writes still
// sitting in the offline queue, so reopening the app offline (after already
// having worked offline once) doesn't show stale/reverted task state.
function applyQueuedWritesToBootstrap(resp, student) {
  const queue = loadWriteQueue();
  if (queue.length === 0) return;
  const subByTaskId = {};
  (resp.submissions || []).forEach(s => { subByTaskId[s.task_id] = s; });
  resp.settings = resp.settings || {};
  queue.forEach(item => {
    if (item.action === "saveSubmission" && item.payload.student === student) {
      subByTaskId[item.payload.task_id] = { ...subByTaskId[item.payload.task_id], ...item.payload };
    } else if (item.action === "saveSetting") {
      resp.settings[item.payload.key] = item.payload.value;
    }
  });
  resp.submissions = Object.values(subByTaskId);
}

// ---------- Offline write queue ----------
// apiPost's callers already update local `state`/`settings` synchronously
// before calling it — every call site is fire-and-forget (`.catch(() => {})`).
// That means the UI is already optimistic, so going offline just means
// queuing the persistence call instead of losing it.

const WRITE_QUEUE_KEY = "elaWriteQueue";
let flushInFlight = false;

function loadWriteQueue() {
  try { return JSON.parse(localStorage.getItem(WRITE_QUEUE_KEY)) || []; }
  catch (e) { return []; }
}
function saveWriteQueue(q) {
  localStorage.setItem(WRITE_QUEUE_KEY, JSON.stringify(q));
}
function queueWrite(action, payload) {
  const q = loadWriteQueue();
  q.push({ action, payload, queuedAt: Date.now() });
  saveWriteQueue(q);
  updateOfflineBanner();
}

async function flushWriteQueue() {
  if (flushInFlight || !navigator.onLine) { updateOfflineBanner(); return; }
  flushInFlight = true;
  try {
    while (true) {
      const q = loadWriteQueue();
      if (q.length === 0) break;
      const item = q[0];
      try {
        const res = await fetch(API_URL, { method: "POST", body: JSON.stringify({ action: item.action, ...item.payload }) });
        const json = await res.json();
        if (!json.ok) console.error("Dropped queued write (server rejected):", item, json.error);
      } catch (err) {
        break; // still unreachable — stop draining, leave the rest queued
      }
      const remaining = loadWriteQueue();
      remaining.shift();
      saveWriteQueue(remaining);
    }
  } finally {
    flushInFlight = false;
    updateOfflineBanner();
  }
}

function updateOfflineBanner() {
  const el = document.getElementById("syncBanner");
  if (!el) return;
  const q = loadWriteQueue();
  if (!navigator.onLine) {
    el.textContent = q.length > 0
      ? `📴 Offline — working from saved lesson data. ${q.length} change${q.length === 1 ? "" : "s"} will sync once you're back online.`
      : "📴 Offline — working from saved lesson data.";
    el.style.display = "block";
  } else if (q.length > 0) {
    el.textContent = `🔄 Syncing ${q.length} saved change${q.length === 1 ? "" : "s"}…`;
    el.style.display = "block";
  } else {
    el.style.display = "none";
  }
}

window.addEventListener("online", flushWriteQueue);
window.addEventListener("offline", updateOfflineBanner);

async function apiPost(action, payload) {
  if (!navigator.onLine) {
    queueWrite(action, payload);
    return { ok: true, queued: true };
  }
  try {
    const res = await fetch(API_URL, { method: "POST", body: JSON.stringify({ action, ...payload }) });
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || "Request failed");
    clearSyncError();
    return json;
  } catch (err) {
    if (err instanceof TypeError) {
      // fetch couldn't even complete (offline/unreachable) — queue instead of losing it
      queueWrite(action, payload);
      return { ok: true, queued: true };
    }
    console.error("apiPost failed:", action, err);
    showSyncError("Couldn't save your last update — check the connection and try again.");
    throw err;
  }
}

function showSyncError(msg) {
  const el = document.getElementById("syncBanner");
  if (!el) return;
  el.textContent = "⚠️ " + msg;
  el.style.display = "block";
}
function clearSyncError() {
  updateOfflineBanner();
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(err => console.error("SW registration failed:", err));
  });
}

// ---------- Setup / connect screen ----------

function showSetupOverlay(errorMsg) {
  document.getElementById("loadingNote").style.display = "none";
  document.getElementById("board").style.display = "none";
  const overlay = document.getElementById("setupOverlay");
  overlay.style.display = "flex";
  const errEl = document.getElementById("setupError");
  if (errorMsg) {
    errEl.textContent = errorMsg;
    errEl.style.display = "block";
  } else {
    errEl.style.display = "none";
  }
}

function submitSetupUrl() {
  const val = document.getElementById("setupUrlInput").value.trim();
  if (!val.startsWith("http")) {
    document.getElementById("setupError").textContent = "That doesn't look like a URL — paste the full Web App URL from Apps Script.";
    document.getElementById("setupError").style.display = "block";
    return;
  }
  localStorage.setItem("elaApiUrl", val);
  document.getElementById("setupOverlay").style.display = "none";
  document.getElementById("loadingNote").style.display = "block";
  init();
}

// ---------- Boot ----------

// Which kid's kitchen to open first: ?kid=adelyn (or #adelyn) in the link wins,
// otherwise whoever was last open on this device, otherwise Kenley.
function pickStartChild() {
  try {
    const fromUrl = (new URLSearchParams(location.search).get("kid") || location.hash.replace("#", "")).toLowerCase();
    if (CHILD_META[fromUrl]) return fromUrl;
    const last = localStorage.getItem("elaLastChild");
    if (CHILD_META[last]) return last;
  } catch (e) {}
  return "kenley";
}

async function init() {
  API_URL = resolveApiUrl();
  if (!API_URL) {
    showSetupOverlay();
    return;
  }
  try {
    const startChild = pickStartChild();
    await loadChild(startChild);
    settings = parseSettings(childrenCache._settings);
    autoMarkVocabGamePlayed(startChild);
    currentChild = startChild;
    DATA = childrenCache[startChild].DATA;
    state = childrenCache[startChild].state;
    document.getElementById("loadingNote").style.display = "none";
    document.getElementById("board").style.display = "block";
    render();
    updateOfflineBanner();
    flushWriteQueue();
  } catch (err) {
    console.error(err);
    showSetupOverlay("Couldn't reach that URL: " + err.message + ". Double-check it and try again.");
  }
}

async function loadChild(student) {
  const resp = await apiGetBootstrap(student);
  childrenCache._settings = resp.settings; // shared/global, same on every bootstrap call
  const studentWeek = parseSettings(resp.settings).weeks[student] || 1;
  const built = buildChildFromBootstrap(resp, studentWeek, student);
  childrenCache[student] = built;
  reviewPoolCache[student] = resp.reviewPool;
  answerLogCache[student] = resp.answerLog || [];
  projectsCache[student] = extractProjects(resp.submissions);
  manualStandardsCache[student] = extractManualStandards(resp.submissions);
  markersCache[student] = resp.markers;
  burnLogCache[student] = resp.burnLog;
  banksCache[student] = resp.banks;
}

function parseSettings(raw) {
  raw = raw || {};
  const override = raw.monthlyTestOverride === "true" ? true : raw.monthlyTestOverride === "false" ? false : null;
  const weeks = {};
  const vocabGameSynced = {};
  const allowAhead = {};
  const treatsEarned = {};
  Object.keys(CHILD_META).forEach(id => {
    treatsEarned[id] = String(raw[`${id}_treats_earned`] || "").split(",").map(Number).filter(Boolean);
    weeks[id] = Number(raw[`${id}_current_week`]) || 1;
    vocabGameSynced[id] = raw[`${id}_vocabgame_synced_ts`] || "";
    allowAhead[id] = raw[`${id}_allow_ahead`] === "true" || raw[`${id}_allow_ahead`] === true;
  });
  return {
    weeks,
    termFinalsUnlocked: raw.termFinalsUnlocked === "true" || raw.termFinalsUnlocked === true,
    monthlyTestOverride: override,
    vocabGameSynced,
    allowAhead,
    treatsEarned
  };
}

function buildChildFromBootstrap(resp, week, student) {
  const DATA = {};
  SUBJECT_ORDER.forEach(subjectKey => {
    const tasksForSubject = resp.schedule.filter(t => t.subject_key === subjectKey);
    if (tasksForSubject.length === 0) return;
    const tagsByWeek = {};
    tasksForSubject.forEach(t => { tagsByWeek[Number(t.week_number) || 1] = t.subject_tag; });
    let tasks = tasksForSubject.map(t => Object.assign(
      { id: t.id, type: t.type, label: t.label, dynamic: t.dynamic, termFinal: t.termFinal, monthlyTest: t.monthlyTest, week_number: Number(t.week_number) || 1 },
      t.content || {}
    ));
    if (subjectKey === "vocab") {
      tasks = injectWordRecipeTasks(tasks);
      tasks = injectCaseFilesTasks(tasks, student);
    }
    DATA[subjectKey] = {
      name: tasksForSubject[0].subject_name,
      tag: tasksForSubject[0].subject_tag, // fallback for weeks with no dedicated tag (e.g. Adelyn's single-week placeholders)
      tagsByWeek,
      tasks
    };
  });

  const subMap = {};
  resp.submissions.forEach(s => { subMap[s.task_id] = s; });

  const state = {};
  Object.keys(DATA).forEach(key => {
    state[key] = { tasks: {} };
    // A task id that repeats across weeks (Adelyn's "Play in the Word Bakery" is avwb
    // in all 36 weeks) or the standing review drill shares ONE submission/state, so
    // it has to be re-earned each week instead of staying done forever.
    const idCounts = {};
    DATA[key].tasks.forEach(t => { idCounts[t.id] = (idCounts[t.id] || 0) + 1; });
    DATA[key].tasks.forEach(t => { t.recurring = t.dynamic === "reviewPool" || idCounts[t.id] > 1; });
    DATA[key].tasks.forEach(t => {
      const sub = subMap[t.id];
      const a = (sub && sub.answers) || {};
      // The review-words drill (dynamic:'reviewPool') is the one standing task
      // meant to be redone every week, not just once ever — its id is the same
      // across all weeks (it's a single seeded row, not re-seeded weekly like
      // regular lesson/dictation tasks), so its stored submission would
      // otherwise still read as "done" (with last week's graded results) the
      // moment a new week starts. Treat it as fresh whenever the submission's
      // recorded week doesn't match the week actually being viewed; the
      // underlying missed-word pool itself (reviewPoolCache/ReviewPool sheet)
      // is unaffected — only this per-attempt submission record resets.
      const stale = t.recurring && sub && Number(a.completedWeek) !== week;
      const effSub = stale ? null : sub;
      const effA = stale ? {} : a;
      const base = {
        open: false,
        done: effSub ? ["complete", "needs_review", "reviewed"].includes(effSub.status) : false,
        needsReview: effSub ? effSub.status === "needs_review" : false,
        reviewed: effSub ? effSub.status === "reviewed" : false,
        sentBack: effSub ? effSub.status === "sent_back" : false,
        answers: effA.answers || {},
        score: (effSub && effSub.score) || null,
        parentComment: (effSub && effSub.parent_comment) || null,
        // Whether she's clicked "I've read this note" on the current parentComment.
        // Reset to false any time a parent leaves a fresh comment (approveReflection /
        // sendBackReflection) — see those functions.
        commentAcked: !!effA.commentAcked,
        results: effA.results || null,
        history: a.history || [],
        completedWeek: effA.completedWeek || null
      };
      if (t.type === "pos-tagger") base.labels = a.labels || new Array(t.sentence.length).fill(null);
      if (t.type === "phrase-tagger") base.selections = a.selections || [];
      if (t.type === "concept-check") base.labels = a.labels || {};
      state[key].tasks[t.id] = base;
    });
  });
  return { DATA, state };
}

// A blank, not-started state for one task (right shape for its type).
function freshTaskState(t) {
  const base = { open: false, done: false, needsReview: false, reviewed: false, sentBack: false, answers: {}, score: null, parentComment: null, commentAcked: false, results: null, history: [] };
  if (t.type === "pos-tagger") base.labels = new Array(t.sentence.length).fill(null);
  if (t.type === "phrase-tagger") base.selections = [];
  if (t.type === "concept-check") base.labels = {};
  return base;
}

function deriveStatus(s) {
  if (s.sentBack && !s.done) return "sent_back";
  if (s.reviewed) return "reviewed";
  if (s.needsReview) return "needs_review";
  if (s.done) return "complete";
  return "not_started";
}

// Human-readable version of deriveStatus, shared by the past-week report and the PDF export.
function statusLabel(s) {
  if (s.sentBack && !s.done) return "Sent back — awaiting resubmission";
  if (s.reviewed) return "Reviewed & approved";
  if (s.needsReview) return "Submitted — awaiting review";
  if (s.done) return "Complete";
  return "Not started";
}

function persistTaskFor(student, s, id) {
  // Stamp which week this was finished in, so a task that repeats every week
  // (see `recurring` in buildChildFromBootstrap) can tell last week's "done" from this week's.
  s.completedWeek = s.done ? (settings.weeks[student] || 1) : null;
  apiPost("saveSubmission", {
    student,
    task_id: id,
    status: deriveStatus(s),
    score: s.score || "",
    parent_comment: s.parentComment || "",
    answers: { answers: s.answers, labels: s.labels, selections: s.selections, results: s.results, history: s.history || [], commentAcked: !!s.commentAcked, completedWeek: s.completedWeek || null }
  }).catch(() => {});
}
function persistTask(key, id) {
  persistTaskFor(currentChild, state[key].tasks[id], id);
}

async function switchChild(id) {
  if (id === currentChild) return;
  currentChild = id;
  try { localStorage.setItem("elaLastChild", id); } catch (e) {}
  if (!childrenCache[id]) {
    document.getElementById("loadingNote").style.display = "block";
    document.getElementById("board").style.display = "none";
    try {
      await loadChild(id);
      autoMarkVocabGamePlayed(id);
    } catch (err) {
      showSetupOverlay("Couldn't load " + CHILD_META[id].name + "'s kitchen: " + err.message);
      return;
    }
    document.getElementById("loadingNote").style.display = "none";
    document.getElementById("board").style.display = "block";
  }
  DATA = childrenCache[id].DATA;
  state = childrenCache[id].state;
  openStation = null; posPopupOpen = null; conceptPopupOpen = null; phraseRangeStart = null; pendingPhraseRange = null;
  parentNavWeek = null; exportControlsReady = false;
  render();
}

// ---------- Settings: per-student current_week (completion-based, no dates) ----------

function currentWeek() { return settings.weeks[currentChild] || 1; }
// The subject's tag for the CURRENT active week (e.g. "AAS Level 7 · Step 8"
// once she's on week 2) — falls back to whatever tag the subject's first
// row carries, for subjects/weeks with no dedicated per-week tag.
function subjectTag(key) { return DATA[key].tagsByWeek[currentWeek()] || DATA[key].tag; }
function isMonthlyTestWeek() { return currentWeek() % 4 === 0; }
function nextMonthlyTestWeek() {
  const w = currentWeek();
  return isMonthlyTestWeek() ? w : w + (4 - (w % 4));
}
function pendingReviewCount() {
  let n = 0;
  Object.keys(DATA).forEach(key => DATA[key].tasks.forEach(t => {
    const s = state[key].tasks[t.id];
    if (s.needsReview && !s.reviewed) n++;
  }));
  return n;
}
function advanceAnyway() {
  if (!confirm(`Week ${currentWeek()} isn't fully finished. Advance ${CHILD_META[currentChild].name} to Week ${currentWeek() + 1} anyway?`)) return;
  advanceWeek();
}
function advanceWeek() {
  // The unread-note gate lives here (not just on the buttons) so no code path can skip it.
  const unread = unreadCommentCount(currentWeek());
  if (unread > 0) {
    alert(`${CHILD_META[currentChild].name} still has ${unread} chef's ${unread === 1 ? "note" : "notes"} to read (${unreadNoteWeeksText()}). She needs to mark ${unread === 1 ? "it" : "them"} as read before moving on.`);
    return;
  }
  settings.weeks[currentChild] = currentWeek() + 1;
  // Repeating tasks (Word Bakery, review drill) start the new week fresh.
  Object.keys(DATA).forEach(key => DATA[key].tasks.forEach(t => {
    if (t.recurring && state[key].tasks[t.id].completedWeek !== currentWeek()) state[key].tasks[t.id] = freshTaskState(t);
  }));
  apiPost("saveSetting", { key: `${currentChild}_current_week`, value: String(settings.weeks[currentChild]) }).catch(() => {});
  render();
}
// Whether a task's parentComment is the one currently "on display" to the student —
// true while it's sent-back-and-not-yet-resubmitted, or while it's the comment from
// her latest approval. Once she resubmits, that comment becomes part of the attempt
// history instead (see taskBodyHTML's feedbackNote), so it stops needing a read.
function isLiveComment(s) {
  return !!(s.parentComment && !(s.done && !s.reviewed));
}
function hasUnreadComment(s) {
  return isLiveComment(s) && !s.commentAcked;
}
// Unread chef's notes on this week's tasks AND every earlier week (a note left late,
// or left before an "advance anyway", carries forward until she reads it). This is a
// hard gate on advancing, independent of the "allow ahead work" toggle (that toggle
// only ever relaxes the pending-review gate). Nothing is copied or moved: the note
// stays on its original Submissions row; this is derived from commentAcked.
function unreadNotes(week) {
  const items = [];
  Object.keys(DATA).forEach(key => DATA[key].tasks.forEach(t => {
    if (t.dynamic || t.week_number > week) return;
    const s = state[key].tasks[t.id];
    if (hasUnreadComment(s)) items.push({ key, t, s });
  }));
  return items;
}
function unreadCommentCount(week) { return unreadNotes(week).length; }
// "Week 2" / "Weeks 2 and 3" — which weeks the unread notes came from.
function unreadNoteWeeksText() {
  const wks = [...new Set(unreadNotes(currentWeek()).map(i => i.t.week_number))].sort((a, b) => a - b);
  if (!wks.length) return "";
  if (wks.length === 1) return `Week ${wks[0]}`;
  return `Weeks ${wks.slice(0, -1).join(", ")} and ${wks[wks.length - 1]}`;
}
// Approved-but-unread notes on weeks she's already moved past — shown in the same
// Chef's Notes list as this week's notes, labelled with their original week.
// Sent-back tasks are excluded; they appear as sent-back rows instead.
function pastUnreadComments() {
  return unreadNotes(currentWeek()).filter(i => i.t.week_number < currentWeek() && !i.s.sentBack);
}
function ackComment(key, id) {
  const s = state[key].tasks[id];
  s.commentAcked = true;
  persistTask(key, id);
  if (chefNoteOpen && chefNoteOpen.key === key && chefNoteOpen.id === id) chefNoteOpen = null;
  render();
}
function openChefNote(key, id) {
  chefNoteOpen = { key, id };
  render();
}
function closeChefNote() {
  chefNoteOpen = null;
  render();
}
// Parent-set per-student pacing override: when on, she can be advanced to the next
// week even while written work is still awaiting review (a straight-up unread chef's
// note is a separate, always-on gate — see unreadCommentCount above).
function toggleAllowAhead() {
  settings.allowAhead[currentChild] = !settings.allowAhead[currentChild];
  apiPost("saveSetting", { key: `${currentChild}_allow_ahead`, value: String(settings.allowAhead[currentChild]) }).catch(() => {});
  render();
}
function toggleTermFinals() {
  settings.termFinalsUnlocked = !settings.termFinalsUnlocked;
  apiPost("saveSetting", { key: "termFinalsUnlocked", value: String(settings.termFinalsUnlocked) }).catch(() => {});
  render();
}
function toggleMonthlyTests() {
  if (settings.monthlyTestOverride === null) settings.monthlyTestOverride = false;
  else if (settings.monthlyTestOverride === false) settings.monthlyTestOverride = true;
  else settings.monthlyTestOverride = null;
  apiPost("saveSetting", { key: "monthlyTestOverride", value: settings.monthlyTestOverride === null ? "" : String(settings.monthlyTestOverride) }).catch(() => {});
  render();
}
function isTaskLocked(t) {
  if (t.termFinal) return !settings.termFinalsUnlocked;
  if (t.monthlyTest) {
    if (settings.monthlyTestOverride !== null) return settings.monthlyTestOverride;
    return !isMonthlyTestWeek();
  }
  return false;
}

// ---------- Station status ----------

// Tasks belonging to the currently-active week for this student, plus any
// "unlocked whenever" bank-driven task (monthly tests, term finals, and the
// review-pool dictation drill) that isn't tied to any one week — matching
// the data model's own "one row per week, or per 'unlocked whenever' for
// banks" description. Past/future week content just isn't part of this set
// at all — it's not "locked," it's simply not this week's work.
// Standing (dynamic) tasks like the review-words drill and the locked tests
// stay in the schedule at whatever array position they were first seeded,
// which used to leave them sorted ahead of that week's own lesson/dictation
// rows. Rank them explicitly instead: this week's own content first, then
// the recurring review drill, then the locked monthly/term tests last.
function taskOrderRank(t) {
  if (t.termFinal) return 3;
  if (t.monthlyTest) return 2;
  if (t.dynamic) return 1;
  return 0;
}
function activeTasks(key) {
  const week = currentWeek();
  // A task sent back in an earlier week and never resubmitted stays on her page
  // (so she has to redo it) instead of vanishing when the week advances.
  return DATA[key].tasks
    .filter(t => t.dynamic || t.week_number === week || (t.week_number < week && state[key].tasks[t.id].sentBack && !state[key].tasks[t.id].done))
    .sort((a, b) => taskOrderRank(a) - taskOrderRank(b));
}
function unlockedActiveTasks(key) {
  return activeTasks(key).filter(t => !isTaskLocked(t));
}
function stationScorePct(key) {
  let sumX = 0, sumY = 0;
  unlockedActiveTasks(key).forEach(t => {
    const s = state[key].tasks[t.id];
    if (s.done && s.score && t.type !== "reflection") {
      const parts = s.score.split("/").map(Number);
      sumX += parts[0]; sumY += parts[1];
    }
  });
  return sumY > 0 ? sumX / sumY : null;
}
function stationDone(key) {
  const u = unlockedActiveTasks(key);
  return u.length > 0 && u.every(t => state[key].tasks[t.id].done);
}
// "empty" = nothing loaded for this student's current week yet (distinct
// from "progress" so it never counts as done and never blocks/enables
// Advance-to-next-week by accident — see allSubjectsServed()).
function stationStatus(key) {
  const u = unlockedActiveTasks(key);
  if (u.length === 0) return "empty";
  if (u.every(t => state[key].tasks[t.id].done)) {
    const pct = stationScorePct(key);
    if (pct !== null && pct < 0.70) return "burning";
    return "served";
  }
  return "progress";
}
function allSubjectsServed() {
  return Object.keys(DATA).every(key => stationStatus(key) === "served");
}

// ---------- Parent-only week navigator (past/current/upcoming) ----------

// Bank-driven "unlocked whenever" tasks (monthly tests, term finals, the
// review-pool drill) are excluded from week-scoped views: they're not tied
// to one week, and Submissions only ever keeps the latest attempt (no
// per-attempt history) — so attributing a retaken one's current score to
// whichever week it happened to be authored under would misrepresent that
// week's actual record. Their live status still shows normally in the
// current-week dashboard, unchanged.
function weekScopedTasks(key, week) {
  return DATA[key] ? DATA[key].tasks.filter(t => t.week_number === week && !t.dynamic) : [];
}
function maxAuthoredWeek() {
  let max = currentWeek();
  Object.keys(DATA).forEach(key => {
    DATA[key].tasks.forEach(t => {
      if (!t.dynamic && t.week_number > max) max = t.week_number;
    });
  });
  return max;
}
function jumpToReview(key, id, week) {
  parentNavWeek = week;
  render();
  const el = document.getElementById(`review-${key}-${id}`);
  if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
}
function navPrevWeek() {
  parentNavWeek = Math.max(1, parentNavWeek - 1);
  render();
}
function navNextWeek() {
  parentNavWeek = Math.min(maxAuthoredWeek(), parentNavWeek + 1);
  render();
}
function redoStation(key) {
  const items = activeTasks(key).map(t => {
    const s = state[key].tasks[t.id];
    if (s.done && s.score) return `${t.label}: scored ${s.score}`;
    if (s.done && s.needsReview) return `${t.label}: submitted, was awaiting your review`;
    if (s.done) return `${t.label}: completed`;
    return `${t.label}: not completed`;
  });
  const record = {
    station: DATA[key].name, tag: subjectTag(key),
    date: new Date().toLocaleDateString(),
    reason: `Scored below 70% (${Math.round((stationScorePct(key) || 0) * 100)}%)`,
    items
  };
  (burnLogCache[currentChild] = burnLogCache[currentChild] || []).unshift(record);
  apiPost("addBurnLog", { student: currentChild, ...record }).catch(() => {});
  activeTasks(key).forEach(t => {
    snapshotAttempt(key, t.id, "parent", "Whole section redone (scored below 70%)");
    const keep = state[key].tasks[t.id].history;
    state[key].tasks[t.id] = freshTaskState(t);
    state[key].tasks[t.id].history = keep;
    persistTask(key, t.id);
  });
  render();
}

// ---------- Reset / send back ONE section (task), not the whole subject ----------

// ---------- Attempt history ----------
// Every send-back / redo saves the attempt being replaced (her answers, score, and the
// feedback given) so earlier drafts can be compared with later ones. Stored inside the
// submission's answers JSON, so no Sheet changes are needed.

function compactResults(results) {
  return (results || []).map(r => r.kind === "sentence"
    ? { kind: "sentence", typed: r.typed, answer: r.answer, points: (r.grade && typeof r.grade.points === "number") ? r.grade.points : null }
    : { kind: "word", typed: r.typed, answer: r.answer, correct: !!r.correct });
}
function snapshotAttempt(key, id, by, feedback) {
  const s = state[key].tasks[id];
  const hasWork = s.done || (s.answers && s.answers.text);
  if (!hasWork) return;
  s.history = s.history || [];
  s.history.push({
    at: new Date().toISOString(), by, feedback: feedback || "",
    score: s.score || "", status: statusLabel(s),
    // Deep copies: the live answer objects keep being edited after this point.
    answers: JSON.parse(JSON.stringify(s.answers || {})),
    labels: s.labels ? JSON.parse(JSON.stringify(s.labels)) : null,
    selections: s.selections ? JSON.parse(JSON.stringify(s.selections)) : null,
    results: compactResults(s.results)
  });
}
function attemptSummaryHTML(t, h) {
  const e = escHtml;
  if (t.type === "reflection") return h.answers && h.answers.text ? `<div class="attempt-text">${e(h.answers.text)}</div>` : "";
  if (t.type === "graded-dictation" && h.results && h.results.length) {
    return h.results.map(r => r.kind === "sentence"
      ? `<div class="attempt-line">"${e(r.typed || "(blank)")}" <span class="attempt-dim">— answer: ${e(r.answer)}${r.points != null ? ` · ${r.points}/10` : ""}</span></div>`
      : `<div class="attempt-line">${r.correct ? "✓" : "✗"} ${e(r.typed || "(blank)")}${r.correct ? "" : ` <span class="attempt-dim">— answer: ${e(r.answer)}</span>`}</div>`).join("");
  }
  if (t.type === "graded-mc" && t.questions && h.answers && h.answers.mc) {
    return t.questions.map((q, qi) => {
      const pick = h.answers.mc[qi];
      if (pick == null) return "";
      return `<div class="attempt-line">${pick === q.correct ? "✓" : "✗"} ${e(q.q)} <span class="attempt-dim">— chose "${e(q.options[pick])}"</span></div>`;
    }).join("");
  }
  if (t.type === "pos-tagger" && h.labels) {
    return `<div class="attempt-line">${t.sentence.map((w, i) => `${e(w)} <span class="attempt-dim">(${e(h.labels[i] || "—")}${h.labels[i] === t.answers[i] ? "" : " ✗"})</span>`).join(" ")}</div>`;
  }
  if (t.type === "phrase-tagger" && h.selections) {
    return h.selections.map(sel => `<div class="attempt-line">"${e(t.sentence.slice(sel.start, sel.end + 1).join(" "))}" <span class="attempt-dim">→ ${e(sel.type)}</span></div>`).join("");
  }
  if (t.type === "concept-check" && h.labels) {
    return Object.keys(h.labels).map(i => `<div class="attempt-line">${e(t.sentence[i])} <span class="attempt-dim">→ ${e(h.labels[i])}</span></div>`).join("");
  }
  return "";
}
// Earlier attempts, oldest first. `forStudent` shows only her drafts and the feedback she got.
function attemptHistoryHTML(t, s, opts) {
  const hist = s.history || [];
  if (!hist.length) return "";
  const forStudent = opts && opts.forStudent;
  const rows = hist.map((h, i) => {
    const when = new Date(h.at).toLocaleDateString();
    const who = h.by === "parent" ? "sent back" : "redone by her";
    return `<div class="attempt">
      <div class="attempt-head"><b>Attempt ${i + 1}</b> <span class="attempt-dim">· ${when}${forStudent ? "" : " · " + who}${h.score && !forStudent ? " · scored " + escHtml(h.score) : ""}</span></div>
      ${attemptSummaryHTML(t, h)}
      ${h.feedback ? `<div class="parent-feedback">📝 ${forStudent ? "Feedback you got:" : "Your note:"} ${escHtml(h.feedback)}</div>` : ""}
    </div>`;
  }).join("");
  const label = forStudent ? `📜 My earlier drafts (${hist.length})` : `📜 Previous attempts (${hist.length})`;
  return `<details class="attempt-history"${opts && opts.open ? " open" : ""}><summary>${label}</summary>${rows}</details>`;
}

// Reflections keep the written text so it can be edited rather than retyped.
function resetOneTask(key, id, by, comment) {
  const t = DATA[key].tasks.find(x => x.id === id);
  const old = state[key].tasks[id];
  const was = old.score ? `scored ${old.score}` : old.needsReview ? "submitted, awaiting review" : old.done ? "completed" : "not finished";
  snapshotAttempt(key, id, by, comment);
  const record = {
    station: DATA[key].name, tag: subjectTag(key), date: new Date().toLocaleDateString(),
    reason: by === "parent" ? "Section sent back by parent" : "Section redone by student to improve it",
    items: [`${t.label}: was ${was}${comment ? ` — note: ${comment}` : ""}`]
  };
  (burnLogCache[currentChild] = burnLogCache[currentChild] || []).unshift(record);
  apiPost("addBurnLog", { student: currentChild, ...record }).catch(() => {});
  const fresh = freshTaskState(t);
  if (t.type === "reflection" && old.answers) fresh.answers = old.answers;
  fresh.history = old.history || [];
  fresh.open = by !== "parent";
  if (by === "parent") { fresh.sentBack = true; fresh.parentComment = comment || "Please take another look at this part and resubmit."; }
  state[key].tasks[id] = fresh;
  persistTask(key, id);
  render();
}
function sendBackSection(key, id) {
  const box = document.getElementById(`sendback-${key}-${id}`);
  resetOneTask(key, id, "parent", box ? box.value.trim() : "");
}
function redoSection(key, id) {
  if (!confirm("Start this section over? Your current answers here will be cleared so you can try again.")) return;
  resetOneTask(key, id, "student", "");
}
// Students can redo any finished section to improve it, except read-only lesson
// steps and sampled tests (a redo would just re-roll the questions).
function canStudentRedo(t, s) {
  return currentView !== "parent" && s.done && !t.dynamic && !t.termFinal && !t.monthlyTest && t.type !== "read" && t.type !== "external";
}

function toggleView() {
  currentView = currentView === "kenley" ? "parent" : "kenley";
  if (currentView !== "parent") { parentNavWeek = null; exportControlsReady = false; } // re-land on current week next time parent view opens
  render();
}
function openStationFn(key) {
  openStation = openStation === key ? null : key;
  render();
}
function toggleTask(key, id) {
  const t = DATA[key].tasks.find(x => x.id === id);
  if (isTaskLocked(t)) return;
  state[key].tasks[id].open = !state[key].tasks[id].open;
  render();
}

// ---------- Task actions ----------

function markRead(key, id) {
  state[key].tasks[id].done = true;
  persistTask(key, id);
  render();
}
function markExternal(key, id, checked) {
  state[key].tasks[id].done = checked;
  persistTask(key, id);
  render();
}
function submitReflection(key, id) {
  const val = document.getElementById(`ta-${key}-${id}`).value.trim();
  if (!val) return;
  state[key].tasks[id].answers.text = val;
  state[key].tasks[id].done = true;
  state[key].tasks[id].needsReview = true;
  state[key].tasks[id].sentBack = false;
  persistTask(key, id);
  render();
}

// ---------- Review pool (missed-word bank) ----------

function loadPool() { return reviewPoolCache[currentChild] || []; }
const REVIEW_WORDS_PER_ROUND = 5;
// `round` moves the window along the (most-missed-first) pool, wrapping around, so
// "refresh" / "review more" hands out different words instead of the same top few.
function getReviewWords(n, round) {
  const pool = loadPool().filter(p => p.status === "active");
  pool.sort((a, b) => b.timesMissed - a.timesMissed);
  if (!pool.length) return [];
  const start = ((round || 0) * n) % pool.length;
  const picked = [];
  for (let i = 0; i < Math.min(n, pool.length); i++) picked.push(pool[(start + i) % pool.length]);
  return picked.map(p => ({ answer: p.word, kind: "word", context: p.context || null }));
}
function reviewPoolHasMore(round) { return loadPool().filter(p => p.status === "active").length > REVIEW_WORDS_PER_ROUND || (round || 0) > 0; }
function refreshReviewWords(key, id) {
  const s = state[key].tasks[id];
  s._reviewRound = (s._reviewRound || 0) + 1;
  render();
}
// Optional extra practice after the week's review is done. Not graded and not saved
// as the task's submission, but each word still updates the missed-word pool.
function startExtraReview(key, id) {
  const s = state[key].tasks[id];
  s._extraRound = (s._extraRound || 0) + 1;
  s._extraWords = getReviewWords(REVIEW_WORDS_PER_ROUND, (s._reviewRound || 0) + s._extraRound);
  s._extraResults = null;
  render();
}
function checkExtraReview(key, id) {
  const s = state[key].tasks[id];
  s._extraResults = (s._extraWords || []).map((w, i) => {
    const typed = (document.getElementById(`xdict-${key}-${id}-${i}`).value || "").trim();
    const ok = typed.toLowerCase() === w.answer.toLowerCase();
    logReviewResult(w.answer, ok);
    return { typed, answer: w.answer, correct: ok };
  });
  render();
}
function extraReviewHTML(key, id, s) {
  const round = s._reviewRound || 0;
  if (!s._extraWords) {
    if (!loadPool().some(p => p.status === "active")) return "";
    return `<div class="extra-review"><button class="btn" onclick="startExtraReview('${key}','${id}')">🔁 Review ${REVIEW_WORDS_PER_ROUND} more words</button></div>`;
  }
  let html = `<div class="extra-review"><div class="lesson-text"><b>Bonus review round ${s._extraRound}</b> (extra practice, just for you)</div>`;
  if (s._extraResults) {
    html += s._extraResults.map(r => `<div class="dict-result ${r.correct ? "correct" : "incorrect"}"><div class="dict-result-typed"><span class="dict-icon">${r.correct ? "✓" : "✗"}</span> You wrote: <b>${r.typed || "(blank)"}</b></div>${r.correct ? "" : `<div class="dict-result-answer">Correct spelling: <b>${r.answer}</b></div>`}</div>`).join("");
    html += `<button class="btn primary" onclick="startExtraReview('${key}','${id}')">🔁 Review ${REVIEW_WORDS_PER_ROUND} more words</button>`;
  } else if (s._extraWords.length === 0) {
    html += `<div class="empty-note">No more review words right now. Nice!</div>`;
  } else {
    html += s._extraWords.map((w, i) => `<div class="word-row" style="align-items:center;"><button class="btn" style="margin-top:0;flex-shrink:0;" onclick="speakWord('${w.answer.replace(/'/g, "\\'")}')">🔊 Play word ${i + 1}</button>${slowButton(`'${w.answer.replace(/'/g, "\\'")}'`, "speakSlowly")}<input type="text" id="xdict-${key}-${id}-${i}" placeholder="Type what you hear"></div>`).join("");
    html += `<button class="btn primary" onclick="checkExtraReview('${key}','${id}')">Check my spelling</button>`;
  }
  return html + `</div>`;
}
function persistReviewWord(entry) {
  apiPost("saveReviewWord", {
    student: currentChild, word: entry.word, timesMissed: entry.timesMissed,
    timesCorrect: entry.timesCorrect, lastSeen: entry.lastSeen, status: entry.status, context: entry.context || ""
  }).catch(() => {});
}
function logMiss(word, source, context) {
  const pool = loadPool();
  const existing = pool.find(p => p.word.toLowerCase() === word.toLowerCase());
  if (existing) {
    existing.timesMissed++; existing.timesCorrect = 0; existing.lastSeen = source; existing.status = "active";
    if (context) existing.context = context;
    persistReviewWord(existing);
  } else {
    const entry = { word, timesMissed: 1, timesCorrect: 0, lastSeen: source, status: "active", context: context || null };
    pool.push(entry);
    persistReviewWord(entry);
  }
}
function logReviewResult(word, correct) {
  const pool = loadPool();
  const existing = pool.find(p => p.word.toLowerCase() === word.toLowerCase());
  if (!existing) return;
  if (correct) { existing.timesCorrect++; if (existing.timesCorrect >= 2) existing.status = "mastered"; }
  else { existing.timesMissed++; existing.timesCorrect = 0; }
  persistReviewWord(existing);
}

// ---------- Word Recipe flashcard review (required weekly vocab task) ----------
// Injected client-side (not authored in the Sheet) for every week that has a
// vocab "study words" lesson, for both kids, so a backend patch was never
// needed. The deck is this week's target words plus any earlier vocab word
// still active in the shared missed-word pool — reusing the exact same
// timesCorrect/timesMissed/status mechanic spelling's review-pool dictation
// already uses, so "right twice and it rolls off" comes for free. Note: since
// ReviewPool has no subject column, a word only counts as "vocab" here if it
// also appears in one of DATA.vocab's own study-words tables — spelling words
// essentially never collide with these multi-syllable/root vocab words, so
// the two review pools stay practically separate without a schema change.
function extractVocabWordsFromHTML(html) {
  if (!html) return [];
  const out = [];
  const re = /<tr>\s*<td((?:(?!colspan)[^>])*)>([\s\S]*?)<\/td>\s*<td/gi;
  let m;
  while ((m = re.exec(html))) {
    let word = m[2].replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").trim().split(/\s+/)[0] || "";
    word = word.replace(/[^A-Za-z'-]/g, "");
    if (word.length >= 3) out.push(word.toLowerCase());
  }
  return out;
}
function isVocabWordTableTask(t) {
  return t.type === "read" && /vocab-table/i.test(t.content || "");
}
// Every week that has a study-words lesson gets a "Word Recipe Flashcards"
// task appended right after it, unless one's already there (idempotent).
function injectWordRecipeTasks(tasks) {
  const byWeek = {};
  tasks.forEach(t => { (byWeek[t.week_number] = byWeek[t.week_number] || []).push(t); });
  const out = [];
  Object.keys(byWeek).map(Number).sort((a, b) => a - b).forEach(week => {
    const weekTasks = byWeek[week];
    out.push(...weekTasks);
    const hasStudy = weekTasks.some(isVocabWordTableTask);
    const hasFlashcards = weekTasks.some(t => t.type === "flashcard-review");
    if (hasStudy && !hasFlashcards) {
      out.push({ id: `wordrecipe_w${week}`, type: "flashcard-review", label: "Word Recipe Flashcards", week_number: week });
    }
  });
  return out;
}
// Kenley's "Play Vocab Case Files" link was only ever authored as a single
// Week 1 row (Setup.gs) — unlike Adelyn's Word Bakery link, which her own
// seed data (AdelynVocabReadingData.gs) repeats every week. Rather than
// patch the backend, inject one client-side for every vocab week that
// doesn't already have a game link, same idempotent pattern as the
// flashcard task above — including the per-week id, which is what makes a
// new week's copy start "not started" instead of inheriting a prior week's
// completed state (the same bug the review-words station had).
function injectCaseFilesTasks(tasks, student) {
  if (student !== "kenley") return tasks;
  const byWeek = {};
  tasks.forEach(t => { (byWeek[t.week_number] = byWeek[t.week_number] || []).push(t); });
  const out = [];
  Object.keys(byWeek).map(Number).sort((a, b) => a - b).forEach(week => {
    const weekTasks = byWeek[week];
    out.push(...weekTasks);
    if (!weekTasks.some(isVocabGameTask)) {
      out.push({
        id: `casefiles_w${week}`, type: "external", week_number: week,
        label: "Play Vocab Case Files",
        url: "https://kristinaraejones.github.io/ela-pastry-kitchen/case-files/",
        linkText: "Open Vocab Case Files",
        note: "Opens in a new tab. Works offline once you've loaded it there at least once."
      });
    }
  });
  return out;
}
function currentWeekVocabWords() {
  if (!DATA.vocab) return [];
  const week = currentWeek();
  const seen = {}, out = [];
  DATA.vocab.tasks.filter(t => t.week_number === week && isVocabWordTableTask(t)).forEach(t => {
    extractVocabWordsFromHTML(t.content).forEach(w => { if (!seen[w]) { seen[w] = true; out.push(w); } });
  });
  return out;
}
function allTaughtVocabWordSet() {
  const set = {};
  if (DATA.vocab) DATA.vocab.tasks.filter(isVocabWordTableTask).forEach(t => {
    extractVocabWordsFromHTML(t.content).forEach(w => { set[w] = true; });
  });
  return set;
}
function pastMissedVocabWords() {
  const vocabSet = allTaughtVocabWordSet();
  const curWeek = {};
  currentWeekVocabWords().forEach(w => { curWeek[w] = true; });
  return loadPool()
    .filter(p => p.status === "active" && vocabSet[p.word.toLowerCase()] && !curWeek[p.word.toLowerCase()])
    .map(p => p.word.toLowerCase());
}
function vocabFlashcardDeck() {
  const seen = {}, out = [];
  currentWeekVocabWords().concat(pastMissedVocabWords()).forEach(w => {
    if (!seen[w]) { seen[w] = true; out.push(w); }
  });
  return out;
}
function ensurePoolEntry(word) {
  const pool = loadPool();
  let existing = pool.find(p => p.word.toLowerCase() === word.toLowerCase());
  if (!existing) {
    existing = { word, timesMissed: 0, timesCorrect: 0, lastSeen: "Word Recipe review", status: "active" };
    pool.push(existing);
  }
  return existing;
}
function recordFlashcardResult(word, gotIt) {
  const existing = ensurePoolEntry(word);
  if (gotIt) {
    existing.timesCorrect = (existing.timesCorrect || 0) + 1;
    if (existing.timesCorrect >= 2) existing.status = "mastered";
  } else {
    existing.timesMissed = (existing.timesMissed || 0) + 1;
    existing.timesCorrect = 0;
    existing.status = "active";
  }
  existing.lastSeen = "Word Recipe review";
  persistReviewWord(existing);
}
function answerFlashcard(key, id, gotIt) {
  const s = state[key].tasks[id];
  const deck = s._deck || [];
  const word = deck[s._deckPos || 0];
  if (word) {
    recordFlashcardResult(word, gotIt);
    s.answers.reviewed = s.answers.reviewed || {};
    s.answers.reviewed[word] = gotIt;
  }
  s._deckPos = (s._deckPos || 0) + 1;
  s._dictOpen = false;
  s._dictResult = null;
  if (s._deckPos >= deck.length) {
    s.done = true;
    persistTask(key, id);
  }
  render();
}

// ---------- Optional per-card spelling practice on vocab flashcards ----------
// Purely a self-check for her — not graded, not persisted, doesn't gate
// "Got it!"/"Keep reviewing". Reuses the same speakWord() audio the spelling
// dictation stations use so it sounds and behaves the same way.
function flashcardDictationHTML(key, id, s, word) {
  if (!s._dictOpen) {
    return `<button class="btn" onclick="toggleFlashcardDictation('${key}','${id}')">🔊 Practice spelling it (optional)</button>`;
  }
  const res = s._dictResult;
  const inputId = `flashdict-${key}-${id}`;
  return `<div class="word-row">
      <button class="btn" style="flex-shrink:0;" onclick="speakWord('${word.replace(/'/g, "\\'")}')">🔊 Hear it</button>
      <input type="text" id="${inputId}" placeholder="Type what you hear" ${res ? "disabled" : ""} value="${res ? escHtml(res.typed) : ""}">
    </div>
    ${res
      ? `<div class="score-result ${res.correct ? "pass" : "retry"}">${res.correct ? "✓ Nice, that's right!" : `✗ Correct spelling: <b>${word}</b>`}</div>
         <button class="btn" onclick="toggleFlashcardDictation('${key}','${id}',true)">Try again</button>`
      : `<button class="btn primary" onclick="checkFlashcardSpelling('${key}','${id}')">Check my spelling</button>`}`;
}
function toggleFlashcardDictation(key, id, reset) {
  const s = state[key].tasks[id];
  s._dictOpen = reset ? true : !s._dictOpen;
  s._dictResult = null;
  render();
}
function checkFlashcardSpelling(key, id) {
  const s = state[key].tasks[id];
  const deck = s._deck || [];
  const word = deck[s._deckPos || 0];
  const el = document.getElementById(`flashdict-${key}-${id}`);
  const typed = (el ? el.value : "").trim();
  s._dictResult = { typed, correct: !!word && typed.toLowerCase() === word.toLowerCase() };
  render();
}

// ---------- Vocab game auto-complete (Case Files / Word Bakery) ----------
// The "Play in the ___" task's checkbox is manual, so a kid who plays the
// external vocab game but forgets to check it back in still shows as
// outstanding. Instead, treat fresh AnswerLog activity from that game as
// crediting the current week's task automatically. A per-student cursor
// (the latest log timestamp already "spent" this way) makes this safe across
// week advances: playing once credits THIS week only, next week needs new
// play to auto-credit again.
const VOCAB_GAME_RE = /case files|word bakery/i;
// The vocab games get this page's address (?kitchen=...) so their "Back to my kitchen"
// button returns to whichever version of the kitchen (beta or regular) opened them.
function gameLinkHref(t) {
  const url = t.url || "#";
  if (!/case-files|word-bakery/i.test(url)) return url;
  const kitchen = encodeURIComponent(location.origin + location.pathname);
  return url + (url.includes("?") ? "&" : "?") + "kitchen=" + kitchen;
}
function isVocabGameTask(t) {
  return t.type === "external" && /case-files|word-bakery/i.test(t.url || "");
}
function latestVocabGameLogTs(student) {
  return (answerLogCache[student] || [])
    .filter(r => VOCAB_GAME_RE.test(r.game || ""))
    .reduce((mx, r) => (r.timestamp > mx ? r.timestamp : mx), "");
}
function autoMarkVocabGamePlayed(student) {
  const built = childrenCache[student];
  if (!built) return;
  const latest = latestVocabGameLogTs(student);
  if (!latest) return;
  settings.vocabGameSynced = settings.vocabGameSynced || {};
  const cursor = settings.vocabGameSynced[student] || "";
  if (latest <= cursor) return;
  settings.vocabGameSynced[student] = latest;
  apiPost("saveSetting", { key: `${student}_vocabgame_synced_ts`, value: latest }).catch(() => {});
  const week = settings.weeks[student] || 1;
  const vocabTasks = (built.DATA.vocab && built.DATA.vocab.tasks) || [];
  const task = vocabTasks.find(t => t.week_number === week && isVocabGameTask(t));
  if (!task) return;
  const s = built.state.vocab.tasks[task.id];
  if (s && !s.done) {
    s.done = true;
    persistTaskFor(student, s, task.id);
  }
}

// Logs one graded item from ANY subject/task type (MC, fill-in, pos-tagger,
// phrase-tagger, concept-check, dictation) into the same AnswerLog sheet the
// external vocab games (Case Files / Word Bakery) write to, so the parent
// view's answer history covers the whole curriculum, not just those two
// games. Best-effort — a failed/queued write never blocks grading.
function logGradedAnswer(key, { word, question, given, correct, wasCorrect }) {
  apiPost("logAnswer", {
    student: currentChild,
    game: "ELA Pastry Kitchen",
    subject: (DATA[key] && DATA[key].name) || key,
    word: word || "",
    question: question || "",
    given_answer: given == null ? "(no answer)" : given,
    correct_answer: correct,
    correct: wasCorrect
  }).catch(() => {});
}

// ---------- Monthly/term banks ----------

function getNewSinceLastTest(bank, subjectKey) {
  const marker = (markersCache[currentChild] && markersCache[currentChild][subjectKey]) || 0;
  const fresh = bank.slice(marker);
  return fresh.length > 0 ? fresh : bank;
}
function markTested(bank, subjectKey) {
  if (!markersCache[currentChild]) markersCache[currentChild] = {};
  markersCache[currentChild][subjectKey] = bank.length;
  apiPost("saveMarker", { student: currentChild, subject_key: subjectKey, bank_position: bank.length }).catch(() => {});
}
function sampleVocabQuestions(bank, n) {
  const pool = getNewSinceLastTest(bank, "vocab");
  return [...pool].sort(() => Math.random() - 0.5).slice(0, n).map(item => {
    const opts = Math.random() < 0.5 ? [item.correct, item.wrong] : [item.wrong, item.correct];
    return { q: `Which sentence uses "${item.word}" correctly?`, options: opts, correct: opts.indexOf(item.correct) };
  });
}
// Spelling tests are dictated, so the parent has to be able to see the same list the child gets.
// The shuffle is seeded from the child, the bank and the test marker (not Math.random), so every
// device computes the identical words until the bank or marker changes.
function seededShuffle(list, seedText) {
  let h = 2166136261;
  for (let i = 0; i < seedText.length; i++) { h ^= seedText.charCodeAt(i); h = Math.imul(h, 16777619); }
  const rand = () => { h += 0x6D2B79F5; let t = h; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function sampleSpellingWords(bank, n) {
  const pool = getNewSinceLastTest(bank, "spelling");
  const marker = (markersCache[currentChild] && markersCache[currentChild].spelling) || 0;
  return seededShuffle(pool, `${currentChild}:spelling:${bank.length}:${marker}`).slice(0, n).map(w => ({ answer: w.word, kind: "word", context: w.context || null }));
}
function sampleGrammarQuestions(bank, n) {
  return [...getNewSinceLastTest(bank, "grammar")].sort(() => Math.random() - 0.5).slice(0, n);
}
function sampleReadingQuestions(bank, n) {
  return [...getNewSinceLastTest(bank, "reading")].sort(() => Math.random() - 0.5).slice(0, n);
}
function sampleFull(bank, n) { return [...bank].sort(() => Math.random() - 0.5).slice(0, n); }
function sampleExamVocabQuestions(bank, n) {
  return sampleFull(bank, n).map(item => {
    const opts = Math.random() < 0.5 ? [item.correct, item.wrong] : [item.wrong, item.correct];
    return { q: `Which sentence uses "${item.word}" correctly?`, options: opts, correct: opts.indexOf(item.correct) };
  });
}
function sampleExamGrammarQuestions(bank, n) { return sampleFull(bank, n); }
function sampleExamReadingQuestions(bank, n) { return sampleFull(bank, n); }
function sampleExamSpellingWords(bank, n) {
  return seededShuffle(bank, `${currentChild}:exam-spelling:${bank.length}`).slice(0, n).map(w => ({ answer: w.word, kind: "word", context: w.context || null }));
}
function getDynamicBankConfig(dynamicKey) {
  const b = banksCache[currentChild] || {};
  const CONFIGS = {
    vocabMonthBank: { bank: b.vocab || [], subjectKey: "vocab", sample: sampleVocabQuestions, size: 10 },
    grammarMonthBank: { bank: b.grammar || [], subjectKey: "grammar", sample: sampleGrammarQuestions, size: 6 },
    readingMonthBank: { bank: b.reading || [], subjectKey: "reading", sample: sampleReadingQuestions, size: 6 },
    examVocabBank: { bank: b.vocab || [], sample: sampleExamVocabQuestions, size: 20, noMarker: true },
    examGrammarBank: { bank: b.grammar || [], sample: sampleExamGrammarQuestions, size: 12, noMarker: true },
    examReadingBank: { bank: b.reading || [], sample: sampleExamReadingQuestions, size: 12, noMarker: true }
  };
  return CONFIGS[dynamicKey];
}
function getTaskQuestions(key, id) {
  const t = DATA[key].tasks.find(x => x.id === id);
  if (t.dynamic) {
    const cfg = getDynamicBankConfig(t.dynamic);
    if (cfg) {
      if (!state[key].tasks[id]._questions) state[key].tasks[id]._questions = cfg.sample(cfg.bank, Math.min(cfg.size, cfg.bank.length));
      return state[key].tasks[id]._questions;
    }
  }
  return t.questions;
}

// ---------- Speech synthesis (dictation) ----------

// Prefers warmer-sounding built-in voices (Apple's Samantha on iPad/Mac,
// Google's default on Android/Chrome) over flatter ones, and otherwise
// falls back to any offline-capable (localService) English voice — never a
// network-only voice, since that would silently fail to read anything with
// no connection, defeating the point of the offline mode above.
let cachedVoice = null;
const PREFERRED_VOICE_NAMES = [
  "Samantha", "Google US English", "Microsoft Zira - English (United States)",
  "Karen", "Moira", "Tessa", "Google UK English Female"
];
function pickFriendlyVoice() {
  if (cachedVoice) return cachedVoice;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  for (const name of PREFERRED_VOICE_NAMES) {
    const v = voices.find(v => v.name === name);
    if (v) { cachedVoice = v; return v; }
  }
  const localEn = voices.find(v => v.localService && v.lang.startsWith("en"));
  if (localEn) { cachedVoice = localEn; return localEn; }
  return voices[0] || null;
}
if ("speechSynthesis" in window) {
  window.speechSynthesis.onvoiceschanged = () => { cachedVoice = null; };
}

function speakWord(word) {
  if (!("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance(word);
  u.voice = pickFriendlyVoice();
  u.pitch = 1.05;
  u.rate = 0.85;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(u);
}
function speakSequence(parts) {
  if (!("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  parts.forEach(text => {
    const u = new SpeechSynthesisUtterance(text);
    u.voice = pickFriendlyVoice();
    u.pitch = 1.05;
    u.rate = 0.85;
    window.speechSynthesis.speak(u);
  });
}
function speakWordInContext(word, context) { speakSequence([word, context, word]); }
// "Read slower": every word is spoken as its own slow utterance, so the browser
// can't blur words together the way it does when reading a whole sentence.
function speakSlowly(text) {
  if (!("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  String(text).split(/\s+/).filter(Boolean).forEach(w => {
    const u = new SpeechSynthesisUtterance(w);
    u.voice = pickFriendlyVoice();
    u.pitch = 1.05;
    u.rate = 0.55;
    window.speechSynthesis.speak(u);
  });
}
function speakWordInContextSlowly(word, context) {
  speakSlowly(word);
  String(context).split(/\s+/).filter(Boolean).concat([word]).forEach(w => {
    const u = new SpeechSynthesisUtterance(w);
    u.voice = pickFriendlyVoice(); u.pitch = 1.05; u.rate = 0.55;
    window.speechSynthesis.speak(u);
  });
}
function slowButton(jsArgs, fn) {
  return `<button class="btn" style="margin-top:0;flex-shrink:0;" onclick="${fn}(${jsArgs})" title="Says each word slowly and clearly">🐢 Read slower</button>`;
}

// Reads aloud whatever text is currently in the DOM element with this id —
// used for "read this to me" buttons on lesson content and instructions,
// where the text is long/HTML-bearing and not safe to inline into an
// onclick attribute the way the short dictation words above are.
function speakElementText(elId) {
  if (!("speechSynthesis" in window)) return;
  const el = document.getElementById(elId);
  if (!el) return;
  const text = (el.innerText || el.textContent || "").trim();
  if (!text) return;
  const u = new SpeechSynthesisUtterance(text);
  u.voice = pickFriendlyVoice();
  u.pitch = 1.05;
  u.rate = 0.9;
  window.speechSynthesis.cancel();
  window.speechSynthesis.speak(u);
}
function readAloudButton(elId, label) {
  return `<button class="btn read-aloud-btn" onclick="speakElementText('${elId}')">🔊 ${label || "Read this to me"}</button>`;
}

// Aligns correct/typed word lists via LCS instead of raw position, so one
// extra/missing/split word (e.g. typing "milk man" for "milkman") doesn't
// shift every later word out of alignment and get them all flagged wrong.
function alignWords(correctWords, typedWords) {
  const n = correctWords.length, m = typedWords.length;
  const eq = (a, b) => a.toLowerCase() === b.toLowerCase();
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = eq(correctWords[i], typedWords[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (eq(correctWords[i], typedWords[j])) { ops.push({ correctWord: correctWords[i], typedWord: typedWords[j], match: true }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ correctWord: correctWords[i], typedWord: "", match: false }); i++; }
    else { ops.push({ correctWord: "", typedWord: typedWords[j], match: false }); j++; }
  }
  while (i < n) { ops.push({ correctWord: correctWords[i], typedWord: "", match: false }); i++; }
  while (j < m) { ops.push({ correctWord: "", typedWord: typedWords[j], match: false }); j++; }
  // Merge an adjacent delete+insert (in either order) into one substitution,
  // so a plain misspelling still shows as a single chip like before.
  const merged = [];
  for (let k = 0; k < ops.length; k++) {
    const cur = ops[k], next = ops[k + 1];
    if (!cur.match && next && !next.match && (!cur.correctWord || !cur.typedWord) && (!next.correctWord || !next.typedWord)
      && (cur.correctWord || next.correctWord) && (cur.typedWord || next.typedWord) && !(cur.correctWord && next.correctWord) && !(cur.typedWord && next.typedWord)) {
      merged.push({ correctWord: cur.correctWord || next.correctWord, typedWord: cur.typedWord || next.typedWord, match: false });
      k++;
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

const GRADE_VERSION = 3; // bump when grading rules change; older saved results get re-graded

// Spacing is not graded yet: a word typed as two ("news paper") or two words
// run together ("cannot" for "can not") counts as right. Looks for a short run
// of adjacent wrong ops whose letters, joined, match exactly, and marks them right.
function forgiveSpacing(ops) {
  const out = [];
  let i = 0;
  while (i < ops.length) {
    if (!ops[i].match) {
      let merged = false;
      for (let len = Math.min(4, ops.length - i); len >= 2 && !merged; len--) {
        const run = ops.slice(i, i + len);
        if (run.some(o => o.match)) continue;
        const c = run.map(o => o.correctWord).join("").toLowerCase();
        const t = run.map(o => o.typedWord).join("").toLowerCase();
        if (c && c === t) {
          out.push({ correctWord: run.map(o => o.correctWord).filter(Boolean).join(" "), typedWord: run.map(o => o.typedWord).filter(Boolean).join(" "), match: true });
          i += len; merged = true;
        }
      }
      if (merged) continue;
    }
    out.push(ops[i]); i++;
  }
  return out;
}

// Spacing is never graded. This aligns the typed words to the correct words at the whole-sentence
// level: any run of up to 5 words on either side counts as right when the letters, joined with
// no spaces, are identical ("news paper", "cannot" for "can not", "alot of" for "a lot of").
// Otherwise the cheapest alignment is used, so a plain misspelling is one wrong word.
function alignWordsIgnoringSpacing(correctWords, typedWords) {
  const n = correctWords.length, m = typedWords.length, MAXRUN = 5;
  const lc = w => w.toLowerCase();
  const INF = 1e9;
  const cost = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(INF));
  const move = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(null));
  cost[n][m] = 0;
  for (let i = n; i >= 0; i--) {
    for (let j = m; j >= 0; j--) {
      if (i === n && j === m) continue;
      let best = INF, bm = null;
      const take = (c, mv) => { if (c < best) { best = c; bm = mv; } };
      for (let a = 1; a <= MAXRUN && i + a <= n; a++) {
        const cj = correctWords.slice(i, i + a).map(lc).join("");
        for (let b = 1; b <= MAXRUN && j + b <= m; b++) {
          if (cj === typedWords.slice(j, j + b).map(lc).join("") && cost[i + a][j + b] < INF) take(cost[i + a][j + b], { a, b, match: true });
        }
      }
      if (i < n && j < m && cost[i + 1][j + 1] < INF) take(cost[i + 1][j + 1] + 1, { a: 1, b: 1, match: false });
      if (i < n && cost[i + 1][j] < INF) take(cost[i + 1][j] + 1, { a: 1, b: 0, match: false });
      if (j < m && cost[i][j + 1] < INF) take(cost[i][j + 1] + 1, { a: 0, b: 1, match: false });
      cost[i][j] = best; move[i][j] = bm;
    }
  }
  const ops = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    const mv = move[i][j];
    ops.push({ correctWord: correctWords.slice(i, i + mv.a).join(" "), typedWord: typedWords.slice(j, j + mv.b).join(" "), match: mv.match });
    i += mv.a; j += mv.b;
  }
  return ops;
}

function gradeSentence(correctText, typedText) {
  // iPad keyboards type curly apostrophes; treat them as the plain one.
  correctText = correctText.replace(/[‘’]/g, "'"); typedText = typedText.replace(/[‘’]/g, "'");
  const tokenize = s => s.match(/[A-Za-z']+/g) || [];
  const correctWords = tokenize(correctText);
  const typedWords = tokenize(typedText);
  const wordResults = alignWordsIgnoringSpacing(correctWords, typedWords).map(op => ({
    correctWord: op.correctWord, typedWord: op.typedWord, spellingCorrect: op.match
  }));
  const correctTrim = correctText.trim(), typedTrim = typedText.trim();
  const startsCapCorrect = /^[A-Z]/.test(correctTrim);
  const startsCapTyped = /^[A-Z]/.test(typedTrim);
  const endPunctCorrect = (correctTrim.match(/[.!?]$/) || [])[0] || "(none)";
  const endPunctTyped = (typedTrim.match(/[.!?]$/) || [])[0] || "(none)";
  // The dictation voice doesn't stress anything, so a child can't hear whether
  // a statement ends in "." or "!" — treat those two as interchangeable. A
  // question mark still has to match a question mark.
  const isStop = p => p === "." || p === "!";
  const punctPass = endPunctCorrect === endPunctTyped || (isStop(endPunctCorrect) && isStop(endPunctTyped));
  const punctLabel = isStop(endPunctCorrect) ? "Ending punctuation (. or !)" : `Ending punctuation (${endPunctCorrect})`;
  const grammar = [
    { label: "Capital letter to start the sentence", pass: !startsCapCorrect || startsCapTyped },
    { label: punctLabel, pass: punctPass }
  ];
  // Each sentence is worth 10 points; every wrong item (a misspelled, missing,
  // or extra word, the capital, the ending punctuation) costs 1 point, down to 0.
  const wrongItems = wordResults.filter(w => !w.spellingCorrect).length + grammar.filter(g => !g.pass).length;
  return {
    v: GRADE_VERSION, wordResults, grammar,
    points: Math.max(0, SENTENCE_POINTS - wrongItems),
    allSpellingCorrect: wordResults.every(w => w.spellingCorrect),
    allGrammarPass: grammar.every(g => g.pass)
  };
}
const SENTENCE_POINTS = 10;

// One-time migration: dictation sentences finished under the old all-or-nothing
// grader are re-graded with the 10-point rules from what she actually typed.
// Retype-to-fix progress is kept (word positions don't change), and the new
// score is saved back so every device shows it.
function regradeLegacyDictation() {
  if (!DATA || !state) return;
  Object.keys(DATA).forEach(key => {
    DATA[key].tasks.forEach(t => {
      if (t.type === "phrase-tagger") {
        // Re-score finished tagging tasks under the current matching rules (e.g. "flashlight" alone now counts as a direct object).
        const ps = state[key].tasks[t.id];
        if (!ps || !ps.done || !ps.selections || !t.phrases) return;
        const sc = phraseScore(t, ps.selections);
        const fresh = `${sc.ok}/${sc.total}`;
        if (ps.score !== fresh) { ps.score = fresh; persistTask(key, t.id); }
        return;
      }
      if (t.type === "pos-tagger" || t.type === "concept-check") {
        // Re-score finished tagging / noun-check tasks against the CURRENT answer key (keys get corrected after kids have already finished).
        const ts = state[key].tasks[t.id];
        if (!ts || !ts.done || !ts.labels) return;
        let ok = 0, total = 0;
        if (t.type === "pos-tagger") { total = t.answers.length; t.answers.forEach((ans, i) => { if (posLabelOk(t, i, ts.labels[i])) ok++; }); }
        else { total = t.targets.length; t.targets.forEach(tg => { if (ts.labels[tg.index] === conceptAnswerText(tg, t.options)) ok++; }); }
        const freshScore = ok + "/" + total;
        if (ts.score !== freshScore) { ts.score = freshScore; persistTask(key, t.id); }
        return;
      }
      if (t.type !== "graded-dictation") return;
      const st = state[key].tasks[t.id];
      if (!st || !st.done || !st.results) return;
      if (!st.results.some(r => r.kind === "sentence" && r.grade && r.grade.v !== GRADE_VERSION)) return;
      let got = 0, possible = 0;
      st.results = st.results.map(r => {
        if (r.kind === "sentence") {
          const grade = gradeSentence(r.answer, r.typed || "");
          got += grade.points; possible += SENTENCE_POINTS;
          // Word positions can shift when spacing is forgiven, so carry retype progress over by word.
          let corrections = r.corrections;
          if (corrections && r.grade && r.grade.wordResults) {
            const byWord = {};
            Object.keys(corrections).forEach(k => {
              const old = r.grade.wordResults[Number(k)];
              if (old && old.correctWord) byWord[old.correctWord.toLowerCase()] = corrections[k];
            });
            corrections = {};
            grade.wordResults.forEach((wr, wi) => {
              if (!wr.spellingCorrect && wr.correctWord && byWord[wr.correctWord.toLowerCase()]) corrections[String(wi)] = byWord[wr.correctWord.toLowerCase()];
            });
          }
          return Object.assign({}, r, { grade }, corrections ? { corrections } : {});
        }
        got += r.correct ? 1 : 0; possible += 1;
        return r;
      });
      st.score = `${got}/${possible}`;
      persistTask(key, t.id);
    });
  });
}
// Points for one stored sentence result (older saved results had no points: all-or-nothing).
function sentencePoints(r) {
  if (typeof r.grade.points === "number") return r.grade.points;
  return (r.grade.allSpellingCorrect && r.grade.allGrammarPass) ? SENTENCE_POINTS : 0;
}

function checkDictation(key, id) {
  const t = DATA[key].tasks.find(x => x.id === id);
  const words = t.dynamic === "reviewPool" ? state[key].tasks[id]._reviewWords : t.words;
  let correctCount = 0, possible = 0;
  const results = [];
  words.forEach((w, i) => {
    if (w.kind === "sentence") {
      const typed = document.getElementById(`dict-${key}-${id}-${i}`).value.trim();
      const grade = gradeSentence(w.answer, typed);
      correctCount += grade.points;
      possible += SENTENCE_POINTS;
      results.push({ kind: "sentence", typed, answer: w.answer, grade });
      logGradedAnswer(key, {
        word: w.answer, question: "Dictation sentence", given: typed, correct: w.answer,
        wasCorrect: grade.points === SENTENCE_POINTS
      });
      grade.wordResults.forEach(wr => {
        if (!wr.spellingCorrect && wr.correctWord) logMiss(wr.correctWord, subjectTag(key) + " (in a sentence)", null);
      });
    } else {
      const typed = document.getElementById(`dict-${key}-${id}-${i}`).value.trim();
      const isRight = typed.toLowerCase() === w.answer.toLowerCase();
      if (isRight) correctCount++;
      possible += 1;
      results.push({ kind: "word", typed, correct: isRight, answer: w.answer, context: w.context || null });
      logGradedAnswer(key, { word: w.answer, question: "Dictation word", given: typed, correct: w.answer, wasCorrect: isRight });
      if (t.dynamic === "reviewPool") {
        logReviewResult(w.answer, isRight);
      } else if (!isRight) {
        const source = t.dynamic === "spellingMonthBank" ? "Monthly Test" : t.dynamic === "examSpellingBank" ? "Term Exam" : subjectTag(key);
        logMiss(w.answer, source, w.context);
      }
    }
  });
  state[key].tasks[id].results = results;
  state[key].tasks[id].score = `${correctCount}/${possible}`;
  state[key].tasks[id].done = true;
  if (t.dynamic === "reviewPool") state[key].tasks[id].completedWeek = currentWeek();
  if (t.dynamic === "spellingMonthBank") markTested(banksCache[currentChild].spelling || [], "spelling");
  persistTask(key, id);
  render();
}
function tagAbbrev(type) { return TAG_ABBREV[type] || type.slice(0, 4).toUpperCase(); }

// ---------- Retype-to-confirm for missed dictation words ----------
// Requires the child to retype each missed word correctly before it counts
// as reviewed, so a parent can confirm the word was actually learned, not
// just shown the answer. wi is null for a standalone missed word, or the
// index into a sentence's wordResults for a missed word inside a sentence.
function correctionKey(wi) { return wi === null || wi === undefined ? "w" : `${wi}`; }
function correctionBox(key, id, ri, wi, correctWord, r) {
  const ck = correctionKey(wi);
  const entry = (r.corrections && r.corrections[ck]) || null;
  const inputId = `correction-${key}-${id}-${ri}-${ck}`;
  if (entry && entry.confirmed) {
    return `<div class="correction-box confirmed">✓ Retyped correctly — nice work!</div>`;
  }
  return `<div class="correction-box${entry && !entry.confirmed ? " wrong" : ""}">
    <input type="text" id="${inputId}" placeholder="Retype it correctly..." value="${entry ? entry.typed : ""}">
    <button class="btn" onclick="submitCorrection('${key}','${id}',${ri},${wi === null ? "null" : wi},'${correctWord.replace(/'/g, "\\'")}')">Check</button>
    ${entry && !entry.confirmed ? `<div class="correction-msg">Not quite — try again.</div>` : ``}
  </div>`;
}
function dictationPassed(s) {
  const parts = (s.score || "0/1").split("/").map(Number);
  return parts[0] === parts[1] || parts[0] / parts[1] >= 0.7;
}
function allCorrectionsConfirmed(results) {
  return results.every(r => {
    if (r.kind === "sentence") {
      return r.grade.wordResults.every((wr, wi) => {
        if (wr.spellingCorrect || !wr.correctWord) return true;
        const entry = r.corrections && r.corrections[correctionKey(wi)];
        return entry && entry.confirmed;
      });
    }
    if (r.correct) return true;
    const entry = r.corrections && r.corrections[correctionKey(null)];
    return entry && entry.confirmed;
  });
}
function submitCorrection(key, id, ri, wi, correctWord) {
  const ck = correctionKey(wi);
  const inputId = `correction-${key}-${id}-${ri}-${ck}`;
  const typed = document.getElementById(inputId).value.trim();
  const r = state[key].tasks[id].results[ri];
  if (!r.corrections) r.corrections = {};
  r.corrections[ck] = { typed, confirmed: typed.toLowerCase() === correctWord.toLowerCase() };
  persistTask(key, id);
  render();
}

// ---------- Reading fluency check (parent listens, marks each word) ----------

function markFluencyWord(key, id, idx, correct) {
  const s = state[key].tasks[id];
  if (!s.answers.fluency) s.answers.fluency = {};
  s.answers.fluency[idx] = correct;
  render();
}
function checkFluency(key, id) {
  const t = DATA[key].tasks.find(x => x.id === id);
  const s = state[key].tasks[id];
  const marks = s.answers.fluency || {};
  const correctCount = t.words.filter((w, i) => marks[i] === true).length;
  s.score = `${correctCount}/${t.words.length}`;
  s.done = true;
  persistTask(key, id);
  render();
}

function openPosPopup(key, id, idx) {
  posPopupOpen = (posPopupOpen && posPopupOpen.key === key && posPopupOpen.id === id && posPopupOpen.idx === idx) ? null : { key, id, idx };
  render();
}
function selectPos(key, id, idx, option) {
  state[key].tasks[id].labels[idx] = option;
  posPopupOpen = null;
  render();
}
// Michael Clay Thompson: a word's part of speech is the job it does in the
// sentence. A possessive pronoun right before a noun ("her sister") is doing
// an adjective's job. The answer keys are mixed (most say Pronoun, a few say
// Adjective), so EITHER label gets full credit there. When she says "Pronoun",
// it's flagged for Mom to talk through, since Adjective is the MCT answer.
// Object / stand-alone uses ("cheered for her", "whose it was") still need Pronoun.
const POSSESSIVE_DETERMINERS = ["my", "your", "his", "her", "its", "our", "their", "whose"];
const POS_ARTICLES = ["a", "an", "the"];
function posBareWord(w) { return String(w || "").toLowerCase().replace(/[^a-z'\u2019]/g, ""); }
function isPossessiveBeforeNoun(t, i) {
  if (!t || !t.sentence || !t.answers) return false;
  const word = t.sentence[i];
  if (!POSSESSIVE_DETERMINERS.includes(posBareWord(word))) return false;
  if (/[,.;:!?]$/.test(word)) return false; // nothing follows it in its phrase
  const key = t.answers[i];
  if (key !== "Pronoun" && key !== "Adjective") return false;
  if (/object/i.test((t.explanations && t.explanations[i]) || "")) return false;
  // Walk through describing words until we hit the noun it belongs to.
  for (let j = i + 1; j < t.sentence.length; j++) {
    const a = t.answers[j];
    if (a === "Noun") return true;
    if (a !== "Adjective" || POS_ARTICLES.includes(posBareWord(t.sentence[j]))) return false;
    if (/[,.;:!?]$/.test(t.sentence[j])) return false;
  }
  return false;
}
function isPossessivePronounAsAdj(t, i, label) { return label === "Pronoun" && isPossessiveBeforeNoun(t, i); }
function posLabelOk(t, i, label) {
  if (label === t.answers[i]) return true;
  return (label === "Pronoun" || label === "Adjective") && isPossessiveBeforeNoun(t, i);
}
function posDiscussItems(t, s) {
  if (!t || t.type !== "pos-tagger" || !s || !s.done || !s.labels) return [];
  return t.sentence.map((w, i) => i).filter(i => isPossessivePronounAsAdj(t, i, s.labels[i]));
}
function posNeedsDiscussion(t, s) { return posDiscussItems(t, s).length > 0 && !(s.answers && s.answers.posDiscussed); }
function markPosDiscussed(key, id) {
  const s = state[key].tasks[id];
  s.answers = Object.assign({}, s.answers, { posDiscussed: true });
  persistTask(key, id);
  render();
}
// The words from the possessive through the noun it belongs to: "her smiling little sister".
function posPossessivePhrase(t, i) {
  const clean = w => String(w || "").replace(/[,.;:!?]+$/, "");
  let j = i + 1;
  while (j < t.sentence.length && t.answers[j] !== "Noun") j++;
  return { word: clean(t.sentence[i]), noun: clean(t.sentence[j]), phrase: t.sentence.slice(i, j + 1).map(clean).join(" ") };
}
function posPossessiveKidNote(t, i) {
  const p = posPossessivePhrase(t, i);
  const w = escHtml(p.word), n = escHtml(p.noun || "noun");
  return `<b>${w}</b> — <b>Pronoun</b> counts! "${w}" is a pronoun word, but here it's doing an <b>adjective's job</b>: it tells <i>whose</i> ${n}. Mom will chat with you about it.`;
}

function checkPosTagging(key, id) {
  const t = DATA[key].tasks.find(x => x.id === id);
  const s = state[key].tasks[id];
  let correct = 0;
  s.labels.forEach((l, i) => {
    const wasCorrect = posLabelOk(t, i, l);
    if (wasCorrect) correct++;
    logGradedAnswer(key, { word: t.sentence[i], question: "Part of speech", given: l, correct: t.answers[i], wasCorrect });
  });
  s.score = `${correct}/${t.answers.length}`;
  s.done = true;
  persistTask(key, id);
  render();
}
function openConceptPopup(key, id, idx) {
  conceptPopupOpen = (conceptPopupOpen && conceptPopupOpen.key === key && conceptPopupOpen.id === id && conceptPopupOpen.idx === idx) ? null : { key, id, idx };
  render();
}
// A concept-check target's answer is a string, or an array when a word is
// legitimately two things at once (e.g. courtyard = common AND compound).
// Stored/compared as one string, in option order, joined by " + ".
function conceptAnswerText(target, options) {
  let ans = target.answer;
  // Older seeded rows stored just "Compound"/"Collective"; those nouns are also common.
  if (!Array.isArray(ans) && options.includes("Common") && (ans === "Compound" || ans === "Collective")) ans = ["Common", ans];
  if (!Array.isArray(ans)) return ans;
  return options.filter(o => ans.includes(o)).join(" + ");
}
// Noun-type and pronoun-role checks let you pick MORE than one answer (a word can
// be common AND compound; an indefinite pronoun can also be the subject). Verb
// checks (one role per verb) stay single-pick.
function conceptIsMulti(t) {
  return !!t.multi || t.targets.some(tg => Array.isArray(tg.answer)) || t.options.includes("Common") || t.options.includes("Indefinite");
}
function closeConceptPopup() { conceptPopupOpen = null; render(); }
function selectConceptAnswer(key, id, idx, option, multi) {
  const labels = state[key].tasks[id].labels;
  if (multi) {
    const t = DATA[key].tasks.find(x => x.id === id);
    const cur = (labels[idx] || "").split(" + ").filter(Boolean);
    const next = cur.includes(option) ? cur.filter(o => o !== option) : cur.concat(option);
    labels[idx] = next.length ? t.options.filter(o => next.includes(o)).join(" + ") : null;
    render();
    return;
  }
  labels[idx] = option;
  conceptPopupOpen = null;
  render();
}
function checkConceptCheck(key, id) {
  const t = DATA[key].tasks.find(x => x.id === id);
  const s = state[key].tasks[id];
  let correct = 0;
  t.targets.forEach(tg => {
    const given = s.labels[tg.index];
    const expected = conceptAnswerText(tg, t.options);
    const wasCorrect = given === expected;
    if (wasCorrect) correct++;
    logGradedAnswer(key, { word: t.sentence[tg.index], question: "Concept check", given, correct: expected, wasCorrect });
  });
  s.score = `${correct}/${t.targets.length}`;
  s.done = true;
  persistTask(key, id);
  render();
}
function selectPhraseWord(key, id, idx) {
  if (!phraseRangeStart || phraseRangeStart.key !== key || phraseRangeStart.id !== id) {
    phraseRangeStart = { key, id, idx };
    render();
    return;
  }
  const start = Math.min(phraseRangeStart.idx, idx);
  const end = Math.max(phraseRangeStart.idx, idx);
  phraseRangeStart = null;
  pendingPhraseRange = { key, id, start, end };
  render();
}
function choosePhraseType(type) {
  if (!pendingPhraseRange) return;
  const { key, id, start, end } = pendingPhraseRange;
  state[key].tasks[id].selections.push({ start, end, type });
  pendingPhraseRange = null;
  render();
}
function cancelPhraseRange() { pendingPhraseRange = null; render(); }
function clearPhraseSelections(key, id) { state[key].tasks[id].selections = []; render(); }
// Level 2 convention: Subject, Direct Object, Indirect Object and Subject Complement
// are just the single head noun/pronoun/adjective ("pizza", not "an entire pizza").
// Articles and modifiers are tagged separately at Level 1. So a span only counts
// when it matches the answer key exactly.
function spanHit(p, sel) {
  return p.start === sel.start && p.end === sel.end;
}
function phraseHit(p, sel) { return p.type === sel.type && spanHit(p, sel); }

// Score = right chunks out of (chunks to find + chunks she made up that aren't
// any answer). Marking something that isn't one of the parts (e.g. a clause where
// phrases were asked for) costs a point; a right chunk with the wrong label only
// loses that one item, not two.
function phraseScore(t, selections) {
  const seen = new Set();
  const sels = (selections || []).filter(sel => { const k = sel.start + "-" + sel.end + "-" + sel.type; if (seen.has(k)) return false; seen.add(k); return true; });
  const ok = sels.filter(sel => t.phrases.some(p => phraseHit(p, sel))).length;
  const extra = sels.filter(sel => !t.phrases.some(p => spanHit(p, sel))).length;
  return { ok, extra, total: t.phrases.length + extra };
}

// ---------- "Why" explanations for parts-of-speech and noun/pronoun/verb-type misses ----------

const POS_DEFS = {
  Noun: "names a person, place, thing, or idea",
  Pronoun: "takes the place of a noun (she, they, everyone, mine)",
  Verb: "shows an action or a state of being, or helps another verb",
  Adjective: "describes a noun or pronoun — it tells which one, what kind, or how many (a, an, and the are adjectives called articles)",
  Adverb: "describes a verb, an adjective, or another adverb — it tells how, when, where, or how much",
  Preposition: "shows how a noun or pronoun relates to another word (where, when, which way), and starts a phrase like \"in the courtyard\"",
  Conjunction: "joins words, phrases, or clauses (and, but, or, because)",
  Interjection: "shows sudden feeling and stands apart from the sentence (Wow! Oh!)",
  Gerund: "is an -ing verb form that works as a noun",
  Participle: "is a verb form (-ing or -ed) that works as an adjective",
  Infinitive: "is \"to\" plus a verb (to try, to relax)"
};
// Tips for the mix-ups kids actually make: [said][actual]
const POS_CONTRAST = {
  Noun: {
    Adjective: "Watch for a noun doing an adjective's job: when a word describes another noun (like \"gymnastics\" in \"gymnastics team\"), it's working as an adjective in that sentence. Ask: is it naming something, or describing something?",
    Verb: "Ask: can the subject DO this word, or is it a thing? If it's the action or the state of being, it's a verb.",
    Pronoun: "A pronoun stands in for a noun. Try swapping in a name — if the sentence still makes sense, it's a pronoun."
  },
  Adjective: {
    Noun: "An adjective only describes. If the word names the person, place, or thing itself, it's a noun.",
    Adverb: "Adjectives describe nouns (which one? what kind?). Adverbs describe verbs, adjectives, or other adverbs (how? when? where? how much?).",
    Pronoun: "If the word stands in for a noun, it's a pronoun. If it comes right before a noun and describes it, it's an adjective."
  },
  Adverb: {
    Adjective: "Ask what the word is describing. If it describes a noun, it's an adjective. If it describes a verb, adjective, or adverb (how? when? where? how much?), it's an adverb.",
    Preposition: "A preposition needs an object right after it (\"in the courtyard\"). An adverb stands alone and answers how, when, or where.",
    Conjunction: "A conjunction joins two parts of a sentence. An adverb describes one word."
  },
  Verb: {
    Noun: "Ask: does it show an action or a state of being? Then it's a verb. Nouns name things.",
    Adjective: "Verbs tell what someone does or is. Adjectives describe nouns.",
    Preposition: "Watch \"to\": before a verb (to try) it starts an infinitive; before a noun (to the market) it's a preposition."
  },
  Preposition: {
    Conjunction: "A preposition is followed by a noun or pronoun (in the courtyard). A conjunction joins words, phrases, or clauses (and, but, because).",
    Adverb: "A preposition always has an object after it. If nothing follows it, it's probably an adverb.",
    Verb: "Prepositions relate a noun to another word; they don't show action."
  },
  Conjunction: {
    Preposition: "A conjunction connects two things (and, but, or, because). A preposition starts a phrase with an object (in, on, through).",
    Adverb: "Conjunctions join; adverbs describe."
  },
  Pronoun: {
    Noun: "Pronouns take the place of nouns (she, they, everyone). If it names something itself, it's a noun.",
    Adjective: "A possessive word by itself (mine, theirs) is a pronoun. Before a noun (her room) it describes the noun."
  },
  Gerund: {
    Verb: "It ends in -ing but is doing a NOUN's job here (a subject or an object), so it's a gerund, not a verb.",
    Noun: "It's a verb form (-ing) working as a noun, which makes it a gerund.",
    Participle: "A participle describes a noun. A gerund IS the noun (the thing being done)."
  },
  Participle: {
    Verb: "It looks like a verb but describes a noun here, so it's a participle.",
    Adjective: "It describes a noun, but it's made from a verb (-ing/-ed), so it's a participle.",
    Gerund: "A gerund acts as a noun. A participle describes one."
  },
  Infinitive: {
    Preposition: "\"To\" before a VERB (to try) starts an infinitive. \"To\" before a NOUN (to the market) is a preposition.",
    Verb: "\"To\" plus a verb make an infinitive together."
  }
};
function posWhyHTML(word, given, correct, note) {
  const parts = [];
  const noteLc = (note || "").trim().toLowerCase();
  const isArticle = noteLc === "article";
  // Skip notes that just repeat the part of speech's name (the definition below covers it).
  if (note && !isArticle && noteLc !== correct.toLowerCase()) parts.push(note.charAt(0).toUpperCase() + note.slice(1) + (/[.!?]$/.test(note) ? "" : "."));
  if (isArticle) parts.push(`<b>"${word}"</b> is an <b>article</b> (a, an, the). Articles are a special kind of adjective: they point to a noun and tell which one or how many.`);
  else if (POS_DEFS[correct]) parts.push(`<b>${correct}</b> means the word ${POS_DEFS[correct]}.`);
  const tip = !isArticle && given && POS_CONTRAST[given] && POS_CONTRAST[given][correct];
  if (tip) parts.push(tip);
  else if (given && POS_DEFS[given] && given !== correct) parts.push(`(${given} is a word that ${POS_DEFS[given]} — not the job this word does here.)`);
  return parts.join(" ");
}

const CONCEPT_DEFS = {
  Common: "names any person, place, or thing, not one specific one",
  Proper: "names one specific person, place, or thing, so it starts with a capital",
  Collective: "names a group acting as one unit, like team, family, or class",
  Compound: "is two words joined into one noun idea, like handstand or courtyard",
  Subject: "does the action in its clause",
  Object: "receives the action or comes after a preposition",
  Possessive: "shows who owns something",
  Indefinite: "points to no specific person or thing (everyone, someone, nobody)",
  Action: "shows something the subject does",
  Linking: "connects the subject to a word that describes or renames it (is, seems, tasted)",
  Helping: "works with the main verb to show tense or mood (was stirring, has practiced)",
  Verb: "shows the action (or helps the action) in its clause, so it is a regular verb here",
  Gerund: "is an -ing verb form that names an activity, so it works as a noun",
  Participle: "is built from a verb but describes a noun, so it works as an adjective",
  Infinitive: "is the verb after \"to\"; \"to\" and the verb work together as one verb form",
  Preposition: "connects a noun or pronoun (its object) to the rest of the sentence. Ask \"___ what?\" right after it: if a noun answers, it's a preposition",
  Adjective: "describes a noun: which one, what kind, or how many",
  Adverb: "describes a verb, adjective, or adverb (how, when, where). It has no noun object after it",
  Conjunction: "joins words or groups of words; \"until\" or \"before\" followed by a whole subject + verb is a conjunction"
};
function conceptWhyHTML(word, given, tg, options) {
  const expected = conceptAnswerText(tg, options);
  const rightList = expected.split(" + ");
  const bits = [];
  const gotSome = (given || "").split(" + ").filter(g => rightList.includes(g));
  if (rightList.length > 1) bits.push(`${gotSome.length ? `Partly right — <b>${gotSome.join(" + ")}</b> fits. ` : ""}This word is <b>both</b> ${rightList.map(a => `<b>${a}</b>, which ${CONCEPT_DEFS[a] || ""}`).join(", and ")}. A word can fit more than one kind, so tap every one that fits.`);
  else if (CONCEPT_DEFS[expected]) bits.push(`<b>${expected}</b> means the word ${CONCEPT_DEFS[expected]}.`);
  const givenList = (given || "").split(" + ").filter(Boolean).filter(g => !rightList.includes(g));
  givenList.forEach(g => { if (CONCEPT_DEFS[g]) bits.push(`<b>${g}</b> would mean it ${CONCEPT_DEFS[g]} — that's not what this word does here.`); });
  return bits.join(" ");
}

// Explains WHY a tagged chunk isn't one of the answers, not just that it's wrong.
// Uses the other tagging tasks on the same sentence (subjects, verbs, clauses)
// to tell a clause (has its own subject + verb) from a phrase (doesn't).
function explainOffKeyTag(key, t, sel) {
  const words = t.sentence.slice(sel.start, sel.end + 1);
  const text = words.join(" ").replace(/[,.;:]+$/, "");
  const sentenceKey = t.sentence.join(" ");
  const sibs = DATA[key].tasks.filter(x => x.type === "phrase-tagger" && x.sentence && x.sentence.join(" ") === sentenceKey);
  const all = sibs.flatMap(x => x.phrases || []);
  const inside = list => list.filter(p => p.start >= sel.start && p.end <= sel.end);
  const clean = p => t.sentence.slice(p.start, p.end + 1).join(" ").replace(/[,.;:]+$/, "");
  const subjects = inside(all.filter(p => p.type === "Subject"));
  const verbs = inside(all.filter(p => /Verb Predicate/.test(p.type)));
  const hasSV = subjects.length > 0 && verbs.length > 0;
  const opts = t.options || [];
  const isPhraseLevel = opts.includes("Prepositional") || opts.includes("Appositive");
  const isClauseLevel = opts.includes("Independent Clause");
  if (isPhraseLevel && hasSV) {
    const keyList = (t.phrases || []).map(p => `"${clean(p)}" (${p.type})`).join(" and ");
    return `<b>"${text}"</b> — that's a <b>clause</b>, not a phrase. It has its own subject (<b>${subjects.map(clean).join(", ")}</b>) and its own verb (<b>${verbs.map(clean).join(", ")}</b>). A <b>phrase</b> is a group of words that does <i>not</i> have a subject and verb working together; a <b>clause</b> does. The phrases to mark here are ${keyList || "the ones that work as a single part"}.`;
  }
  if (isClauseLevel && !hasSV) {
    return `<b>"${text}"</b> — that's a <b>phrase</b>, not a clause. It doesn't have its own subject <i>and</i> verb. A clause always needs both, like "Reynie carried…". Look for the chunks that could each be read as their own little statement.`;
  }
  const overlap = (t.phrases || []).find(p => sel.start <= p.end && sel.end >= p.start);
  if (overlap) {
    return `<b>"${text}"</b> — close, but not the exact chunk. The <b>${overlap.type}</b> here is <b>"${clean(overlap)}"</b>. ${overlap.explanation || ""}`;
  }
  return `<b>"${text}"</b> — that's not one of the parts we're looking for here.`;
}

function checkPhraseTagging(key, id) {
  const t = DATA[key].tasks.find(x => x.id === id);
  const s = state[key].tasks[id];
  const sc = phraseScore(t, s.selections);
  s.selections.forEach(sel => {
    if (!t.phrases.some(p => spanHit(p, sel))) {
      logGradedAnswer(key, { word: t.sentence.slice(sel.start, sel.end + 1).join(" "), question: "Phrase/clause tagging (extra chunk)", given: sel.type, correct: "(not one of the parts)", wasCorrect: false });
    }
  });
  t.phrases.forEach(p => {
    const phraseText = t.sentence.slice(p.start, p.end + 1).join(" ");
    const match = s.selections.find(sel => spanHit(p, sel));
    const wasCorrect = !!match && match.type === p.type;
    logGradedAnswer(key, { word: phraseText, question: "Phrase/clause tagging", given: match ? match.type : "(missed)", correct: p.type, wasCorrect });
  });
  s.score = `${sc.ok}/${sc.total}`;
  s.done = true;
  persistTask(key, id);
  render();
}
function checkFill(key, id) {
  const t = DATA[key].tasks.find(x => x.id === id);
  let correct = 0;
  t.words.forEach((w, i) => {
    const typed = document.getElementById(`fill-${key}-${id}-${i}`).value.trim();
    const wasCorrect = typed.toLowerCase() === w.answer.toLowerCase();
    if (wasCorrect) correct++;
    logGradedAnswer(key, { word: w.answer, question: "Fill in the blank", given: typed, correct: w.answer, wasCorrect });
  });
  state[key].tasks[id].score = `${correct}/${t.words.length}`;
  state[key].tasks[id].done = true;
  persistTask(key, id);
  render();
}
function selectMC(key, id, qIdx, optIdx) {
  if (state[key].tasks[id].score !== null) return;
  if (!state[key].tasks[id].answers.mc) state[key].tasks[id].answers.mc = {};
  state[key].tasks[id].answers.mc[qIdx] = optIdx;
  render();
}
function submitMC(key, id) {
  const t = DATA[key].tasks.find(x => x.id === id);
  const questions = getTaskQuestions(key, id);
  const answers = state[key].tasks[id].answers.mc || {};
  let correct = 0;
  questions.forEach((q, i) => {
    const wasCorrect = answers[i] === q.correct;
    if (wasCorrect) correct++;
    logGradedAnswer(key, {
      word: q.q, question: q.q,
      given: answers[i] != null ? q.options[answers[i]] : null,
      correct: q.options[q.correct], wasCorrect
    });
  });
  state[key].tasks[id].score = `${correct}/${questions.length}`;
  state[key].tasks[id].done = true;
  if (t.dynamic) {
    const cfg = getDynamicBankConfig(t.dynamic);
    if (cfg && !cfg.noMarker) markTested(cfg.bank, cfg.subjectKey);
  }
  persistTask(key, id);
  render();
}
// ---------- Parent-entered grades for written answers ----------
// Stored as "N/100" in the submission's score, so it saves and syncs like any score.
// It can be changed any time (e.g. after revised work); earlier grades stay in the attempt history.

function gradePctOf(s) {
  const sc = parseScore(s.score);
  return sc ? Math.round((sc.got / sc.of) * 100) : null;
}
function gradeEntryHTML(key, t, s) {
  const pct = gradePctOf(s);
  return `<div class="grade-entry">
    <label for="grade-${key}-${t.id}"><b>Grade this response</b></label>
    <input type="number" min="0" max="100" step="1" id="grade-${key}-${t.id}" value="${pct == null ? "" : pct}" placeholder="0–100">
    <span class="grade-entry-letter">${pct == null ? "not graded" : "= " + letterFor(pct)}</span>
    <button class="btn" style="margin-top:0;" onclick="saveReflectionGrade('${key}','${t.id}')">Save grade</button>
    <div class="grade-entry-note">You can change this any time — for example after she revises. It counts toward her lessons grade on the grade sheet.</div>
  </div>`;
}
function applyGradeInput(key, id) {
  const input = document.getElementById(`grade-${key}-${id}`);
  if (!input) return;
  const raw = input.value.trim();
  const s = state[key].tasks[id];
  if (raw === "") { s.score = null; return; }
  const v = Math.max(0, Math.min(100, Math.round(Number(raw))));
  if (!Number.isNaN(v)) s.score = `${v}/100`;
}
// Typed-but-not-yet-sent notes survive render() (e.g. when "Save grade" re-renders the card).
const commentDraft = {};
function saveReflectionGrade(key, id) {
  applyGradeInput(key, id);
  persistTask(key, id);
  render();
}
function approveReflection(key, id) {
  const comment = document.getElementById(`comment-${key}-${id}`).value.trim();
  const s = state[key].tasks[id];
  applyGradeInput(key, id);
  s.reviewed = true;
  s.parentComment = comment || null;
  s.commentAcked = !comment; // nothing to acknowledge if she wasn't left a note
  s.sentBack = false;
  delete commentDraft[key + ":" + id];
  persistTask(key, id);
  render();
}
function sendBackReflection(key, id) {
  const comment = document.getElementById(`comment-${key}-${id}`).value.trim();
  const s = state[key].tasks[id];
  applyGradeInput(key, id); // record any grade typed for this draft before it is sent back
  snapshotAttempt(key, id, "parent", comment);
  s.score = null; // the grade belonged to the earlier draft; regrade the revision
  s.parentComment = comment || "Please take another look and resubmit.";
  s.commentAcked = false;
  s.done = false;
  s.needsReview = false;
  s.reviewed = false;
  s.sentBack = true;
  delete commentDraft[key + ":" + id];
  persistTask(key, id);
  render();
}

// ---------- Rendering ----------

function taskHeadHTML(key, t) {
  const s = state[key].tasks[t.id];
  if (isTaskLocked(t)) {
    const msg = t.termFinal ? "🔒 Unlocks at end of term" : `🔒 Locked until Week ${nextMonthlyTestWeek()}`;
    return `<div class="task-head locked-task">
      <div class="dot"></div><span class="label">${t.label}</span>
      <span class="status-text">${msg}</span>
    </div>`;
  }
  let cls = "", statusText = "Not started";
  if (s.sentBack && !s.done) { cls = "review"; statusText = "Refired — needs another pass"; }
  else if (s.done && s.needsReview && !s.reviewed) { cls = "review"; statusText = "Awaiting review"; }
  else if (s.done) { cls = "done"; statusText = s.score ? `Scored ${escHtml(s.score)}` : (s.reviewed ? "Approved" : "Complete"); }
  return `<div class="task-head ${cls}" onclick="toggleTask('${key}','${t.id}')">
    <div class="dot"></div><span class="label">${t.label}</span>
    <span class="status-text">${statusText}</span>
  </div>`;
}

function taskBodyHTML(key, t) {
  const s = state[key].tasks[t.id];
  let inner = "";
  // Kenley doesn't want the whole session/instructions narrated to her (she
  // just needs single-word audio, handled separately per task type) — but
  // this function renders both kids' tasks, so every read-aloud button here
  // must stay gated on currentChild, not removed outright, or it disappears
  // for Adelyn too.
  const trimReadAloud = currentChild === "kenley";
  if (t.type === "read") {
    const contentId = `read-content-${key}-${t.id}`;
    const parentNotesHtml = (t.parentNotes && currentView === "parent")
      ? `<div class="parent-notes"><b>👪 Notes for you</b>${t.parentNotes}</div>` : "";
    inner = `${trimReadAloud ? "" : readAloudButton(contentId, "Read this to me")}
      <div id="${contentId}">${t.content}</div>
      ${parentNotesHtml}
      ${s.done ? `` : `<button class="btn primary" onclick="markRead('${key}','${t.id}')">Mark as read</button>`}`;
  } else if (t.type === "external") {
    const noteId = `ext-note-${key}-${t.id}`;
    inner = `${trimReadAloud ? "" : readAloudButton(noteId)}
      <a class="ext-link" href="${gameLinkHref(t)}" target="_blank" rel="noopener">${t.linkText} ↗</a>
      <div class="lesson-text" id="${noteId}" style="opacity:.75;font-size:0.78rem;">${t.note}</div>
      <label style="font-size:0.82rem;display:flex;align-items:center;gap:8px;">
        <input type="checkbox" ${s.done ? "checked" : ""} onchange="markExternal('${key}','${t.id}',this.checked)"> Mark complete
      </label>`;
  } else if (t.type === "reflection") {
    const promptId = `refl-prompt-${key}-${t.id}`;
    // Once she has resubmitted (and it's not yet approved), the old note belongs to the earlier draft, which the drafts panel below shows.
    let feedbackNote = "";
    if (isLiveComment(s)) {
      if (s.reviewed && !s.commentAcked) {
        // Approved, but she hasn't confirmed she's read the note yet — flag it and
        // require the explicit click. (A sent-back note doesn't need this: resubmitting
        // already means she had to come back through this note to do it.)
        feedbackNote = `<div class="chef-note-flag">
          <div class="chef-note-flag-head">📝 New note from Mom <span class="chef-note-flag-badge">Unread</span></div>
          <div class="chef-note-flag-text">${escHtml(s.parentComment)}</div>
          <button class="btn primary" onclick="ackComment('${key}','${t.id}')">I've read this note</button>
        </div>`;
      } else {
        feedbackNote = `<div class="parent-feedback">📝 ${s.reviewed ? "Feedback from parent:" : "Refired — please revise:"} ${escHtml(s.parentComment)}</div>`;
      }
    }
    inner = `${trimReadAloud && key === "reading" ? "" : readAloudButton(promptId, "Read the question to me")}
      <div class="lesson-text" id="${promptId}"><p>${t.prompt}</p></div>
      ${feedbackNote}
      ${key === "reading" && !s.done ? `<div class="because-tip"><b>Remember the "because"!</b> Tell me what the character does or says that shows it. Try: "I know because ___."</div>` : ""}
      <textarea id="ta-${key}-${t.id}" placeholder="${key === "reading" ? "Type your answer here... (I know because ...)" : "Type your answer here..."}" ${s.done ? "disabled" : ""}>${escHtml(s.answers.text || "")}</textarea>
      ${s.done ? `<div class="graded-note">Submitted — waiting on parent review.</div>` : `<button class="btn primary" onclick="submitReflection('${key}','${t.id}')">${s.sentBack ? "Refire" : "Submit"}</button>`}
      ${attemptHistoryHTML(t, s, { forStudent: true })}`;
  } else if (t.type === "graded-dictation") {
    let words = t.words;
    const banks = banksCache[currentChild] || {};
    if (t.dynamic === "reviewPool") {
      words = getReviewWords(REVIEW_WORDS_PER_ROUND, s._reviewRound || 0);
      state[key].tasks[t.id]._reviewWords = words;
    } else if (t.dynamic === "spellingMonthBank") {
      if (!s.done) { words = sampleSpellingWords(banks.spelling || [], Math.min(15, (banks.spelling || []).length)); state[key].tasks[t.id]._reviewWords = words; }
      else words = state[key].tasks[t.id]._reviewWords || [];
    } else if (t.dynamic === "examSpellingBank") {
      if (!s.done) { words = sampleExamSpellingWords(banks.spelling || [], Math.min(30, (banks.spelling || []).length)); state[key].tasks[t.id]._reviewWords = words; }
      else words = state[key].tasks[t.id]._reviewWords || [];
    }
    const dictPromptId = `dict-prompt-${key}-${t.id}`;
    inner = `${trimReadAloud ? "" : readAloudButton(dictPromptId, "Read the instructions to me")}<div class="lesson-text" id="${dictPromptId}"><p>${t.prompt}</p></div>`;
    if (s.done && s.results) {
      inner += s.results.map((r, ri) => {
        if (r.kind === "sentence") {
          const chips = r.grade.wordResults.map(wr => `<span class="word-chip ${wr.spellingCorrect ? "chip-correct" : "chip-incorrect"}">${wr.typedWord || "—"}</span>`).join(" ");
          const missedWords = r.grade.wordResults.filter(wr => !wr.spellingCorrect && wr.correctWord).map(wr => wr.correctWord);
          const pts = sentencePoints(r);
          const overallClass = pts === SENTENCE_POINTS ? "correct" : "incorrect";
          const missedBoxes = r.grade.wordResults.map((wr, wi) => (!wr.spellingCorrect && wr.correctWord) ? correctionBox(key, t.id, ri, wi, wr.correctWord, r) : "").join("");
          return `<div class="dict-result ${overallClass}">
            <div class="dict-result-typed" style="margin-bottom:6px;">Spelling, word by word: <b>${pts}/${SENTENCE_POINTS} points</b></div>
            <div style="margin-bottom:8px;">${chips}</div>
            ${missedWords.length ? `<div class="dict-result-answer">Correct spelling for missed word${missedWords.length > 1 ? "s" : ""}: <b>${missedWords.join(", ")}</b></div>` : ``}
            ${missedBoxes}
            <div class="grammar-check">
              ${r.grade.grammar.map(g => `<div class="grammar-line ${g.pass ? "pass" : "fail"}">${g.pass ? "✓" : "✗"} ${g.label}</div>`).join("")}
            </div>
          </div>`;
        } else {
          const icon = r.correct ? "✓" : "✗";
          return `<div class="dict-result ${r.correct ? "correct" : "incorrect"}">
            <div class="dict-result-typed"><span class="dict-icon">${icon}</span> You wrote: <b>${r.typed || "(blank)"}</b></div>
            ${!r.correct ? `<div class="dict-result-answer">Correct spelling: <b>${r.answer}</b></div>${correctionBox(key, t.id, ri, null, r.answer, r)}` : ``}
          </div>`;
        }
      }).join("");
      const allConfirmed = allCorrectionsConfirmed(s.results);
      inner += `<div class="score-result ${dictationPassed(s) ? "pass" : "retry"}">Scored automatically: ${escHtml(s.score)}${t.dynamic === "reviewPool" ? " — pool updated, mastered words drop out automatically" : ""}. Any missed word — even outside this week's list — has been added to the review file.</div>`;
      if (!allConfirmed) {
        inner += `<div class="score-result retry">✏️ Before moving on: retype each missed word above until it's spelled correctly.</div>`;
      }
    } else if (words.length === 0) {
      inner += `<div class="empty-note">No review words yet — once ${CHILD_META[currentChild].name} misses a dictation word anywhere in the app, it'll show up here automatically.</div>`;
    } else {
      words.forEach((w, i) => {
        const isSentence = w.kind === "sentence";
        const hasContext = !!w.context;
        const playFn = hasContext
          ? `speakWordInContext('${w.answer.replace(/'/g, "\\'")}','${w.context.replace(/'/g, "\\'")}')`
          : `speakWord('${w.answer.replace(/'/g, "\\'")}')`;
        const btnLabel = isSentence ? "Play sentence" : (hasContext ? `Play word ${i + 1} (in a sentence)` : `Play word ${i + 1}`);
        const esc = x => x.replace(/'/g, "\\'");
        const slowBtn = hasContext ? slowButton(`'${esc(w.answer)}','${esc(w.context)}'`, "speakWordInContextSlowly") : slowButton(`'${esc(w.answer)}'`, "speakSlowly");
        inner += `<div class="word-row" style="align-items:${isSentence ? "flex-start" : "center"};">
          <span style="display:flex;flex-direction:column;gap:6px;flex-shrink:0;"><button class="btn" style="margin-top:0;" onclick="${playFn}">🔊 ${btnLabel}</button>${slowBtn}</span>
          ${isSentence
            ? `<textarea id="dict-${key}-${t.id}-${i}" style="min-height:44px;" placeholder="Type the sentence you hear"></textarea>`
            : `<input type="text" id="dict-${key}-${t.id}-${i}" placeholder="Type what you hear">`}
        </div>`;
      });
      inner += `<button class="btn primary" onclick="checkDictation('${key}','${t.id}')">Check my spelling</button>`;
      if (t.dynamic === "reviewPool" && reviewPoolHasMore(s._reviewRound)) {
        inner += ` <button class="btn" onclick="refreshReviewWords('${key}','${t.id}')">🔄 Different words</button>`;
      }
    }
    if (t.dynamic === "reviewPool" && s.done && allCorrectionsConfirmed(s.results || [])) inner += extraReviewHTML(key, t.id, s);
  } else if (t.type === "fluency-read") {
    const fluencyPromptId = `fluency-prompt-${key}-${t.id}`;
    inner = `${trimReadAloud ? "" : readAloudButton(fluencyPromptId, "Read the instructions to me")}<div class="lesson-text" id="${fluencyPromptId}"><p>${t.prompt}</p></div>`;
    if (s.done) {
      inner += t.words.map((w, i) => {
        const mark = s.answers.fluency ? s.answers.fluency[i] : false;
        return `<div class="fluency-row ${mark ? "correct" : "incorrect"}">
          <span class="fluency-word">${w.answer}</span>
          <span class="fluency-icon">${mark ? "✓" : "✗"}</span>
        </div>`;
      }).join("");
      inner += `<div class="score-result ${(s.answers.fluency ? Object.values(s.answers.fluency).filter(Boolean).length : 0) / t.words.length >= 0.7 ? "pass" : "retry"}">Marked by a grown-up: ${escHtml(s.score)}</div>`;
    } else {
      inner += `<div class="lesson-text" style="opacity:.75;font-size:0.78rem;">Read each word out loud. Not sure of one? Tap 🔊 to hear it. When she's read them all, a grown-up marks each one and taps Save.</div>`;
      inner += t.words.map((w, i) => {
        const mark = s.answers.fluency ? s.answers.fluency[i] : undefined;
        const playFn = `speakWord('${w.answer.replace(/'/g, "\\'")}')`;
        return `<div class="fluency-row">
          <span class="fluency-word">${w.answer}</span>
          <button class="btn" onclick="${playFn}">🔊 Hear it</button>
          <button class="btn ${mark === true ? "done" : ""}" onclick="markFluencyWord('${key}','${t.id}',${i},true)">✓ Read it right</button>
          <button class="btn ${mark === false ? "done" : ""}" onclick="markFluencyWord('${key}','${t.id}',${i},false)">Needs practice</button>
        </div>`;
      }).join("");
      inner += `<button class="btn primary" onclick="checkFluency('${key}','${t.id}')">Save results</button>`;
    }
  } else if (t.type === "pos-tagger") {
    const posSentenceId = `pos-sentence-${key}-${t.id}`;
    inner = `<div class="lesson-text"><p>Tap a word, then tap its part of speech.</p></div>
      ${trimReadAloud ? "" : readAloudButton(posSentenceId, "Read the sentence to me")}
      <div id="${posSentenceId}" style="opacity:.75;font-size:0.82rem;">${t.sentence.join(" ")}</div>
      <div class="pos-row">`;
    let openTray = "";
    t.sentence.forEach((word, i) => {
      const label = s.labels[i];
      let cls = "", shownLabel = label;
      if (s.done) {
        const ok = posLabelOk(t, i, label);
        cls = ok ? "correct" : "incorrect";
        if (!ok) shownLabel = `${label || "—"} → ${t.answers[i]}`;
      }
      const popupOpen = !s.done && posPopupOpen && posPopupOpen.key === key && posPopupOpen.id === t.id && posPopupOpen.idx === i;
      inner += `<div class="word-slot ${popupOpen ? "active-word" : ""}" onclick="${s.done ? "" : `openPosPopup('${key}','${t.id}',${i})`}">
        <div class="word-text">${word}</div>
        <div class="word-label ${cls}">${shownLabel || "+ tag"}</div>
      </div>`;
      if (popupOpen) openTray = `<div class="pos-tray"><div class="pos-tray-title">What is "<b>${word}</b>"?</div><div class="pos-tray-options">${t.options.map(o => `<button onclick="selectPos('${key}','${t.id}',${i},'${o}')">${o}</button>`).join("")}</div></div>`;
    });
    inner += `</div>${openTray}`;
    if (s.done) {
      const misses = t.sentence.map((w, i) => i).filter(i => !posLabelOk(t, i, s.labels[i]));
      const possessives = posDiscussItems(t, s);
      if (misses.length || possessives.length) {
        inner += `<div class="tag-review">${possessives.map(i => `<div class="tag-review-item pos-ok-note">${posPossessiveKidNote(t, i)}</div>`).join("")}${misses.map(i => `<div class="tag-review-item"><b>${t.sentence[i]}</b> — you said ${s.labels[i] || "nothing"}, it's actually <b>${t.answers[i]}</b>. ${posWhyHTML(t.sentence[i], s.labels[i], t.answers[i], t.explanations[i])}</div>`).join("")}</div>`;
      }
      inner += `<div class="score-result ${s.score.split("/")[0] === s.score.split("/")[1] ? "pass" : "retry"}">Scored automatically: ${escHtml(s.score)}</div>`;
    } else {
      const allLabeled = s.labels.every(l => l !== null);
      inner += `<button class="btn primary" ${allLabeled ? "" : "disabled"} onclick="checkPosTagging('${key}','${t.id}')">Check my tagging</button>`;
    }
  } else if (t.type === "phrase-tagger") {
    const phraseSentenceId = `phrase-sentence-${key}-${t.id}`;
    inner = `<div class="lesson-text"><p>Tap the first word, then the last word of a chunk, then choose what it is. (Tap the same word twice for a single-word chunk.)</p></div>
      ${trimReadAloud ? "" : readAloudButton(phraseSentenceId, "Read the sentence to me")}
      <div id="${phraseSentenceId}" style="opacity:.75;font-size:0.82rem;">${t.sentence.join(" ")}</div>
      <div class="pos-row">`;
    t.sentence.forEach((word, i) => {
      const sel = s.selections.find(sel => i >= sel.start && i <= sel.end);
      let cls = "", tagLabel = "";
      if (sel) {
        tagLabel = tagAbbrev(sel.type);
        if (s.done) {
          const match = t.phrases.some(p => phraseHit(p, sel));
          cls = match ? "correct" : "incorrect";
        }
      }
      const isPendingStart = !s.done && phraseRangeStart && phraseRangeStart.key === key && phraseRangeStart.id === t.id && phraseRangeStart.idx === i;
      inner += `<div class="word-slot phrase-word ${sel ? "in-phrase" : ""} ${isPendingStart ? "pending-start" : ""}" onclick="${s.done ? "" : `selectPhraseWord('${key}','${t.id}',${i})`}">
        <div class="word-text">${word}</div>
        ${tagLabel ? `<div class="word-label ${cls}">${tagLabel}</div>` : ""}
      </div>`;
    });
    inner += `</div>`;
    if (pendingPhraseRange && pendingPhraseRange.key === key && pendingPhraseRange.id === t.id) {
      const phraseText = t.sentence.slice(pendingPhraseRange.start, pendingPhraseRange.end + 1).join(" ");
      inner += `<div class="phrase-type-picker">
        <div>What is "${phraseText}"?</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${t.options.map(o => `<button class="btn" style="margin-top:0;" onclick="choosePhraseType('${o}')">${o}</button>`).join("")}
          <button class="btn" style="margin-top:0;" onclick="cancelPhraseRange()">Cancel</button>
        </div>
      </div>`;
    }
    if (s.done) {
      const reviewLines = [];
      s.selections.forEach(sel => {
        const exact = t.phrases.find(p => phraseHit(p, sel));
        if (!exact) {
          const text = t.sentence.slice(sel.start, sel.end + 1).join(" ");
          const sameSpan = t.phrases.find(p => spanHit(p, sel));
          if (sameSpan) reviewLines.push(`<b>"${text}"</b> — you tagged it ${sel.type}, but it's actually <b>${sameSpan.type}</b>. ${sameSpan.explanation}`);
          else reviewLines.push(explainOffKeyTag(key, t, sel));
        }
      });
      t.phrases.forEach(p => {
        const found = s.selections.some(sel => spanHit(p, sel));
        if (!found) {
          const text = t.sentence.slice(p.start, p.end + 1).join(" ");
          reviewLines.push(`<b>"${text}"</b> — you didn't tag this one. It's the <b>${p.type}</b>. ${p.explanation}`);
        }
      });
      if (reviewLines.length) inner += `<div class="tag-review">${reviewLines.map(l => `<div class="tag-review-item">${l}</div>`).join("")}</div>`;
      inner += `<div class="score-result ${s.score.split("/")[0] === s.score.split("/")[1] ? "pass" : "retry"}">Scored automatically: ${escHtml(s.score)}</div>`;
    } else {
      inner += `<div style="display:flex;gap:8px;margin-top:10px;">
        <button class="btn" onclick="clearPhraseSelections('${key}','${t.id}')">Clear</button>
        <button class="btn primary" onclick="checkPhraseTagging('${key}','${t.id}')">Check my answers</button>
      </div>`;
    }
  } else if (t.type === "concept-check") {
    // Follow-up to a pos-tagger sentence: only the words the lesson is
    // actually teaching (t.targets) are tappable; everything else is plain
    // context so the sentence still reads naturally.
    const conceptPromptId = `concept-prompt-${key}-${t.id}`;
    inner = `${trimReadAloud ? "" : readAloudButton(conceptPromptId)}<div class="lesson-text" id="${conceptPromptId}"><p>${t.prompt}</p></div><div class="pos-row">`;
    let openConceptTray = "";
    t.sentence.forEach((word, i) => {
      const target = t.targets.find(tg => tg.index === i);
      if (!target) {
        inner += `<div class="word-slot plain-word"><div class="word-text">${word}</div></div>`;
        return;
      }
      const label = s.labels[i];
      let cls = "", shownLabel = label;
      if (s.done) {
        cls = label === conceptAnswerText(target, t.options) ? "correct" : "incorrect";
        if (cls === "incorrect") shownLabel = `${label || "—"} → ${conceptAnswerText(target, t.options)}`;
      }
      const popupOpen = !s.done && conceptPopupOpen && conceptPopupOpen.key === key && conceptPopupOpen.id === t.id && conceptPopupOpen.idx === i;
      inner += `<div class="word-slot ${popupOpen ? "active-word" : ""}" onclick="${s.done ? "" : `openConceptPopup('${key}','${t.id}',${i})`}">
        <div class="word-text">${word}</div>
        <div class="word-label ${cls}">${shownLabel || "+ tag"}</div>
      </div>`;
      if (popupOpen) {
        const multi = conceptIsMulti(t);
        const picked = (label || "").split(" + ");
        openConceptTray = `<div class="pos-tray"><div class="pos-tray-title">${t.question ? t.question.replace("{w}", `<b>${word}</b>`) : multi ? `What kind of noun is "<b>${word}</b>"? It can be more than one — tap every one that fits, then Done.` : `What kind of noun is "<b>${word}</b>"?`}</div><div class="pos-tray-options">${t.options.map(o => `<button class="${multi && picked.includes(o) ? "picked" : ""}" onclick="selectConceptAnswer('${key}','${t.id}',${i},'${o}',${multi})">${o}</button>`).join("")}${multi ? `<button class="tray-done" onclick="closeConceptPopup()">Done</button>` : ""}</div></div>`;
      }
    });
    inner += `</div>${openConceptTray}`;
    if (s.done) {
      const misses = t.targets.filter(tg => s.labels[tg.index] !== conceptAnswerText(tg, t.options));
      if (misses.length) {
        inner += `<div class="tag-review">${misses.map(tg => `<div class="tag-review-item"><b>${t.sentence[tg.index]}</b> — you said ${s.labels[tg.index] || "nothing"}, it's actually <b>${conceptAnswerText(tg, t.options)}</b>. ${t.showExplanations && tg.explanation ? `${tg.explanation} ` : ""}${conceptWhyHTML(t.sentence[tg.index], s.labels[tg.index], tg, t.options) || (t.showExplanations ? "" : tg.explanation || "")}</div>`).join("")}</div>`;
      }
      inner += `<div class="score-result ${s.score.split("/")[0] === s.score.split("/")[1] ? "pass" : "retry"}">Scored automatically: ${escHtml(s.score)}</div>`;
    } else {
      const allLabeled = t.targets.every(tg => s.labels[tg.index] !== undefined && s.labels[tg.index] !== null);
      inner += `<button class="btn primary" ${allLabeled ? "" : "disabled"} onclick="checkConceptCheck('${key}','${t.id}')">Check my answers</button>`;
    }
  } else if (t.type === "graded-mc") {
    const questions = getTaskQuestions(key, t.id);
    if (t.dynamic) {
      const hint = {
        vocabMonthBank: "Up to 10 words, sampled from everything taught since the last monthly test (falls back to the whole set if nothing new yet).",
        grammarMonthBank: "Concepts covered since the last monthly test.",
        readingMonthBank: "Comprehension check on everything discussed since the last monthly test.",
        examVocabBank: "Up to 20 questions — double a monthly test — pulled from every vocab word taught all term, not just since the last test.",
        examGrammarBank: "Up to 12 questions pulled from every grammar concept taught all term.",
        examReadingBank: "Up to 12 comprehension questions pulled from everything read and discussed all term."
      }[t.dynamic];
      inner += `<div class="lesson-text" style="opacity:.75;font-size:0.78rem;">${hint || ""}</div>`;
    }
    questions.forEach((q, qi) => {
      const qId = `mc-q-${key}-${t.id}-${qi}`;
      inner += `<div id="${qId}"><div class="lesson-text"><p>${qi + 1}. ${q.q}</p></div><div class="mc-options">`;
      q.options.forEach((opt, oi) => {
        const sel = s.answers.mc && s.answers.mc[qi] === oi;
        let cls = sel ? "selected" : "";
        if (s.done) {
          if (oi === q.correct) cls = "correct";
          else if (sel && oi !== q.correct) cls = "incorrect";
        }
        inner += `<div class="mc-option ${cls}" onclick="selectMC('${key}','${t.id}',${qi},${oi})">${opt}</div>`;
      });
      inner += `</div></div>${trimReadAloud ? "" : readAloudButton(qId, "Read this question and choices to me")}`;
      if (s.done && q.explanation) {
        // Green when she got it right, tan when she missed it — never red, since the explanation is teaching, not scolding.
        const gotIt = s.answers.mc && s.answers.mc[qi] === q.correct;
        inner += `<div class="why-note ${gotIt ? "why-right" : "why-miss"}"><b>💡 Why:</b> ${q.explanation}</div>`;
      }
    });
    if (s.done) {
      const parts = s.score.split("/");
      inner += `<div class="score-result ${parts[0] === parts[1] || (parseInt(parts[0]) / parseInt(parts[1])) >= 0.7 ? "pass" : "retry"}">Scored automatically: ${escHtml(s.score)}</div>`;
    } else {
      inner += `<button class="btn primary" onclick="submitMC('${key}','${t.id}')">Submit answers</button>`;
    }
  } else if (t.type === "flashcard-review") {
    if (!s._deck) {
      s._deck = vocabFlashcardDeck();
      s._deckPos = 0;
      s.answers.reviewed = s.answers.reviewed || {};
      if (s._deck.length === 0 && !s.done) { s.done = true; persistTask(key, t.id); }
    }
    const deck = s._deck;
    if (s.done) {
      const reviewedWords = Object.keys(s.answers.reviewed || {});
      const chips = reviewedWords.map(w => `<span class="word-chip ${s.answers.reviewed[w] ? "chip-correct" : "chip-incorrect"}">${w}</span>`).join(" ");
      inner = `<div class="lesson-text">${reviewedWords.length ? "Word Recipe review complete for this week." : "No new or missed words to review this week — nothing to do here."}</div>${chips ? `<div style="margin-top:8px;">${chips}</div>` : ""}`;
    } else {
      const word = deck[s._deckPos || 0];
      const cardHtml = (typeof bkWordCardHTML === "function") ? bkWordCardHTML(word) : `<div class="lesson-text"><b>${word}</b></div>`;
      inner = `<div class="lesson-text" style="opacity:.75;font-size:0.78rem;">Card ${(s._deckPos || 0) + 1} of ${deck.length}</div>
        ${cardHtml}
        <div style="margin-top:8px;">${flashcardDictationHTML(key, t.id, s, word)}</div>
        <div class="flashcard-actions">
          <button class="btn primary" onclick="answerFlashcard('${key}','${t.id}',true)">🍞 Got it!</button>
          <button class="btn" onclick="answerFlashcard('${key}','${t.id}',false)">📖 Keep reviewing</button>
        </div>`;
    }
  }
  if (s.sentBack && !s.done && s.parentComment && t.type !== "reflection") {
    inner = `<div class="parent-feedback">📝 Sent back — please redo this part: ${escHtml(s.parentComment)}</div>` + inner;
  }
  if (canStudentRedo(t, s)) {
    inner += `<button class="btn redo-btn" onclick="redoSection('${key}','${t.id}')">🔄 Redo this section to improve it</button>`;
  }
  return `<div class="task-body ${s.open ? "open" : ""}">${refLinkHTML(t)}${inner}</div>`;
}
// Optional `refLink: { text, url }` on any task's content: a button-style link to outside
// reading (e.g. the Smithsonian interview), shown at the top of the task card above the
// question or prompt. Separate from the "external" task type. Link only — never host the text.
function refLinkHTML(t) {
  const r = t.refLink;
  if (!r || !r.url || !/^https?:\/\//i.test(r.url)) return "";
  const text = String(r.text || "Open the reading").replace(/(^|[\s("\/\-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
  return `<a class="ext-link ref-link" href="${escHtml(r.url)}" target="_blank" rel="noopener">📄 ${escHtml(text)}</a>`;
}

// ---------- Past-week report / upcoming-week preview (read-only, no handlers) ----------

// Renders the sentence as word tiles with each word's correct part-of-speech tag underneath —
// reuses the same tile look as the live interactive pos-tagger, just non-clickable and pre-filled.
function renderPosTaggerPreview(t) {
  const tiles = t.sentence.map((w, i) =>
    `<div class="word-slot" style="cursor:default;"><span class="word-text">${w}</span><span class="word-label key">${t.answers[i]}</span></div>`
  ).join("");
  return `<div class="pos-row">${tiles}</div>`;
}

// Shows the full sentence with only the taught-concept target words tiled
// with their correct subtype answer; other words render as plain text.
function renderConceptCheckPreview(t) {
  const tiles = t.sentence.map((w, i) => {
    const target = t.targets.find(tg => tg.index === i);
    if (!target) return `<div class="word-slot plain-word"><span class="word-text">${w}</span></div>`;
    return `<div class="word-slot" style="cursor:default;"><span class="word-text">${w}</span><span class="word-label key">${target.answer}</span></div>`;
  }).join("");
  return `<div class="lesson-text"><p>${t.prompt}</p></div><div class="pos-row">${tiles}</div>`;
}

// Renders the sentence plus each authored phrase/clause with its type and explanation.
function renderPhraseTaggerPreview(t) {
  const sentence = t.sentence.join(" ");
  const items = (t.phrases || []).map(p => {
    const text = t.sentence.slice(p.start, p.end + 1).join(" ");
    return `<div class="preview-key-item">"${text}" — <b>${p.type}</b>. ${p.explanation || ""}</div>`;
  }).join("");
  return `<div class="preview-sentence">${sentence}</div><div class="preview-key">${items}</div>`;
}

// Lists each authored word/sentence with its correct spelling/answer for a dictation set.
function renderDictationPreview(t) {
  const promptHtml = t.prompt ? `<p>${t.prompt}</p>` : "";
  if (!t.words || t.words.length === 0) {
    return `<div class="lesson-text">${promptHtml}<p style="opacity:.75;">(pulled dynamically — not fixed content to preview)</p></div>`;
  }
  const items = t.words.map(w => `<div class="preview-key-item">${w.answer}${w.context ? ` <span class="tag">(context: ${w.context})</span>` : ""}</div>`).join("");
  return `<div class="lesson-text">${promptHtml}</div><div class="preview-key">${items}</div>`;
}

// Lists each question with its options, marking the correct one and showing any explanation.
function renderGradedMcPreview(t) {
  if (!t.questions || t.questions.length === 0) {
    return `<div class="lesson-text"><p style="opacity:.75;">(pulled dynamically — not fixed content to preview)</p></div>`;
  }
  return t.questions.map(q => {
    const opts = (q.options || []).map((o, i) =>
      `<div class="${i === q.correct ? "preview-key-item" : "preview-key-item-dim"}">${i === q.correct ? "✓ " : ""}${o}</div>`
    ).join("");
    const explanation = q.explanation ? `<div class="sample-answer"><b>Why:</b> ${q.explanation}</div>` : "";
    return `<div class="lesson-text"><p>${q.q}</p></div><div class="preview-key">${opts}</div>${explanation}`;
  }).join(`<hr style="border:none;border-top:1px solid var(--card-border);margin:10px 0;">`);
}

// Shared content renderer used by both the current/past-week report and the upcoming-week
// preview — the lesson material itself doesn't depend on whether she's done it yet.
// Outside-reading link (refLink) sits above the lesson material, same as on the task card.
function renderTaskContent(t) { return refLinkHTML(t) + renderTaskContentBody(t); }
function renderTaskContentBody(t) {
  if (t.type === "read") return t.content + (t.parentNotes ? `<div class="parent-notes"><b>👪 Notes for you</b>${t.parentNotes}</div>` : "");
  if (t.type === "reflection") {
    return `<div class="lesson-text"><p>${t.prompt}</p></div>${t.sampleAnswer ? `<div class="sample-answer"><b>Sample answer:</b> ${t.sampleAnswer}</div>` : ""}`;
  }
  if (t.type === "external") return (t.url ? `<a class="ext-link" href="${escHtml(gameLinkHref(t))}" target="_blank" rel="noopener">${t.linkText || "Open the link"} ↗</a>` : "") + `<div class="lesson-text">${t.note || ""}</div>`;
  if (t.type === "graded-mc") return renderGradedMcPreview(t);
  if (t.type === "graded-dictation") return renderDictationPreview(t);
  if (t.type === "fluency-read") return renderDictationPreview(t);
  if (t.type === "pos-tagger") return renderPosTaggerPreview(t);
  if (t.type === "phrase-tagger") return renderPhraseTaggerPreview(t);
  if (t.type === "concept-check") return renderConceptCheckPreview(t);
  if (t.type === "flashcard-review") return renderFlashcardReviewPreview(t);
  return `<div class="lesson-text">(interactive exercise — nothing to preview yet)</div>`;
}
// Read-only summary of a completed flashcard pass: which words she said she had, which need more practice.
function renderFlashcardReviewPreview(t) {
  const s = state.vocab && state.vocab.tasks[t.id];
  const reviewed = (s && s.answers && s.answers.reviewed) || {};
  const words = Object.keys(reviewed);
  if (words.length === 0) return `<div class="lesson-text">(no words reviewed yet)</div>`;
  return `<div>${words.map(w => `<span class="word-chip ${reviewed[w] ? "chip-correct" : "chip-incorrect"}">${w}</span>`).join(" ")}</div>`;
}

// Task types with real per-item auto-grading, where taskBodyHTML's "done"
// branch already colors each item green/pink by her actual answer — reuse
// that directly instead of the generic blue reference-key preview once
// she's actually completed the task. (selectMC/selectPos/etc. all no-op
// once s.done is true, so the reused markup is effectively read-only.)
const AUTO_GRADED_TYPES = ["graded-mc", "graded-dictation", "fluency-read", "pos-tagger", "phrase-tagger", "concept-check"];

// ---------- Case Files vocab report (parent view) ----------

function escHtml(str) {
  return String(str == null ? "" : str).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}
function isCaseFilesTask(t) {
  return isVocabGameTask(t);
}
// Which vocab words she has played in Case Files/Word Bakery, and which she
// missed, from the answer log the game pushes to the Sheet (vocabulary
// questions only). Shared report for both kids — each just sees her own game.
function caseFilesVocabReportHTML() {
  const gameName = currentChild === "adelyn" ? "Word Bakery" : "Case Files";
  const rows = (answerLogCache[currentChild] || []).filter(r =>
    VOCAB_GAME_RE.test(r.game || "") && (/vocab/i.test(r.subject || "") || /vocabulary/i.test(r.subject || "")) && !/^TEST/i.test(r.word || ""));
  if (rows.length === 0) {
    return `<div class="cf-report"><b>📚 ${gameName} vocabulary</b><div class="cf-empty">No vocabulary answers from ${gameName} have come in yet. Once ${CHILD_META[currentChild].name} plays a round, the words she practiced and any she missed will show here.</div></div>`;
  }
  const byWord = {};
  rows.forEach(r => {
    const w = byWord[r.word] || (byWord[r.word] = { word: r.word, tries: 0, right: 0, misses: [], last: r.timestamp });
    w.tries++;
    if (r.correct) w.right++; else w.misses.push(r);
    if (r.timestamp > w.last) w.last = r.timestamp;
  });
  const words = Object.values(byWord).sort((x, y) => x.word.localeCompare(y.word));
  const missed = words.filter(w => w.misses.length > 0);
  const chips = words.map(w => `<span class="word-chip ${w.misses.length ? "chip-incorrect" : "chip-correct"}">${escHtml(w.word)}${w.misses.length ? ` ✗${w.misses.length}` : " ✓"}</span>`).join(" ");
  const missLines = missed.map(w => w.misses.map(m =>
    `<div class="cf-miss"><b>${escHtml(w.word)}</b> — she chose "${escHtml(m.givenAnswer)}"; the right answer is "${escHtml(m.correctAnswer)}".</div>`).join("")).join("");
  const lastPlay = new Date(rows.reduce((mx, r) => (r.timestamp > mx ? r.timestamp : mx), rows[0].timestamp)).toLocaleDateString();
  return `<div class="cf-report"><b>📚 ${gameName} vocabulary</b>
    <div class="cf-summary">${words.length} word${words.length === 1 ? "" : "s"} practiced · ${missed.length} with a miss · last played ${lastPlay}</div>
    <div>${chips}</div>
    ${missed.length ? `<div class="cf-miss-title">Missed:</div>${missLines}` : `<div class="cf-summary">No misses — every word she's answered so far was right. 🎉</div>`}
    <div class="cf-note">Shows her most recent answers on record, so very old play may drop off.</div>
  </div>`;
}

function renderPastTaskReport(key, t, s) {
  // taskBodyHTML's wrapper only shows its content when the task row has
  // been toggled open (s.open) — force it open here without mutating the
  // real state, since this read-only report always shows content expanded.
  let extra = (s.done && AUTO_GRADED_TYPES.includes(t.type))
    ? taskBodyHTML(key, t).replace('class="task-body ', 'class="task-body open ')
    : renderTaskContent(t);
  if (isCaseFilesTask(t)) extra += caseFilesVocabReportHTML();
  const awaiting = t.type === "reflection" && s.needsReview && !s.reviewed;
  const histHtml = attemptHistoryHTML(t, s, { open: t.type === "reflection" });
  if (histHtml && t.type !== "reflection") extra += histHtml;
  if (t.type === "reflection" && histHtml) extra += histHtml + `<div class="attempt-current-label">Latest attempt</div>`;
  if (t.type === "reflection" && s.answers && s.answers.text) {
    extra += `<div class="submitted-text student-answer">${escHtml(s.answers.text)}</div>`;
    const lastFb = (s.history || []).length ? (s.history[s.history.length - 1].feedback || "Please take another look and resubmit.") : null;
    if (s.parentComment && !(lastFb !== null && lastFb === s.parentComment && !s.reviewed)) extra += `<div class="parent-feedback">📝 ${escHtml(s.parentComment)}</div>`;
    extra += gradeEntryHTML(key, t, s);
  }
  if (awaiting) {
    // Review happens right here, next to the prompt and sample answer it responds to.
    extra += `<textarea id="comment-${key}-${t.id}" placeholder="Optional. She\u2019ll see this whether you approve or send back, and she has to mark it read before she moves on." oninput="commentDraft['${key}:${t.id}']=this.value" style="min-height:50px;margin-top:6px;">${escHtml(commentDraft[key + ":" + t.id] || "")}</textarea>
      <div class="review-actions">
        <button onclick="sendBackReflection('${key}','${t.id}')">Refire (send back)</button>
        <button class="approve" onclick="approveReflection('${key}','${t.id}')">Approve</button>
      </div>`;
  }
  if (s.done && !awaiting) {
    extra += `<details class="sendback-box"><summary>↩ Send back just this section</summary>
      <textarea id="sendback-${key}-${t.id}" placeholder="Optional note about what to fix (she'll see it)" style="min-height:44px;"></textarea>
      <div class="review-actions"><button onclick="sendBackSection('${key}','${t.id}')">Send back &amp; reset this section</button></div>
    </details>`;
  }
  return `<div class="review-item${awaiting ? " needs-attention" : ""}" id="review-${key}-${t.id}">
    <strong>${t.label}</strong>
    <div class="meta">${awaiting ? "Submitted by " + CHILD_META[currentChild].name + " — awaiting your review" : statusLabel(s)}${s.score ? " · Scored " + escHtml(s.score) : ""}</div>
    ${extra}
  </div>`;
}

function renderUpcomingTaskPreview(t) {
  return `<div class="review-item"><strong>${t.label}</strong><div class="meta">${t.type}</div>${renderTaskContent(t)}</div>`;
}

function renderWeekReportPanel() {
  const panel = document.getElementById("weekReportPanel");
  const week = parentNavWeek;
  const isPast = week <= currentWeek();
  const sections = [];
  let anyContent = false;
  SUBJECT_ORDER.forEach(key => {
    const tasks = weekScopedTasks(key, week);
    if (tasks.length === 0) return;
    anyContent = true;
    sections.push(`<div class="week-report-subject">${DATA[key].name}</div>`);
    tasks.forEach(t => {
      const s = state[key].tasks[t.id];
      sections.push(isPast ? renderPastTaskReport(key, t, s) : renderUpcomingTaskPreview(t));
    });
  });
  const titleSuffix = week < currentWeek() ? "Completed Record" : week === currentWeek() ? "In Progress" : "Preview";
  panel.innerHTML = `
    <div class="week-report-title">Week ${week} — ${titleSuffix}</div>
    ${anyContent ? sections.join("") : `<div class="empty-note">Nothing planned yet for Week ${week}.</div>`}
  `;
}

// ---------- PDF export ----------

function exportWeeksPdf() {
  const from = Math.max(1, parseInt(document.getElementById("exportFromWeek").value, 10) || 1);
  const to = Math.max(from, parseInt(document.getElementById("exportToWeek").value, 10) || currentWeek());
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const marginX = 48, maxWidth = 612 - marginX * 2, pageBottom = 792 - 48;
  let y = 56;

  function writeLine(text, opts = {}) {
    const size = opts.size || 10;
    doc.setFontSize(size);
    doc.setFont(undefined, opts.bold ? "bold" : "normal");
    const lines = doc.splitTextToSize(String(text), maxWidth);
    if (y + lines.length * size * 1.35 > pageBottom) { doc.addPage(); y = 56; }
    doc.text(lines, marginX, y);
    y += lines.length * size * 1.35;
  }

  writeLine(`The ELA Pastry Kitchen — ${CHILD_META[currentChild].name}`, { size: 18, bold: true });
  writeLine(`Weeks ${from}–${to} · exported ${new Date().toLocaleDateString()}`, { size: 10 });
  y += 8;

  for (let week = from; week <= to; week++) {
    writeLine(`Week ${week}`, { size: 14, bold: true });
    let anyForWeek = false;
    SUBJECT_ORDER.forEach(key => {
      const tasks = weekScopedTasks(key, week);
      if (tasks.length === 0) return;
      anyForWeek = true;
      writeLine(DATA[key].name, { size: 12, bold: true });
      tasks.forEach(t => {
        const s = state[key].tasks[t.id];
        let line = `${t.label} (${t.type}) — ${statusLabel(s)}`;
        if (s.score) line += ` — Scored ${s.score}`;
        writeLine(line, { size: 10 });
        if (t.type === "reflection" && s.answers && s.answers.text) {
          writeLine(s.answers.text, { size: 9 });
          if (s.parentComment) writeLine(`Parent feedback: ${s.parentComment}`, { size: 9 });
        }
      });
      y += 4;
    });
    if (!anyForWeek) writeLine("Nothing recorded for this week.", { size: 10 });
    y += 10;
  }

  doc.save(`ela-pastry-kitchen-${currentChild}-weeks-${from}-${to}.pdf`);
}

const stampedStations = new Set();
const stampSeeded = {}; // per child: false until the first render has recorded already-served plates

// ---------- Projects (monthly writing summaries, book completion) ----------
// Parent-created, graded 0-100, count a bit more than a regular assignment on the grade sheet.
// Each project is stored as its own Submissions row (task_id "proj_...") so no backend change
// is needed and a long typed answer never runs into a single-cell size limit.

const PROJECT_WEIGHT = 1.5; // how much a project counts vs. a standard assignment
const PROJECT_KINDS = {
  "writing-summary": { label: "Monthly writing summary", subject: "writing", subjectName: "Writing" },
  "book": { label: "Book completion project", subject: "reading", subjectName: "Reading" }
};
const projectsCache = {}; // { kenley: [ project, ... ], adelyn: [...] }
let projectFormOpen = false;
let openProjectKid = null;

function extractProjects(submissions) {
  return (submissions || [])
    .filter(s => String(s.task_id || "").indexOf("proj_") === 0 && s.answers && s.answers.project)
    .map(s => Object.assign({}, s.answers.project, { id: s.task_id }));
}
function childProjects() { return projectsCache[currentChild] || (projectsCache[currentChild] = []); }
function findProject(id) { return childProjects().find(p => p.id === id); }
function persistProject(p) {
  apiPost("saveSubmission", {
    student: currentChild, task_id: p.id, status: p.status, score: p.score || "",
    parent_comment: p.feedback || "", answers: { project: p }
  }).catch(() => {});
}
function projectSnapshot(p, by) {
  p.history = p.history || [];
  if (!p.text && !p.score) return;
  p.history.push({ at: new Date().toISOString(), by, text: p.text || "", score: p.score || "", feedback: p.feedback || "" });
}
function projectStatusText(p) {
  return { assigned: "Assigned", submitted: "Submitted — awaiting your review", reviewed: "Reviewed", sent_back: "Sent back — revising", archived: "Archived" }[p.status] || p.status;
}

// ----- parent actions -----
function toggleProjectForm() { projectFormOpen = !projectFormOpen; render(); }
function addProject() {
  const title = document.getElementById("proj-title").value.trim();
  if (!title) { alert("Give the project a title first."); return; }
  const kind = document.getElementById("proj-kind").value;
  const p = {
    id: "proj_" + Date.now().toString(36), title, kind,
    subject: PROJECT_KINDS[kind].subject,
    month: document.getElementById("proj-month").value.trim(),
    prompt: document.getElementById("proj-prompt").value.trim(),
    status: "assigned", text: "", score: "", feedback: "", history: [], createdAt: new Date().toISOString()
  };
  childProjects().unshift(p);
  projectFormOpen = false;
  persistProject(p);
  render();
}
function projectGradeFromInput(p) {
  const input = document.getElementById("pgrade-" + p.id);
  if (!input) return;
  const raw = input.value.trim();
  if (raw === "") { p.score = ""; return; }
  const v = Math.max(0, Math.min(100, Math.round(Number(raw))));
  if (!Number.isNaN(v)) p.score = v + "/100";
}
function saveProjectGrade(id) {
  const p = findProject(id); if (!p) return;
  projectGradeFromInput(p);
  const box = document.getElementById("pcomment-" + id);
  if (box && box.value.trim()) p.feedback = box.value.trim();
  if (p.status === "assigned" && p.score) p.status = "reviewed"; // graded from paper work
  persistProject(p); render();
}
function approveProject(id) {
  const p = findProject(id); if (!p) return;
  projectGradeFromInput(p);
  const box = document.getElementById("pcomment-" + id);
  if (box) p.feedback = box.value.trim() || p.feedback || "";
  p.status = "reviewed";
  persistProject(p); render();
}
function sendBackProject(id) {
  const p = findProject(id); if (!p) return;
  projectGradeFromInput(p);
  const box = document.getElementById("pcomment-" + id);
  p.feedback = (box && box.value.trim()) || "Please take another look and resubmit.";
  projectSnapshot(p, "parent");
  p.score = "";
  p.status = "sent_back";
  persistProject(p); render();
}
function archiveProject(id) {
  const p = findProject(id); if (!p) return;
  if (!confirm("Remove this project from the list? Its grade will no longer count.")) return;
  p.status = "archived";
  persistProject(p); render();
}

// ----- student actions -----
function toggleProjectKid(id) { openProjectKid = openProjectKid === id ? null : id; render(); }
function submitProject(id) {
  const p = findProject(id); if (!p) return;
  const ta = document.getElementById("ptext-" + id);
  const text = ta ? ta.value.trim() : "";
  if (!text) return;
  p.text = text;
  p.status = "submitted";
  persistProject(p); render();
}

// ----- rendering -----
function projectHistoryHTML(p, forStudent) {
  const hist = p.history || [];
  if (!hist.length) return "";
  const rows = hist.map((h, i) => '<div class="attempt"><div class="attempt-head"><b>Attempt ' + (i + 1) + '</b> <span class="attempt-dim">· ' + new Date(h.at).toLocaleDateString() + (!forStudent && h.score ? " · scored " + escHtml(h.score) : "") + '</span></div>' +
    (h.text ? '<div class="attempt-text">' + escHtml(h.text) + "</div>" : "") +
    (h.feedback ? '<div class="parent-feedback">📝 ' + (forStudent ? "Feedback you got: " : "Your note: ") + escHtml(h.feedback) + "</div>" : "") + "</div>").join("");
  return '<details class="attempt-history"' + (forStudent ? "" : " open") + "><summary>" + (forStudent ? "📜 My earlier drafts (" : "📜 Previous attempts (") + hist.length + ")</summary>" + rows + "</details>";
}
function projectCardParentHTML(p) {
  const kind = PROJECT_KINDS[p.kind] || { label: "Project", subjectName: "" };
  const awaiting = p.status === "submitted";
  const pct = (parseScore(p.score) ? Math.round(parseScore(p.score).got / parseScore(p.score).of * 100) : null);
  return '<div class="review-item project-card' + (awaiting ? " needs-attention" : "") + '">' +
    "<strong>" + escHtml(p.title) + "</strong> " +
    '<span class="g-chip g-test">' + escHtml(kind.label) + " · counts " + PROJECT_WEIGHT + "×</span>" +
    '<div class="meta">' + escHtml(kind.subjectName) + (p.month ? " · " + escHtml(p.month) : "") + " · " + projectStatusText(p) + "</div>" +
    (p.prompt ? '<div class="lesson-text"><p>' + escHtml(p.prompt) + "</p></div>" : "") +
    projectHistoryHTML(p, false) +
    (p.text ? (p.history && p.history.length ? '<div class="attempt-current-label">Latest attempt</div>' : "") + '<div class="submitted-text student-answer">' + escHtml(p.text) + "</div>" : '<div class="grade-dim">Nothing typed in the app yet — you can grade paper work directly.</div>') +
    '<textarea id="pcomment-' + p.id + '" placeholder="Feedback (she sees it if you send it back or approve)" style="min-height:44px;margin-top:6px;"></textarea>' +
    '<div class="grade-entry"><label for="pgrade-' + p.id + '"><b>Grade</b></label>' +
    '<input type="number" min="0" max="100" step="1" id="pgrade-' + p.id + '" value="' + (pct == null ? "" : pct) + '" placeholder="0–100">' +
    '<span class="grade-entry-letter">' + (pct == null ? "not graded" : "= " + letterFor(pct)) + "</span>" +
    '<div class="grade-entry-note">Change it any time, for example after revised work.</div></div>' +
    '<div class="review-actions"><button onclick="saveProjectGrade(\'' + p.id + '\')">Save grade</button>' +
    (p.text ? '<button onclick="sendBackProject(\'' + p.id + '\')">Refire (send back)</button><button class="approve" onclick="approveProject(\'' + p.id + '\')">Approve</button>' : "") +
    '<button onclick="archiveProject(\'' + p.id + '\')">Remove</button></div></div>';
}
function projectCardKidHTML(p) {
  const kind = PROJECT_KINDS[p.kind] || { label: "Project" };
  const open = openProjectKid === p.id;
  const canWrite = p.status === "assigned" || p.status === "sent_back";
  let body = "";
  if (open) {
    body = (p.prompt ? '<div class="lesson-text"><p>' + escHtml(p.prompt) + "</p></div>" : "") +
      (p.status === "sent_back" && p.feedback ? '<div class="parent-feedback">📝 Please revise: ' + escHtml(p.feedback) + "</div>" : "") +
      (p.status === "reviewed" && p.feedback ? '<div class="parent-feedback">📝 Feedback from parent: ' + escHtml(p.feedback) + "</div>" : "") +
      '<textarea id="ptext-' + p.id + '" placeholder="Type your project here… (or hand it in on paper)" ' + (canWrite ? "" : "disabled") + ">" + escHtml(p.text || "") + "</textarea>" +
      (canWrite ? '<button class="btn primary" onclick="submitProject(\'' + p.id + '\')">' + (p.status === "sent_back" ? "Refire" : "Submit") + "</button>" : '<div class="graded-note">' + (p.status === "submitted" ? "Submitted — waiting on parent review." : "Reviewed.") + "</div>") +
      projectHistoryHTML(p, true);
  }
  return '<div class="project-kid"><div class="task-head' + (p.status === "sent_back" ? " review" : "") + '" onclick="toggleProjectKid(\'' + p.id + '\')"><div class="dot"></div><span class="label">' + escHtml(p.title) + '</span><span class="status-text">' + escHtml(kind.label) + " · " + (p.status === "sent_back" ? "🔥 Try again" : projectStatusText(p).replace(" — awaiting your review", " — waiting on Mom")) + "</span></div>" + (open ? '<div class="task-body open">' + body + "</div>" : "") + "</div>";
}
function renderProjectsPanel() {
  const panel = document.getElementById("projectsPanel");
  if (!panel) return;
  const list = childProjects().filter(p => p.status !== "archived");
  if (currentView !== "parent") {
    panel.innerHTML = list.length ? '<div class="projects-box"><h3>📚 Projects</h3>' + list.map(projectCardKidHTML).join("") + "</div>" : "";
    return;
  }
  const form = projectFormOpen ? '<div class="project-form">' +
    '<label>Title<input type="text" id="proj-title" placeholder="e.g. September writing summary"></label>' +
    '<label>Type<select id="proj-kind"><option value="writing-summary">Monthly writing summary (Writing)</option><option value="book">Book completion project (Reading)</option></select></label>' +
    '<label>Month / due<input type="text" id="proj-month" placeholder="e.g. September"></label>' +
    '<label>Instructions (optional)<textarea id="proj-prompt" style="min-height:50px;" placeholder="What should ' + escHtml(CHILD_META[currentChild].name) + ' do?"></textarea></label>' +
    '<div class="review-actions"><button class="approve" onclick="addProject()">Add project</button><button onclick="toggleProjectForm()">Cancel</button></div></div>' : "";
  panel.innerHTML = '<div class="projects-box"><h3>📚 Projects — ' + escHtml(CHILD_META[currentChild].name) + '</h3>' +
    '<div class="lesson-text" style="font-size:0.82rem;">Monthly writing summaries and book completion projects. Each counts ' + PROJECT_WEIGHT + '× a regular assignment in her lessons grade. ' + escHtml(CHILD_META[currentChild].name) + ' can type hers here, or you can grade paper work directly.</div>' +
    (projectFormOpen ? "" : '<button class="btn primary" style="margin-top:0;" onclick="toggleProjectForm()">＋ Add a project</button>') + form +
    (list.length ? list.map(projectCardParentHTML).join("") : '<div class="empty-note">No projects yet.</div>') + "</div>";
}

// ---------- Grade sheet (report card) ----------
// Score = points earned / points possible, so a 10-point dictation sentence counts
// more than a single word. Each subject's grade is its total points; the overall
// grade is the plain average of the subjects that have scores yet.

// Lessons are the learning phase; the quizzes and tests (the monthly quizzes and term finals)
// check what actually stuck, so they carry most of each subject's grade.
const TEST_WEIGHT = 0.7; // quizzes & tests share of a subject's grade; lessons/practice get the rest
const GRADE_SCALE = [[97, "A+"], [93, "A"], [90, "A-"], [87, "B+"], [83, "B"], [80, "B-"], [77, "C+"], [73, "C"], [70, "C-"], [67, "D+"], [63, "D"], [60, "D-"], [0, "F"]];
function letterFor(pct) { return (GRADE_SCALE.find(([min]) => Math.round(pct) >= min) || [0, "F"])[1]; }
function parseScore(score) {
  const m = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(score || "");
  return m && Number(m[2]) > 0 ? { got: Number(m[1]), of: Number(m[2]) } : null;
}
function fmtPct(p) { return p == null ? "—" : Math.round(p) + "%"; }
function kindOfTask(t) {
  if (t.termFinal) return "Term final";
  if (t.monthlyTest) return "Monthly test";
  if (t.dynamic) return "Review drill"; // practice on missed words: listed, but not counted in the grade
  return null;
}
// How well the concept seems to have landed, from the score on that week's graded work.
function graspFor(pct) {
  if (pct == null) return { text: "Not graded yet", cls: "g-none" };
  if (pct >= 90) return { text: "Strong", cls: "g-strong" };
  if (pct >= 80) return { text: "Solid", cls: "g-solid" };
  if (pct >= 70) return { text: "Developing", cls: "g-dev" };
  return { text: "Needs review", cls: "g-review" };
}
function standardsFromTask(t) {
  const html = typeof t.content === "string" ? t.content : "";
  const m = /Standards?:\s*([^<]+)/i.exec(html);
  return m ? m[1].trim().replace(/\s+/g, " ") : "";
}
function shortTopic(label) { return String(label || "").replace(/^Week\s*\d+\s*(Lesson|Reading & Discussion Lesson)?:?\s*/i, "").trim() || label; }

// Concepts and questions she got wrong, pulled from her latest attempts.
function reviewTopics() {
  const topics = {}; // "Grammar · Adjective" -> { count, ex:Set }
  let curCtx = null; // lesson focus + standards for the week the current task belongs to
  const ctxFor = (key, week) => {
    const reads = weekScopedTasks(key, week).filter(x => x.type === "read");
    return { focus: reads.length ? shortTopic(reads[0].label) : "", stds: mapStandards(key, week).join(", ") || [...new Set(reads.map(standardsFromTask).filter(Boolean))].join("; ") };
  };
  const add = (group, topic, example) => {
    const k = group + " · " + topic;
    const e = topics[k] || (topics[k] = { group, topic, count: 0, ex: [], stds: [], focus: [] });
    e.count++;
    if (example && !e.ex.includes(example) && e.ex.length < 5) e.ex.push(example);
    if (curCtx && curCtx.stds && !e.stds.includes(curCtx.stds)) e.stds.push(curCtx.stds);
    if (curCtx && curCtx.focus && !e.focus.includes(curCtx.focus)) e.focus.push(curCtx.focus);
  };
  const questions = [];
  const spell = {}; // word -> times missed across finished dictation work
  SUBJECT_ORDER.forEach(key => {
    if (!DATA[key]) return;
    DATA[key].tasks.forEach(t => {
      const s = state[key].tasks[t.id];
      if (!s || !s.done) return;
      const g = DATA[key].name;
      curCtx = kindOfTask(t) ? null : ctxFor(key, t.week_number);
      if (t.type === "graded-dictation" && s.results) {
        s.results.forEach(r => {
          if (r.kind === "word" && !r.correct && r.answer) spell[r.answer.toLowerCase()] = (spell[r.answer.toLowerCase()] || 0) + 1;
          if (r.kind === "sentence" && r.grade && r.grade.wordResults) r.grade.wordResults.forEach(w => { if (!w.spellingCorrect && w.correctWord) spell[w.correctWord.toLowerCase()] = (spell[w.correctWord.toLowerCase()] || 0) + 1; });
        });
      }
      if (t.type === "pos-tagger" && s.labels) {
        t.sentence.forEach((w, i) => { if (s.labels[i] !== t.answers[i]) add(g, t.answers[i] + "s", w.replace(/[.,;:!?]+$/, "")); });
      } else if (t.type === "concept-check" && s.labels) {
        t.targets.forEach(tg => { const exp = conceptAnswerText(tg, t.options); if (s.labels[tg.index] !== exp) exp.split(" + ").forEach(part => add(g, part, t.sentence[tg.index].replace(/[.,;:!?]+$/, ""))); });
      } else if (t.type === "phrase-tagger" && s.selections && t.phrases) {
        const seen = new Set();
        t.phrases.forEach(p => { if (!s.selections.some(sel => phraseHit(p, sel))) add(g, p.type, t.sentence.slice(p.start, p.end + 1).join(" ").replace(/[.,;:!?]+$/, "")); });
        s.selections.forEach(sel => { if (!t.phrases.some(p => spanHit(p, sel))) add(g, "Marked a chunk that isn't a " + sel.type.toLowerCase(), t.sentence.slice(sel.start, sel.end + 1).join(" ").replace(/[.,;:!?]+$/, "")); });
      } else if (t.type === "graded-mc" && t.questions && s.answers && s.answers.mc) {
        t.questions.forEach((q, qi) => { const pick = s.answers.mc[qi]; if (pick != null && pick !== q.correct) questions.push({ group: g, q: q.q, answer: q.options[q.correct], label: t.label, focus: curCtx ? curCtx.focus : "", stds: curCtx ? curCtx.stds : "", isTest: !!kindOfTask(t) }); });
      }
    });
  });
  return { topics: Object.values(topics).sort((x, y) => y.count - x.count), questions, spell };
}

// Codes from the standards map for this child's subject/week (falls back to what the lesson text itself lists).
function mapStandards(key, week) {
  const child = STANDARD_MAP[currentChild];
  const codes = child && child[key] && child[key][week];
  return codes ? codes.slice() : [];
}
function fmtWeekList(weeks) {
  const ws = [...new Set(weeks)].sort((x, y) => x - y);
  const parts = [];
  for (let i = 0; i < ws.length; i++) {
    let j = i;
    while (j + 1 < ws.length && ws[j + 1] === ws[j] + 1) j++;
    parts.push(j > i + 1 ? ws[i] + "–" + ws[j] : ws.slice(i, j + 1).join(", "));
    i = j;
  }
  return parts.join(", ");
}

// ---------- Manual standards coverage (things taught outside the outline, e.g. Speaking & Listening) ----------
// One Submissions row per child ("standards_manual") holds every entry, so no backend change is needed.
const manualStandardsCache = {}; // { kenley: { "SL.7.4": [ {date, note, rating} ] } }
let stdFormOpen = null;
const RATING_CLASS = { "Strong": "g-strong", "Solid": "g-solid", "Developing": "g-dev", "Needs review": "g-review" };

function extractManualStandards(submissions) {
  const row = (submissions || []).find(s => s.task_id === "standards_manual");
  return (row && row.answers && row.answers.entries) || {};
}
function manualEntries() { return manualStandardsCache[currentChild] || (manualStandardsCache[currentChild] = {}); }
function persistManualStandards() {
  apiPost("saveSubmission", { student: currentChild, task_id: "standards_manual", status: "manual", score: "", parent_comment: "", answers: { entries: manualEntries() } }).catch(() => {});
}
function refreshGradeSheet() {
  const ov = document.getElementById("gradeOverlay");
  const top = ov.scrollTop;
  document.getElementById("gradeSheet").innerHTML = gradeSheetHTML();
  ov.scrollTop = top;
}
function toggleStdForm(code) { stdFormOpen = stdFormOpen === code ? null : code; refreshGradeSheet(); }
function saveStdEntry(code) {
  const date = document.getElementById("std-date-" + code).value || new Date().toISOString().slice(0, 10);
  const rating = document.getElementById("std-rating-" + code).value;
  const note = document.getElementById("std-note-" + code).value.trim();
  const all = manualEntries();
  (all[code] = all[code] || []).push({ date, rating, note });
  all[code].sort((x, y) => (x.date < y.date ? -1 : 1));
  stdFormOpen = null;
  persistManualStandards();
  refreshGradeSheet();
}
function deleteStdEntry(code, idx) {
  const all = manualEntries();
  if (!all[code]) return;
  all[code].splice(idx, 1);
  if (!all[code].length) delete all[code];
  persistManualStandards();
  refreshGradeSheet();
}

// Standards coverage: every grade-level standard, where/when it is taught, and how it is landing.
// Rating = lessons average, blended with the subject's quiz/test result (same TEST_WEIGHT split as the grades).
// Work you record yourself (manual entries) counts as coverage too, and is the only coverage for Speaking & Listening.
function standardsCoverageHTML(subjects, weekRows) {
  const e = escHtml;
  const grade = STANDARD_GRADE[currentChild];
  const cat = STANDARD_CATALOG[grade];
  if (!cat) return "";
  const wk = currentWeek();
  const child = STANDARD_MAP[currentChild] || {};
  const manual = manualEntries();
  const nameOf = key => (DATA[key] && DATA[key].name) || ({ vocab: "Vocabulary", spelling: "Spelling", grammar: "Grammar", reading: "Reading", writing: "Writing" }[key] || key);
  const weekPct = {};
  weekRows.forEach(r => { if (r.pct != null) weekPct[r.key + "|" + r.w] = r.pct; });
  const testPctByKey = {};
  subjects.forEach(sj => { if (sj.testPct != null) testPctByKey[sj.key] = sj.testPct; });
  const taught = {};
  Object.keys(child).forEach(key => Object.keys(child[key]).forEach(w => (child[key][w] || []).forEach(code => { (taught[code] = taught[code] || []).push({ key, week: Number(w) }); })));
  const today = new Date().toISOString().slice(0, 10);

  let nTaughtUngraded = 0, nUpcoming = 0, nNone = 0, nManualOpen = 0, nManualDone = 0, nAll = 0, nGraded = 0;
  const sections = cat.map(strand => {
    const rows = strand.codes.map(([code, desc]) => {
      nAll++;
      const t = taught[code] || [];
      const past = t.filter(x => x.week <= wk), future = t.filter(x => x.week > wk);
      const man = manual[code] || [];
      const bySubject = list => {
        const m = {};
        list.forEach(x => { (m[x.key] = m[x.key] || []).push(x.week); });
        return Object.keys(m).map(k => e(nameOf(k)) + " Wk " + fmtWeekList(m[k])).join("; ");
      };
      // computed score from lessons/tests, if any
      let computed = null;
      if (past.length) {
        const pcts = past.map(x => weekPct[x.key + "|" + x.week]).filter(v => v != null);
        const tests = [...new Set(past.map(x => x.key))].map(k => testPctByKey[k]).filter(v => v != null);
        if (pcts.length || tests.length) {
          const lessonAvg = pcts.length ? pcts.reduce((n, v) => n + v, 0) / pcts.length : null;
          const testAvg = tests.length ? tests.reduce((n, v) => n + v, 0) / tests.length : null;
          computed = lessonAvg != null && testAvg != null ? lessonAvg * (1 - TEST_WEIGHT) + testAvg * TEST_WEIGHT : (testAvg != null ? testAvg : lessonAvg);
        }
      }
      const lastMan = man.length ? man[man.length - 1] : null;
      let status, where = "";
      if (past.length) where += "<div><b>Taught:</b> " + bySubject(past) + "</div>";
      if (future.length) where += '<div class="grade-dim"><b>Coming up:</b> ' + bySubject(future) + "</div>";
      if (!t.length) where += '<span class="grade-dim">' + (strand.manual ? "Not a subject in the current outline." : "No lesson is mapped to this standard.") + "</span>";
      if (computed != null) {
        nGraded++;
        const g = graspFor(computed);
        status = '<span class="g-chip ' + g.cls + '">' + g.text + " · " + Math.round(computed) + "%</span>" + (future.length ? '<div class="grade-dim">also returns later</div>' : "");
      } else if (lastMan) {
        nManualDone++;
        const cls = lastMan.rating ? RATING_CLASS[lastMan.rating] : "g-solid";
        status = '<span class="g-chip ' + cls + '">' + (lastMan.rating ? e(lastMan.rating) + " · " : "") + "covered manually</span>";
      } else if (past.length) {
        nTaughtUngraded++;
        status = '<span class="g-chip g-none">Taught — not graded yet</span>';
      } else if (future.length) {
        nUpcoming++;
        status = '<span class="g-chip g-soon">Coming up · Wk ' + fmtWeekList(future.map(x => x.week)) + "</span>";
      } else if (strand.manual) {
        nManualOpen++;
        status = '<span class="g-chip g-manual">Not in the outline — address manually</span>';
      } else {
        nNone++;
        status = '<span class="g-chip g-review">Not in the plan yet</span>';
      }
      // manual log (entries + add form); the controls are hidden when printing
      const entries = man.map((m, i) => '<div class="std-entry">✓ ' + e(m.date) + (m.rating ? ' · <span class="g-chip ' + RATING_CLASS[m.rating] + '">' + e(m.rating) + "</span>" : "") + (m.note ? " — " + e(m.note) : "") +
        ' <button class="std-x no-print" title="Remove this entry" onclick="deleteStdEntry(\'' + code + "'," + i + ')">×</button></div>').join("");
      const form = stdFormOpen === code ? '<div class="std-form no-print">' +
        '<input type="date" id="std-date-' + code + '" value="' + today + '">' +
        '<select id="std-rating-' + code + '"><option value="">No rating</option><option>Strong</option><option>Solid</option><option>Developing</option><option>Needs review</option></select>' +
        '<input type="text" id="std-note-' + code + '" placeholder="What did you cover? e.g. 3-minute oral report on her book">' +
        '<button class="btn primary" style="margin-top:0;" onclick="saveStdEntry(\'' + code + '\')">Save</button> <button class="btn" style="margin-top:0;" onclick="toggleStdForm(null)">Cancel</button></div>'
        : '<button class="std-log no-print" onclick="toggleStdForm(\'' + code + '\')">＋ Log coverage</button>';
      return "<tr><td><b>" + e(code) + '</b><div class="grade-dim">' + e(desc) + "</div></td><td>" + where + (entries ? '<div class="std-entries">' + entries + "</div>" : "") + "</td><td>" + status + form.replace(/^/, "<div>") + "</div></td></tr>";
    }).join("");
    return "<h4>" + e(strand.name) + '</h4>' + (strand.note ? '<div class="grade-dim" style="margin-bottom:4px;">' + e(strand.note) + "</div>" : "") + '<table class="grade-table"><thead><tr><th>Standard</th><th>Where it is taught / covered</th><th>Status</th></tr></thead><tbody>' + rows + "</tbody></table>";
  }).join("");
  return "<h3>Standards coverage — grade " + grade + " ELA</h3>" +
    '<div class="std-summary"><span class="g-chip g-strong">' + nGraded + " taught &amp; graded</span> " +
    '<span class="g-chip g-solid">' + nManualDone + " covered manually</span> " +
    '<span class="g-chip g-none">' + nTaughtUngraded + " taught, not graded yet</span> " +
    '<span class="g-chip g-soon">' + nUpcoming + " coming up</span> " +
    '<span class="g-chip g-review">' + nNone + " not in the plan yet</span> " +
    '<span class="g-chip g-manual">' + nManualOpen + " speaking &amp; listening — still to cover manually</span></div>" +
    sections +
    '<div class="grade-dim" style="margin-top:6px;">Common Core ELA, grade ' + grade + " (sub-parts roll up to their standard). How it landed: Strong 90%+, Solid 80–89%, Developing 70–79%, Needs review under 70% — the lessons average for the weeks it was taught, blended with the subject's quiz and test results. \"Not in the plan yet\" means no current lesson is mapped to that standard. Use ＋ Log coverage to record anything you teach yourself (for example a Speaking &amp; Listening presentation) with a date, an optional rating, and a note. Speaking &amp; Listening isn't a subject in the current outline, so it's covered manually or developed as lessons later.</div>";
}

function gradeSheetHTML() {
  const child = CHILD_META[currentChild];
  const wk = currentWeek();
  const today = new Date().toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" });
  const e = escHtml;
  const subjects = [];
  const weekRows = []; // standards / concepts by week
  SUBJECT_ORDER.forEach(key => {
    if (!DATA[key]) return;
    let got = 0, of = 0, scoredCount = 0, reflDone = 0, reflReviewed = 0;
    let pg = 0, po = 0, tg = 0, to = 0; // pg/po = lessons & practice points; tg/to = quiz & test points
    const rows = [];
    DATA[key].tasks.forEach(t => {
      const s = state[key].tasks[t.id];
      if (!s) return;
      const kind = kindOfTask(t);
      const week = kind || t.week_number;
      if (!kind && t.week_number > wk) return;
      const sc = parseScore(s.score);
      const attempts = (s.history || []).length + 1;
      if (t.type === "reflection") {
        if (!(s.answers && s.answers.text)) return;
        reflDone++;
        if (s.reviewed) reflReviewed++;
        if (sc) {
          got += sc.got; of += sc.of; scoredCount++;
          if (kind) { tg += sc.got; to += sc.of; } else { pg += sc.got; po += sc.of; }
        }
        rows.push({ week, isTest: !!kind, label: t.label, score: sc ? sc.got + "/" + sc.of : "—", pct: sc ? (sc.got / sc.of) * 100 : null, status: s.reviewed ? "Reviewed & approved" : s.sentBack && !s.done ? "Sent back — revising" : "Awaiting review", attempts: attempts > 1 ? attempts : null });
      } else if (sc && s.done) {
        const counts = kind !== "Review drill";
        if (counts) {
          got += sc.got; of += sc.of; scoredCount++;
          if (kind) { tg += sc.got; to += sc.of; } else { pg += sc.got; po += sc.of; }
        }
        rows.push({ week, isTest: !!kind && counts, label: t.label, score: (sc.got % 1 ? sc.got.toFixed(1) : sc.got) + "/" + sc.of, pct: (sc.got / sc.of) * 100, status: counts ? statusLabel(s) : "Practice — not counted in grade", attempts: attempts > 1 ? attempts : null });
      }
    });
    const order = w => (typeof w === "number" ? w : 900);
    rows.sort((x, y) => order(x.week) - order(y.week));
    const practicePct = po > 0 ? (pg / po) * 100 : null;
    const testPct = to > 0 ? (tg / to) * 100 : null;
    // Weighted: tests count for TEST_WEIGHT once there are any; until then the grade is lessons only.
    const pct = practicePct != null && testPct != null ? practicePct * (1 - TEST_WEIGHT) + testPct * TEST_WEIGHT : (testPct != null ? testPct : practicePct);
    subjects.push({ key, name: DATA[key].name, got, of, pct, practicePct, testPct, scoredCount, reflDone, reflReviewed, rows, pg, po, tg, to });

    // per-week concepts + how it landed
    for (let w = 1; w <= wk; w++) {
      const tasks = weekScopedTasks(key, w);
      if (!tasks.length) continue;
      const reads = tasks.filter(t => t.type === "read");
      const stds = mapStandards(key, w).join(", ") || [...new Set(reads.map(standardsFromTask).filter(Boolean))].join("; ");
      let wg = 0, wo = 0, refl = 0, reflOk = 0;
      tasks.forEach(t => {
        const s = state[key].tasks[t.id]; if (!s) return;
        const sc = parseScore(s.score);
        if (t.type === "reflection" && s.answers && s.answers.text) { refl++; if (s.reviewed) reflOk++; if (sc) { wg += sc.got; wo += sc.of; } }
        else if (sc && s.done) { wg += sc.got; wo += sc.of; }
      });
      const started = tasks.some(t => { const s = state[key].tasks[t.id]; return s && (s.done || (s.answers && s.answers.text)); });
      if (!started) continue;
      const pct = wo > 0 ? (wg / wo) * 100 : null;
      const lesson = reads.length ? shortTopic(reads[0].label) : shortTopic(tasks[0].label);
      weekRows.push({ w, key, subject: DATA[key].name, lesson, tag: DATA[key].tagsByWeek && DATA[key].tagsByWeek[w], stds, pct, refl, reflOk });
    }
  });
  // Projects: graded 0-100 by the parent, counted PROJECT_WEIGHT x a standard assignment in lessons & practice.
  childProjects().filter(p => p.status !== "archived").forEach(p => {
    const sc = parseScore(p.score);
    if (!sc) return;
    const kindInfo = PROJECT_KINDS[p.kind] || { subject: "writing", subjectName: "Writing" };
    let sj = subjects.find(x => x.key === kindInfo.subject);
    if (!sj) {
      sj = { key: kindInfo.subject, name: kindInfo.subjectName, got: 0, of: 0, pct: null, practicePct: null, testPct: null, scoredCount: 0, reflDone: 0, reflReviewed: 0, rows: [], pg: 0, po: 0, tg: 0, to: 0 };
      subjects.push(sj);
    }
    sj.pg += sc.got * PROJECT_WEIGHT; sj.po += sc.of * PROJECT_WEIGHT; sj.scoredCount++;
    sj.practicePct = sj.po > 0 ? (sj.pg / sj.po) * 100 : null;
    sj.testPct = sj.to > 0 ? (sj.tg / sj.to) * 100 : null;
    sj.pct = sj.practicePct != null && sj.testPct != null ? sj.practicePct * (1 - TEST_WEIGHT) + sj.testPct * TEST_WEIGHT : (sj.testPct != null ? sj.testPct : sj.practicePct);
    sj.rows.push({ week: "Project", isProject: true, label: p.title + (p.month ? " (" + p.month + ")" : ""), score: sc.got + "/" + sc.of, pct: (sc.got / sc.of) * 100, status: projectStatusText(p), attempts: (p.history || []).length ? (p.history.length + 1) : null });
  });
  const graded = subjects.filter(sj => sj.pct != null);
  const overall = graded.length ? graded.reduce((n, sj) => n + sj.pct, 0) / graded.length : null;

  const summaryRows = subjects.map(sj => "<tr>" +
    "<td>" + e(sj.name) + "</td>" +
    '<td class="num">' + fmtPct(sj.practicePct) + "</td>" +
    '<td class="num">' + (sj.testPct == null ? '<span class="grade-dim">none yet</span>' : fmtPct(sj.testPct)) + "</td>" +
    '<td class="num"><b>' + fmtPct(sj.pct) + "</b></td>" +
    '<td class="num"><b>' + (sj.pct == null ? "—" : letterFor(sj.pct)) + "</b></td>" +
    "<td>" + sj.scoredCount + " graded section" + (sj.scoredCount === 1 ? "" : "s") + (sj.reflDone ? " · " + sj.reflReviewed + "/" + sj.reflDone + " written answers reviewed" : "") + "</td></tr>").join("");

  weekRows.sort((x, y) => x.w - y.w || SUBJECT_ORDER.findIndex(k => DATA[k] && DATA[k].name === x.subject) - SUBJECT_ORDER.findIndex(k => DATA[k] && DATA[k].name === y.subject));
  const conceptRows = weekRows.map(r => {
    const g = r.pct == null ? (r.refl ? { text: r.reflOk + "/" + r.refl + " written answers reviewed", cls: r.reflOk === r.refl ? "g-solid" : "g-none" } : graspFor(null)) : graspFor(r.pct);
    return "<tr><td>Wk " + r.w + "</td><td>" + e(r.subject) + "</td><td>" + e(r.lesson) + (r.stds ? '<div class="grade-dim">Standards: ' + e(r.stds) + "</div>" : "") + "</td>" +
      '<td class="num">' + fmtPct(r.pct) + '</td><td><span class="g-chip ' + g.cls + '">' + e(g.text) + "</span></td></tr>";
  }).join("");

  const detail = subjects.filter(sj => sj.rows.length).map(sj =>
    "<h3>" + e(sj.name) + ' <span class="grade-h3-pct">' + fmtPct(sj.pct) + (sj.pct == null ? "" : " · " + letterFor(sj.pct)) + "</span></h3>" +
    '<table class="grade-table"><thead><tr><th>Week</th><th>Section</th><th class="num">Score</th><th class="num">%</th><th>Status</th></tr></thead><tbody>' +
    sj.rows.map(r => "<tr" + (r.isTest ? ' class="grade-test-row"' : "") + "><td>" + (typeof r.week === "number" ? "Wk " + r.week : r.week) + "</td><td>" + (r.isTest ? '<span class="g-chip g-test">counts ' + Math.round(TEST_WEIGHT * 100) + '% of subject</span> ' : "") + (r.isProject ? '<span class="g-chip g-test">project · counts ' + PROJECT_WEIGHT + '×</span> ' : "") + e(r.label) + (r.attempts ? ' <span class="grade-dim">(attempt ' + r.attempts + ")</span>" : "") + "</td>" +
      '<td class="num">' + r.score + '</td><td class="num">' + fmtPct(r.pct) + "</td><td>" + e(r.status) + "</td></tr>").join("") + "</tbody></table>").join("");

  // Areas to review
  const { topics, questions, spell } = reviewTopics();
  const lowSections = [];
  subjects.forEach(sj => sj.rows.forEach(r => { if (r.pct != null && r.pct < 80 && r.status !== "Practice — not counted in grade") lowSections.push({ subject: sj.name, label: r.label, score: r.score, pct: r.pct }); }));
  const pool = loadPool().filter(p => p.status === "active").sort((x, y) => (y.timesMissed || 0) - (x.timesMissed || 0));
  const cfMiss = {};
  if (currentChild === "kenley") (answerLogCache[currentChild] || []).filter(r => /case files/i.test(r.game || "") && /vocab/i.test(r.subject || "") && !r.correct && !/^TEST/i.test(r.word || "")).forEach(r => { cfMiss[r.word] = (cfMiss[r.word] || 0) + 1; });
  const cfWords = Object.entries(cfMiss).sort((x, y) => y[1] - x[1]);
  const reviewBlocks = [];
  const dips = subjects.filter(sj => sj.practicePct != null && sj.testPct != null && sj.testPct < sj.practicePct - 10);
  if (dips.length) reviewBlocks.push("<h4>Didn't fully stick</h4><ul>" + dips.map(sj => "<li><b>" + e(sj.name) + "</b> — lessons " + fmtPct(sj.practicePct) + " but quizzes &amp; tests " + fmtPct(sj.testPct) + ". Worth reviewing this material.</li>").join("") + "</ul>");
  if (lowSections.length) reviewBlocks.push("<h4>Sections under 80%</h4><ul>" + lowSections.map(l => "<li><b>" + e(l.subject) + "</b> — " + e(l.label) + ": " + l.score + " (" + Math.round(l.pct) + "%)</li>").join("") + "</ul>");
  const sub = (x) => x.stds && x.stds.length ? ' <span class="grade-dim">Standards: ' + e([].concat(x.stds).join("; ")) + "</span>" : "";
  const topicBySubject = {};
  topics.forEach(tp => { (topicBySubject[tp.group] = topicBySubject[tp.group] || []).push(tp); });
  Object.keys(topicBySubject).forEach(g => {
    reviewBlocks.push("<h4>" + e(g) + " — concepts to revisit</h4><ul>" + topicBySubject[g].slice(0, 10).map(tp => "<li><b>" + e(tp.topic) + "</b> — missed " + tp.count + "×" + (tp.ex.length ? " (e.g. " + tp.ex.map(x => "“" + e(x) + "”").join(", ") + ")" : "") + (tp.focus.length ? '<div class="grade-dim">From: ' + e(tp.focus.join("; ")) + "</div>" : "") + (tp.stds.length ? '<div class="grade-dim">Standards: ' + e(tp.stds.join("; ")) + "</div>" : "") + "</li>").join("") + "</ul>");
  });
  const qBySubject = {};
  questions.forEach(q => { (qBySubject[q.group] = qBySubject[q.group] || []).push(q); });
  Object.keys(qBySubject).forEach(g => {
    reviewBlocks.push("<h4>" + e(g) + " — questions missed</h4><ul>" + qBySubject[g].slice(0, 12).map(q => "<li>" + e(q.q) + '<div class="grade-dim">Answer: ' + e(q.answer) + " · " + e(q.label) + (q.focus ? " · Concept: " + e(q.focus) : "") + (q.stds ? " · Standards: " + e(q.stds) : "") + "</div></li>").join("") + "</ul>");
  });
  // Spelling words: everything missed in finished dictation work plus the active review bank
  const spellAll = {};
  Object.keys(spell).forEach(w => { spellAll[w] = Math.max(spellAll[w] || 0, spell[w]); });
  pool.forEach(p => { spellAll[p.word.toLowerCase()] = Math.max(spellAll[p.word.toLowerCase()] || 0, p.timesMissed || 1); });
  const spellList = Object.entries(spellAll).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]));
  if (spellList.length) reviewBlocks.push("<h4>Spelling words missed</h4><p>" + spellList.map(([w, n]) => "<b>" + e(w) + "</b>" + (n > 1 ? " (" + n + "×)" : "")).join(", ") + "</p>");
  if (cfWords.length) reviewBlocks.push("<h4>Vocabulary words missed in Case Files</h4><p>" + cfWords.map(([w, n]) => "<b>" + e(w) + "</b>" + (n > 1 ? " (" + n + "×)" : "")).join(", ") + "</p>");

  return '<div class="grade-title">The ELA Pastry Kitchen</div>' +
    "<h2>" + e(child.name) + " — ELA Grade Sheet</h2>" +
    '<div class="grade-meta">' + e(child.subtitle) + " · Through Week " + wk + " · Printed " + today + "</div>" +
    '<div class="grade-overall"><div class="grade-overall-num">' + (overall == null ? "—" : Math.round(overall) + "%") + '</div><div class="grade-overall-letter">' + (overall == null ? "" : letterFor(overall)) + '</div><div class="grade-overall-label">Overall ELA grade to date</div></div>' +
    '<table class="grade-table grade-summary"><thead><tr><th>Subject</th><th class="num">Lessons &amp; practice</th><th class="num">Quizzes &amp; tests</th><th class="num">Subject %</th><th class="num">Grade</th><th>Notes</th></tr></thead><tbody>' + summaryRows + "</tbody></table>" +
    (conceptRows ? "<h3>Concepts covered &amp; how they landed</h3>" +
      '<table class="grade-table"><thead><tr><th>Week</th><th>Subject</th><th>Lesson focus</th><th class="num">Score</th><th>How it landed</th></tr></thead><tbody>' + conceptRows + "</tbody></table>" +
      '<div class="grade-dim" style="margin-top:6px;">Strong 90%+ · Solid 80–89% · Developing 70–79% · Needs review under 70%. Based on that week\'s graded work in the subject.</div>' : "") +
    "<h3>Areas to review</h3>" + (reviewBlocks.length ? reviewBlocks.join("") : '<p class="grade-dim">Nothing flagged right now. 🎉</p>') +
    (detail ? "<h3>Section-by-section scores</h3>" + detail : '<p class="grade-dim">No graded work yet.</p>') +
    standardsCoverageHTML(subjects, weekRows) +
    '<div class="grade-foot">Scores show the most recent attempt on each section. Sections redone after a send-back or to improve keep their earlier attempts on file. Written answers count once a parent has entered a grade for them. Projects (monthly writing summaries, book completion) count ' + PROJECT_WEIGHT + '× a standard assignment within lessons &amp; practice. Review drills are practice and aren\'t counted. Scale: A+ 97, A 93, A- 90, B+ 87, B 83, B- 80, C+ 77, C 73, C- 70, D+ 67, D 63, D- 60. Quizzes and tests (the monthly quizzes and term finals) count for ' + Math.round(TEST_WEIGHT * 100) + '% of a subject\'s grade and lessons &amp; practice for ' + Math.round((1 - TEST_WEIGHT) * 100) + '%, since lessons are where the learning happens and the tests check what was retained; until a subject has a quiz or test, its grade is lessons only. Overall is the average of the subjects with scores.</div>';
}
function openGradeSheet() {
  document.getElementById("gradeSheet").innerHTML = gradeSheetHTML();
  document.getElementById("gradeOverlay").style.display = "block";
  document.body.classList.add("grade-open");
  window.scrollTo(0, 0);
}
function closeGradeSheet() {
  document.getElementById("gradeOverlay").style.display = "none";
  document.body.classList.remove("grade-open");
}

function render() {
  regradeLegacyDictation();
  renderProjectsPanel();
  const gsc = document.getElementById("gradeSheetControl");
  gsc.style.display = currentView === "parent" ? "flex" : "none";
  document.getElementById("gradeSheetLabel").textContent = `${CHILD_META[currentChild].name}'s grade sheet`;
  document.getElementById("childSwitcher").innerHTML = Object.keys(CHILD_META).map(id =>
    `<button class="child-pill kid-${id} ${currentChild === id ? "active" : ""}" onclick="switchChild('${id}')">${currentChild === id ? "✓ " : ""}${CHILD_META[id].name}</button>`
  ).join("");
  document.getElementById("board").dataset.child = currentChild;
  document.body.dataset.child = currentChild;
  document.body.dataset.view = currentView;
  document.getElementById("boardSub").textContent = CHILD_META[currentChild].subtitle;

  document.getElementById("viewToggle").classList.toggle("parent", currentView === "parent");
  document.getElementById("toggleKnob").textContent = currentView === "parent" ? "PARENT" : CHILD_META[currentChild].name.toUpperCase();
  document.getElementById("reviewQueue").style.display = currentView === "parent" ? "block" : "none";
  if (currentView !== "parent") document.getElementById("waitingOnYou").style.display = "none";

  if (currentView === "parent" && parentNavWeek === null) parentNavWeek = currentWeek();
  const showingWeekReport = currentView === "parent";

  document.getElementById("studentWeekControl").style.display = currentView === "parent" ? "none" : "flex";
  const navCtrl = document.getElementById("weekNavControl");
  const exportCtrl = document.getElementById("exportControl");
  navCtrl.style.display = currentView === "parent" ? "flex" : "none";
  exportCtrl.style.display = currentView === "parent" ? "flex" : "none";
  if (currentView === "parent") {
    const week = parentNavWeek;
    const qualifier = week === currentWeek() ? " (current)" : week < currentWeek() ? " (past — read only)" : " (upcoming — preview)";
    document.getElementById("weekNavLabel").textContent = `Week ${week}${qualifier}`;
    document.getElementById("weekNavPrev").disabled = week <= 1;
    document.getElementById("weekNavNext").disabled = week >= maxAuthoredWeek();
    if (!exportControlsReady) {
      document.getElementById("exportFromWeek").value = 1;
      document.getElementById("exportToWeek").value = currentWeek();
      exportControlsReady = true;
    }
  }
  document.getElementById("weekReportPanel").style.display = showingWeekReport ? "block" : "none";
  if (showingWeekReport) renderWeekReportPanel();

  const grid = document.getElementById("stationsGrid");
  grid.innerHTML = "";
  let doneCount = 0;
  const keys = Object.keys(DATA);
  keys.forEach(key => {
    const status = stationStatus(key);
    if (stationDone(key)) doneCount++; // only count actually-completed stations, not merely-locked/empty ones
    const needsReview = DATA[key].tasks.some(t => state[key].tasks[t.id].needsReview && !state[key].tasks[t.id].reviewed);
    const sentBackTasks = activeTasks(key).filter(t => state[key].tasks[t.id].sentBack && !state[key].tasks[t.id].done);
    const card = document.createElement("div");
    card.className = "station" + (status === "served" ? " done" : "") + (status === "burning" ? " burning" : "") + (openStation === key ? " active" : "");
    // Stamp pop-in only the moment a plate is newly served (not on every re-render or first load).
    if (status === "served") {
      const stampId = `${currentChild}:${key}:${currentWeek()}`;
      if (!stampedStations.has(stampId)) {
        stampedStations.add(stampId);
        if (stampSeeded[currentChild]) card.classList.add("stamp-new");
      }
    }
    card.onclick = () => openStationFn(key);
    const active = activeTasks(key);
    const doneN = active.filter(t => state[key].tasks[t.id].done).length;
    const unlockedTasks = active.filter(t => !isTaskLocked(t));
    const lockedCount = active.length - unlockedTasks.length;
    const stampText = status === "served" ? "SERVED ✓" : status === "burning" ? "BURNING 🔥" : "";
    card.innerHTML = `
      ${sentBackTasks.length > 0 ? `<div class="sentback-badge">🔥 Try again (${sentBackTasks.length})</div>` : (currentView === "parent" && needsReview ? '<div class="review-badge">Review</div>' : "")}
      <div class="station-tag">${subjectTag(key)}</div>
      <div class="station-title">${DATA[key].name}</div>
      <div class="station-lesson">${active.length === 0 ? "Nothing loaded for this week yet" : `${unlockedTasks.length} item${unlockedTasks.length !== 1 ? "s" : ""} available${lockedCount > 0 ? ` · +${lockedCount} locked` : ""}`}</div>
      <div class="station-footer">
        <span class="task-count">${active.length === 0 ? "—" : `${doneN}/${unlockedTasks.length} done`}</span>
        <span class="stamp">${stampText}</span>
      </div>`;
    if (!showingWeekReport) grid.appendChild(card);
  });

  document.getElementById("weekNumberText").innerHTML = `<span class="due-status ${isMonthlyTestWeek() ? "ok" : ""}">Week ${currentWeek()}${isMonthlyTestWeek() ? " — test week!" : ""}</span>`;

  const advanceBanner = document.getElementById("advanceBanner");
  // Only the parent advances the week. Kids see a "waiting" message once everything is served.
  const served = allSubjectsServed();
  if (currentView !== "parent") {
    advanceBanner.innerHTML = served
      ? `<div class="advance-banner">
          <div><div class="advance-banner-title">🎉 All done with Week ${currentWeek()}!</div>
          <div class="advance-banner-sub">Nice work! Waiting for Mom to check everything, then you'll move on to Week ${currentWeek() + 1}.</div></div>
        </div>`
      : "";
  } else {
    const nextWk = currentWeek() + 1, name = CHILD_META[currentChild].name;
    if (served) {
      const pending = pendingReviewCount();
      advanceBanner.innerHTML = `<div class="advance-banner">
        ${pending > 0
          ? `<div><div class="advance-banner-title">✅ ${name} finished every section of Week ${currentWeek()}</div><div class="advance-banner-sub">${pending} written answer${pending > 1 ? "s are" : " is"} still waiting on your review (see "Waiting on You" above), then you can advance.</div></div>
             <button class="btn" disabled>Advance ${name} to Week ${nextWk}</button>`
          : `<div class="advance-banner-title">✅ ${name} finished every section of Week ${currentWeek()}</div><button class="btn primary" onclick="advanceWeek()">Advance ${name} to Week ${nextWk}</button>`}
      </div>`;
    } else {
      advanceBanner.innerHTML = `<div class="advance-banner advance-banner-quiet">
        <div class="advance-banner-sub">Week ${currentWeek()} isn't fully finished yet.</div>
        <button class="btn" onclick="advanceAnyway()">Advance ${name} to Week ${nextWk} anyway</button>
      </div>`;
    }
  }

  const termCtrl = document.getElementById("termFinalControl");
  termCtrl.style.display = currentView === "parent" ? "flex" : "none";
  document.getElementById("termFinalBtn").textContent = settings.termFinalsUnlocked ? "Re-lock term finals" : "Unlock term finals";

  const monthCtrl = document.getElementById("monthlyTestControl");
  monthCtrl.style.display = currentView === "parent" ? "flex" : "none";
  const modeText = document.getElementById("monthlyTestModeText");
  const modeBtn = document.getElementById("monthlyTestBtn");
  if (settings.monthlyTestOverride === null) {
    modeText.textContent = `Monthly Tests: automatic — unlocked every 4th week (next: Week ${nextMonthlyTestWeek()})`;
    modeBtn.textContent = "Override schedule";
  } else if (settings.monthlyTestOverride === false) {
    modeText.textContent = "Monthly Tests: forced available";
    modeBtn.textContent = "Force locked instead";
  } else {
    modeText.textContent = "Monthly Tests: forced locked";
    modeBtn.textContent = "Reset to automatic schedule";
  }
  stampSeeded[currentChild] = true;
  document.getElementById("progressFill").style.width = (doneCount / keys.length * 100) + "%";
  document.getElementById("progressLabel").textContent = `${doneCount} / ${keys.length} plates served`;

  const sentBackAll = [];
  keys.forEach(key => {
    activeTasks(key).forEach(t => {
      if (state[key].tasks[t.id].sentBack && !state[key].tasks[t.id].done) sentBackAll.push({ key, label: t.label, subject: DATA[key].name });
    });
  });
  const banner = document.getElementById("sentBackBanner");
  banner.innerHTML = sentBackAll.length > 0 ? `<div class="sentback-banner">
      <div class="sentback-banner-title">🔥 ${sentBackAll.length} plate${sentBackAll.length > 1 ? "s need" : " needs"} another try! Tap to fix ${sentBackAll.length > 1 ? "them" : "it"} up:</div>
      <div class="sentback-chips">
        ${sentBackAll.map(item => `<span class="sentback-chip" onclick="openStationFn('${item.key}')">${item.subject}: ${item.label}</span>`).join("")}
      </div>
    </div>` : "";

  const panel = document.getElementById("detailPanel");
  if (showingWeekReport) {
    panel.className = "detail"; panel.innerHTML = "";
  } else if (openStation) {
    const d = DATA[openStation];
    const status = stationStatus(openStation);
    const active = activeTasks(openStation);
    let rows = active.length === 0
      ? `<div class="empty-note">Nothing loaded for Week ${currentWeek()} yet — check back once new content is added.</div>`
      : active.map(t => `<div class="task-row">${taskHeadHTML(openStation, t)}${isTaskLocked(t) ? "" : taskBodyHTML(openStation, t)}</div>`).join("");
    let note = "";
    if (status === "burning") note = `<div class="burn-note">🔥 Burning — scored below 70%. Redoing will reset this section and log the original scores for your review.</div>`;
    panel.className = "detail open";
    panel.innerHTML = `<div class="detail-head">
        <div><div class="detail-tag">${subjectTag(openStation)}</div><div class="detail-title">${d.name}</div>${note}</div>
        <div style="display:flex;gap:8px;align-items:flex-start;">
          ${status === "burning" ? `<button class="btn" style="margin-top:0;background:var(--saffron);border-color:var(--saffron);color:#5B4636;" onclick="redoStation('${openStation}')">Redo this section</button>` : ""}
          <button class="detail-close" onclick="openStationFn('${openStation}')">✕ close</button>
        </div>
      </div>${rows}`;
  } else { panel.className = "detail"; panel.innerHTML = ""; }

  if (currentView === "parent") {
    const pool = loadPool();
    const bank = document.getElementById("reviewBank");
    const active = pool.filter(p => p.status === "active");
    const mastered = pool.filter(p => p.status === "mastered");
    bank.innerHTML = pool.length === 0
      ? `<div class="empty-note">No missed words logged yet.</div>`
      : `<div class="lesson-text" style="font-size:0.82rem;">
        <b>Active (${active.length}):</b> ${active.map(p => `${escHtml(p.word)} (missed ${escHtml(p.timesMissed)}×, from ${escHtml(p.lastSeen)})`).join(", ") || "none"}<br>
        <b>Mastered (${mastered.length}):</b> ${mastered.map(p => escHtml(p.word)).join(", ") || "none"}
      </div>`;

    const burnLog = burnLogCache[currentChild] || [];
    const burnList = document.getElementById("burnLogList");
    burnList.innerHTML = burnLog.length === 0
      ? `<div class="empty-note">No sections have needed a redo yet.</div>`
      : burnLog.map(rec => `
        <div class="review-item">
          <strong>${escHtml(rec.station)} — ${escHtml(rec.tag)}</strong>
          <div class="meta">${escHtml(rec.date)} · ${escHtml(rec.reason)}</div>
          <div class="submitted-text">${escHtml(Array.isArray(rec.items) ? rec.items.join("\n") : rec.items)}</div>
        </div>`).join("");

    let items = [];
    Object.keys(DATA).forEach(key => {
      DATA[key].tasks.forEach(t => {
        const s = state[key].tasks[t.id];
        if (s.needsReview && !s.reviewed) items.push({ key, t, s });
      });
    });
    const list = document.getElementById("reviewList");
    document.getElementById("waitingOnYou").style.display = items.length === 0 ? "none" : "block"; // only takes space at the top when something needs you
    list.innerHTML = items.length === 0
      ? ""
      : `<div class="lesson-text" style="font-size:0.82rem;">Review each one in the week outline below, right next to the lesson it answers (marked in blue). Tap to jump to it:</div>
        <div class="sentback-chips">${items.map(({ key, t }) => `<span class="review-jump-chip" onclick="jumpToReview('${key}','${t.id}',${Number(t.week_number) || 1})">Week ${t.week_number} · ${DATA[key].name}: ${t.label}</span>`).join("")}</div>`;
  }

}

// Keeps any open tap-to-tag popup (pos-tagger) fully on-screen, regardless
// of where its word sits in the wrapped sentence layout — a fixed-position
// popup placed with getBoundingClientRect math instead of pure CSS
// anchoring, since CSS-anchored popups near a screen edge were getting
// clipped/hidden.
function positionOpenPopup() {
  const popup = document.querySelector(".pos-popup");
  if (!popup) return;
  const anchor = popup.parentElement;
  const wordRect = anchor.getBoundingClientRect();
  popup.style.position = "fixed";
  popup.style.margin = "0";
  const popupRect = popup.getBoundingClientRect();
  const margin = 8;
  let left = wordRect.left + wordRect.width / 2 - popupRect.width / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - popupRect.width - margin));
  let top = wordRect.bottom + 4;
  if (top + popupRect.height + margin > window.innerHeight) {
    top = wordRect.top - popupRect.height - 4;
    if (top < margin) top = margin;
  }
  popup.style.left = `${left}px`;
  popup.style.top = `${top}px`;
}

init();
