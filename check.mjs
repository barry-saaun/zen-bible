// Self-checks for the logic in index.html. Run: node check.mjs
// It evaluates the page's script with a tiny fake DOM; no browser or network needed.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const js = html.split('<script>')[1].split('</script>')[0];

const el = () => ({ classList: { remove() {}, add() {}, toggle() {} } });
Object.assign(globalThis, {
  document: { body: el(), documentElement: el(), querySelector: el, querySelectorAll: () => [] },
  localStorage: {},
  addEventListener() {},
  window: {},
});

// Evaluates the page script, then `tail` inside the same scope; returns what tail returns.
const run = (tail, script = js) => new Function(script + ';' + tail)();

// ── References and chapter moves ─────────────────────────────────────────────
const { parseRef, moveChapter } = run('return { parseRef, moveChapter };');
assert.deepEqual(parseRef('John 3:16'), ['JHN', 3, '16']);
assert.deepEqual(parseRef('ps 23'), ['PSA', 23, 'first']);
assert.deepEqual(parseRef('1 cor 13.4'), ['1CO', 13, '4']);
assert.deepEqual(parseRef('song'), ['SNG', 1, 'first']);
assert.deepEqual(parseRef('phil 4'), ['PHP', 4, 'first']);
assert.deepEqual(parseRef('1john 1:9'), ['1JN', 1, '9']);
assert.deepEqual(parseRef('jude 99'), ['JUD', 1, 'first']);
assert.equal(parseRef('nope 3'), null);
assert.deepEqual(moveChapter('JHN', 21, 1), ['ACT', 1]);
assert.deepEqual(moveChapter('ACT', 1, -1), ['JHN', 21]);
assert.deepEqual(moveChapter('GEN', 1, -1), ['REV', 22]);
assert.deepEqual(moveChapter('REV', 22, 1), ['GEN', 1]);

// ── Book search and autocomplete ─────────────────────────────────────────────
const { matchBooks, splitQuery, typedBook } = run('return { matchBooks, splitQuery, typedBook };');
assert.deepEqual(matchBooks('john').map(b => b[0]), ['JHN']);
assert.deepEqual(matchBooks('1 john').map(b => b[0]), ['1JN']);
assert.equal(matchBooks('jo').length, 5);
assert.equal(matchBooks('love').length, 0);
assert.deepEqual(splitQuery('John 3:16'), ['John', 3]);
assert.deepEqual(splitQuery('1 john 2'), ['1 john', 2]);
assert.deepEqual(splitQuery('love one another'), ['love one another', 0]);
assert.deepEqual(splitQuery(''), ['', 0]);

const tb = q => typedBook(splitQuery(q)[0])?.[0] ?? null;
assert.equal(tb('john'), 'JHN');
assert.equal(tb('John 3'), 'JHN');
assert.equal(tb('1 john'), '1JN');
assert.equal(tb('psalm 23'), 'PSA');
assert.equal(tb('phil'), 'PHP'); // exact abbreviation wins over Philemon
assert.equal(tb('phile'), 'PHM');
assert.equal(tb('jo'), null);    // Joshua, Job, Joel, Jonah, John: still a list
assert.equal(tb('love'), null);
assert.equal(tb(''), null);

// ── Multi-verse selection ────────────────────────────────────────────────────
assert.deepEqual(run(`
  pos.b = 'JHN'; pos.c = 3; verses = ['1', '2', '3', '4-5', '6'];
  const out = [];
  idx = 1; anchor = null; out.push(selectionPid());
  anchor = 1; idx = 3; out.push(selectionPid(), selectionLabel());
  anchor = 4; idx = 2; out.push(selection().join(','), selectionPid());
  return out;`), ['JHN.3.2', 'JHN.3.2-5', 'John 3:2–5', '3,4-5,6', 'JHN.3.3-6']);

// ── Library labels ───────────────────────────────────────────────────────────
const { refLabel } = run('return { refLabel };');
assert.equal(refLabel('JHN.3.16-18'), 'John 3:16–18');
assert.equal(refLabel('PSA.23'), 'Psalms 23');

// ── Optimistic highlight: shown at once, rolled back only on error ───────────
const fakeSpan = () => {
  const cls = new Set();
  const css = {};

  return {
    classList: { contains: c => cls.has(c), toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), add: c => cls.add(c), remove: c => cls.delete(c) },
    style: { getPropertyValue: k => css[k] ?? '', setProperty: (k, v) => { css[k] = v; } },
  };
};
const stubbable = js.replace('const spans =', 'let spans =').replace('const syncBar =', 'let syncBar =');

for (const fail of [false, true]) {
  globalThis.__span = fakeSpan();
  globalThis.__reply = { status: fail ? 500 : 200, body: '{}' };

  // The fake native bridge is installed after start-up, so the page doesn't try to load a chapter.
  const [instant, after] = await run(`
    window.webkit = { messageHandlers: { native: { postMessage: () => Promise.resolve(globalThis.__reply) } } };
    verses = ['1']; idx = 0; pos.b = 'JHN'; pos.c = 3;
    S.appKey = 'k'; S.tok = { access: 't', exp: Date.now() + 1e6 };
    spans = () => [globalThis.__span];
    syncBar = () => {};
    toast = () => {};
    toggleHighlight();
    const now = globalThis.__span.classList.contains('hl');
    return hlQueue.then(() => [now, globalThis.__span.classList.contains('hl')]);`, stubbable);

  delete globalThis.window.webkit;
  assert.equal(instant, true, 'highlight shows before the request finishes');
  assert.equal(after, !fail, fail ? 'rolled back after an error' : 'kept after success');
}

// ── Keys ─────────────────────────────────────────────────────────────────────
let onKey;
const bar = { classList: { on: false, toggle() { this.on = !this.on; return this.on; }, add() {}, remove() {} } };
const realQS = document.querySelector;
globalThis.addEventListener = (type, fn) => {
  if (type === 'keydown') onKey = fn;
  if (type === 'mousemove') throw new Error('the control bar must not follow the mouse');
};
document.querySelector = sel => (sel === '#bar' ? bar : { ...realQS(), hidden: true }); // sheets and library closed

const calls = run(`
  const calls = [];
  chapter = d => calls.push('chapter ' + d);
  step = (d, x) => calls.push('step ' + d + (x ? ' extend' : ''));
  toggleHighlight = () => calls.push('highlight');
  library = () => calls.push('library');
  S.appKey = 'k';
  return calls;`);

for (const key of ['ArrowRight', 'l', 'ArrowLeft', 'h', 'ArrowDown', 'j', 'k', 'J', 'm', 'L']) {
  onKey({ key, shiftKey: key === 'J' || key === 'L', preventDefault() {} });
}
assert.deepEqual(calls, ['chapter 1', 'chapter 1', 'chapter -1', 'chapter -1', 'step 1', 'step 1', 'step -1', 'step 1 extend', 'highlight', 'library']);

onKey({ key: ';', preventDefault() {} });
assert.equal(bar.classList.on, true, '; shows the control bar');
onKey({ key: ';', preventDefault() {} });
assert.equal(bar.classList.on, false, '; hides it again');

console.log('all checks passed');
