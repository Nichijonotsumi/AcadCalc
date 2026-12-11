/**
 * AcadCalc acceptance suite — one file, one command.
 *
 *   npm test                      # tests the repo's index.html
 *   node tests/harness.js <file>  # test any other copy
 *
 * exit 0 = every check passed. Sections are independent: each boots its own
 * jsdom instance, so state never leaks between them.
 *
 * Provenance — this merges two suites that had drifted apart in scratch dirs:
 *   Part 1  storage safety / data durability   (written for the localStorage
 *           quarantine + silent-write-failure fix; 52 checks)
 *   Part 2  grade calculator, Academic Records, folder flows
 *           (was scratch test4.js; 54 checks)
 *   Part 3  folder editing, hide-finished, sidebar wording
 *           (was scratch test5.js; 14 checks)
 * The three older snapshots (test.js, test2.js, test3.js) are NOT included:
 * they assert UI that was deliberately removed (the AY card, Add Subject in
 * the records header, a stacked Units row), one of them reads an <input>
 * value through textContent (which can never contain it), and one crashes on
 * a selector that moved when the units cluster was rebuilt. Kept for
 * reference only — they are superseded, not failing.
 *
 * [FIX] checks pin the storage-safety behaviour; [REG] checks pin behaviour
 * that must not change.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const APP = process.argv[2] || path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(APP, 'utf8');

const STORAGE_KEY = 'acadcalc_state_v3';
const BACKUP_KEY = 'acadcalc_state_v3_unreadable';
const PREFOLD_KEY = 'acadcalc_state_v3_premerge';

const notes = [];
const failures = [];
const allErrors = [];

function check(name, cond, extra) {
  if (cond) notes.push('PASS  ' + name);
  else failures.push('FAIL  ' + name + (extra !== undefined && extra !== '' ? `  [${extra}]` : ''));
}

const sections = [];
let current = null;
function sectionStart(name) { current = { name, p0: notes.length, f0: failures.length }; }
function sectionEnd() {
  if (!current) return;
  sections.push({ name: current.name, passed: notes.length - current.p0, failed: failures.length - current.f0 });
  current = null;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const visible = el => !!el && !el.classList.contains('hidden');
const cls = el => (el ? String(el.className) : '');
const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
const fn = (w, name) => (typeof w[name] === 'function' ? w[name].bind(w) : null);

// Boot the app under jsdom. jsdom never fetches <script src>, so stub the CDN
// global the inline Tailwind config assigns to, or the load is polluted by an
// error that is not the app's.
function makeApp(seed) {
  const vc = new VirtualConsole();
  const errors = [];
  vc.on('jsdomError', e => {
    const m = String((e && e.message) || e);
    if (/Not implemented/.test(m)) return; // jsdom lacks window.scrollTo and friends
    errors.push('jsdomError: ' + m);
  });
  vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));
  const dom = new JSDOM(html, {
    url: 'http://localhost/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
    beforeParse(window) {
      window.tailwind = { config: null };
      window.addEventListener('error', e => errors.push('window error: ' + (e.message || e.error)));
      if (seed !== undefined) window.localStorage.setItem(STORAGE_KEY, seed);
    }
  });
  return {
    dom,
    w: dom.window,
    d: dom.window.document,
    errors,
    getState: () => JSON.parse(dom.window.localStorage.getItem(STORAGE_KEY))
  };
}

// jsdom ignores plain assignment to localStorage.setItem, so replace the whole
// storage object via defineProperty. Returns a restore().
function breakWrites(w) {
  const real = w.localStorage;
  const fake = {
    getItem: k => real.getItem(k),
    setItem: (k, v) => { if (k === STORAGE_KEY) throw new Error('QuotaExceededError'); return real.setItem(k, v); },
    removeItem: k => real.removeItem(k),
    clear: () => real.clear(),
    key: i => real.key(i),
    get length() { return real.length; }
  };
  Object.defineProperty(w, 'localStorage', { configurable: true, get: () => fake });
  return () => Object.defineProperty(w, 'localStorage', { configurable: true, get: () => real });
}

(async () => {
  console.log('AcadCalc acceptance suite\napp: ' + APP + '\n');

  // =====================================================================
  // PART 1 — Storage safety and data durability
  // =====================================================================
  sectionStart('Part 1: storage safety and data durability');

  // ---- 1a. A save that cannot be read must be quarantined, not destroyed ----
  {
    const CORRUPT = '{"activeTab":"grade","semesters":[{"id":"sem-x","subjects":[{"id":"s1","name":"Calculus","activit';
    const { w, d, errors, dom } = makeApp(CORRUPT);
    await sleep(300);

    const backup = w.localStorage.getItem(BACKUP_KEY);
    check('[FIX] corrupt save is quarantined under a backup key', !!backup);
    let backupRaw = null;
    try { backupRaw = JSON.parse(backup || 'null'); } catch (e) {}
    check('[FIX] quarantined copy holds the original bytes', !!backupRaw && backupRaw.raw === CORRUPT,
      backupRaw ? 'raw len ' + String(backupRaw.raw).length : 'unparseable');
    check('[FIX] quarantine records when it happened', !!(backupRaw && backupRaw.savedAt));

    const bar = d.getElementById('storage-warning');
    check('[FIX] unreadable-save warning is visible on load', visible(bar));
    check('[FIX] warning says a copy was set aside',
      /could not be read/i.test(text(bar)) && /set aside/i.test(text(bar)), text(bar).slice(0, 80));
    check('[FIX] warning names the recovery key', text(bar).indexOf(BACKUP_KEY) > -1, text(bar).slice(0, 120));
    check('[REG] app still opens on usable defaults',
      w.eval('appState.semesters[0].subjects.length') === 1 && !!d.getElementById('pass-current-pct'));
    check('[REG] no JS errors on load', errors.length === 0, errors.join(' | '));
    void dom;
  }

  // ---- 1b. A save that parses but cannot be MIGRATED is quarantined too ----
  {
    const SEED = '{"activeTab":"grade","semesters":"oops","recordsName":"My Records"}';
    const { w, d, errors } = makeApp(SEED);
    await sleep(300);

    let backup = null;
    try { backup = JSON.parse(w.localStorage.getItem(BACKUP_KEY) || 'null'); } catch (e) {}
    check('[FIX] a save that fails to MIGRATE is quarantined too, not just one that fails to parse',
      !!backup && backup.raw === SEED, w.localStorage.getItem(BACKUP_KEY) === null ? 'no backup' : 'backup mismatch');
    const bar = d.getElementById('storage-warning');
    check('[FIX] warning names the recovery key when migration fails',
      text(bar).indexOf(BACKUP_KEY) > -1, text(bar).slice(0, 110));
    fn(w, 'addWorkspaceSubject')();
    await sleep(60);
    let kept = null;
    try { kept = JSON.parse(w.localStorage.getItem(BACKUP_KEY) || 'null'); } catch (e) {}
    check('[FIX] migrated-failure save survives a later overwrite', !!kept && kept.raw === SEED);
    check('[REG] no JS errors in the migration-failure path', errors.length === 0, errors.join(' | '));
  }

  // ---- 1c. The one-way semester fold must keep a pre-merge copy ----
  {
    const SEED = JSON.stringify({
      activeTab: 'grade',
      semesters: [
        { id: 'sem-A', name: 'First Semester', subjects: [{ id: 'a1', name: 'Calculus', weights: { activities: 30, quizzes: 30, exams: 40 }, activities: [], quizzes: [], exams: [], customCategories: [] }] },
        { id: 'sem-B', name: 'Second Semester', subjects: [{ id: 'b1', name: 'Physics', weights: { activities: 30, quizzes: 30, exams: 40 }, activities: [], quizzes: [], exams: [], customCategories: [] }] }
      ]
    });
    const { w, d } = makeApp(SEED);
    await sleep(300);

    let pre = null;
    try { pre = JSON.parse(w.localStorage.getItem(PREFOLD_KEY) || 'null'); } catch (e) {}
    check('[FIX] pre-merge copy of a multi-semester save is kept', !!pre && pre.raw === SEED,
      w.localStorage.getItem(PREFOLD_KEY) === null ? 'no copy' : 'copy mismatch');
    check('[FIX] the pre-merge copy still contains both semester names',
      !!pre && pre.raw.indexOf('First Semester') > -1 && pre.raw.indexOf('Second Semester') > -1);
    const bar = d.getElementById('storage-warning');
    check('[FIX] the merge is announced instead of silent',
      /merged/i.test(text(bar)) && text(bar).indexOf(PREFOLD_KEY) > -1, text(bar).slice(0, 110));
    check('[REG] fold itself still merges subjects into one list (product behaviour kept)',
      w.eval('appState.semesters.length') === 1 && w.eval('appState.semesters[0].subjects.length') === 2,
      w.eval('appState.semesters.map(s => s.subjects.length)').join(','));
  }

  // ---- 1d. Failed writes must be loud, and must never fake success ----
  {
    const { w, d, errors } = makeApp(undefined);
    await sleep(300);

    const bar = d.getElementById('storage-warning');
    check('[REG] warning bar hidden while storage is healthy', visible(bar) === false);

    const restore = breakWrites(w);
    fn(w, 'addWorkspaceSubject')();
    await sleep(60);

    check('[FIX] a failed save reveals the warning bar', visible(bar));
    check('[FIX] warning says work is not being saved', /not being saved/i.test(text(bar)), text(bar).slice(0, 90));
    check('[FIX] toast no longer claims a bare success',
      /nothing was saved/i.test(text(d.getElementById('toast-message'))), text(d.getElementById('toast-message')));
    check('[FIX] toast icon switches to a warning',
      cls(d.getElementById('toast-icon')).indexOf('triangle-exclamation') > -1, cls(d.getElementById('toast-icon')));
    check('[FIX] saveState() reports the failure', w.saveState() === false);

    restore();
    w.saveState();
    await sleep(30);
    check('[FIX] bar clears once saving works again', visible(bar) === false);
    fn(w, 'showToast')('Saved again');
    await sleep(20);
    check('[REG] later toasts are back to success styling',
      cls(d.getElementById('toast-icon')).indexOf('check-circle') > -1 &&
      text(d.getElementById('toast-message')) === 'Saved again',
      cls(d.getElementById('toast-icon')) + ' | ' + text(d.getElementById('toast-message')));
    check('[REG] no JS errors in the write-failure path', errors.length === 0, errors.join(' | '));
  }

  // ---- 1e. The warning must not claim a copy was kept when none was kept ----
  {
    const { w, d } = makeApp('{"semesters":"oops"}');
    await sleep(300);
    const bar = d.getElementById('storage-warning');
    breakWrites(w); // storage refuses writes, so no quarantine can land
    fn(w, 'addWorkspaceSubject')();
    await sleep(60);
    check('[FIX] warning does not claim a copy was kept when none was kept',
      !/set aside under/.test(text(bar)), text(bar).slice(0, 110));
    check('[FIX] it degrades to the honest write-failure notice',
      /not being saved/i.test(text(bar)), text(bar).slice(0, 90));
  }

  // ---- 1f. Dismissal is sticky; a more severe problem re-arms it ----
  {
    const { w, d } = makeApp('{"broken":');
    await sleep(300);
    const bar = d.getElementById('storage-warning');
    check('[FIX] read-warning shown before dismissal', visible(bar));
    const dismiss = fn(w, 'dismissStorageWarning');
    if (dismiss) dismiss();
    await sleep(20);
    check('[FIX] dismiss hides the bar', visible(bar) === false);
    breakWrites(w);
    fn(w, 'addWorkspaceSubject')();
    await sleep(60);
    check('[FIX] a worse problem re-arms the dismissed bar', visible(bar));
    check('[FIX] re-armed bar escalates the message', /not being saved/i.test(text(bar)), text(bar).slice(0, 90));
  }

  // ---- 1g. In-memory state and persisted state must not drift ----
  {
    const { w, d, errors } = makeApp(undefined);
    await sleep(300);
    const persisted = () => JSON.parse(w.localStorage.getItem(STORAGE_KEY)).passing;

    w.selectPassingCategory('exams');
    await sleep(50);
    check('[FIX] persisted targetItemId matches memory after a category switch',
      persisted().targetItemId === w.eval('appState.passing.targetItemId'),
      `persisted=${JSON.stringify(persisted().targetItemId)} memory=${JSON.stringify(w.eval('appState.passing.targetItemId'))}`);

    fn(w, 'addWorkspaceSubject')(); // a sibling must survive the delete
    await sleep(50);
    const ids = w.eval('appState.semesters[0].subjects.map(s => s.id)');
    fn(w, 'onPassingTargetChange')('subject', ids[0]);
    await sleep(30);
    w.removeSubject(ids[0]);
    await sleep(60);
    const after = persisted();
    const validIds = w.eval('appState.semesters[0].subjects.map(s => s.id)');
    check('[FIX] persisted target subject is valid after deleting it',
      validIds.indexOf(after.targetSubjectId) > -1,
      `persisted=${after.targetSubjectId} valid=${JSON.stringify(validIds)}`);
    check('[REG] grade calculator still renders every subject card',
      d.querySelectorAll('.sub-card').length === w.eval('appState.semesters[0].subjects.length'),
      d.querySelectorAll('.sub-card').length);
    check('[REG] no JS errors in the drift path', errors.length === 0, errors.join(' | '));
  }

  // ---- 1h. Core calculation regressions ----
  {
    const { w, d, errors } = makeApp(undefined);
    await sleep(300);
    const fire = (el, type = 'input') => el.dispatchEvent(new w.Event(type, { bubbles: true }));

    check('[REG] 4 threshold cards render', d.getElementById('passing-cards-container').children.length === 4);
    check('[REG] GWA defaults to 3 subjects', w.eval('appState.gwa.subjects.length') === 3);

    const ps = d.getElementById('pass-score'), pt = d.getElementById('pass-total');
    ps.value = '38'; fire(ps); pt.value = '50'; fire(pt);
    await sleep(30);
    check('[REG] percentage math 38/50', text(d.getElementById('pass-current-pct')) === '76.00%',
      text(d.getElementById('pass-current-pct')));
    check('[REG] 70% threshold marked PASSED', /PASSED/.test(text(d.getElementById('passing-cards-container').children[1])));
    check('[REG] 80% threshold marked FAILED', /FAILED/.test(text(d.getElementById('passing-cards-container').children[2])));

    fn(w, 'selectPassingCategory')('exams');
    fn(w, 'onPassingTargetChange')('item', '__new__');
    ps.value = '48'; fire(ps); pt.value = '60'; fire(pt);
    await sleep(30);
    fn(w, 'savePassingScoreToGrade')();
    await sleep(60);
    const exams = w.eval('appState.semesters[0].subjects[0].exams');
    check('[REG] new exam created from the score calculator', exams.length === 2, JSON.stringify(exams));
    check('[REG] saved exam carries the score', !!(exams[1] && exams[1].score === 48 && exams[1].total === 60));
    fn(w, 'savePassingScoreToGrade')();
    await sleep(50);
    check('[REG] saving twice updates instead of duplicating',
      w.eval('appState.semesters[0].subjects[0].exams.length') === 2);

    const s0 = w.eval('appState.semesters[0].subjects[0].id');
    check('[REG] subject grade filled on first paint',
      /%$/.test(text(d.getElementById('sub-final-' + s0))), text(d.getElementById('sub-final-' + s0)));
    check('[REG] numerical rating filled on first paint',
      text(d.getElementById('sub-rating-' + s0)) !== '–', text(d.getElementById('sub-rating-' + s0)));

    fn(w, 'createFolder')('Sem 1 2026');
    await sleep(30);
    const folderId = w.eval('appState.folders[0].id');
    fn(w, 'saveSubjectInto')(s0, folderId);
    await sleep(40);
    check('[REG] folder stores a fresh-id copy',
      w.eval('appState.folders[0].subjects[0].id') !== s0 && w.eval('appState.folders[0].subjects.length') === 1);
    fn(w, 'openFolder')(folderId);
    await sleep(80);
    check('[REG] folder view renders', d.getElementById('folder-view').innerHTML.length > 0);
    const savedId = w.eval('appState.folders[0].subjects[0].id');
    check('[REG] folder stats box populated', /Cumulative/.test(text(d.getElementById('folder-stats'))));
    check('[REG] folder subject grade filled in',
      /%$/.test(text(d.getElementById('sub-final-' + savedId))), text(d.getElementById('sub-final-' + savedId)));

    fn(w, 'updateSubjectName')(s0, '<img src=x onerror=window.__pwned=1>');
    fn(w, 'renderSemesters')();
    await sleep(40);
    check('[REG] user text is escaped (no injection)',
      w.__pwned === undefined && d.querySelectorAll('#semesters-container img').length === 0);

    const g = w.eval('appState.gwa.subjects.map(s => s.id)');
    fn(w, 'updateGwaSubject')(g[0], 'grade', '1.25');
    fn(w, 'updateGwaSubject')(g[1], 'grade', '1.50');
    fn(w, 'updateGwaSubject')(g[2], 'grade', '2.00');
    await sleep(40);
    check('[REG] GWA unit-weighted average over 1.00-5.00 ratings',
      text(d.getElementById('gwa-result-value')) === '1.58', text(d.getElementById('gwa-result-value')));
    check('[REG] GWA standing badge', /Distinction|Standing/.test(text(d.getElementById('gwa-standing-badge'))),
      text(d.getElementById('gwa-standing-badge')));
    // The GWA accepts the 1.00-5.00 scale only — an off-scale grade is ignored, never averaged in
    fn(w, 'updateGwaSubject')(g[2], 'grade', '90');
    await sleep(30);
    check('[REG] off-scale grade is ignored in the GWA',
      text(d.getElementById('gwa-result-value')) === '1.38', text(d.getElementById('gwa-result-value')));
    check('[REG] no JS errors across all flow checks', errors.length === 0, errors.join(' | '));
  }
  sectionEnd();

  // =====================================================================
  // PART 2 — Grade calculator, Academic Records, folder flows
  // =====================================================================
  sectionStart('Part 2: grade calculator, academic records, folders');
  {
    const app = makeApp(undefined);
    const w = app.w, d = app.d, getState = app.getState;
    const errors = app.errors;
    await sleep(200);
    const txt = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
    const fire = (el, type) => el.dispatchEvent(new w.Event(type, { bubbles: true }));

    check('no JS errors on load', errors.length === 0, errors.join(' | '));

    // ---- [Unit] [Subject Grade] [Numerical Rating] in one row ----
    w.switchTab('grade');
    const gradeSec = d.getElementById('section-grade');
    w.setAllSections(true);
    const sub0 = getState().semesters[0].subjects[0];
    const gradeEl = d.getElementById('sub-final-' + sub0.id);
    const ratingCell = d.getElementById('sub-rating-' + sub0.id);
    const unitsInput = gradeSec.querySelector('input[oninput*="updateSubjectUnits"]');
    check('units input present', !!unitsInput);
    check('units default to 3', unitsInput && unitsInput.value === '3', unitsInput && unitsInput.value);
    const cluster = gradeEl.parentElement.parentElement; // the right-hand cluster
    check('grade + rating + units live in the same row',
      !!unitsInput && !!ratingCell &&
      unitsInput.parentElement.parentElement === cluster &&
      ratingCell.parentElement.parentElement === cluster,
      [unitsInput && unitsInput.parentElement.parentElement.className, cluster && cluster.className].join(' | '));
    check('cluster holds exactly one row of cells (unit, grade, rating, buttons)',
      cluster.children.length >= 3 && [...cluster.children].some(c => c.contains(unitsInput)) &&
      [...cluster.children].filter(c => c.contains(gradeEl)).length === 1);
    check('unit value uses the subject-grade color (brand, follows accent)',
      unitsInput.className.includes('text-brand-600') && unitsInput.className.includes('dark:text-brand-300'),
      unitsInput.className);
    check('grade value uses brand color', gradeEl.className.includes('text-brand-600'), gradeEl.className);
    check('numerical rating uses brand color', ratingCell.className.includes('text-brand-600'), ratingCell.className);
    check('labelled Subject Grade + Numerical Rating cells',
      /Subject Grade/.test(txt(gradeEl.parentElement)) && /Numerical Rating/.test(txt(ratingCell.parentElement)),
      txt(gradeEl.parentElement) + ' || ' + txt(ratingCell.parentElement));
    check('no stacked Units row left over',
      !/Units<\/span>/.test(gradeSec.innerHTML) && !/mt-1 sm:justify-end/.test(gradeSec.innerHTML));

    // rating behaviour still intact
    w.eval(`appState.semesters[0].subjects[0].weights = {activities:100, quizzes:0, exams:0}; saveState(); renderSemesters();`);
    const wsScore = gradeSec.querySelector('input[title="Score"]');
    wsScore.value = '87.88'; fire(wsScore, 'input');
    const wsTotal = gradeSec.querySelector('input[title="Total Items"]');
    wsTotal.value = '100'; fire(wsTotal, 'input');
    check('grade computed from scores (87.88%)', txt(d.getElementById('sub-final-' + sub0.id)) === '87.88%',
      txt(d.getElementById('sub-final-' + sub0.id)));
    check('rating converts 87.88% -> 1.75', txt(d.getElementById('sub-rating-' + sub0.id)) === '1.75',
      txt(d.getElementById('sub-rating-' + sub0.id)));
    unitsInput.value = '4';
    fire(unitsInput, 'input');
    check('units persist on change', getState().semesters[0].subjects[0].units === 4);
    unitsInput.value = '3';
    fire(unitsInput, 'input');

    // ---- editable folder name also changes the sidebar entry ----
    w.switchTab('years');
    const yearsSec = d.getElementById('section-years');
    const grid = d.getElementById('years-grid');
    check('page title stays static Academic Records', txt(yearsSec.querySelector('h2')) === 'Academic Records');
    const recButtons = [...yearsSec.querySelectorAll('button')].map(b => txt(b));
    check('Academic Records header has NO Add Subject button',
      !recButtons.some(t => /^Add Subject$/.test(t)), recButtons.join(','));
    check('Academic Records header still offers New Folder',
      recButtons.some(t => /New Folder/.test(t)), recButtons.join(','));
    check('addSubjectFromRecords is gone from the app',
      !/addSubjectFromRecords/.test(html), 'still referenced');
    check('editable name is on the main folder row inside the grid',
      !!d.getElementById('records-name') && grid.contains(d.getElementById('records-name')));
    w.renameRecords('My Records');
    check('main folder name saved to state', getState().recordsName === 'My Records');
    check('sidebar section label follows rename', txt(d.getElementById('nav-records-label')) === 'My Records',
      txt(d.getElementById('nav-records-label')));
    check('sidebar nav entry (arrowed item) follows rename',
      txt(d.getElementById('nav-years-label')) === 'My Records', txt(d.getElementById('nav-years-label')));
    w.switchTab('grade'); w.switchTab('years');
    check('main folder input keeps renamed value', d.getElementById('records-name').value === 'My Records');

    // ---- "0 subj" -> "0 Subjects" ----
    w.openNewFolderModal();
    w.confirmNewFolder(); // folder 1 (empty)
    const sidebarText = txt(d.getElementById('sidebar-folders'));
    check('sidebar shows full "0 Subjects" sentence', /0 Subjects/.test(sidebarText), sidebarText);
    check('sidebar no longer uses the "subj" abbreviation', !/\b0 subj\b/.test(sidebarText), sidebarText);
    check('first folder created as folder 1', getState().folders[0].name === 'folder 1');

    w.openNewFolderModal();
    d.getElementById('new-folder-name').value = 'Physics';
    w.confirmNewFolder();
    check('custom folder name accepted', getState().folders.map(f => f.name).join(',') === 'folder 1,Physics',
      getState().folders.map(f => f.name).join(','));

    // ---- Save Subject flow (themed dropdowns) ----
    w.switchTab('grade');
    w.addWorkspaceSubject();
    w.requestSaveSubject();
    const modal = d.getElementById('save-subject-modal');
    const folderSel = d.getElementById('save-folder-select');
    check('save modal opens', !modal.classList.contains('hidden'));
    check('subject picker uses themed custom dropdown', !!d.getElementById('save-subject-select-cs'));
    check('folder picker uses themed custom dropdown', !!d.getElementById('save-folder-select-cs'));
    check('folder chooser lists folders + new-folder option', folderSel.options.length === 3,
      'options=' + folderSel.options.length);
    folderSel.value = getState().folders[0].id;
    w.confirmSaveSubject();
    let st = getState();
    check('subject saved into chosen folder', st.folders[0].subjects.length === 1);
    check('save modal closed', modal.classList.contains('hidden'));

    // ---- no "Mark as finished" inside saved subjects ----
    w.openFolder(getState().folders[0].id);
    let fv = d.getElementById('folder-view');
    const savedId = getState().folders[0].subjects[0].id;
    check('saved subject rendered as editable card', fv.querySelectorAll('.sub-card').length === 1);
    check('BUGFIX: saved subject grade computed on open (87.88%)',
      txt(d.getElementById('sub-final-' + savedId)) === '87.88%', txt(d.getElementById('sub-final-' + savedId)));
    check('saved subject shows numerical rating on open (1.75)',
      txt(d.getElementById('sub-rating-' + savedId)) === '1.75', txt(d.getElementById('sub-rating-' + savedId)));
    check('saved subject has NO mark-as-finished button',
      !fv.querySelector('[aria-label="Toggle finished"]') && !/Mark as finished/.test(fv.innerHTML));
    check('saved subject has no Finished badge', !/Finished/.test(txt(fv)), txt(fv).slice(0, 120));
    check('saved subject still has units + grade + rating row',
      !!fv.querySelector('input[oninput*="updateSubjectUnits"]') &&
      !!d.getElementById('sub-final-' + savedId) && !!d.getElementById('sub-rating-' + savedId));
    const folderStats = d.getElementById('folder-stats');
    check('folder stats computed on open', /GWA1\.75/.test(txt(folderStats)), txt(folderStats));

    w.switchTab('grade');
    check('workspace subject still has mark-as-finished',
      !!gradeSec.querySelector('[aria-label="Toggle finished"]'));

    w.openFolder(getState().folders[0].id);
    fv = d.getElementById('folder-view');
    const scoreInput = fv.querySelector('input[title="Score"]');
    scoreInput.value = '90'; fire(scoreInput, 'input');
    check('score edit persists to saved subject', getState().folders[0].subjects[0].activities[0].score === 90);
    check('grade recomputes after edit (90.00%)', txt(d.getElementById('sub-final-' + savedId)) === '90.00%',
      txt(d.getElementById('sub-final-' + savedId)));
    check('rating recomputes after edit (1.50)', txt(d.getElementById('sub-rating-' + savedId)) === '1.50',
      txt(d.getElementById('sub-rating-' + savedId)));
    w.removeSubject(savedId);
    check('subject removable from folder', getState().folders[0].subjects.length === 0);

    // ---- Mark as finished auto-hides (workspace) ----
    w.switchTab('grade');
    w.addWorkspaceSubject();
    const wsId = getState().semesters[0].subjects[getState().semesters[0].subjects.length - 1].id;
    w.toggleSubjectDone(wsId);
    st = getState();
    check('marking finished auto-enables hiding',
      getState().semesters[0].subjects.find(s => s.id === wsId).done === true && st.hideDone === true);
    const totalBeforeHide = getState().semesters[0].subjects.length;
    check('finished subject immediately hidden (all but the finished one)',
      gradeSec.querySelectorAll('.sub-card').length === totalBeforeHide - 1,
      'cards=' + gradeSec.querySelectorAll('.sub-card').length + ' of ' + totalBeforeHide);
    w.toggleHideDone(); // show again
    check('Show finished reveals it', /Finished/.test(txt(gradeSec)));
    w.toggleHideDone();

    // ---- Folder GWA maths ----
    check('folder GWA is unit-weighted over ratings',
      w.eval(`folderGwaOf([
        {units:3, weights:{activities:100,quizzes:0,exams:0}, customCategories:[], activities:[{id:'ga',name:'A',score:100,total:100}], quizzes:[], exams:[]},
        {units:1, weights:{activities:100,quizzes:0,exams:0}, customCategories:[], activities:[{id:'gb',name:'B',score:0,total:100}], quizzes:[], exams:[]}
      ])`) === 2);

    // ---- Score Calculator integration ----
    w.switchTab('passing');
    d.getElementById('pass-score').value = '8';
    d.getElementById('pass-total').value = '10';
    w.calculatePassing();
    check('score calculator computes 80.00%', d.getElementById('pass-current-pct').textContent === '80.00%');
    w.selectPassingCategory('activities');
    w.savePassingScoreToGrade();
    check('score saved into a subject item', JSON.stringify(getState()).includes('"score":8'));

    // ---- Migration ----
    const legacy = {
      activeTab: 'passing', currentYearName: 'AY 2024-2025', open: {}, activeFolderId: '',
      years: [{
        id: 'year-old', name: 'AY 2024-2025', savedAt: '2025-06-01T00:00:00.000Z',
        semesters: [{ id: 'sem-old', name: 'Semester 1', subjects: [{ id: 'subj-old', name: 'Legacy', weights: { activities: 40, quizzes: 30, exams: 30 }, customCategories: [], activities: [], quizzes: [], exams: [] }] }],
        gwa: { useUnits: true, subjects: [] }
      }],
      ui: { darkMode: true, accent: 'midnight', themeV: 2, scale: 'default', density: 'comfortable' },
      passing: { score: 0, total: 0, customPct: 75, targetSemesterId: '', targetSubjectId: '', targetCategory: 'activities', targetItemId: '' },
      semesters: [{ id: 'sem-1', name: 'Semester 1', subjects: [{ id: 's1', name: 'A', weights: { activities: 30, quizzes: 30, exams: 40 }, customCategories: [], activities: [], quizzes: [], exams: [] }] }],
      gwa: { useUnits: true, subjects: [] }
    };
    w.localStorage.setItem(STORAGE_KEY, JSON.stringify(legacy));
    const migrated = w.eval('loadState()');
    check('migration: legacy years became folders', migrated.folders.length === 1);
    check('migration: records name defaults to Academic Records', migrated.recordsName === 'Academic Records');
    check('migration: units 3 + done false added', migrated.semesters[0].subjects.every(s => s.units === 3 && s.done === false));
    check('no JS errors overall', errors.length === 0, errors.join(' | '));
  }
  sectionEnd();

  // =====================================================================
  // PART 3 — Folder editing, hide-finished, sidebar wording
  // =====================================================================
  sectionStart('Part 3: folder editing, hide-finished, sidebar wording');
  {
    const app = makeApp(undefined);
    const w = app.w, d = app.d, getState = app.getState;
    const errors = app.errors;
    await sleep(200);
    const txt = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');
    const fire = (el, t) => el.dispatchEvent(new w.Event(t, { bubbles: true }));

    // legacy features that predate the rollback must still work
    w.switchTab('grade');
    const gradeSec = d.getElementById('section-grade');
    check('grade row has Add Subject / Add Category / Save Subject',
      ['Add Subject', 'Add Category', 'Save Subject'].every(t => [...gradeSec.querySelectorAll('button')].some(b => txt(b) === t)));

    const semId = w.eval('primarySemester().id');
    w.addCategoryFromSemester(semId);
    check('Add Category adds a custom category', getState().semesters[0].subjects[0].customCategories.length === 1);

    w.setAllSections(true);
    check('expand-all keeps subject cards', gradeSec.querySelectorAll('.sub-card').length >= 1);
    w.setAllSections(false);
    check('collapse-all keeps subject cards', gradeSec.querySelectorAll('.sub-card').length >= 1);
    w.setAllSections(true);

    // save a subject into a folder, then edit it inside the folder
    w.openNewFolderModal(); w.confirmNewFolder();
    w.requestSaveSubject(); // 1 subject + 1 folder -> direct save, no modal
    check('direct save path (1 subject + 1 folder)', getState().folders[0].subjects.length === 1 &&
      d.getElementById('save-subject-modal').classList.contains('hidden'));
    w.openFolder(getState().folders[0].id);
    const fv = d.getElementById('folder-view');
    const savedId = getState().folders[0].subjects[0].id;
    const nameInput = d.getElementById('sub-name-' + savedId);
    nameInput.value = 'Renamed In Folder';
    fire(nameInput, 'input');
    check('rename saved subject persists to folder', getState().folders[0].subjects[0].name === 'Renamed In Folder');
    check('workspace copy untouched', getState().semesters[0].subjects.every(s => s.name !== 'Renamed In Folder'));
    const score = fv.querySelector('input[title="Score"]');
    score.value = '9'; fire(score, 'input');
    const total = fv.querySelector('input[title="Total Items"]');
    total.value = '10'; fire(total, 'input');
    check('folder score edit persists', getState().folders[0].subjects[0].activities[0].score === 9);
    check('folder grade recomputes (27.00%)', txt(d.getElementById('sub-final-' + savedId)) === '27.00%',
      txt(d.getElementById('sub-final-' + savedId)));
    const addBtn = [...fv.querySelectorAll('button')].find(b => /^Add Activity$/.test(txt(b)));
    addBtn.click();
    check('add item inside folder', getState().folders[0].subjects[0].activities.length === 3);
    check('empty-folder note works after delete', (() => {
      w.removeSubject(savedId);
      return /No saved subjects in this folder yet/.test(txt(d.getElementById('folder-view')));
    })());

    // hide-finished + sidebar wording
    w.switchTab('grade');
    w.addWorkspaceSubject();
    const last = getState().semesters[0].subjects.slice(-1)[0].id;
    w.toggleSubjectDone(last);
    check('mark finished auto-hides', getState().hideDone === true &&
      gradeSec.querySelectorAll('.sub-card').length === getState().semesters[0].subjects.length - 1);
    w.toggleHideDone();
    check('show finished reveals it', /Finished/.test(txt(gradeSec)));
    w.toggleHideDone();

    w.switchTab('years');
    const side = txt(d.getElementById('sidebar-folders'));
    check('sidebar wording "N Subject(s)"', /1 Subject\b/.test(side) || /0 Subjects/.test(side), side);

    // extra guard: a JS error anywhere in this section fails the run
    check('no JS errors in folder flows', errors.length === 0, errors.join(' | '));
  }
  sectionEnd();

  // =====================================================================
  // REPORT
  // =====================================================================
  console.log(notes.join('\n'));
  if (failures.length) console.log('\n' + failures.join('\n'));

  console.log('\n' + '-'.repeat(64));
  let tp = 0, tf = 0;
  sections.forEach(s => {
    tp += s.passed; tf += s.failed;
    console.log(`${s.failed ? 'x' : '+'} ${s.name.padEnd(52)} ${String(s.passed).padStart(3)} passed  ${s.failed} failed`);
  });
  console.log('-'.repeat(64));
  console.log(`TOTAL: ${tp} passed, ${tf} failed`);

  if (tf) process.exit(1);
  console.log('\nALL CHECKS PASSED');
})().catch(e => { console.error('SUITE CRASH:', e); process.exit(2); });
