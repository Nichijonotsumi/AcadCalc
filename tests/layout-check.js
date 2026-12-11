#!/usr/bin/env node
/*
 * Layout acceptance check: "Unit / Subject Grade / Numerical Rating are the same size".
 *
 * The jsdom suite (tests/harness.js) asserts cell *structure*, which cannot see a
 * size regression. jsdom has no layout engine — every getBoundingClientRect() is 0 —
 * so this check renders the page in headless Chrome, reads the real rects back out
 * of the DOM, and asserts they are equal.
 *
 *   npm run test:layout                 # checks ./index.html
 *   node tests/layout-check.js other.html
 *
 * Skips (exit 0) when no Chrome/Edge binary is available, so it never blocks a
 * machine without a browser.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.resolve(ROOT, process.argv[2] || 'index.html');
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'narrow', width: 500, height: 900 } // headless Chrome clamps below ~500px
];

function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    '/c/Program Files/Google/Chrome/Application/chrome.exe',
    '/c/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ];
  for (const c of candidates) {
    try { if (fs.statSync(c).isFile()) return c; } catch (e) { /* keep looking */ }
  }
  return null;
}

const PROBE = `
<pre id="layout-probe"></pre>
<script>
window.addEventListener('load', function () {
  setTimeout(function () {
    var lines = [];
    try { if (typeof switchTab === 'function') switchTab('grade'); } catch (e) {}
    var root = document.documentElement;
    lines.push('VIEWPORT ' + root.clientWidth + ' ' + root.scrollWidth);
    var cells = document.querySelectorAll('.sub-metric');
    lines.push('CELLS ' + cells.length);
    Array.prototype.forEach.call(cells, function (c, i) {
      var r = c.getBoundingClientRect();
      var lab = c.querySelector('.sub-metric-label');
      var val = c.querySelector('.sub-metric-value, .sub-metric-input');
      var lr = lab ? lab.getBoundingClientRect() : { width: 0 };
      var vr = val ? val.getBoundingClientRect() : { width: 0, height: 0 };
      lines.push('CELL ' + i +
        ' w=' + r.width.toFixed(2) + ' h=' + r.height.toFixed(2) +
        ' x=' + r.x.toFixed(2) + ' y=' + r.y.toFixed(2) +
        ' labelW=' + lr.width.toFixed(2) + ' labelScrollW=' + (lab ? lab.scrollWidth : 0) +
        ' valueW=' + vr.width.toFixed(2) + ' valueH=' + vr.height.toFixed(2));
    });
    document.getElementById('layout-probe').textContent = lines.join('\\n');
  }, 1500);
});
</script>
`;

function runProbe(chrome, htmlPath, vp) {
  const out = execFileSync(chrome, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--hide-scrollbars',
    '--virtual-time-budget=8000',
    '--window-size=' + vp.width + ',' + vp.height,
    '--dump-dom',
    'file:///' + htmlPath.replace(/\\/g, '/')
  ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

  const m = out.match(/<pre id="layout-probe">([\s\S]*?)<\/pre>/);
  if (!m) throw new Error('probe output not found in dumped DOM');
  const body = m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const cells = [];
  let viewport = null;
  for (const line of body.split('\n')) {
    if (line.startsWith('VIEWPORT ')) {
      const [, client, scroll] = line.split(' ');
      viewport = { client: Number(client), scroll: Number(scroll) };
    } else if (line.startsWith('CELL ')) {
      const cell = {};
      line.replace(/([A-Za-z]+)=([-\d.]+)/g, (_, k, v) => { cell[k] = Number(v); return _; });
      cells.push(cell);
    }
  }
  return { viewport, cells };
}

function main() {
  if (!fs.existsSync(SRC)) throw new Error('not found: ' + SRC);
  const chrome = findChrome();
  if (!chrome) {
    console.log('SKIP  no Chrome/Edge binary found (set CHROME_PATH to run the layout check)');
    return 0;
  }

  const src = fs.readFileSync(SRC, 'utf8');
  if (!src.includes('</body>')) throw new Error('no </body> in ' + SRC);
  const tmp = path.join(os.tmpdir(), 'acadcalc-layout-probe-' + process.pid + '.html');
  fs.writeFileSync(tmp, src.replace('</body>', PROBE + '\n</body>'), 'utf8');

  const failures = [];
  let checks = 0;
  const check = (name, cond, detail) => {
    checks++;
    if (cond) console.log('PASS  ' + name);
    else { console.log('FAIL  ' + name + (detail ? '  [' + detail + ']' : '')); failures.push(name); }
  };

  try {
    for (const vp of VIEWPORTS) {
      const { viewport, cells } = runProbe(chrome, tmp, vp);
      const tag = vp.name + ' (' + (viewport ? viewport.client : '?') + 'px)';
      check(tag + ': three metric cells rendered', cells.length === 3, 'found ' + cells.length);
      if (cells.length !== 3) continue;

      const widths = cells.map(c => c.w);
      const heights = cells.map(c => c.h);
      const wSpread = Math.max(...widths) - Math.min(...widths);
      const hSpread = Math.max(...heights) - Math.min(...heights);
      check(tag + ': equal cell widths', wSpread <= 1,
        'widths ' + widths.map(w => w.toFixed(2)).join(' / ') + ' (spread ' + wSpread.toFixed(2) + ')');
      check(tag + ': equal cell heights', hSpread <= 1,
        'heights ' + heights.map(h => h.toFixed(2)).join(' / ') + ' (spread ' + hSpread.toFixed(2) + ')');

      const clamped = cells.filter(c => c.labelScrollW > Math.ceil(c.labelW) + 1);
      check(tag + ': no metric label clipped', clamped.length === 0,
        clamped.map(c => 'scrollW ' + c.labelScrollW + ' > box ' + c.labelW).join(', '));

      const topSpread = Math.max(...cells.map(c => c.y)) - Math.min(...cells.map(c => c.y));
      check(tag + ': cells share one row', topSpread <= 1, 'top spread ' + topSpread.toFixed(2));

      check(tag + ': no horizontal page overflow', viewport.scroll <= viewport.client,
        'scrollWidth ' + viewport.scroll + ' > clientWidth ' + viewport.client);
    }
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* best effort */ }
  }

  console.log('\n' + checks + ' checks, ' + failures.length + ' failed');
  if (failures.length) { console.log('LAYOUT CHECK FAILED'); return 1; }
  console.log('LAYOUT CHECK PASSED');
  return 0;
}

process.exit(main());
