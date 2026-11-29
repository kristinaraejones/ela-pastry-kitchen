/**
 * One-time live-data patch for Kenley's Case Files links.
 *
 * Originally this fixed a single row (kenley / vocab / v2) that had been
 * seeded before the game had a URL at all. It now also carries out the move
 * of the game itself: Case Files used to be deployed separately on Vercel,
 * and it is now served from the Kitchen's own GitHub Pages site at
 * /ela-pastry-kitchen/case-files/, so every Schedule row that still points at
 * the old Vercel address needs rewriting to the new one.
 *
 * The weekly "Play Vocab Case Files" tasks don't need this — the app builds
 * those itself from app.js, which already has the new address.
 *
 * Run once from the Apps Script editor (select fixVocabCaseFilesLink ▸ Run).
 * Safe to re-run: once no row mentions the old address, it changes nothing.
 * No new deployment version is needed — this only edits sheet data, not the
 * live API that Code.gs serves.
 */

var CASE_FILES_OLD_URL = 'https://root-and-bloom-case-files.vercel.app';
var CASE_FILES_URL = 'https://kristinaraejones.github.io/ela-pastry-kitchen/case-files/';

function fixVocabCaseFilesLink() {
  var sh = getSheet_('Schedule');
  var values = sh.getDataRange().getValues();
  var headers = values[0];
  var studentCol = headers.indexOf('student');
  var subjectCol = headers.indexOf('subject_key');
  var taskCol = headers.indexOf('task_id');
  var contentCol = headers.indexOf('content_json');

  if (contentCol < 0) {
    Logger.log('No content_json column on the Schedule sheet — nothing changed.');
    return;
  }

  var moved = 0;
  var seeded = 0;

  for (var i = 1; i < values.length; i++) {
    var row = values[i];
    var raw = String(row[contentCol] || '');

    // Any row still pointing at the old Vercel deployment.
    if (raw.indexOf(CASE_FILES_OLD_URL) !== -1) {
      sh.getRange(i + 1, contentCol + 1)
        .setValue(raw.split(CASE_FILES_OLD_URL).join(CASE_FILES_URL));
      moved++;
      continue;
    }

    // The original case: the v2 row that never got a url field at all.
    if (row[studentCol] === 'kenley' && row[subjectCol] === 'vocab' && row[taskCol] === 'v2') {
      var content;
      try {
        content = JSON.parse(raw || '{}');
      } catch (e) {
        content = {};
      }
      if (!content.url) {
        content.url = CASE_FILES_URL;
        content.linkText = 'Open Vocab Case Files';
        content.note = "Opens in a new tab. Works offline once you've loaded it there at least once.";
        sh.getRange(i + 1, contentCol + 1).setValue(JSON.stringify(content));
        seeded++;
      }
    }
  }

  var msg = 'Case Files links: ' + moved + ' row(s) moved off the old address, '
    + seeded + ' row(s) given a link for the first time. New address: ' + CASE_FILES_URL;
  Logger.log(msg);
  try {
    SpreadsheetApp.getUi().alert(msg);
  } catch (e) {
    // Run from the script editor rather than a Sheet menu — there's no popup
    // surface, and calling getUi() there can hang until the 6-minute timeout.
    Logger.log('(no UI available — see the log above)');
  }
}
