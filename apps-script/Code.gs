/**
 * The ELA Pastry Kitchen — Apps Script API
 *
 * Fronts a Google Sheet acting as the database for the ELA Pastry Kitchen app.
 * Deploy this project as a Web App (Execute as: Me, Who has access: Anyone)
 * and paste the resulting URL into the frontend's setup screen.
 *
 * Sheets (tabs), created/seeded by Setup.gs -> setupSheets():
 *   Schedule          | student | subject_key | subject_name | subject_tag | week_number | task_id | task_type | label | content_json | dynamic_bank_key | term_final | monthly_test
 *   Submissions       | student | task_id | timestamp | status | score | answers_json | parent_comment
 *   ReviewPool        | student | word | times_missed | times_correct | last_seen | status | context_sentence
 *   MonthTestMarkers  | student | subject_key | bank_position
 *   BurnLog           | student | station | tag | date | reason | items_json
 *   Banks             | student | subject_key | items_json
 *   Settings          | key | value
 *   AnswerLog         | student | timestamp | game | subject | word | question | given_answer | correct_answer | correct
 *
 * Every read/write below is scoped by a `student` field. Nothing here queries
 * across students — that guarantee lives in every function that takes a
 * `student` argument and filters by it before returning or writing anything.
 */

function getSS_() {
  return SpreadsheetApp.getActiveSpreadsheet();
}

function getSheet_(name) {
  var sh = getSS_().getSheetByName(name);
  if (!sh) throw new Error('Missing sheet: ' + name + '. Run setupSheets() first.');
  return sh;
}

/** Reads a sheet into an array of plain objects keyed by its header row. */
function sheetToObjects_(sheet) {
  var values = sheet.getDataRange().getValues();
  if (values.length < 2) return [];
  var headers = values[0];
  var out = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    if (row.join('') === '') continue; // skip fully blank rows
    var obj = {};
    for (var c = 0; c < headers.length; c++) obj[headers[c]] = row[c];
    obj._row = r + 1; // 1-indexed sheet row, for in-place updates
    out.push(obj);
  }
  return out;
}

// Sheets treats any cell value starting with =, +, - or @ as a formula, and
// setValues()/appendRow() parse it that way whatever the cell's number format
// is. Text that arrives from the web app is therefore run through plain_()
// before it is written, so a sent value like "=IMPORTDATA(...)" is stored as
// literal text instead of running as a formula the next time the Sheet is
// opened. A leading ' is Sheets' own "this is text" marker. Values that
// already carry that marker are not given a second one, so repeated saves of
// the same text can't stack apostrophes up.
function plain_(v) {
  if (typeof v !== 'string') return v;
  var s = v.replace(/^'+(?=[\s\u00a0\ufeff]*[=+\-@]|[\t\r\n])/, '');
  if (/^[\s\u00a0\ufeff]*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s)) return "'" + s;
  return s;
}

function appendRowObject_(sheet, headers, obj) {
  var row = headers.map(function (h) { return obj[h] !== undefined ? plain_(obj[h]) : ''; });
  sheet.appendRow(row);
}

function getHeaders_(sheet) {
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
}

/**
 * Finds a row matching all keyVals; updates it in place, or appends a new row.
 *
 * textCols (optional): header names whose cells must be stored as literal
 * text (e.g. ['score']). Without this, Sheets auto-detects "3/6" as a date
 * on write. We set the cell's number format to Plain Text BEFORE writing the
 * value, for both the update and the append paths, so it can't be converted
 * no matter what the column's existing format is.
 */
function upsertRow_(sheet, keyCols, obj, textCols) {
  var headers = getHeaders_(sheet);
  var rows = sheetToObjects_(sheet);
  var match = rows.find(function (r) {
    return keyCols.every(function (k) { return String(r[k]) === String(obj[k]); });
  });
  var rowValues = headers.map(function (h) { return obj[h] !== undefined ? plain_(obj[h]) : ''; });
  var targetRow = match ? match._row : sheet.getLastRow() + 1;
  (textCols || []).forEach(function (h) {
    var col = headers.indexOf(h) + 1;
    if (col > 0) sheet.getRange(targetRow, col).setNumberFormat('@');
  });
  sheet.getRange(targetRow, 1, 1, headers.length).setValues([rowValues]);
}

function safeParse_(json, fallback) {
  if (json === '' || json === undefined || json === null) return fallback;
  try { return JSON.parse(json); } catch (e) { return fallback; }
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ---------- Read helpers, each scoped by student ----------

function readSchedule_(student) {
  return sheetToObjects_(getSheet_('Schedule'))
    .filter(function (r) { return r.student === student; })
    .map(function (r) {
      return {
        subject_key: r.subject_key,
        subject_name: r.subject_name,
        subject_tag: r.subject_tag,
        week_number: r.week_number,
        id: r.task_id,
        type: r.task_type,
        label: r.label,
        dynamic: r.dynamic_bank_key || undefined,
        termFinal: !!r.term_final,
        monthlyTest: !!r.monthly_test,
        content: safeParse_(r.content_json, {})
      };
    });
}

function readSubmissions_(student) {
  return sheetToObjects_(getSheet_('Submissions'))
    .filter(function (r) { return r.student === student; })
    .map(function (r) {
      return {
        task_id: r.task_id,
        timestamp: r.timestamp,
        status: r.status,
        score: normalizeScore_(r.score),
        parent_comment: r.parent_comment,
        answers: safeParse_(r.answers_json, {})
      };
    });
}

// A score like "7/10" looks exactly like a date to Sheets' auto-detection
// (July 10), so it silently gets stored as a real Date cell instead of the
// text "7/10" — same class of bug as normalizeSettingValue_ below, just for
// the Submissions sheet's score column. Reconstruct the fraction from the
// date parts (month/day map back to correct/total) rather than showing a
// raw timestamp.
//
// IMPORTANT: format the Date in the SPREADSHEET's time zone, not the script's
// (appsscript.json says Africa/Abidjan = UTC). Sheets stores a date-only cell
// as midnight in the spreadsheet's zone, so reading it back with
// getMonth()/getDate() in a different zone can land on the previous day and
// turn "3/6" into "3/5" whenever the sheet's zone is east of UTC.
function normalizeScore_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, getSS_().getSpreadsheetTimeZone(), 'M/d');
  return (v === '' || v === undefined || v === null) ? '' : String(v);
}

function readReviewPool_(student) {
  return sheetToObjects_(getSheet_('ReviewPool'))
    .filter(function (r) { return r.student === student; })
    .map(function (r) {
      return {
        word: r.word,
        timesMissed: Number(r.times_missed) || 0,
        timesCorrect: Number(r.times_correct) || 0,
        lastSeen: r.last_seen,
        status: r.status,
        context: r.context_sentence || null
      };
    });
}

function readMarkers_(student) {
  var out = {};
  sheetToObjects_(getSheet_('MonthTestMarkers'))
    .filter(function (r) { return r.student === student; })
    .forEach(function (r) { out[r.subject_key] = Number(r.bank_position) || 0; });
  return out;
}

function readBurnLog_(student) {
  return sheetToObjects_(getSheet_('BurnLog'))
    .filter(function (r) { return r.student === student; })
    .map(function (r) {
      return {
        station: r.station,
        tag: r.tag,
        date: r.date,
        reason: r.reason,
        items: safeParse_(r.items_json, [])
      };
    })
    .reverse(); // most recent first, matching the mockup's unshift-based log
}

function readBanks_(student) {
  var out = {};
  sheetToObjects_(getSheet_('Banks'))
    .filter(function (r) { return r.student === student; })
    .forEach(function (r) { out[r.subject_key] = safeParse_(r.items_json, []); });
  return out;
}

// Sheets auto-detects date- and boolean-looking strings and silently stores
// them as real Date/boolean cell values instead of text, even though
// Setup.gs and saveSetting only ever write plain strings. Normalize back to
// the plain strings the frontend expects, regardless of what type the cell
// actually ended up holding.
function normalizeSettingValue_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return String(v);
}

// Most-recent-first, capped, so a growing log never balloons a bootstrap
// response — the parent view only ever needs a recent window, not history.
function readAnswerLog_(student) {
  return sheetToObjects_(getSheet_('AnswerLog'))
    .filter(function (r) { return r.student === student; })
    .map(function (r) {
      return {
        timestamp: r.timestamp,
        game: r.game,
        subject: r.subject,
        word: r.word,
        question: r.question,
        givenAnswer: r.given_answer,
        correctAnswer: r.correct_answer,
        correct: !!r.correct
      };
    })
    .reverse()
    .filter(function (r, i) { return i < 100 || (r.game === 'Case Files' && i < 600); });
}

function readSettings_() {
  var out = {};
  sheetToObjects_(getSheet_('Settings')).forEach(function (r) { out[r.key] = normalizeSettingValue_(r.value); });
  return out;
}

// ---------- Entry points ----------

function doGet(e) {
  var action = e.parameter.action;
  var student = e.parameter.student;
  try {
    if (action === 'bootstrap') {
      if (!student) throw new Error('Missing student');
      return jsonOut_({
        ok: true,
        schedule: readSchedule_(student),
        submissions: readSubmissions_(student),
        reviewPool: readReviewPool_(student),
        markers: readMarkers_(student),
        burnLog: readBurnLog_(student),
        banks: readBanks_(student),
        settings: readSettings_(),
        answerLog: readAnswerLog_(student)
      });
    }
    throw new Error('Unknown action: ' + action);
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    var body = safeParse_(e.postData.contents, {});
    var action = body.action;
    var student = body.student;

    if (action === 'saveSetting') {
      upsertRow_(getSheet_('Settings'), ['key'], { key: body.key, value: body.value });
      return jsonOut_({ ok: true });
    }

    if (!student) throw new Error('Missing student');

    if (action === 'saveSubmission') {
      upsertRow_(getSheet_('Submissions'), ['student', 'task_id'], {
        student: student,
        task_id: body.task_id,
        timestamp: new Date().toISOString(),
        status: body.status || '',
        score: body.score || '',
        answers_json: JSON.stringify(body.answers || {}),
        parent_comment: body.parent_comment || ''
      }, ['score']);
      return jsonOut_({ ok: true });
    }

    if (action === 'saveReviewWord') {
      upsertRow_(getSheet_('ReviewPool'), ['student', 'word'], {
        student: student,
        word: body.word,
        times_missed: body.timesMissed,
        times_correct: body.timesCorrect,
        last_seen: body.lastSeen,
        status: body.status,
        context_sentence: body.context || ''
      });
      return jsonOut_({ ok: true });
    }

    if (action === 'saveMarker') {
      upsertRow_(getSheet_('MonthTestMarkers'), ['student', 'subject_key'], {
        student: student,
        subject_key: body.subject_key,
        bank_position: body.bank_position
      });
      return jsonOut_({ ok: true });
    }

    // Logs one graded answer from an outside game (Root & Bloom: Case Files
    // for Kenley, Word Bakery for Adelyn) so the parent view can show real
    // answer-by-answer history, not just aggregate mastery. Also folds a
    // miss/hit into ReviewPool so it shows up in the existing Review Bank
    // alongside spelling's own missed words, without a second UI to check.
    if (action === 'logAnswer') {
      appendRowObject_(getSheet_('AnswerLog'), getHeaders_(getSheet_('AnswerLog')), {
        student: student,
        timestamp: new Date().toISOString(),
        game: body.game || '',
        subject: body.subject || '',
        word: body.word || '',
        question: body.question || '',
        given_answer: body.given_answer || '',
        correct_answer: body.correct_answer || '',
        correct: !!body.correct
      });

      if (body.word) {
        var reviewSheet = getSheet_('ReviewPool');
        var existing = sheetToObjects_(reviewSheet).find(function (r) {
          return r.student === student && String(r.word).toLowerCase() === String(body.word).toLowerCase();
        });
        var today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
        if (existing) {
          var timesMissed = Number(existing.times_missed) || 0;
          var timesCorrect = Number(existing.times_correct) || 0;
          if (body.correct) { timesCorrect += 1; } else { timesMissed += 1; timesCorrect = 0; }
          upsertRow_(reviewSheet, ['student', 'word'], {
            student: student, word: existing.word, times_missed: timesMissed, times_correct: timesCorrect,
            last_seen: today, status: timesCorrect >= 2 ? 'mastered' : 'active', context_sentence: existing.context_sentence || ''
          });
        } else if (!body.correct) {
          upsertRow_(reviewSheet, ['student', 'word'], {
            student: student, word: body.word, times_missed: 1, times_correct: 0,
            last_seen: today, status: 'active', context_sentence: ''
          });
        }
      }

      return jsonOut_({ ok: true });
    }

    if (action === 'addBurnLog') {
      appendRowObject_(getSheet_('BurnLog'), getHeaders_(getSheet_('BurnLog')), {
        student: student,
        station: body.station,
        tag: body.tag,
        date: body.date,
        reason: body.reason,
        items_json: JSON.stringify(body.items || [])
      });
      return jsonOut_({ ok: true });
    }

    throw new Error('Unknown action: ' + action);
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}
