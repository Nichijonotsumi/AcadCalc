/**
 * AcadCalc input-limit acceptance suite — one file, one command.
 *
 *   npm run test:limits                 # tests the repo's index.html
 *   node tests/limits-check.js <file>   # test any other copy
 *
 * Pins the per-field maximums and the GWA grade scale:
 *   Score Calculator : total ≤ 300, custom target ≤ 100, score ≤ total (≤ 300 while total is 0)
 *   Grade Calculator : units ≤ 4, weight ≤ 70, item score/total ≤ 300
 *   GWA Calculator   : units ≤ 4, final grade on 1.00–5.00 in 0.25 steps only
 *
 * Two rules hold across all of them and are checked here:
 *   1. typing over a cap snaps the field back to the maximum and toasts
 *   2. a value already saved keeps its old value until it is edited — no clamping on load
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const APP = process.argv[2] || path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(APP, 'utf8');
const STORAGE_KEY = 'acadcalc_state_v3';

const notes = [];
const failures = [];
function check(name, cond, extra) {
  if (cond) notes.push('PASS  ' + name);
  else failures.push('FAIL  ' + name + (extra !== undefined && extra !== '' ? `  [${extra}]` : ''));
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
const text = el => (el ? el.textContent.replace(/\s+/g, ' ').trim() : '');

function makeApp(seed) {
  const vc = new VirtualConsole();
  const errors = [];
  vc.on('jsdomError', e => {
    const m = String((e && e.message) || e);
    if (/Not implemented/.test(m)) return;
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
    w: dom.window,
    d: dom.window.document,
    errors,
    state: () => JSON.parse(dom.window.localStorage.getItem(STORAGE_KEY))
  };
}

// type into a field the way a user does: set the value, then fire its input handler
function type(w, el, value) {
  el.value = String(value);
  el.dispatchEvent(new w.Event('input', { bubbles: true }));
}

const toast = d => text(d.getElementById('toast-message'));

function report() {
  console.log('\n' + notes.length + ' passed, ' + failures.length + ' failed');
  if (failures.length) {
    failures.forEach(f => console.log(f));
    console.log('LIMITS CHECK FAILED');
    return 1;
  }
  console.log('LIMITS CHECK PASSED');
  return 0;
}

(async () => {
  // ---------------- A. Score Calculator ----------------
  console.log('--- Score Calculator ---');
  {
    const { w, d, errors, state } = makeApp();
    await sleep(250);
    w.switchTab('passing');
    const score = d.getElementById('pass-score');
    const total = d.getElementById('pass-total');
    const custom = d.getElementById('pass-custom-pct');

    check('A: score/total inputs carry a 300 max attribute',
      score.getAttribute('max') === '300' && total.getAttribute('max') === '300',
      score.getAttribute('max') + '/' + total.getAttribute('max'));

    type(w, total, 301);
    await sleep(20);
    check('A: total items capped at 300', total.value === '300' && state().passing.total === 300,
      'field=' + total.value + ' state=' + state().passing.total);
    check('A: capping the total toasts', /capped at 300/i.test(toast(d)), toast(d));

    type(w, custom, 150);
    await sleep(20);
    check('A: custom target capped at 100', custom.value === '100' && state().passing.customPct === 100,
      'field=' + custom.value + ' state=' + state().passing.customPct);

    // total back to 0: the score may then go up to the 300 cap
    type(w, total, 0);
    type(w, score, 500);
    await sleep(20);
    check('A: score capped at 300 while the total is 0',
      score.value === '300' && state().passing.score === 300,
      'field=' + score.value + ' state=' + state().passing.score);

    type(w, score, 250);
    await sleep(20);
    check('A: score below the 300 cap is untouched', score.value === '250' && state().passing.score === 250,
      score.value);

    // score may not exceed the total
    type(w, total, 10);
    type(w, score, 40);
    await sleep(20);
    check('A: score capped at the total items', score.value === '10' && state().passing.score === 10,
      'field=' + score.value + ' state=' + state().passing.score);

    // lowering the total below the score drops the score to match
    type(w, total, 20);
    type(w, score, 20);
    await sleep(20);
    type(w, total, 5);
    await sleep(20);
    check('A: lowering the total drops the score to match',
      total.value === '5' && score.value === '5' && state().passing.score === 5,
      'total=' + total.value + ' score=' + score.value + ' state=' + state().passing.score);

    check('A: two thresholds + custom card still render',
      d.getElementById('passing-cards-container').children.length === 4);
    check('A: no JS errors in the score calculator path', errors.length === 0, errors.join(' | '));
  }

  // ---------------- B. Grade Calculator ----------------
  console.log('--- Grade Calculator ---');
  {
    const { w, d, errors, state } = makeApp();
    await sleep(250);
    w.switchTab('grade');
    const subId = state().semesters[0].subjects[0].id;
    const subject = () => state().semesters[0].subjects.find(s => s.id === subId);

    const unitsInput = d.querySelector('input[oninput*="updateSubjectUnits"]');
    check('B: units input carries a 4 max attribute', unitsInput.getAttribute('max') === '4',
      unitsInput.getAttribute('max'));
    type(w, unitsInput, 5);
    await sleep(20);
    check('B: units capped at 4',
      unitsInput.value === '4' && subject().units === 4, 'field=' + unitsInput.value + ' state=' + subject().units);
    check('B: capping units toasts', /capped at 4/i.test(toast(d)), toast(d));
    type(w, unitsInput, 3);
    await sleep(20);
    check('B: units below the cap accepted as typed', unitsInput.value === '3' && subject().units === 3);

    w.addCategoryFromSemester(w.eval('primarySemester().id'));
    await sleep(30);
    const cat = () => state().semesters[0].subjects[0].customCategories[0];
    const weightInputs = () => [...d.querySelectorAll('input[oninput*="updateSubjectWeight"]')];
    check('B: weight inputs carry a 70 max attribute',
      weightInputs().length === 4 && weightInputs().every(i => i.getAttribute('max') === '70'),
      weightInputs().map(i => i.getAttribute('max')).join(','));

    for (const [idx, label] of [[0, 'activities'], [1, 'quizzes'], [2, 'exams']]) {
      type(w, weightInputs()[idx], 80);
    }
    await sleep(30);
    type(w, weightInputs()[3], 80); // the added custom category
    await sleep(30);
    const s = subject();
    check('B: activity/quiz/exam weights capped at 70',
      s.weights.activities === 70 && s.weights.quizzes === 70 && s.weights.exams === 70,
      JSON.stringify(s.weights));
    check('B: custom category weight capped at 70', cat().weight === 70, String(cat().weight));
    check('B: capped weight field snaps back to 70', weightInputs()[0].value === '70', weightInputs()[0].value);

    // one more item in each built-in category, plus a named custom category with an item
    const catId = cat().id;
    w.renameCustomCategory(subId, catId, 'Recitation');
    await sleep(30);
    ['activities', 'quizzes', 'exams'].forEach(c => w.addAssessmentItem(subId, c));
    w.addAssessmentItem(subId, catId);
    await sleep(80);

    const items = () => {
      const s2 = subject();
      const custom = (s2.customCategories[0] || {}).items || [];
      return [...s2.activities, ...s2.quizzes, ...s2.exams, ...custom];
    };
    check('B: item added to each built-in category and to the custom one',
      subject().activities.length === 3 && subject().quizzes.length === 3 &&
      subject().exams.length === 2 && (cat().items || []).length === 1,
      JSON.stringify({ a: subject().activities.length, q: subject().quizzes.length, e: subject().exams.length, c: (cat().items || []).length }));

    const scoreInputs = [...d.querySelectorAll('input[oninput*="updateAssessmentItem"][title="Score"]')];
    const totalInputs = [...d.querySelectorAll('input[oninput*="updateAssessmentItem"][title="Total Items"]')];
    check('B: every item has a score and a total field, each capped at 300 in the markup',
      scoreInputs.length === items().length && totalInputs.length === items().length &&
      scoreInputs.concat(totalInputs).every(i => i.getAttribute('max') === '300'),
      scoreInputs.length + '/' + totalInputs.length + ' items=' + items().length);

    for (const el of scoreInputs) type(w, el, 301);
    for (const el of totalInputs) type(w, el, 301);
    await sleep(80);
    const over = items().filter(i => i.score > 300 || i.total > 300);
    check('B: score and total capped at 300 for every item', over.length === 0, JSON.stringify(over));
    check('B: all ' + items().length + ' items sit at the 300 cap',
      items().length > 0 && items().every(i => i.score === 300 && i.total === 300), JSON.stringify(items()));
    check('B: capping an item toasts', /capped at 300/i.test(toast(d)), toast(d));

    type(w, scoreInputs[0], 295);
    await sleep(20);
    check('B: item score below the cap accepted as typed', items()[0].score === 295, JSON.stringify(items()[0]));

    check('B: no JS errors in the grade calculator path', errors.length === 0, errors.join(' | '));
  }

  // ---------------- C. GWA Calculator ----------------
  console.log('--- GWA Calculator ---');
  {
    const { w, d, errors, state } = makeApp();
    await sleep(250);
    w.switchTab('years');
    w.switchTab('gwa');
    await sleep(30);
    const gradeInputs = () => [...d.querySelectorAll('#gwa-subjects-container input')]
      .filter(i => (i.getAttribute('oninput') || '').includes("'grade'"));
    const unitInputs = () => [...d.querySelectorAll('#gwa-subjects-container input')]
      .filter(i => (i.getAttribute('oninput') || '').includes("'units'"));
    const result = () => text(d.getElementById('gwa-result-value'));
    const counted = () => text(d.getElementById('gwa-counted-subjects'));

    check('C: three grade fields rendered', gradeInputs().length === 3, String(gradeInputs().length));
    check('C: grade field advertises the scale',
      gradeInputs()[0].getAttribute('min') === '1' && gradeInputs()[0].getAttribute('max') === '5' &&
      gradeInputs()[0].getAttribute('step') === '0.25',
      [gradeInputs()[0].getAttribute('min'), gradeInputs()[0].getAttribute('max'), gradeInputs()[0].getAttribute('step')].join('/'));
    check('C: grade placeholder no longer offers a percentage',
      gradeInputs()[0].getAttribute('placeholder') === '1.50', gradeInputs()[0].getAttribute('placeholder'));

    check('C: units input carries a 4 max attribute', unitInputs()[0].getAttribute('max') === '4');
    type(w, unitInputs()[0], 5);
    await sleep(20);
    check('C: GWA units capped at 4',
      unitInputs()[0].value === '4' && state().gwa.subjects[0].units === 4,
      'field=' + unitInputs()[0].value + ' state=' + state().gwa.subjects[0].units);

    // accepted values, including the forms the user listed
    for (const v of ['1', '1.0', '1.00', '1.25', '4.75', '5', '5.0', '5.00']) {
      const el = gradeInputs()[0];
      type(w, el, v);
      await sleep(10);
      check(`C: "${v}" is accepted (no red state)`, !el.classList.contains('invalid-input'),
        'class=' + String(el.className));
    }

    // off-scale values: red while typing, ignored by the maths
    type(w, gradeInputs()[0], '1.2');
    type(w, gradeInputs()[1], '2.00');
    type(w, gradeInputs()[2], '3.00');
    await sleep(30);
    check('C: a 1.2 grade turns red', gradeInputs()[0].classList.contains('invalid-input'),
      String(gradeInputs()[0].className));
    check('C: a red grade is not counted', counted() === '2', 'counted=' + counted());
    check('C: GWA ignores the red grade', result() === '2.50', result());

    type(w, gradeInputs()[2], '90');
    await sleep(30);
    check('C: an old-style percentage turns red', gradeInputs()[2].classList.contains('invalid-input'),
      String(gradeInputs()[2].className));
    check('C: a percentage is not counted', counted() === '1' && result() === '2.00',
      'counted=' + counted() + ' gwa=' + result());

    // leaving an edited bad field clears it, with a toast
    gradeInputs()[0].dispatchEvent(new w.Event('focus'));
    type(w, gradeInputs()[0], '1.20');
    await sleep(20);
    gradeInputs()[0].dispatchEvent(new w.Event('blur'));
    await sleep(30);
    check('C: an edited off-scale grade is cleared on blur',
      gradeInputs()[0].value === '' && state().gwa.subjects[0].grade === '',
      'field=' + gradeInputs()[0].value + ' state=' + JSON.stringify(state().gwa.subjects[0].grade));
    check('C: clearing toasts the accepted values',
      /1\.00–5\.00/.test(toast(d)) && /0\.25 steps/.test(toast(d)), toast(d));
    check('C: the cleared field is no longer red',
      !gradeInputs()[0].classList.contains('invalid-input'), String(gradeInputs()[0].className));
    check('C: the cleared grade is out of the maths', counted() === '1' && result() === '2.00',
      'counted=' + counted() + ' gwa=' + result());

    check('C: no JS errors in the GWA path', errors.length === 0, errors.join(' | '));
  }

  // ---------------- D. Values saved before the limits existed ----------------
  console.log('--- Legacy saves ---');
  {
    const boot = makeApp();
    await sleep(250);
    const seed = JSON.parse(JSON.stringify(boot.state()));
    boot.w.close && boot.w.close();

    // an old save: percentages in the GWA, and numbers above the new caps
    seed.semesters[0].subjects[0].units = 7;
    seed.semesters[0].subjects[0].weights = { activities: 90, quizzes: 30, exams: 40 };
    seed.semesters[0].subjects[0].activities = [{ id: 'legacy-a', name: 'Legacy', score: 450, total: 500 }];
    seed.gwa.subjects[0].units = 7;
    seed.gwa.subjects[0].grade = 90;
    seed.gwa.subjects[1].grade = 1.25;
    seed.gwa.subjects = seed.gwa.subjects.slice(0, 2);

    const { w, d, errors, state } = makeApp(JSON.stringify(seed));
    await sleep(300);

    check('D: over-cap saved numbers are left alone on load',
      state().semesters[0].subjects[0].units === 7 &&
      state().semesters[0].subjects[0].weights.activities === 90 &&
      state().semesters[0].subjects[0].activities[0].total === 500 &&
      state().gwa.subjects[0].units === 7,
      JSON.stringify({ units: state().semesters[0].subjects[0].units, w: state().semesters[0].subjects[0].weights.activities, item: state().semesters[0].subjects[0].activities[0].total, gwaUnits: state().gwa.subjects[0].units }));

    w.switchTab('grade');
    w.renderSemesters();
    await sleep(60);
    check('D: a saved unit count above 4 still renders as saved',
      d.querySelector('input[oninput*="updateSubjectUnits"]').value === '7',
      d.querySelector('input[oninput*="updateSubjectUnits"]').value);
    check('D: a saved weight above 70 still renders as saved',
      [...d.querySelectorAll('input[oninput*="updateSubjectWeight"]')][0].value === '90',
      [...d.querySelectorAll('input[oninput*="updateSubjectWeight"]')][0].value);

    w.switchTab('gwa');
    await sleep(30);
    const gradeInputs = [...d.querySelectorAll('#gwa-subjects-container input')]
      .filter(i => (i.getAttribute('oninput') || '').includes("'grade'"));
    check('D: an old percentage grade shows red on open',
      gradeInputs[0].value === '90' && gradeInputs[0].classList.contains('invalid-input'),
      'value=' + gradeInputs[0].value + ' class=' + String(gradeInputs[0].className));
    check('D: the old percentage is ignored in the GWA',
      text(d.getElementById('gwa-result-value')) === '1.25' &&
      text(d.getElementById('gwa-counted-subjects')) === '1',
      'gwa=' + text(d.getElementById('gwa-result-value')) + ' counted=' + text(d.getElementById('gwa-counted-subjects')));

    gradeInputs[0].dispatchEvent(new w.Event('focus'));
    gradeInputs[0].dispatchEvent(new w.Event('blur'));
    await sleep(30);
    check('D: leaving an untouched legacy value alone keeps it (stays red, still ignored)',
      gradeInputs[0].value === '90' && state().gwa.subjects[0].grade === 90,
      'value=' + gradeInputs[0].value + ' state=' + JSON.stringify(state().gwa.subjects[0].grade));

    check('D: the percentage-scale hint is gone from the GWA tab', !/75 – 100/.test(d.body.innerHTML));
    check('D: the hint describes the 1.00–5.00 scale',
      /1\.00 – 5\.00/.test(text(d.getElementById('section-gwa'))) &&
      /percentage grades are not accepted/.test(text(d.getElementById('section-gwa'))));
    check('D: no JS errors on a legacy save', errors.length === 0, errors.join(' | '));
  }

  // ---------------- E. Folder GWA snapshot uses the same scale ----------------
  console.log('--- Folder GWA ---');
  {
    const { w } = makeApp();
    await sleep(250);
    check('E: folder GWA ignores off-scale grades',
      w.eval(`gwaOf([{grade: 90, units: 3}, {grade: 1.25, units: 3}], true)`) === 1.25);
    check('E: folder GWA returns null when no grade is on-scale',
      w.eval(`gwaOf([{grade: 90, units: 3}, {grade: 1.2, units: 3}], true)`) === null);
    check('E: folder GWA still weights on-scale grades by units',
      w.eval(`gwaOf([{grade: 1.00, units: 4}, {grade: 2.00, units: 1}], true)`) === 1.2);
  }

  process.exit(report());
})();
