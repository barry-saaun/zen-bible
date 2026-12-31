// Self-checks for the logic in index.html. Run: node check.mjs
// It evaluates the page's script with a tiny fake DOM; no browser or network needed.
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const js = html.split('<script>')[1].split('</script>')[0].split('// ── Start')[0]; // everything but start-up

const el = () => ({ classList: { remove() {}, add() {}, toggle() {} } });

Object.assign(globalThis, {
  document: { body: el(), documentElement: el(), querySelector: el, querySelectorAll: () => [] },
  localStorage: {},
  addEventListener() {},
  window: {},
  location: { origin: 'https://example.test', pathname: '/zen-bible/index.html', search: '' },
  matchMedia: () => ({ matches: false }), // a wide screen; the phone checks narrow it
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
    classList: {
      contains: c => cls.has(c),
      toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)),
      add: c => cls.add(c),
      remove: c => cls.delete(c),
    },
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

// ── Highlights follow YouVersion ─────────────────────────────────────────────
{
  const marks = { 1: fakeSpan(), 2: fakeSpan(), '4-5': fakeSpan() };
  const lit = () => Object.keys(marks).filter(v => marks[v].classList.contains('hl'));
  const reply = (...hs) => ({ status: 200, body: JSON.stringify({ data: hs.map(([v, color]) => ({ passage_id: 'JHN.3.' + v, color })) }) });
  const sent = [];
  let answer;

  globalThis.__marks = marks;
  globalThis.__native = m => { sent.push(m.method); return answer(m); };

  const page = run(`
    window.webkit = { messageHandlers: { native: { postMessage: async m => globalThis.__native(m) } } };
    verses = ['1', '2', '4-5']; idx = 0; pos.b = 'JHN'; pos.c = 3; shown = 'JHN.3';
    S.appKey = 'k'; S.tok = { access: 't', refresh: 'r', exp: Date.now() + 1e6 };
    spans = v => [globalThis.__marks[v]];
    syncBar = () => {};
    toast = m => { throw new Error('unexpected toast: ' + m); };
    setup = () => { throw new Error('unexpected sheet'); };
    return { loadHighlights, toggleHighlight, S, turnTo: k => { shown = k; }, queue: () => hlQueue };`, stubbable);

  answer = () => reply(['1', 'aaaaaa'], ['5', 'bbbbbb']);
  await page.loadHighlights(true);
  assert.deepEqual(lit(), ['1', '4-5'], 'highlights made elsewhere appear, merged verses included');

  answer = () => reply(['1', 'cccccc']);
  await page.loadHighlights(true);
  assert.deepEqual(lit(), ['1'], 'highlights removed elsewhere go away');
  assert.equal(marks[1].style.getPropertyValue('--c'), '#cccccc', 'and changed colours follow');

  answer = () => ({ status: 204, body: '' });
  await page.loadHighlights(true);
  assert.deepEqual(lit(), [], '204 means no highlights');

  // Toggled while a refresh is in flight: the stale reply is dropped and asked for again after the save.
  let saved = false;
  sent.length = 0;
  answer = m => {
    if (m.method === 'POST') {
      saved = true;
      return { status: 201, body: '{}' };
    }

    const r = saved ? reply(['1', 'f5d76e']) : reply();

    if (sent.length === 1) {
      page.toggleHighlight();
    }
    return r;
  };
  await page.loadHighlights(true);
  assert.deepEqual(sent, ['GET', 'POST', 'GET']);
  assert.deepEqual(lit(), ['1'], 'a refresh does not undo a highlight being saved');

  answer = () => { page.turnTo('JHN.4'); return reply(); };
  await page.loadHighlights(true);
  assert.deepEqual(lit(), ['1'], 'a reply for the previous chapter is ignored');

  for (const status of [401, 429, 500]) {
    answer = () => ({ status, body: '' });
    await page.loadHighlights(true); // a toast or sheet would throw
    assert.equal(page.S.tok?.access, 't', `a background ${status} does not sign out`);
  }

  page.S.tok.exp = 0;
  answer = () => ({ status: 401, body: '' });
  await page.loadHighlights(true); // a refused refresh opens no sheet either
  assert.equal(page.S.tok?.refresh, 'r');

  sent.length = 0;
  answer = m => (m.method === 'POST' ? { status: 200, body: '{"access_token":"t2","expires_in":3600}' } : reply());
  await Promise.all([page.loadHighlights(true), page.loadHighlights(true)]);
  assert.equal(sent.filter(x => x === 'POST').length, 1, 'simultaneous refreshes spend the refresh token once');
  assert.equal(page.S.tok.access, 't2');

  page.S.tok.exp = 0;
  answer = m => { assert.notEqual(m.op, 'login', 'a background refresh never starts a sign-in'); throw new Error('offline'); };
  await page.loadHighlights(true);
  assert.equal(page.S.tok?.refresh, 'r', 'being offline does not sign out');

  delete globalThis.window.webkit;
}

// ── Renewing the sign-in: only a refusal signs out ──────────────────────────
for (const [what, status, kept] of [['offline', 0, true], ['rate-limited', 429, true], ['outage', 503, true], ['refused', 400, false], ['rejected', 401, false]]) {
  const ops = [];

  globalThis.__native = async m => {
    ops.push(m.op);

    if (m.op === 'login') {
      return '{"access_token":"new","refresh_token":"r2","expires_in":3600}';
    }

    if (!status) {
      throw new Error('The Internet connection appears to be offline.');
    }
    return { status, body: '{}' };
  };

  const page = run(`
    window.webkit = { messageHandlers: { native: { postMessage: m => globalThis.__native(m) } } };
    S.appKey = 'k'; S.tok = { access: 'old', refresh: 'r', exp: 0 };
    toast = () => {};
    setup = () => { throw new Error('unexpected sheet'); };
    return { token, S };`);

  if (kept) {
    await assert.rejects(page.token(), undefined, `${what}: the request fails`);
    assert.equal(page.S.tok?.refresh, 'r', `${what}: the sign-in is kept`);
  } else {
    assert.equal(await page.token(), 'new', `${what}: asks for a fresh sign-in`);
  }

  assert.equal(ops.includes('login'), !kept, what);
  delete globalThis.window.webkit;
}

// ── Loading a chapter ────────────────────────────────────────────────────────
{
  const main = { ...el(), attrs: {}, innerHTML: 'old chapter', setAttribute(k, v) { this.attrs[k] = v; }, set textContent(t) { this.innerHTML = t; } };
  const ref = { textContent: '' };
  const qs = document.querySelector;
  const waiting = [];

  document.querySelector = s => (s === 'main' ? main : s === '#ref button' ? ref : qs(s));
  globalThis.scrollTo = () => {};
  globalThis.transformBibleHtmlForBrowser = html => ({ html });
  globalThis.__native = m => new Promise((ok, no) => waiting.push({ url: m.url, ok: content => ok({ status: 200, body: JSON.stringify({ content }) }), no }));

  const page = run(`
    window.webkit = { messageHandlers: { native: { postMessage: m => globalThis.__native(m) } } };
    S.appKey = 'k'; delete S.tok; shown = '1KI.9'; verses = ['1', '2']; idx = 1; picked = true;
    focusVerse = () => {};
    return { load, step, toggleHighlight, state: () => ({ verses, picked, shown }) };`);
  const busy = () => main.attrs['aria-busy'] === 'true';

  const ten = page.load('1KI', 10);
  assert.equal(ref.textContent, '1 Kings 10 · NIV', 'the heading changes at once');
  assert.equal(main.innerHTML, '', 'and the old text goes with it');
  assert.equal(busy(), true);
  assert.deepEqual(page.state(), { verses: [], picked: false, shown: '' });

  page.toggleHighlight();
  page.step(1);
  assert.equal(waiting.length, 1, 'no highlight or chapter skip while loading');

  const eleven = page.load('1KI', 11); // moved on before chapter 10 arrived
  waiting[0].no(new Error('offline'));
  await ten;
  assert.equal(main.innerHTML, '', 'an abandoned chapter\'s error stays off the page');
  assert.equal(busy(), true, 'and the newer one is still loading');

  waiting[1].ok('chapter 11');
  await eleven;
  assert.equal(main.innerHTML, 'chapter 11');
  assert.equal(busy(), false);

  const twelve = page.load('1KI', 12);
  waiting[2].no(new Error('offline'));
  await twelve;
  assert.equal(main.innerHTML, 'offline', 'a failed chapter says why');
  assert.equal(busy(), false, 'and stops the dot');

  const again = page.load('1KI', 11);
  assert.equal(busy(), false, 'a chapter already loaded shows no dot');
  await again;
  assert.equal(main.innerHTML, 'chapter 11');

  document.querySelector = qs;
  delete globalThis.window.webkit;
}

// ── Focus on / off ───────────────────────────────────────────────────────────
{
  const label = { textContent: '' };
  const cls = {};
  const { body, querySelectorAll: qsa } = document;

  document.body = { classList: { toggle: (c, on) => { cls[c] = on; }, add() {}, remove() {} } };
  document.querySelectorAll = s => (s === '.focusbtn' ? [label] : []);
  globalThis.CSS = { escape: String };

  const boot = saved => {
    localStorage.zen = saved;
    return run(`verses = ['1', '2', '3']; return { toggleFocus, step };`);
  };

  boot('{}');
  assert.equal(cls.focus, true, 'focus is on by default');
  assert.equal(label.textContent, 'Unfocus');

  boot('{}').toggleFocus();
  assert.equal(cls.focus, false);
  assert.equal(label.textContent, 'Focus');

  cls.focus = undefined;
  const page = boot(localStorage.zen);
  assert.equal(cls.focus, false, 'the choice survives a restart');
  assert.equal(label.textContent, 'Focus');

  page.step(1);
  assert.equal(cls.marked, true, 'stepping marks the verse, so it can be seen with focus off');

  page.toggleFocus();
  assert.equal(cls.focus, true, 'and it turns back on');

  delete localStorage.zen;
  document.body = body;
  document.querySelectorAll = qsa;
}

// ── Keys ─────────────────────────────────────────────────────────────────────
const on = {};
const bar = { classList: { on: false, toggle() { this.on = !this.on; return this.on; }, add() {}, remove() {} } };
const realQS = document.querySelector;

globalThis.addEventListener = (type, fn) => {
  if (type === 'mousemove') {
    throw new Error('the control bar must not follow the mouse');
  }

  on[type] = fn;
};
globalThis.innerHeight = 800;
document.querySelector = sel => (sel === '#bar' ? bar : { ...realQS(), hidden: true }); // sheets and library closed

const calls = run(`
  const calls = [];
  chapter = d => calls.push('chapter ' + d);
  step = (d, x) => calls.push('step ' + d + (x ? ' extend' : ''));
  toggleHighlight = () => calls.push('highlight');
  library = () => calls.push('library');
  focusVerse = () => calls.push('select ' + verses[idx]);
  verses = ['1', '2', '3'];
  S.appKey = 'k';
  globalThis.__picked = () => picked;
  globalThis.__sel = () => selection().join(',');
  search = () => calls.push('search');
  return calls;`);

for (const key of ['ArrowRight', 'l', 'ArrowLeft', 'h', 'ArrowDown', 'j', 'k', 'J', 'm', 'L']) {
  on.keydown({ key, shiftKey: key === 'J' || key === 'L', preventDefault() {} });
}

assert.deepEqual(calls, ['chapter 1', 'chapter 1', 'chapter -1', 'chapter -1', 'step 1', 'step 1', 'step -1', 'step 1 extend', 'highlight', 'library']);

on.keydown({ key: ';', preventDefault() {} });
assert.equal(bar.classList.on, true, '; shows the control bar');

on.keydown({ key: ';', preventDefault() {} });
assert.equal(bar.classList.on, false, '; hides it again');

// ── Taps and swipes ──────────────────────────────────────────────────────────
const tapOn = verse => ({ closest: sel => (verse && sel === '.yv-v[v]' ? { getAttribute: () => verse } : null) });
const touch = (type, x, y) => on[type]({ pointerType: 'touch', clientX: x, clientY: y });
const wheel = (deltaX, deltaY = 0) => on.wheel({ deltaX, deltaY });
const pause = ms => new Promise(r => setTimeout(r, ms));

calls.length = 0;
on.click({ target: tapOn('2'), clientY: 100 });  // a verse: select it
on.click({ target: tapOn(null), clientY: 700 }); // empty space, lower half: next verse
on.click({ target: tapOn(null), clientY: 100 }); // upper half: previous verse

touch('pointerdown', 300, 400); // swipe left: next chapter
touch('pointerup', 150, 420);

touch('pointerdown', 150, 400); // swipe right: previous chapter
touch('pointerup', 300, 390);

touch('pointerdown', 300, 400); // mostly vertical: a scroll, not a swipe
touch('pointerup', 250, 600);
assert.deepEqual(calls, ['select 2', 'step 1', 'step -1', 'chapter 1', 'chapter -1']);

calls.length = 0;

for (let i = 0; i < 20; i++) {
  wheel(40); // one long trackpad swipe with momentum
}

wheel(2, 30); // vertical scrolling never turns a chapter
await pause(300);

wheel(-90); // a new gesture the other way
wheel(-90);
assert.deepEqual(calls, ['chapter 1', 'chapter -1'], 'one chapter per trackpad gesture');

// ── The selection pill ───────────────────────────────────────────────────────
const onPill = { closest: sel => (sel.includes('#pill') ? {} : null) };

calls.length = 0;
on.click({ target: tapOn('1'), clientY: 100 });
assert.equal(__picked(), true, 'tapping a verse shows the pill');

on.click({ target: tapOn('1'), clientY: 100 });
assert.equal(__picked(), false, 'tapping it again puts the pill away');

on.click({ target: tapOn('3'), clientY: 100 });
on.click({ target: onPill, clientY: 700 }); // a press on the pill is not a tap on empty space
assert.deepEqual(calls, ['select 1', 'select 1', 'select 3']);
assert.equal(__picked(), true);

on.keydown({ key: 'Escape', preventDefault() {} });
assert.equal(__picked(), false, 'esc puts the pill away');

// ── Touch: hold and drag to select, two-finger tap to search ─────────────────
const verseAt = y => (y < 100 ? '1' : y < 200 ? '2' : '3');
const finger = (x, y) => ({ clientX: x, clientY: y });
const touchEv = (...touches) => ({
  touches,
  target: tapOn(verseAt(touches[0].clientY)),
  preventDefault() { this.prevented = true; },
});

document.elementFromPoint = (x, y) => tapOn(verseAt(y));

on.touchstart(touchEv(finger(50, 50)));
await pause(400); // held on verse 1

const drag = touchEv(finger(50, 250)); // ...then dragged to verse 3
on.touchmove(drag);
on.touchend({ touches: [] });

assert.equal(drag.prevented, true, 'the page holds still while selecting');
assert.equal(__sel(), '1,2,3');
assert.equal(__picked(), true, 'a held selection shows the pill');

on.click({ target: tapOn('3'), clientY: 250 });
assert.equal(__sel(), '1,2,3', 'the lifted finger does not undo it');

on.keydown({ key: 'Escape', preventDefault() {} });
on.touchstart(touchEv(finger(50, 50)));

const scroll = touchEv(finger(50, 250)); // moving straight away is a scroll
on.touchmove(scroll);
await pause(400);
on.touchend({ touches: [] });

assert.equal(scroll.prevented, undefined, 'a quick drag still scrolls');
assert.equal(__picked(), false);

calls.length = 0;

on.touchstart(touchEv(finger(50, 50)));
on.touchstart(touchEv(finger(50, 50), finger(150, 60)));
on.touchend({ touches: [finger(150, 60)] });
on.touchend({ touches: [] });

on.touchstart(touchEv(finger(50, 50))); // a pinch is not a tap
on.touchstart(touchEv(finger(50, 50), finger(150, 60)));
on.touchmove(touchEv(finger(20, 20), finger(180, 90)));
on.touchend({ touches: [] });

assert.deepEqual(calls, ['search'], 'a two-finger tap opens search, a pinch does not');

// ── Touch screens: the focus follows scrolling ───────────────────────────────
// Verse 1 starts 100px down the page; verses 2 and 3 begin at 150px and 250px, and the text ends at 600px.
// The screen is 800px tall, so the line rests at 267px; at mid-screen it would miss the text.
const docVerse = y => (y < 150 ? '1' : y < 250 ? '2' : y < 600 ? '3' : null);
const scrollTo = y => { globalThis.scrollY = y; on.scroll(); };

globalThis.matchMedia = q => ({ matches: q === '(pointer: coarse)' }); // a phone or an iPad, at any width
globalThis.CSS = { escape: String };
globalThis.requestAnimationFrame = f => f();
document.elementFromPoint = (x, y) => tapOn(docVerse(y + scrollY));
document.querySelectorAll = sel => (sel.startsWith('main .yv-v') ? [{ getBoundingClientRect: () => ({ top: 100 - scrollY, bottom: 130 - scrollY }) }] : []);
document.querySelector = sel => ({ ...realQS(), hidden: true, getBoundingClientRect: () => ({ left: 0, width: 390 }) });

globalThis.scrollY = 0;
on.keydown({ key: 'Escape', preventDefault() {} });
calls.length = 0;
scrollTo(0);   // top of the chapter: the line starts on verse 1
scrollTo(30);  // the line slides down faster than the page: verse 2
scrollTo(300); // the line rests a third of the way down: verse 3
assert.deepEqual(calls, ['select 1', 'select 2', 'select 3']);

calls.length = 0;
on.click({ target: tapOn('1'), clientY: 300 });
scrollTo(60);  // the picked verse is still on screen: it stays lit
assert.deepEqual(calls, ['select 1']);
scrollTo(320); // scrolled out of view: following resumes
assert.deepEqual(calls, ['select 1', 'select 3']);
assert.equal(__picked(), false);

calls.length = 0;
on.click({ target: tapOn('2'), clientY: 300 });
on.click({ target: tapOn(null), clientY: 700 }); // on a phone an empty tap lets go of the pick instead of stepping
assert.deepEqual(calls, ['select 2', 'select 2']);
assert.equal(__picked(), false);
globalThis.matchMedia = () => ({ matches: false });

// ── Browser sign-in ──────────────────────────────────────────────────────────
const { createHash } = await import('node:crypto');
const b64 = buf => Buffer.from(buf).toString('base64url');
const loc = globalThis.location;
let sent;

loc.assign = loc.replace = url => { loc.went = url; };
globalThis.history = { replaceState: (_s, _t, url) => { loc.cleaned = url; } };
globalThis.fetch = async (url, opts) => {
  sent = { url, ...opts };
  return { status: 200, text: async () => JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 3600 }) };
};

const web = run(`S.appKey = 'k'; delete S.tok; toast = () => {}; return { webLogin, finishWebLogin, S, REDIRECT };`);
assert.equal(web.REDIRECT, 'https://example.test/zen-bible/', 'sign-in returns to the page, with or without index.html');

void web.webLogin(); // never settles: the page is leaving
await pause(20);

const authorize = new URL(loc.went);
const { verifier, state } = web.S.auth;

assert.equal(authorize.origin + authorize.pathname, 'https://api.youversion.com/auth/authorize');
assert.equal(authorize.searchParams.get('client_id'), 'k');
assert.equal(authorize.searchParams.get('redirect_uri'), web.REDIRECT);
assert.equal(authorize.searchParams.get('state'), state);
assert.equal(authorize.searchParams.get('requested_permissions[]'), 'highlights');
assert.equal(authorize.searchParams.get('code_challenge'), b64(createHash('sha256').update(verifier).digest()), 'PKCE challenge is SHA-256 of the verifier');

loc.search = '?state=' + state;
assert.equal(await web.finishWebLogin(), true, 'the first redirect hops through YouVersion for the code');
assert.equal(loc.went, 'https://api.youversion.com/auth/callback?state=' + state);

loc.search = '?state=forged&code=c';
await assert.rejects(web.finishWebLogin(), /stale/, 'a mismatched state is refused');
assert.equal(sent, undefined, 'and no code is exchanged');

loc.search = `?state=${state}&code=c`;
assert.equal(await web.finishWebLogin(), false);

const form = new URLSearchParams(sent.body);

assert.equal(sent.url, 'https://api.youversion.com/auth/token');
assert.equal(form.get('grant_type'), 'authorization_code');
assert.equal(form.get('code_verifier'), verifier);
assert.equal(form.get('redirect_uri'), web.REDIRECT);

assert.equal(web.S.tok.access, 'a');
assert.equal(web.S.auth, undefined, 'the one-time verifier is dropped');
assert.equal(loc.cleaned, web.REDIRECT, 'the code is wiped from the address bar');

loc.search = '';
assert.equal(await web.finishWebLogin(), false, 'an ordinary visit is not a sign-in');

console.log('all checks passed');
