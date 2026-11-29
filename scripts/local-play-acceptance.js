import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { vnNeighborhoodBoard, vnOriginalRules } from '../src/domain/vn-original-content.js';
import { board, rules } from '../src/domain/synthetic-board.js';
import { createRoomFileStore } from '../src/rooms/file-store.js';
import { createRoomService } from '../src/rooms/service.js';
import { createRequestHandler } from '../src/web/server.js';

const directory = mkdtempSync(join(tmpdir(), 'family-monopoly-acceptance-'));
const st203Only = process.argv.includes('--st-203');
const st204Only = process.argv.includes('--st-204');
const st602Only = process.argv.includes('--st-602');
const st603Only = process.argv.includes('--st-603');
const st604Only = process.argv.includes('--st-604');
const st206Only = process.argv.includes('--st-206');
const st205Only = process.argv.includes('--st-205');
const dice = [[6, 6], [5, 5], [4, 4], [3, 3], [1, 2], [2, 3], [1, 2], [6, 6]];
const store = createRoomFileStore(join(directory, 'rooms.json'));
const rooms = createRoomService({ board, rules, startingCash: 100, store });
const localRooms = createRoomService({ board: vnNeighborhoodBoard, rules: vnOriginalRules, startingCash: 1200, store,
  rollDice: () => { assert.ok(dice.length, 'unexpected authoritative roll'); return dice.shift(); }, shuffleDeck: (ids) => ids });
const st502Evidence = !st203Only && !st204Only && !st205Only && !st206Only && !st603Only && !st604Only;
let server;
let chrome;
let socket;
const deadline = setTimeout(() => {
  console.error('Browser acceptance timed out.');
  chrome?.kill();
  socket?.close();
  server?.stop(true);
  process.exitCode = 1;
}, st206Only || st603Only || st604Only ? 240_000 : 120_000);
deadline.unref();

const pending = new Map();
const dialogResponses = new Map();
let next = 0;
function send(method, params = {}, sessionId) {
  const id = ++next;
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { pending.delete(id); reject(Error('DevTools timed out: ' + method)); }, 15000);
    pending.set(id, { resolve: (result) => { clearTimeout(timeout); resolve(result); }, reject: (error) => { clearTimeout(timeout); reject(error); } });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
}
async function tab(width, mobile, reducedMotion = true, height = 800) {
  const { browserContextId } = await send('Target.createBrowserContext');
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  if (reducedMotion) await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  if (mobile) await call('Emulation.setTouchEmulationEnabled', { enabled: true });
  const run = async (expression) => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description);
    return result.result.value;
  };
  const wait = async (expression) => {
    for (let attempt = 0; attempt < 70; attempt++) {
      if (await run(expression)) return;
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    throw Error('Timed out: ' + expression + '\n' + await run('document.body.innerText'));
  };
  const click = (selector) => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const key = async (key, code, keyCode) => {
    await call('Page.bringToFront');
    await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, ...(key === 'Enter' && { text: '\r' }) });
    await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
  };
  const tap = async (selector) => {
    await call('Page.bringToFront');
    await run(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({ block: 'center', behavior: 'instant' })`);
    await Bun.sleep(100);
    const point = await run(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); const rect = node.getBoundingClientRect(); const x = rect.x + rect.width / 2; const y = rect.y + rect.height / 2; if (!node.contains(document.elementFromPoint(x, y))) throw Error('Touch target is covered or outside viewport'); return { x, y }; })()`);
    try {
      await call('Input.synthesizeTapGesture', { x: point.x, y: point.y, gestureSourceType: 'touch', duration: 50 });
    } catch (error) { throw Error(`Touch ${selector} at ${JSON.stringify(point)}: ${error.message}`); }
  };
  return { call, run, wait, click, key, tap, dialog: (accept) => dialogResponses.set(sessionId, accept) };
}

async function startChrome() {
  const profile = join(directory, 'chrome');
  chrome = Bun.spawn([
    process.env.CHROME_BIN ?? 'chromium', '--headless', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank',
  ], { stdout: 'ignore', stderr: 'ignore' });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (chrome.exitCode !== null) throw Error('Chrome exited before opening DevTools');
    let address;
    try {
      const [port, endpoint] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split('\n');
      address = `ws://127.0.0.1:${port}${endpoint}`;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await Bun.sleep(100);
      continue;
    }
    socket = new WebSocket(address);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    socket.onmessage = ({ data }) => {
      const { id, result, error, method, sessionId } = JSON.parse(data);
      if (method === 'Page.javascriptDialogOpening') {
        send('Page.handleJavaScriptDialog', { accept: dialogResponses.get(sessionId) ?? false }, sessionId).catch(() => {});
      }
      const request = pending.get(id);
      if (!request) return;
      pending.delete(id);
      if (error) request.reject(Error(error.message));
      else request.resolve(result);
    };
    socket.onclose = () => {
      for (const request of pending.values()) request.reject(Error('Chrome DevTools disconnected'));
      pending.clear();
    };
    return;
  }
  throw Error('Timed out starting Chrome DevTools');
}

const control = (type) => `[data-command="${type}"]`;
const enabled = (type) => `document.querySelector('${control(type)}:enabled') !== null`;
async function snapshot(page) {
  return page.run(`(async () => {
    const game = JSON.parse(sessionStorage.getItem('local-game'));
    const response = await fetch('/api/local/sync?since=0', { headers: { Authorization: 'Bearer ' + game.sessions[0].session } });
    if (!response.ok) throw Error('Sync failed'); return (await response.json()).snapshot;
  })()`);
}
async function assertCommittedRoll(page) {
  const expected = await page.run(`(() => {
    const game = JSON.parse(sessionStorage.getItem('local-game'));
    const rolled = [...game.history].reverse().flatMap(({ events }) => [...events].reverse()).find(({ type }) => type === 'Rolled');
    const seat = game.snapshot.turn.seats.find(({ id }) => id === rolled.seatId);
    const board = game.board;
    return { dice: rolled.dice.join(' + '), position: seat.position, name: board.copy[board.spaces[seat.position].labelKey], forcedJail: game.history.at(-1).events.some(({ type, seatId }) => type === 'Jailed' && seatId === rolled.seatId) };
  })()`);
  const displayed = await page.run("document.querySelector('#local-roll-result').textContent");
  const saved = await page.run("(() => { const game = JSON.parse(sessionStorage.getItem('local-game')); return JSON.stringify({ lastRoll: game.lastRoll, activeSeatId: game.snapshot.turn.activeSeatId, revision: game.snapshot.revision, text: document.querySelector('#local-roll-result').textContent }); })()");
  assert.ok(displayed.includes(expected.dice), `displayed roll must match committed dice ${expected.dice}; saved=${saved}`);
  assert.ok(displayed.includes(expected.forcedJail ? 'Nhà chờ' : expected.name), `displayed landing must match snapshot: ${displayed}`);
  assert.equal(await page.run("Boolean(document.querySelector('#local-board').dataset.revision && document.querySelector('#local-match').dataset.revision && document.querySelector('#local-board').dataset.revision === document.querySelector('#local-match').dataset.revision)"), true);
  if (await page.run("matchMedia('(prefers-reduced-motion: reduce)').matches")) assert.equal(await page.run("document.querySelector('#local-board').dataset.animating"), 'false');
}
async function handoff(page, touch = false) {
  await page.wait("document.querySelector('#confirm-handoff') && !document.querySelector('#confirm-handoff').disabled");
  if (await page.run("!document.querySelector('#local-handoff').hidden")) {
    if (touch) await page.tap('#confirm-handoff');
    else { await page.run("document.querySelector('#confirm-handoff').focus()"); await page.key('Enter', 'Enter', 13); }
  }
  await page.wait("!document.querySelector('#local-controls').disabled");
}
async function choose(page, id) {
  await page.wait("!document.querySelector('#local-actor').disabled");
  await page.run(`(() => { const select = document.querySelector('#local-actor'); select.value = ${JSON.stringify(id)}; select.dispatchEvent(new Event('change')); })()`);
  await handoff(page);
}
async function assertPainted(page, panelSelector, controlSelector) {
  const paintVisible = `(() => {
    const panel = document.querySelector(${JSON.stringify(panelSelector)});
    const control = document.querySelector(${JSON.stringify(controlSelector)});
    const canvas = panel?.querySelector('canvas');
    if (!canvas || !panel.classList.contains('local-panel-painted') || !control) return false;
    const bounds = canvas.getBoundingClientRect();
    const rect = control.getBoundingClientRect();
    if (!bounds.width || !bounds.height || !rect.width || !rect.height) return false;
    const x = Math.floor((rect.left + 6 - bounds.left) * canvas.width / bounds.width);
    const y = Math.floor((rect.top + rect.height / 2 - bounds.top) * canvas.height / bounds.height);
    return canvas.getContext('2d').getImageData(x, y, 1, 1).data[3] > 0;
  })()`;
  await page.wait(paintVisible);
}
async function setup(page, url, touch = false, count = 4) {
  const previousOrigin = await page.run('performance.timeOrigin');
  await page.call('Page.navigate', { url });
  await page.wait(`performance.timeOrigin !== ${previousOrigin} && document.querySelector('#local-setup-form') && document.readyState === 'complete'`);
  if (st602Only && !touch) {
    await assertPainted(page, '#local-setup-sheet', '#start-local');
    await page.run(`(() => {
      const field = document.querySelector('[name=player1]');
      field.value = 'Nguyễn Thị Minh Anh Nguyễn Thị';
      field.style.width = '160px';
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    })()`);
    await page.key('End', 'End', 35);
    await page.wait("document.querySelector('[name=player1]').scrollLeft > 0");
    await page.run(`(() => {
      const field = document.querySelector('[name=player1]');
      field.setSelectionRange(8, 20);
      field.dispatchEvent(new Event('select', { bubbles: true }));
    })()`);
    await Bun.sleep(80);
    await shot(page, 'family-monopoly-st602-name-edit.png');
    await page.run("document.querySelector('[name=player1]').style.removeProperty('width')");
  }
  await page.run(`['An', 'Bình', 'Chi', 'Dũng'].slice(0, ${count}).forEach((name, i) => document.querySelector('[name=player' + (i + 1) + ']').value = name)`);
  if (touch) await page.tap('#start-local');
  else { await page.run("document.querySelector('#start-local').focus()"); await page.key('Enter', 'Enter', 13); }
  await page.wait("!document.querySelector('#local-match').hidden && !document.querySelector('#confirm-handoff').disabled");
}
let desktop;
let phone;
let baseTurn;
let roomId;
async function seed(change, touch = false) {
  const records = store.read(); const room = records.find((entry) => entry.id === roomId);
  room.turn = structuredClone(baseTurn); room.status = 'InMatch'; change(room.turn);
  room.revision += 1; room.history.push({ revision: room.revision, events: [] }); store.write(records);
  await desktop.wait(`document.querySelector('#local-match').dataset.revision === '${room.revision}'`);
  if (await desktop.run("!document.querySelector('#local-handoff').hidden")) await handoff(desktop, touch);
}
async function shot(page, name) {
  const { data } = await page.call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  writeFileSync(join('/tmp', name), Buffer.from(data, 'base64'));
}
async function assertInspection(page, touch = false) {
  if (touch) await page.tap('#open-local-spaces');
  else {
    await page.run("document.querySelector('#open-local-spaces').focus()");
    await page.key('Enter', 'Enter', 13);
  }
  assert.equal(await page.run("document.activeElement.id"), 'local-space-heading');
  assert.equal(await page.run("new Set([...document.querySelectorAll('#local-spaces button')].map(button => button.dataset.spaceId)).size"), 40);
  const firstProperty = '[data-space-id="VN-S01"]';
  if (touch) await page.tap(firstProperty);
  else {
    await page.key('Tab', 'Tab', 9);
    assert.equal(await page.run("document.querySelector('#local-space-details').contains(document.activeElement) && getComputedStyle(document.activeElement).outlineStyle !== 'none'"), true);
    await page.run(`document.querySelector('${firstProperty}').focus()`);
    await page.key('Enter', 'Enter', 13);
  }
  assert.equal(await page.run("document.activeElement.id"), 'local-space-heading');
  assert.match(await page.run("document.querySelector('#local-space-copy').textContent"), /VN-S01.*80 xu.*4 xu/);
  if (touch) await page.tap('#back-local-spaces');
  else await page.click('#back-local-spaces');
  assert.equal(await page.run("document.activeElement.dataset.spaceId"), 'VN-S01');
  if (touch) await page.tap('#local-space-details button:not([type])');
  else await page.key('Escape', 'Escape', 27);
  await page.wait("!document.querySelector('#local-space-details').open && document.activeElement.id === 'open-local-spaces'");
}

async function assertTableLayouts(page, command, label) {
  const layouts = [[1440, 900], [1280, 720], [1024, 768], [768, 1024], [360, 800]];
  for (const [width, height] of layouts) {
    await page.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 800 });
    await page.run("document.querySelector('#local-sheet-content').scrollTop = 0; window.scrollTo(0, 0)");
    await page.wait(`innerWidth === ${width} && innerHeight === ${height}`);
    await page.run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const layout = await page.run(`(() => {
      const sheet = document.querySelector('#local-sheet');
      const content = document.querySelector('#local-sheet-content');
      const board = document.querySelector('#local-board');
      const seat = document.querySelector('#local-players');
      const action = document.querySelector('${control(command)}');
      const sb = sheet.getBoundingClientRect(), bb = board.getBoundingClientRect();
      const ab = action.getBoundingClientRect(), hb = seat.getBoundingClientRect();
      return { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight, sheetBottom: sb.bottom, boardBottom: bb.bottom,
        boardBeforeSheet: bb.bottom < sb.top && hb.bottom <= bb.top, landscape: bb.right < sb.left,
        boardVisible: bb.top >= 0 && bb.bottom <= innerHeight,
        actionVisible: ab.top >= sb.top && ab.bottom <= Math.min(sb.bottom, innerHeight),
        scrollable: getComputedStyle(content).overflowY === 'auto', overflow: content.scrollHeight > content.clientHeight };
    })()`);
    assert.equal(layout.width, width, JSON.stringify({ label, width, layout }));
    assert.equal(layout.boardVisible, true, JSON.stringify({ label, width, layout }));
    assert.equal(layout.scrollable, true);
    if (width >= 1024) {
      assert.equal(layout.height, height, JSON.stringify({ label, width, layout }));
      assert.ok(layout.landscape && layout.actionVisible, JSON.stringify({ label, width, layout }));
    } else {
      assert.ok(layout.boardBeforeSheet, JSON.stringify({ label, width, layout }));
      if (command === 'Buy') {
        assert.equal(layout.overflow, true, JSON.stringify({ label, width, layout }));
        assert.equal(layout.actionVisible, true, JSON.stringify({ label, width, layout }));
        assert.equal(await page.run(`document.querySelector('${control('Decline')}').getBoundingClientRect().bottom <= innerHeight`), true);
      } else if (width === 360) assert.equal(layout.actionVisible, true, JSON.stringify({ label, width, layout }));
    }
    await shot(page, `family-monopoly-st502-${label}-${width}.png`);
  }

  // Half the CSS viewport and double the pixel density to exercise 200% browser reflow.
  await page.call('Emulation.setDeviceMetricsOverride', { width: 720, height: 450, deviceScaleFactor: 2, mobile: false });
  assert.equal(await page.run("document.documentElement.scrollWidth"), 720);
  await page.run(`document.querySelector('${control(command)}').focus()`);
  assert.equal(await page.run(`(() => { const rect = document.activeElement.getBoundingClientRect(); return rect.top >= 0 && rect.bottom <= innerHeight; })()`), true);
  await assertInspection(page);
  await page.call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.run("document.querySelector('#local-sheet-content').scrollTop = 0; window.scrollTo(0, 0)");
}
async function captureApprovedMock() {
  const mock = await tab(1440, false, true, 900);
  const file = pathToFileURL(join(process.cwd(), 'design/game-ui/index.html'));
  for (const [width, height] of [[1440, 900], [360, 800]]) {
    await mock.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 800 });
    for (const fixture of ['table', 'purchase']) {
      file.searchParams.set('scene', fixture);
      await mock.call('Page.navigate', { url: file.href });
      await mock.wait(`new URLSearchParams(location.search).get('scene') === '${fixture}' && document.querySelector('#fixture-select')?.value === '${fixture}' && Boolean(document.querySelector('#space-VN-S01'))`);
      await mock.run("document.querySelector('#game').scrollIntoView({ block: 'start' })");
      await shot(mock, `family-monopoly-st502-mock-${fixture}-${width}.png`);
    }
  }
}

async function assertCanvasFallback(url) {
  const canvas = await tab(360, true);
  await canvas.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    const originalContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type, ...params) {
      return type.includes('webgl') ? null : originalContext.call(this, type, ...params);
    };
  ` });
  dice.unshift([6, 6], [5, 5], [4, 4]);
  await setup(canvas, url, true, 3);
  await canvas.wait("document.querySelector('#local-board').dataset.renderer === 'canvas'");
  assert.equal(await canvas.run("document.querySelectorAll('#local-players > li').length"), 3);
  await assertInspection(canvas, true);
}
try {
  const port = Number(process.env.LOCAL_ACCEPTANCE_PORT ?? 0);
  server = Bun.serve({ hostname: '127.0.0.1', port, fetch: createRequestHandler(rooms, { localRooms }) });
  await startChrome(); desktop = await tab(1440, false, !st203Only && !st603Only, 900);
  await setup(desktop, new URL('/local', server.url).href);
  const desktopDice = [...dice];
  phone = await tab(360, true); await setup(phone, new URL('/local', server.url).href, true);
  await phone.wait("Boolean(document.querySelector('#local-board').dataset.revision && document.querySelector('#local-match').dataset.revision && document.querySelector('#local-board').dataset.revision === document.querySelector('#local-match').dataset.revision)");
  const phoneBoard = await phone.run(`(() => { const board = document.querySelector('#local-board'); const canvas = board.querySelector('canvas'); return { display: getComputedStyle(board).display, boardWidth: board.getBoundingClientRect().width, canvasWidth: canvas.getBoundingClientRect().width }; })()`);
  assert.equal(phoneBoard.display, 'block'); assert.ok(phoneBoard.canvasWidth >= phoneBoard.boardWidth - 2, JSON.stringify(phoneBoard));
  assert.equal(await phone.run('document.documentElement.scrollWidth'), 360);
  dice.splice(0, dice.length, ...desktopDice);
  if (st203Only) {
    dice.unshift([1, 2]);
    await handoff(phone, true); await phone.tap(control('Roll')); await phone.wait(enabled('Buy')); await assertCommittedRoll(phone);
    dice.splice(0, dice.length, ...desktopDice);
    dice.unshift([6, 5]);
  }
  const started = await snapshot(desktop); roomId = started.roomId;
  await desktop.wait("Boolean(document.querySelector('#local-board').dataset.revision && document.querySelector('#local-match').dataset.revision && document.querySelector('#local-board').dataset.revision === document.querySelector('#local-match').dataset.revision)");
  baseTurn = structuredClone(store.read().find((entry) => entry.id === roomId).turn);
  const ids = started.turn.seats.map(({ id }) => id);
  assert.equal(started.turn.seats.length, 4); assert.equal(started.profile.rules.id, 'vn-original-v1');
  assert.equal(await desktop.run("document.querySelector('#local-board canvas') !== null"), true);
  assert.equal(await desktop.run("document.querySelectorAll('#local-spaces li').length"), 40);
  assert.equal(await desktop.run("(!document.querySelector('[data-command=Roll]') || document.querySelector('[data-command=Roll]').disabled) && document.querySelector('#local-controls').disabled"), true);
  if (st604Only) {
    // 1. Wrong-holder gating in AwaitRoll: handoff painted, core-turn hidden, controls disabled, zero commands on pointer/keyboard.
    await assertPainted(desktop, '#local-handoff', '#confirm-handoff');
    assert.equal(await desktop.run("document.querySelector('#local-core-decision').hidden && document.querySelector('#local-controls').disabled && document.querySelector('#local-purchase-actions').disabled"), true);
    const revBeforeGate = (await snapshot(desktop)).revision;
    await desktop.run("document.querySelector('#local-controls').click()");
    await desktop.key('Enter', 'Enter', 13);
    assert.equal((await snapshot(desktop)).revision, revBeforeGate);

    // 2. Confirm handoff -> AwaitRoll painted in Phaser, 44px target, keyboard/click dispatches Roll -> AwaitPurchase.
    await handoff(desktop);
    await desktop.wait(enabled('Roll'));
    await assertPainted(desktop, '#local-core-decision', '[data-command=Roll]');
    assert.ok(await desktop.run("document.querySelector('[data-command=Roll]').getBoundingClientRect().height >= 44"));
    assert.equal(await desktop.run("document.activeElement.id"), 'local-core-heading');
    dice.unshift([1, 2]);
    await desktop.run("document.querySelector('[data-command=Roll]').focus()");
    await desktop.key('Enter', 'Enter', 13);
    await desktop.wait(enabled('Buy'));
    await assertPainted(desktop, '#local-core-decision', '#inspect-deed');
    await assertPainted(desktop, '#local-purchase-actions', '[data-command=Buy]');
    await assertPainted(desktop, '#local-purchase-actions', '[data-command=Decline]');
    assert.ok(await desktop.run("document.querySelector('[data-command=Buy]').getBoundingClientRect().height >= 44"));
    assert.ok(await desktop.run("document.querySelector('[data-command=Decline]').getBoundingClientRect().height >= 44"));

    // 3. #inspect-deed opens modal with zero commands, Escape returns focus to #inspect-deed.
    const revBeforeInspect = (await snapshot(desktop)).revision;
    await desktop.click('#inspect-deed');
    await desktop.wait("document.querySelector('#local-space-details').open && document.activeElement.id === 'local-space-heading'");
    await desktop.key('Escape', 'Escape', 27);
    await desktop.wait("!document.querySelector('#local-space-details').open && document.activeElement.id === 'inspect-deed'");
    assert.equal((await snapshot(desktop)).revision, revBeforeInspect);

    // 4. Buy -> AwaitEnd -> EndTurn -> next seat handoff.
    await desktop.click(control('Buy'));
    await desktop.wait(enabled('EndTurn'));
    await assertPainted(desktop, '#local-core-decision', '[data-command=EndTurn]');
    await desktop.click(control('EndTurn'));
    await desktop.wait("!document.querySelector('#local-handoff').hidden && document.querySelector('#local-core-decision').hidden");
    assert.equal((await snapshot(desktop)).turn.activeSeatId, ids[1]);

    // 5. Unaffordable purchase -> Buy disabled with reason -> Decline -> interim Auction.
    await seed((turn) => {
      turn.phase = 'AwaitPurchase';
      turn.seats[0].position = 39;
      turn.seats[0].cash = 10;
      turn.purchase = { spaceId: 'VN-S39', price: 400 };
    });
    await desktop.wait("!document.querySelector('#local-core-decision').hidden");
    assert.equal(await desktop.run("document.querySelector('[data-command=Buy]').disabled"), true);
    assert.match(await desktop.run("document.querySelector('#local-core-decision').textContent"), /Không đủ tiền/);
    await desktop.click(control('Decline'));
    await desktop.wait("!document.querySelector('#local-auction').hidden && document.querySelector('#local-core-decision').hidden");
    assert.equal((await snapshot(desktop)).turn.phase, 'Auction');

    // 6. Final jail attempt (jailAttempts === 2) with retained release card and fee affordability, plus failed jail roll.
    await seed((turn) => {
      turn.phase = 'AwaitRoll';
      turn.seats[0].jailed = true;
      turn.seats[0].jailAttempts = 2;
      turn.seats[0].position = 10;
      turn.seats[0].cash = 50;
      turn.retainedCards[ids[0]] = ['VN-C09'];
    });
    await desktop.wait(enabled('PayJail'));
    await assertPainted(desktop, '#local-core-decision', '[data-command=PayJail]');
    assert.match(await desktop.run("document.querySelector('#local-core-decision').textContent"), /1\/3/);
    assert.equal(await desktop.run("document.querySelector('[data-command=UseReleaseCard]:enabled') !== null"), true);
    await desktop.click(control('UseReleaseCard'));
    await desktop.wait("document.querySelector('[data-command=UseReleaseCard]') === null && !document.querySelector('[data-command=Roll]').disabled");
    assert.equal((await snapshot(desktop)).turn.seats[0].jailed, false);

    // Failed jail roll keeps seat jailed.
    await seed((turn) => {
      turn.phase = 'AwaitRoll';
      turn.seats[0].jailed = true;
      turn.seats[0].jailAttempts = 0;
      turn.seats[0].position = 10;
    });
    await desktop.wait(enabled('Roll'));
    dice.unshift([1, 2]);
    await desktop.click(control('Roll'));
    await desktop.wait(enabled('EndTurn'));
    assert.equal((await snapshot(desktop)).turn.seats[0].jailed, true);

    // 7. Lost Buy + reload retry: single purchase & charge, focus moves to #handoff-heading.
    await seed((turn) => {
      turn.phase = 'AwaitPurchase';
      turn.seats[0].position = 3;
      turn.seats[0].cash = 1200;
      turn.purchase = { spaceId: 'VN-S03', price: 100 };
    });
    await desktop.wait(enabled('Buy'));
    await desktop.run(`(() => {
      const originalFetch = window.fetch;
      window.fetch = (path, opts) => path === '/api/local/command'
        ? Promise.reject(new TypeError('Injected lost Buy'))
        : originalFetch(path, opts);
    })()`);
    await desktop.click(control('Buy'));
    await desktop.wait("!document.querySelector('#local-retry').hidden && !document.querySelector('#retry-command').disabled");
    assert.equal(await desktop.run("document.querySelector('#local-core-status')?.textContent"), 'Đang đồng bộ. Các lựa chọn sẽ mở lại khi có trạng thái mới nhất.');
    await assertPainted(desktop, '#local-retry', '#retry-command');
    const pendingBeforeReload = await desktop.run("JSON.parse(sessionStorage.getItem('local-command'))");
    assert.equal(pendingBeforeReload.actorId, ids[0]);
    assert.equal(pendingBeforeReload.command.type, 'Buy');

    await desktop.call('Page.reload');
    await desktop.wait("!document.querySelector('#local-retry').hidden && !document.querySelector('#retry-command').disabled");
    await assertPainted(desktop, '#local-retry', '#retry-command');
    await desktop.click('#retry-command');
    await desktop.wait("document.querySelector('#local-retry').hidden && document.activeElement.id === 'handoff-heading'");
    const afterRetry = await snapshot(desktop);
    assert.equal(afterRetry.turn.ownership['VN-S03'], ids[0]);
    assert.equal(afterRetry.turn.seats[0].cash, 1100);

    console.log(JSON.stringify({
      result: 'PASS',
      contract: 'ST-604 / AC-04, AC-15, AC-17, AC-28–29, AC-33–34, AC-41',
      browser: (await send('Browser.getVersion')).product,
      viewport: '1280×720 CSS pixels',
      painted: ['#local-core-decision', '#local-purchase-actions', '#local-handoff', '#local-retry'],
      flows: ['wrong-holder gate', 'roll -> inspect -> buy -> end turn', 'unaffordable decline -> auction', 'jail release card & failed roll', 'lost Buy reload retry'],
    }, null, 2));
  } else if (st603Only) {
    await seed(() => {});
    await desktop.wait(enabled('Roll'));
    const expectedTokenPoint = (position, seats, seatId, center = false) => {
      const [x, y] = position <= 10 ? [(10 - position) * 65, 650]
        : position <= 20 ? [0, (20 - position) * 65]
          : position <= 30 ? [(position - 20) * 65, 0] : [650, (position - 30) * 65];
      const occupants = seats.filter((seat) => !seat.eliminated && seat.position === position);
      const index = Math.max(0, occupants.findIndex((seat) => seat.id === seatId));
      return { x: x + 20 + (center || occupants.length === 1 ? 32 : 13 + index % 2 * 27),
        y: y + 54 - (center ? 0 : Math.floor(index / 2) * 25) };
    };
    const checkRoute = async (change, rollDice, expected, skip = false) => {
      await seed((turn) => { turn.phase = 'AwaitRoll'; turn.seats[0].jailed = false; turn.seats[0].doubles = 0; turn.queue = []; delete turn.purchase; delete turn.pendingDebt; change(turn); });
      await desktop.wait(enabled('Roll'));
      const expectedRevision = await desktop.run("JSON.parse(sessionStorage.getItem('local-game')).snapshot.revision + 1");
      dice.unshift(rollDice);
      await desktop.click(control('Roll'));
      await desktop.wait(`Number(document.querySelector('#local-board').dataset.revision) === ${expectedRevision}`);
      await desktop.wait("document.querySelector('#local-board').dataset.animating === 'true'");
      const accepted = await snapshot(desktop);
      const stored = await desktop.run("JSON.parse(sessionStorage.getItem('local-game'))");
      const row = stored.history.findLast(({ revision }) => revision === accepted.revision);
      const routes = row.events.filter(({ type }) => type === 'MovementAccepted');
      assert.deepEqual(routes.map(({ kind, fromPosition, positions, toPosition, reason }) => ({ kind, fromPosition, positions, toPosition, reason })), expected);
      const revision = accepted.revision;
      assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'true');
      assert.equal(await desktop.run("document.querySelector('#skip-local-motion').hidden"), false);
      assert.equal(await desktop.run("document.querySelector('#local-controls').disabled"), false, 'legal decisions stay enabled during motion');
      if (skip) { await desktop.click('#skip-local-motion'); await desktop.wait("document.querySelector('#local-board').dataset.animating === 'false'"); }
      else {
        await desktop.wait("document.querySelector('#local-board').dataset.animating === 'false'");
        const traversed = [expected[0].fromPosition, ...expected.flatMap(({ positions }) => positions)];
        assert.deepEqual(await desktop.run("document.querySelector('#local-board').dataset.routeTrace.split(',').map(Number)"), traversed,
          'the renderer records every route cell even when frames arrive late');
        const coordinates = await desktop.run("JSON.parse(document.querySelector('#local-board').dataset.tokenCoordinateTrace || '[]')");
        assert.deepEqual(coordinates.slice(0, traversed.length).map(({ position }) => position), traversed,
          'the Phaser token itself visits each route cell');
        for (const [index, position] of traversed.entries()) {
          assert.deepEqual({ x: coordinates[index].x, y: coordinates[index].y },
            expectedTokenPoint(position, accepted.turn.seats, ids[0], true), 'token reaches the expected cell center');
        }
      }
      const settledCoordinates = await desktop.run("JSON.parse(document.querySelector('#local-board').dataset.tokenPositions || '[]')");
      const settledToken = settledCoordinates.find(({ seatId }) => seatId === ids[0]);
      assert.ok(settledToken, `the Phaser board exposes the accepted token coordinate: ${JSON.stringify(settledCoordinates)}`);
      assert.deepEqual({ x: settledToken.x, y: settledToken.y }, expectedTokenPoint(accepted.turn.seats[0].position, accepted.turn.seats, ids[0]), 'token reaches the accepted cell');
      const coordinateTrace = await desktop.run("JSON.parse(document.querySelector('#local-board').dataset.tokenCoordinateTrace || '[]')");
      assert.deepEqual(coordinateTrace.at(-1) && { x: coordinateTrace.at(-1).x, y: coordinateTrace.at(-1).y },
        { x: settledToken.x, y: settledToken.y }, 'the visible Phaser token settles at the accepted token coordinate');
      assert.equal((await snapshot(desktop)).revision, revision, 'presentation controls send no command');
      assert.equal((await snapshot(desktop)).turn.seats[0].position, accepted.turn.seats[0].position);
      await desktop.wait("!document.querySelector('#local-controls').disabled");
      return accepted;
    };
    await checkRoute((turn) => { turn.seats[0].position = 38; }, [1, 2], [
      { kind: 'traversed', fromPosition: 38, positions: [39, 0, 1], toPosition: 1, reason: 'dice' },
    ], true);
    await checkRoute((turn) => { turn.seats[0].position = 4; turn.decks.chance = ['VN-C07', ...turn.decks.chance.filter((id) => id !== 'VN-C07')]; }, [1, 2], [
      { kind: 'traversed', fromPosition: 4, positions: [5, 6, 7], toPosition: 7, reason: 'dice' },
      { kind: 'traversed', fromPosition: 7, positions: [6, 5, 4], toPosition: 4, reason: 'VN-C07' },
    ]);
    await seed((turn) => { turn.phase = 'AwaitRoll'; turn.seats[0].position = 28; turn.seats[0].jailed = false; turn.seats[0].doubles = 0; turn.queue = []; delete turn.purchase; });
    const directRevision = await desktop.run("JSON.parse(sessionStorage.getItem('local-game')).snapshot.revision + 1");
    dice.unshift([1, 1]); await desktop.click(control('Roll'));
    await desktop.wait(`Number(document.querySelector('#local-board').dataset.revision) === ${directRevision}`);
    const direct = await snapshot(desktop);
    const directRoutes = (await desktop.run("JSON.parse(sessionStorage.getItem('local-game')).history.at(-1).events.filter(({ type }) => type === 'MovementAccepted')"));
    assert.equal(direct.turn.seats[0].position, 10);
    assert.deepEqual(directRoutes.map(({ kind, fromPosition, positions, toPosition }) => ({ kind, fromPosition, positions, toPosition })), [
      { kind: 'traversed', fromPosition: 28, positions: [29, 30], toPosition: 30 },
      { kind: 'direct-transfer', fromPosition: 30, positions: [], toPosition: 10 },
    ]);
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false');

    await seed((turn) => {
      turn.phase = 'AwaitDebt'; turn.seats[0].position = 10; turn.seats[0].jailed = true; turn.seats[0].cash = 1200;
      turn.pendingDebt = { kind: 'payment', from: ids[0], to: null, amount: 50, sourceId: 'jail', mandatory: true };
      turn.queue = [{ kind: 'jailRelease', seatId: ids[0] }, { kind: 'move', seatId: ids[0], steps: 3, reason: 'jail-release-roll' }, { kind: 'finishRoll', seatId: ids[0] }];
    });
    const queuedRevision = await desktop.run("JSON.parse(sessionStorage.getItem('local-game')).snapshot.revision + 1");
    await desktop.click(control('SettleDebt'));
    await desktop.wait(`Number(document.querySelector('#local-board').dataset.revision) === ${queuedRevision}`);
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'true'");
    const queuedState = await snapshot(desktop);
    const queuedEvents = await desktop.run("JSON.parse(sessionStorage.getItem('local-game')).history.at(-1).events");
    assert.equal(queuedEvents.some(({ type }) => type === 'Rolled'), false);
    assert.ok(queuedEvents.some(({ type }) => type === 'MovementAccepted'));
    assert.match(await desktop.run("document.querySelector('#local-outcome').textContent"), /Ngõ tím Huế.*lần thử thứ ba/);
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'false'");
    assert.equal((await snapshot(desktop)).turn.seats[0].position, queuedState.turn.seats[0].position);

    await seed((turn) => { turn.phase = 'AwaitRoll'; turn.seats[0].position = 10; turn.seats[0].jailed = true; turn.seats[0].jailAttempts = 0; turn.queue = []; });
    const failedRevision = await desktop.run("JSON.parse(sessionStorage.getItem('local-game')).snapshot.revision + 1");
    dice.unshift([1, 2]); await desktop.click(control('Roll'));
    await desktop.wait(`Number(document.querySelector('#local-board').dataset.revision) === ${failedRevision}`);
    assert.equal((await snapshot(desktop)).turn.seats[0].position, 10);
    assert.equal((await desktop.run("JSON.parse(sessionStorage.getItem('local-game')).history.at(-1).events.some(({ type }) => type === 'MovementAccepted')")), false);
    assert.match(await desktop.run("document.querySelector('#local-roll-result').textContent"), /chưa ra khỏi Nhà chờ/);
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false');

    await seed((turn) => {
      turn.phase = 'AwaitDebt'; turn.seats[0].position = 10; turn.seats[0].jailed = true; turn.seats[0].cash = 1200;
      turn.pendingDebt = { kind: 'payment', from: ids[0], to: null, amount: 50, sourceId: 'jail', mandatory: true };
      turn.queue = [{ kind: 'jailRelease', seatId: ids[0] }, { kind: 'move', seatId: ids[0], steps: 3, reason: 'jail-release-roll' }, { kind: 'finishRoll', seatId: ids[0] }];
    });
    await desktop.wait(enabled('SettleDebt'));
    await desktop.click(control('SettleDebt'));
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'true'");
    const deferred = await snapshot(desktop);
    const deferredName = await desktop.run(`(() => { const game = JSON.parse(sessionStorage.getItem('local-game')); const seat = game.snapshot.turn.seats.find(({ id }) => id === ${JSON.stringify(ids[0])}); return game.board.copy[game.board.spaces[seat.position].labelKey]; })()`);
    const deferredText = await desktop.run("document.querySelector('#local-roll-result').textContent");
    assert.ok(deferredText.includes(deferredName) && !deferredText.includes('vị trí vẫn giữ nguyên'), deferredText);
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'false'");
    assert.equal((await snapshot(desktop)).turn.seats[0].position, deferred.turn.seats[0].position);

    await desktop.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await seed((turn) => { turn.phase = 'AwaitRoll'; turn.seats[0].jailed = false; turn.seats[0].position = 38; turn.queue = []; });
    const reducedRevision = await desktop.run("JSON.parse(sessionStorage.getItem('local-game')).snapshot.revision + 1");
    dice.unshift([1, 2]); await desktop.click(control('Roll'));
    await desktop.wait(`Number(document.querySelector('#local-board').dataset.revision) === ${reducedRevision}`);
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false');
    assert.equal((await snapshot(desktop)).turn.seats[0].position, 1);
    await desktop.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    await seed((turn) => { turn.seats[0].position = 12; });
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false');
    assert.equal((await snapshot(desktop)).turn.seats[0].position, 12);
    await desktop.run("(() => { const game = JSON.parse(sessionStorage.getItem('local-game')); const row = [...game.history].reverse().find(({ events }) => events.some(({ type }) => type === 'MovementAccepted')); window.originalAcceptanceFetch ??= window.fetch; window.duplicateRouteReply = { snapshot: game.snapshot, history: [row] }; window.fetch = async (...args) => { if (!window.duplicateRouteReply || !String(args[0]).includes('/api/local/sync')) return window.originalAcceptanceFetch(...args); const body = window.duplicateRouteReply; window.duplicateRouteReply = null; return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }); }; })()");
    await Bun.sleep(1300);
    await desktop.run('window.fetch = window.originalAcceptanceFetch');
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false', 'duplicate route history cannot replay a completed route');
    const malformedRoom = store.read().find((entry) => entry.id === roomId);
    malformedRoom.turn.seats[0].position = 15; malformedRoom.revision += 1;
    malformedRoom.history.push({ revision: malformedRoom.revision, events: [{ type: 'MovementAccepted', kind: 'traversed', seatId: ids[0], fromPosition: 12, positions: [13, 15], toPosition: 15, reason: 'test-fixture' }] });
    store.write(store.read().map((entry) => entry.id === roomId ? malformedRoom : entry));
    await desktop.wait(`Number(document.querySelector('#local-board').dataset.revision) === ${malformedRoom.revision}`);
    assert.equal((await snapshot(desktop)).turn.seats[0].position, 15);
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false', 'malformed route facts settle at the accepted position');
    const gapRoom = store.read().find((entry) => entry.id === roomId);
    gapRoom.turn.seats[0].position = 15; gapRoom.revision += 1; gapRoom.history.push({ revision: gapRoom.revision, events: [] });
    gapRoom.turn.seats[0].position = 20; gapRoom.revision += 1; gapRoom.history.push({ revision: gapRoom.revision, events: [] }); store.write(store.read().map((entry) => entry.id === roomId ? gapRoom : entry));
    await desktop.wait(`Number(document.querySelector('#local-board').dataset.revision) === ${gapRoom.revision}`);
    assert.equal((await snapshot(desktop)).turn.seats[0].position, 20);
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false', 'multiple new revisions settle to the latest snapshot');

    await seed((turn) => { turn.phase = 'AwaitRoll'; turn.seats[0].jailed = false; turn.seats[0].position = 0; turn.seats[0].doubles = 0; turn.queue = []; });
    dice.unshift([6, 6]); await desktop.click(control('Roll'));
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'true'");
    const firstRoute = await snapshot(desktop);
    const supersedingRoom = store.read().find((entry) => entry.id === roomId);
    const oldPosition = firstRoute.turn.seats[0].position;
    const newerPosition = (oldPosition + 2) % 40;
    supersedingRoom.turn.seats[0].position = newerPosition; supersedingRoom.revision += 1;
    supersedingRoom.history.push({ revision: supersedingRoom.revision, events: [{ type: 'MovementAccepted', kind: 'traversed', seatId: ids[0],
      fromPosition: oldPosition, positions: [(oldPosition + 1) % 40, newerPosition], toPosition: newerPosition, reason: 'test-superseding-route' }] });
    store.write(store.read().map((entry) => entry.id === roomId ? supersedingRoom : entry));
    await desktop.wait(`Number(document.querySelector('#local-board').dataset.revision) === ${supersedingRoom.revision}`);
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false', 'newer accepted state cancels the old route without starting the new one');
    assert.equal((await snapshot(desktop)).turn.seats[0].position, newerPosition);
    const newestToken = await desktop.run(`JSON.parse(document.querySelector('#local-board').dataset.tokenPositions).find(({ seatId }) => seatId === ${JSON.stringify(ids[0])})`);
    assert.deepEqual({ x: newestToken.x, y: newestToken.y }, expectedTokenPoint(newerPosition, (await snapshot(desktop)).turn.seats, ids[0]), 'supersession draws the accepted cell');

    await seed((turn) => { turn.seats[0].position = 38; }); dice.unshift([1, 2]); await desktop.click(control('Roll'));
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'true'");
    const hiddenAccepted = await snapshot(desktop);
    await desktop.run("(() => { window.originalDocumentHidden = Object.getOwnPropertyDescriptor(document, 'hidden'); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); })()");
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'false'");
    await desktop.run("(() => { if (window.originalDocumentHidden) Object.defineProperty(document, 'hidden', window.originalDocumentHidden); else delete document.hidden; })()");
    assert.equal((await snapshot(desktop)).turn.seats[0].position, hiddenAccepted.turn.seats[0].position);

    await seed((turn) => { turn.phase = 'AwaitRoll'; turn.seats[0].jailed = false; turn.seats[0].position = 38; turn.queue = []; });
    await desktop.run("(() => { window.originalDocumentHidden = Object.getOwnPropertyDescriptor(document, 'hidden'); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); })()");
    const hiddenArrivalRevision = await desktop.run("JSON.parse(sessionStorage.getItem('local-game')).snapshot.revision + 1");
    dice.unshift([1, 2]); await desktop.click(control('Roll'));
    await desktop.wait(`Number(document.querySelector('#local-board').dataset.revision) === ${hiddenArrivalRevision}`);
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false', 'a route accepted while already hidden stays settled');
    const hiddenArrival = await snapshot(desktop);
    assert.equal(hiddenArrival.turn.seats[0].position, 1);
    await desktop.run("(() => { if (window.originalDocumentHidden) Object.defineProperty(document, 'hidden', window.originalDocumentHidden); else delete document.hidden; })()");
    const origin = await desktop.run('performance.timeOrigin');
    await seed((turn) => { turn.seats[0].position = 38; }); dice.unshift([1, 2]); await desktop.click(control('Roll'));
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'true'");
    await desktop.call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await desktop.call('Page.reload'); await desktop.wait(`performance.timeOrigin !== ${origin}`);
    await desktop.wait("document.querySelector('#local-board')?.dataset.animating === 'false' && document.querySelector('#local-board')?.dataset.revision");
    const refreshed = await snapshot(desktop);
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false');
    assert.equal((await desktop.run("JSON.parse(sessionStorage.getItem('local-game')).snapshot.turn.seats[0].position")), refreshed.turn.seats[0].position);

    console.log(JSON.stringify({ result: 'PASS', contract: 'ST-603 / AC-43–44', browser: (await send('Browser.getVersion')).product, viewport: '1280×720 CSS pixels', routes: ['clockwise wrap', 'chained backward card move', 'queued movement without Rolled', 'per-cell visitation trace'], recovery: ['direct jail transfer', 'failed jail roll', 'Skip', 'reduced motion', 'hidden-page cancellation', 'refresh during movement', 'resize', 'legacy and malformed route history', 'duplicate delivery', 'revision gap'], commandsFromPresentation: 0 }, null, 2));
  } else if (st602Only) {
    const url = new URL('/local', server.url).href;
    const sizes = [[1280, 720], [1920, 1080], [2560, 1440], [3840, 2160]];
    for (const [index, [width, height]] of sizes.entries()) {
      const page = await tab(width, false, true, height);
      const seats = index % 2 ? 4 : 2;
      dice.unshift(...Array.from({ length: seats }, (_, seat) => [1, seat + 1]));
      await setup(page, url, false, seats);
      await page.wait("document.querySelector('#local-board')?.dataset.revision");
      await assertPainted(page, '#local-handoff', '#confirm-handoff');
      assert.equal(await page.run(`(() => {
        const visible = selector => {
          const rect = document.querySelector(selector).getBoundingClientRect();
          return rect.width > 0 && rect.top >= 0 && rect.bottom <= innerHeight && rect.right <= innerWidth;
        };
        return scrollY === 0 && visible('#local-board canvas') && visible('#confirm-handoff');
      })()`), true, `Board and handoff fit before scrolling at ${width}×${height}`);
      await shot(page, `family-monopoly-st602-${width}-handoff.png`);
      const before = await snapshot(page);
      const tile = await page.run(`(() => {
        const canvas = document.querySelector('#local-board canvas');
        const bounds = canvas.getBoundingClientRect();
        return { x: bounds.left + bounds.width * 637.5 / 755, y: bounds.top + bounds.height * 702.5 / 755 };
      })()`);
      await page.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...tile });
      await page.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...tile });
      await page.wait("document.querySelector('#local-space-details[open] canvas') !== null");
      assert.match(await page.run("document.querySelector('#local-space-copy').textContent"), /VN-S01/);
      await page.key('Escape', 'Escape', 27);
      await page.wait("!document.querySelector('#local-space-details').open");
      await page.click('[data-inspect-seat]');
      await page.wait("document.querySelector('#local-seat-dialog[open] canvas') !== null");
      assert.match(await page.run("document.querySelector('#local-seat-detail').textContent"), /1.200/);
      await page.key('Escape', 'Escape', 27);
      await page.wait("!document.querySelector('#local-seat-dialog').open && Boolean(document.activeElement.dataset.inspectSeat)");
      await handoff(page);
      assert.deepEqual(await snapshot(page), before);
      const other = before.turn.seats.find(({ id }) => id !== before.turn.activeSeatId);
      await choose(page, other.id);
      assert.match(await page.run("document.querySelector('#handoff-context').textContent"), /Lượt của/);
      assert.deepEqual(await snapshot(page), before);
      const focusedSeat = await page.run(`(() => {
        const button = document.querySelector('[data-inspect-seat]');
        button.focus();
        return button.dataset.inspectSeat;
      })()`);
      const records = store.read();
      const room = records.find(({ id }) => id === before.roomId);
      room.revision += 1;
      room.history.push({ revision: room.revision, events: [] });
      store.write(records);
      await page.wait(`Number(document.querySelector('#local-match').dataset.revision) === ${room.revision}`);
      assert.equal(await page.run("document.activeElement.dataset.inspectSeat"), focusedSeat);
      await page.call('Page.reload');
      await page.wait("document.querySelector('#local-board')?.dataset.revision");
      assert.equal((await snapshot(page)).roomId, before.roomId);
      assert.equal(await page.run("document.querySelectorAll('#local-spaces button').length"), 40);
      console.log(`ST-602 ${width}×${height}, ${seats} seats: passed`);
    }
  } else if (st206Only) {
    const evidence = [];
    const browser = await send('Browser.getVersion');
    // Independent saved checkpoints, never a claim of an uninterrupted match.
    for (const count of [2, 4]) {
      for (const touch of [false, true]) {
        dice.splice(0, dice.length, [6, 6], [5, 5], [4, 4], [3, 3]);
        desktop = await tab(touch ? 360 : 1440, touch, touch);
        await setup(desktop, new URL('/local', server.url).href, touch, count);
        const initial = await snapshot(desktop); roomId = initial.roomId;
        baseTurn = structuredClone(store.read().find((room) => room.id === roomId).turn);
        const seats = initial.turn.seats.map(({ id }) => id);
        const action = async (selector) => {
          const origin = selector === '#new-local' ? await desktop.run('performance.timeOrigin') : null;
          if (touch) await desktop.tap(selector);
          else { await desktop.run(`document.querySelector(${JSON.stringify(selector)}).focus()`); await desktop.key('Enter', 'Enter', 13); }
          if (selector === '#new-local' && await desktop.run('performance.timeOrigin') !== origin) {
            await desktop.wait("document.readyState === 'complete' && document.querySelector('#local-setup') && !document.querySelector('#local-setup').hidden");
          } else await desktop.wait("document.querySelector('#new-local') && !document.querySelector('#new-local').disabled");
        };
        await handoff(desktop, touch);
        const checkpoint = async (change) => { await seed(change, touch); await desktop.wait("!document.querySelector('#local-controls').disabled"); };
        const command = (body, actor = 0) => desktop.run(`(async () => {
          const game = JSON.parse(sessionStorage.getItem('local-game'));
          const response = await fetch('/api/local/command', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + game.sessions[${actor}].session }, body: JSON.stringify(${JSON.stringify(body)}) });
          return { status: response.status, body: await response.json() };
        })()`);
        const before = await snapshot(desktop);
        const unauthorized = await command({ id: crypto.randomUUID(), expectedRevision: before.revision, type: 'Roll', payload: {} }, 1);
        const stale = await command({ id: crypto.randomUUID(), expectedRevision: 0, type: 'Roll', payload: {} });
        assert.equal(unauthorized.status, 400); assert.equal(stale.status, 409);
        assert.deepEqual(await snapshot(desktop), before);
        // Confirm cancellation leaves this browser's session and server records intact.
        const saved = await desktop.run("sessionStorage.getItem('local-game')");
        desktop.dialog(false); await action('#new-local');
        assert.equal(await desktop.run("sessionStorage.getItem('local-game')"), saved);
        dice.unshift([1, 2]); await action(control('Roll')); await desktop.wait(enabled('Buy'));
        await assertCommittedRoll(desktop);
        await desktop.run(`(() => { const original = window.fetch; let lost = false; window.fetch = async (path, options) => { const response = await original(path, options); if (!lost && path === '/api/local/command' && JSON.parse(options.body).type === 'Buy') { lost = true; throw new TypeError('injected response loss'); } return response; }; })()`);
        await action(control('Buy')); await desktop.wait("!document.querySelector('#local-retry').hidden && !document.querySelector('#retry-command').disabled");
        const bought = await snapshot(desktop); await action('#retry-command'); await handoff(desktop, touch); await desktop.wait(enabled('EndTurn'));
        assert.deepEqual((await snapshot(desktop)).turn, bought.turn);
        assert.equal((await snapshot(desktop)).revision, bought.revision);
        const purchaseEvents = store.read().find((room) => room.id === roomId).history.flatMap(({ events }) => events).filter(({ type }) => type === 'PropertyBought');
        assert.equal(purchaseEvents.length, 1);
        await checkpoint((turn) => { turn.phase = 'AwaitPurchase'; turn.purchase = { spaceId: 'VN-S01' }; turn.queue = [{ kind: 'finishRoll', seatId: seats[0] }]; });
        await action(control('Decline')); await desktop.wait(enabled('Bid')); await action(control('Bid'));
        for (const id of seats.slice(1)) {
          await desktop.run(`(() => { const select = document.querySelector('#local-actor'); select.value = ${JSON.stringify(id)}; select.dispatchEvent(new Event('change')); })()`);
          await handoff(desktop, touch); await action(control('Pass'));
          await desktop.wait("!document.querySelector('#local-controls').disabled || !document.querySelector('#local-handoff').hidden");
        }
        await desktop.wait("document.querySelector('#local-history').textContent.includes('thắng đấu giá')");
        assert.equal((await snapshot(desktop)).turn.ownership['VN-S01'], seats[0]);
        await checkpoint((turn) => { turn.seats[0].position = 4; turn.decks.chance = ['VN-C10', ...turn.decks.chance.filter((id) => id !== 'VN-C10')]; });
        dice.unshift([1, 2]); await action(control('Roll')); await desktop.wait(enabled('EndTurn'));
        assert.match(await desktop.run("document.querySelector('#local-outcome').textContent"), /70 xu/);
        await checkpoint((turn) => { turn.phase = 'AwaitDebt'; turn.seats[0].cash = 80; turn.pendingDebt = { kind: 'payment', from: seats[0], to: seats[1], amount: 40, sourceId: 'VN-S39', ledgerType: 'RentPaid' }; turn.queue = [{ kind: 'finishRoll', seatId: seats[0] }]; });
        await action(control('SettleDebt')); await desktop.wait(enabled('EndTurn'));
        assert.equal((await snapshot(desktop)).turn.seats[0].cash, 40);
        await checkpoint((turn) => { turn.ownership = { 'VN-S01': seats[0] }; });
        await action('#trade-details summary');
        await desktop.run(`document.querySelector('#trade-properties-${seats[0]}').options[0].selected = true`);
        await action(control('OfferTrade')); await desktop.wait(enabled('ConfirmOfferTrade')); await action(control('ConfirmOfferTrade'));
        await desktop.wait(enabled('TradeHandoff')); await action(control('TradeHandoff')); await handoff(desktop, touch);
        await desktop.wait(enabled('AcceptTrade')); await action(control('AcceptTrade'));
        await desktop.wait("document.querySelector('#local-history').textContent.includes('hoàn tất giao dịch')");
        assert.equal((await snapshot(desktop)).turn.ownership['VN-S01'], seats[1]);
        await desktop.run("window.originalFetch = window.fetch; window.fetch = (path, options) => path.startsWith('/api/local/sync') ? Promise.reject(new TypeError('disconnect')) : window.originalFetch(path, options)");
        await desktop.wait("!document.querySelector('#local-connection').hidden && document.querySelector('#local-controls').disabled");
        await desktop.run('window.fetch = window.originalFetch'); await desktop.wait("document.querySelector('#local-connection').hidden");
        await checkpoint((turn) => {
          turn.phase = 'AwaitDebt'; turn.seats[0].cash = 0;
          turn.seats.slice(2).forEach((seat) => { seat.eliminated = true; });
          turn.ownership = { 'VN-S14': seats[0] }; turn.mortgages = { 'VN-S14': true };
          turn.pendingDebt = { kind: 'payment', from: seats[0], to: seats[1], amount: 10 };
        });
        await action(control('Bankrupt')); await desktop.wait("!document.querySelector('#local-handoff').hidden"); await handoff(desktop, touch);
        await desktop.wait(enabled('ChooseMortgage'));
        assert.equal(await desktop.run("document.querySelector('#local-winner').hidden"), true);
        const acquisition = await snapshot(desktop); assert.equal(acquisition.status, 'InMatch');
        const rejectedChoice = await command({ id: crypto.randomUUID(), expectedRevision: 0, type: 'ChooseMortgage', payload: { choice: 'keep' } }, 1);
        assert.equal(rejectedChoice.status, 409); assert.deepEqual(await snapshot(desktop), acquisition);
        assert.equal(await desktop.run("document.querySelector('#local-winner').hidden"), true);
        await action(control('ChooseMortgage')); await desktop.wait("!document.querySelector('#local-winner').hidden");
        const finished = await snapshot(desktop); assert.equal(finished.status, 'Finished'); assert.equal(finished.turn.winnerSeatId, seats[1]);
        await desktop.wait("document.activeElement.id === 'local-finish-heading'");
        assert.equal(await desktop.run("document.querySelector('#local-controls').hidden && document.querySelector('#local-actions').querySelectorAll('[data-command]').length === 0"), true);
        assert.doesNotMatch(await desktop.run("document.querySelector('#local-match').textContent"), /đang đến lượt|Lượt của/);
        assert.match(await desktop.run("document.querySelector('#local-board').dataset.centerText"), /Ván đã kết thúc/);
        assert.match(await desktop.run("document.querySelector('#local-board').dataset.centerText"), new RegExp(finished.seats.find(({ id }) => id === seats[1]).name));
        const summary = await desktop.run("document.querySelector('#local-final-seats').textContent");
        assert.equal(await desktop.run("document.querySelectorAll('#local-final-seats li').length"), count);
        assert.match(summary, /Đã phá sản/); assert.match(summary, /thế chấp/);
        const expectedHoldings = await desktop.run(`(() => {
          const game = JSON.parse(sessionStorage.getItem('local-game')); const { turn } = game.snapshot;
          return turn.seats.map((seat) => game.board.spaces.filter((space) => turn.ownership[space.id] === seat.id).map((space) => ({ name: game.board.copy[space.labelKey], mortgaged: Boolean(turn.mortgages[space.id]), level: turn.buildings[space.id] ?? 0 })));
        })()`);
        for (const [index, seat] of finished.turn.seats.entries()) {
          const row = await desktop.run(`document.querySelectorAll('#local-final-seats li')[${index}].textContent`);
          assert.ok(row.includes(new Intl.NumberFormat('vi-VN').format(seat.cash) + ' xu'));
          assert.ok(row.includes(seat.eliminated ? 'Đã phá sản' : 'Không phá sản'));
          for (const holding of expectedHoldings[index]) {
            assert.ok(row.includes(holding.name));
            if (holding.mortgaged) assert.ok(row.includes('(thế chấp)'));
            if (holding.level) assert.ok(row.includes(holding.level === 5 ? '1 khách sạn' : `${holding.level} nhà`));
          }
        }
        if (count === 2) {
          await action('#celebrate-local');
          assert.equal(await desktop.run("document.querySelector('#local-winner').classList.contains('celebrating')"), true);
          if (touch) assert.equal(await desktop.run("getComputedStyle(document.querySelector('#local-winner')).animationName"), 'none');
          await desktop.run("document.querySelector('#new-local').focus()"); await Bun.sleep(1200);
          assert.equal(await desktop.run("document.querySelector('#local-winner').classList.contains('celebrating')"), true);
          assert.equal(await desktop.run('document.activeElement.id'), 'new-local');
        }
        await action('#stop-local-celebration');
        assert.equal(await desktop.run("document.querySelector('#local-winner').classList.contains('celebrating')"), false);
        assert.deepEqual((await snapshot(desktop)).turn, finished.turn);
        // A periodic sync must leave user focus where it is.
        await desktop.run("document.querySelector('#new-local').focus()"); await Bun.sleep(1200);
        assert.equal(await desktop.run('document.activeElement.id'), 'new-local');
        await desktop.call('Page.reload'); await desktop.wait("document.querySelector('#local-winner') && !document.querySelector('#local-winner').hidden");
        assert.equal(await desktop.run("document.querySelector('#local-final-seats').textContent"), summary);
        assert.match(await desktop.run("document.querySelector('#local-announcement').textContent"), /thắng ván chơi/);
        assert.equal(await desktop.run("document.querySelector('#local-winner').classList.contains('celebrating')"), false);
        const sound = '#local-sound-toggle';
        const pressed = "document.querySelector('#local-sound-toggle').getAttribute('aria-pressed')";
        assert.equal(await desktop.run(pressed), 'false');
        // Simulate unavailable audio and ensure the control leaves the result intact.
        await desktop.run('window.AudioContext = undefined; window.webkitAudioContext = undefined');
        await desktop.click(sound);
        await desktop.wait(pressed + " === 'true'");
        await desktop.click(sound);
        await desktop.wait(pressed + " === 'false'");
        assert.deepEqual((await snapshot(desktop)).turn, finished.turn);
        assert.equal(await desktop.run('document.documentElement.scrollWidth'), touch ? 360 : 1440);
        assert.ok(await desktop.run("document.querySelector('#celebrate-local').getBoundingClientRect().height >= 44"));
        const capture = `family-monopoly-st206-${count}-${touch ? 'phone' : 'desktop'}.png`;
        await desktop.run("document.querySelector('#local-winner').scrollIntoView({ block: 'center' })"); await shot(desktop, capture);
        const retained = store.read().find((room) => room.id === roomId);
        evidence.push({ seats: count, viewport: touch ? 360 : 1440, input: touch ? 'touch' : 'keyboard', reducedMotion: touch, replacementSetupInput: 'keyboard',
          rejected: { unauthorized: unauthorized.status, stale: stale.status, revision: before.revision },
          retry: { revision: bought.revision, propertyBoughtEvents: purchaseEvents.length },
          acquisitionRevision: acquisition.revision, finishedRevision: finished.revision,
          finishEvents: retained.history.flatMap(({ events }) => events).filter(({ type }) => ['SeatBankrupted', 'MatchFinished'].includes(type)).map(({ type }) => type), capture: '/tmp/' + capture });
        desktop.dialog(true); await action('#new-local'); await desktop.wait("document.querySelector('#local-setup') && !document.querySelector('#local-setup').hidden");
        assert.equal(await desktop.run("sessionStorage.getItem('local-game')"), null);
        assert.deepEqual(store.read().find((room) => room.id === roomId).turn, retained.turn);
        // Also exercise confirmed unfinished replacement without deleting server state.
        dice.splice(0, dice.length, [6, 6], [5, 5], [4, 4], [3, 3]);
        // Supplementary replacement fixture uses keyboard submit; primary setup above uses the journey input.
        await setup(desktop, new URL('/local', server.url).href, false, count);
        const unfinished = await snapshot(desktop);
        desktop.dialog(true); await action('#new-local'); await desktop.wait("document.querySelector('#local-setup') && !document.querySelector('#local-setup').hidden");
        assert.ok(store.read().some((room) => room.id === unfinished.roomId && room.status === 'InMatch'));
      }
    }
    console.log(JSON.stringify({ result: 'PASS', contracts: 'ST-206 / B-16 / R-08 / AC-16, AC-23, AC-33–38', browser: browser.product,
      fixtures: 'Temporary file-store saved checkpoints, production HTTP/UI; not uninterrupted naturally played matches', evidence,
      familyGate: 'OPEN: no real participant observations, physical-device or B-09 approvals' }, null, 2));
  } else if (st204Only) {

    await handoff(desktop);
    await seed((turn) => { turn.seats[0].position = 4; turn.decks.chance = ['VN-C10', ...turn.decks.chance.filter((id) => id !== 'VN-C10')]; });
    dice.unshift([1, 2]);
    await desktop.click(control('Roll')); await desktop.wait(enabled('EndTurn'));
    const outcome = () => desktop.run("document.querySelector('#local-outcome').textContent");
    assert.match(await outcome(), /Hoàn tất một đơn hàng/);
    assert.match(await outcome(), /An.*70 xu.*Ngân hàng/);
    assert.match(await outcome(), /An: 1[.,]270 xu/);
    const cardState = await snapshot(desktop);
    const destination = await desktop.run(`(() => { const b = JSON.parse(sessionStorage.getItem('local-game')).board; return b.copy[b.spaces[${cardState.turn.seats[0].position}].labelKey]; })()`);
    assert.ok((await outcome()).includes(`Hiện tại: ${destination}.`));
    const savedOutcome = await outcome();
    const revision = (await snapshot(desktop)).revision;
    await desktop.call('Page.reload'); await desktop.wait("document.querySelector('#local-match')?.dataset.revision === '" + revision + "'");
    await handoff(desktop); assert.equal(await outcome(), savedOutcome);
    await seed((turn) => { turn.seats[0].position = 4; turn.decks.chance = ['VN-C01', ...turn.decks.chance.filter((id) => id !== 'VN-C01')]; });
    dice.unshift([1, 2]);
    await desktop.click(control('Roll')); await desktop.wait(enabled('EndTurn'));
    const moved = await snapshot(desktop);
    const movedName = await desktop.run(`(() => { const b = JSON.parse(sessionStorage.getItem('local-game')).board; return b.copy[b.spaces[${moved.turn.seats[0].position}].labelKey]; })()`);
    assert.ok((await outcome()).includes(`Hiện tại: ${movedName}.`));
    assert.match(await outcome(), /160 xu khi qua quảng trường/);
    await seed((turn) => {
      turn.seats[0].position = 33; turn.seats[0].cash = 0;
      turn.decks.chance = ['VN-C07', ...turn.decks.chance.filter((id) => id !== 'VN-C07')];
      turn.decks.community = ['VN-M11', ...turn.decks.community.filter((id) => id !== 'VN-M11')];
    });
    dice.unshift([1, 2]);
    await desktop.click(control('Roll')); await desktop.wait("document.querySelector('[data-command=SettleDebt]') !== null");
    const chained = await snapshot(desktop);
    assert.equal(chained.turn.pendingDebt.sourceId, 'VN-M11');
    const cards = await desktop.run("[...document.querySelectorAll('#local-outcome-items li')].map((item) => item.textContent)");
    assert.equal(cards.length, 2);
    assert.ok(cards[0].includes('Quay lại tìm chiếc ô.'));
    assert.ok(cards[1].includes('Mua cây cho sân chung.'));
    assert.ok(!cards[0].includes('Hiện tại:') && !cards[0].includes('Đang chờ'));
    assert.ok(cards[1].includes('Hiện tại:') && cards[1].includes('Đang chờ An trả 20 xu'));
    await seed((turn) => { turn.phase = 'AwaitDebt'; turn.seats[0].cash = 80; turn.pendingDebt = { kind: 'payment', from: ids[0], to: ids[1], amount: 40, sourceId: 'VN-S39', ledgerType: 'RentPaid' }; turn.queue = [{ kind: 'finishRoll', seatId: ids[0] }]; });
    await desktop.run(`(() => { const original = window.fetch; let lost = false; window.fetch = async (path, options) => { const response = await original(path, options); if (!lost && path === '/api/local/command' && JSON.parse(options.body).type === 'SettleDebt') { lost = true; throw new TypeError('lost response'); } return response; }; })()`);
    await desktop.click(control('SettleDebt')); await desktop.wait("!document.querySelector('#retry-command').disabled && !document.querySelector('#local-retry').hidden");
    assert.match(await outcome(), /An.*40 xu.*Bình/);
    const paid = await snapshot(desktop);
    for (const seat of paid.turn.seats.slice(0, 2)) assert.ok((await outcome()).includes(new Intl.NumberFormat('vi-VN').format(seat.cash) + ' xu'));
    assert.ok((await outcome()).includes(await desktop.run("(() => { const b = JSON.parse(sessionStorage.getItem('local-game')).board; return b.copy[b.spaces[39].labelKey]; })()")));
    const paymentOutcome = await outcome();
    await desktop.click('#retry-command'); await handoff(desktop); await desktop.wait(enabled('EndTurn'));
    assert.equal(await outcome(), paymentOutcome); assert.equal((await snapshot(desktop)).turn.seats[0].cash, 40);
    await desktop.run(`(() => { const original = window.fetch; let gap = false; window.fetch = async (path, options) => {
      if (path.startsWith('/api/local/sync?since=') && !gap) { gap = true; return new Response(JSON.stringify({ error: 'ResyncRequired' }), { status: 409 }); }
      const response = await original(path, options);
      if (gap && path === '/api/local/sync?since=0') { const result = await response.json(); result.history = result.history.flatMap((row) => [row, row]); window.gapRecovered = true; return new Response(JSON.stringify(result)); }
      return response;
    }; })()`);
    await desktop.wait("window.gapRecovered && document.querySelector('#local-announcement').textContent === ''");
    assert.equal(await outcome(), paymentOutcome);
    const recovered = await snapshot(desktop);
    assert.deepEqual(recovered.turn, paid.turn);
    for (const seat of recovered.turn.seats.slice(0, 2)) assert.ok((await outcome()).includes(new Intl.NumberFormat('vi-VN').format(seat.cash) + ' xu'));
    assert.equal(await desktop.run("[...document.querySelectorAll('#local-history li')].filter((item) => item.textContent.includes('An trả 40 xu tiền thuê cho Bình')).length"), 1);
    assert.equal(await desktop.run("[...document.querySelectorAll('#local-outcome-items li')].filter((item) => item.textContent.includes('An trả 40 xu tiền thuê cho Bình')).length"), 1);
    assert.equal(await desktop.run("(() => { const h = JSON.parse(sessionStorage.getItem('local-game')).history; return h.length === new Set(h.map(({ revision }) => revision)).size; })()"), true);

    await seed((turn) => { turn.phase = 'AwaitPurchase'; turn.purchase = { spaceId: 'VN-S01' }; turn.seats[0].position = 1; turn.queue = [{ kind: 'finishRoll', seatId: ids[0] }]; });
    await desktop.click(control('Decline')); await desktop.wait(enabled('Bid'));
    assert.match(await desktop.run("document.querySelector('#local-auction-terms').textContent"), /10 xu/);
    await choose(desktop, ids[2]); await desktop.click(control('Bid'));
    await desktop.wait("document.querySelector('#local-auction-leader').textContent.includes('Chi dẫn đầu')");
    assert.equal(await desktop.run("document.querySelector('#local-bid').min"), '11');
    assert.equal(await desktop.run("document.querySelector('[data-command=Pass]').disabled"), true);
    for (const id of [ids[0], ids[1], ids[3]]) { await choose(desktop, id); await desktop.click(control('Pass')); await desktop.wait("!document.querySelector('#local-controls').disabled || !document.querySelector('#local-handoff').hidden"); }
    await desktop.wait("document.querySelector('#local-outcome').textContent.includes('thắng đấu giá')");
    assert.ok((await outcome()).includes(await desktop.run("(() => { const b = JSON.parse(sessionStorage.getItem('local-game')).board; return b.copy[b.spaces[1].labelKey]; })()")));
    assert.equal((await snapshot(desktop)).turn.ownership['VN-S01'], ids[2]);
    assert.equal((await outcome()).match(/thắng đấu giá/g).length, 1);
    await seed((turn) => {
      turn.phase = 'Auction'; turn.stock.houses = 1;
      turn.ownership = { 'VN-S01': ids[0], 'VN-S03': ids[0], 'VN-S06': ids[1], 'VN-S08': ids[1], 'VN-S09': ids[1] };
      turn.auction = { kind: 'building', targets: { [ids[0]]: 'VN-S01', [ids[1]]: 'VN-S06' }, eligibleSeatIds: [ids[0], ids[1]], highBid: null, resumePhase: 'AwaitEnd' };
    });
    await choose(desktop, ids[1]); await desktop.click(control('Bid'));
    await desktop.wait("document.querySelector('#local-auction-leader').textContent.includes('Bình dẫn đầu')");
    await choose(desktop, ids[0]); await desktop.click(control('Pass'));
    await desktop.wait("document.querySelector('#local-outcome').textContent.includes('thắng đấu giá')");
    const buildingState = await snapshot(desktop);
    assert.equal(buildingState.turn.buildings['VN-S06'], 1);
    assert.ok((await outcome()).includes(await desktop.run("(() => { const b = JSON.parse(sessionStorage.getItem('local-game')).board; return b.copy[b.spaces[6].labelKey]; })()")));
    await seed((turn) => { turn.phase = 'AwaitPurchase'; turn.purchase = { spaceId: 'VN-S01' }; turn.seats[0].position = 1; turn.queue = [{ kind: 'finishRoll', seatId: ids[0] }]; });
    await desktop.click(control('Decline')); await desktop.wait(enabled('Bid'));
    for (const id of ids) { await choose(desktop, id); await desktop.click(control('Pass')); await desktop.wait("!document.querySelector('#local-controls').disabled || !document.querySelector('#local-handoff').hidden"); }
    await desktop.wait("document.querySelector('#local-outcome').textContent.includes('vẫn ở ngân hàng')");
    const allPass = await snapshot(desktop);
    assert.equal(allPass.turn.ownership['VN-S01'], undefined);
    assert.equal(allPass.turn.auction, undefined);
    await handoff(phone, true);
    // Reuse the same authoritative match at phone width for equivalent outcome text.
    const bundle = await desktop.run("sessionStorage.getItem('local-game')");
    await phone.run(`sessionStorage.setItem('local-game', ${JSON.stringify(bundle)})`);
    await phone.call('Page.reload'); await phone.wait("document.querySelector('#local-outcome')?.textContent.includes('vẫn ở ngân hàng')");
    await handoff(phone, true); assert.equal(await phone.run('document.documentElement.scrollWidth'), 360);
    assert.equal(await phone.run(`(() => { const outcome = document.querySelector('#local-outcome'); outcome.scrollIntoView({ block: 'center' }); const rect = outcome.getBoundingClientRect(); const style = getComputedStyle(outcome); return !outcome.hidden && style.display !== 'none' && style.visibility === 'visible' && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= 360 && rect.bottom > 0 && rect.top < innerHeight; })()`), true);
    assert.deepEqual((await snapshot(phone)).turn, allPass.turn);

    const disconnectedOutcome = await phone.run(`(() => {
      const outcome = document.querySelector('#local-outcome');
      const rect = outcome.getBoundingClientRect(); const style = getComputedStyle(outcome);
      return { text: outcome.textContent, visible: !outcome.hidden && style.display !== 'none' && style.visibility === 'visible' && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= 360 && rect.bottom > 0 && rect.top < innerHeight, width: rect.width, height: rect.height };
    })()`);
    await phone.run("window.originalFetch = window.fetch; window.fetch = (path, options) => path.startsWith('/api/local/sync') ? Promise.reject(new TypeError('disconnect')) : window.originalFetch(path, options)");
    await phone.wait("!document.querySelector('#local-connection').hidden && document.querySelector('#local-controls').disabled");
    assert.deepEqual(await phone.run(`(() => {
      const outcome = document.querySelector('#local-outcome');
      const rect = outcome.getBoundingClientRect(); const style = getComputedStyle(outcome);
      return { text: outcome.textContent, visible: !outcome.hidden && style.display !== 'none' && style.visibility === 'visible' && Number(style.opacity) > 0 && rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.right <= 360 && rect.bottom > 0 && rect.top < innerHeight, width: rect.width, height: rect.height };
    })()`), disconnectedOutcome);
    await phone.run('window.fetch = window.originalFetch'); await phone.wait(enabled('EndTurn'));
    assert.deepEqual((await snapshot(phone)).turn, allPass.turn);
    assert.equal(await phone.run("document.querySelector('#local-outcome').textContent"), await outcome());

    await shot(desktop, 'family-monopoly-st204-desktop.png'); await shot(phone, 'family-monopoly-st204-phone.png');
    console.log(JSON.stringify({ result: 'PASS', contracts: 'ST-204 / AC-35, AC-36, AC-38', flows: ['accepted card and bank credit', 'payment cause and current balances', 'lost response and receipt retry', 'refresh', 'auction leader and minimum', 'settlement and all-pass', 'keyboard handoff', '360px touch and reduced motion', 'disconnect recovery', 'event-gap resync and duplicate history'] }, null, 2));
  } else if (st205Only) {
    await handoff(desktop);
    await seed((turn) => {
      turn.phase = 'AwaitDebt'; turn.seats[0].cash = 0; turn.ownership = { 'VN-S01': ids[0] };
      turn.pendingDebt = { kind: 'payment', from: ids[0], to: ids[1], amount: 20, ledgerType: 'RentPaid', sourceId: 'VN-S39' };
      turn.queue = [{ kind: 'finishRoll', seatId: ids[0] }];
    });
    await desktop.wait("document.querySelector('#local-context').textContent.includes('20 xu')");
    await desktop.click('#asset-details summary'); await desktop.click(control('Mortgage'));
    await desktop.wait("document.querySelector('#local-context').textContent.includes('20 xu')");
    await desktop.wait(enabled('SettleDebt')); await desktop.click(control('SettleDebt')); await desktop.wait(enabled('EndTurn'));
    assert.equal((await snapshot(desktop)).turn.seats[0].cash, 20);
    const paymentsBeforeRetry = store.read().find((entry) => entry.id === roomId).history.flatMap(({ events }) => events).filter(({ type }) => type === 'RentPaid').length;

    // A lost settlement response is retried exactly once after refresh.
    await seed((turn) => {
      turn.phase = 'AwaitDebt'; turn.seats[0].cash = 80; turn.pendingDebt = { kind: 'payment', from: ids[0], to: ids[1], amount: 40, ledgerType: 'RentPaid', sourceId: 'VN-S39' };
      turn.queue = [{ kind: 'finishRoll', seatId: ids[0] }];
    });
    await desktop.run(`(() => { const original = window.fetch; let lost = false; window.fetch = async (path, options) => { const response = await original(path, options); if (!lost && path === '/api/local/command' && JSON.parse(options.body).type === 'SettleDebt') { lost = true; throw new TypeError('lost response'); } return response; }; })()`);
    await desktop.click(control('SettleDebt')); await desktop.wait("!document.querySelector('#local-retry').hidden && !document.querySelector('#retry-command').disabled");
    const paidSnapshot = await snapshot(desktop); assert.equal(paidSnapshot.turn.seats[0].cash, 40);
    const paidEvents = store.read().find((entry) => entry.id === roomId).history.flatMap(({ events }) => events).filter(({ type }) => type === 'RentPaid');
    assert.equal(paidEvents.length, paymentsBeforeRetry + 1);
    await desktop.call('Page.reload'); await desktop.wait("!document.querySelector('#local-retry').hidden");
    assert.equal((await snapshot(desktop)).turn.seats[0].cash, 40);
    await desktop.click('#retry-command'); await desktop.wait("!document.querySelector('#local-handoff').hidden"); await handoff(desktop); await desktop.wait(enabled('EndTurn'));
    assert.equal(store.read().find((entry) => entry.id === roomId).history.flatMap(({ events }) => events).filter(({ type }) => type === 'RentPaid').length, paymentsBeforeRetry + 1);

    // Reject a stale settlement without hiding the pending debt; the player can issue a fresh intent.
    await seed((turn) => {
      turn.phase = 'AwaitDebt'; turn.seats[0].cash = 80; turn.pendingDebt = { kind: 'payment', from: ids[0], to: ids[1], amount: 40, ledgerType: 'RentPaid', sourceId: 'VN-S39' };
      turn.queue = [{ kind: 'finishRoll', seatId: ids[0] }];
    });
    const staleRoom = store.read().find((entry) => entry.id === roomId); staleRoom.revision += 1; staleRoom.history.push({ revision: staleRoom.revision, events: [] });
    store.write(store.read().map((entry) => entry.id === roomId ? staleRoom : entry));
    await desktop.click(control('SettleDebt'));
    await desktop.wait("document.querySelector('#local-error').textContent.includes('Ván chơi vừa thay đổi')");
    await desktop.wait("document.querySelector('#local-context').textContent.includes('40 xu')");
    assert.equal((await snapshot(desktop)).turn.seats[0].cash, 80);
    await handoff(desktop);
    await desktop.click(control('SettleDebt')); await desktop.wait(enabled('EndTurn'));
    assert.equal((await snapshot(desktop)).turn.seats[0].cash, 40);

    assert.equal(await desktop.run("document.querySelector('#local-purchase-actions > legend')?.textContent"), 'Mua khu đất hoặc mở đấu giá');

    // A retry rejected at the same revision must reopen handoff before any fresh intent.
    await seed((turn) => {
      turn.phase = 'AwaitDebt'; turn.seats[0].cash = 80;
      turn.pendingDebt = { kind: 'payment', from: ids[0], to: ids[1], amount: 40, ledgerType: 'RentPaid', sourceId: 'VN-S39' };
      turn.queue = [{ kind: 'finishRoll', seatId: ids[0] }];
    });
    await desktop.wait(enabled('SettleDebt'));
    const beforeRejectedRetry = await snapshot(desktop);
    await desktop.run(`(() => {
      const original = window.fetch;
      let firstBody;
      window.fetch = async (path, options) => {
        if (path !== '/api/local/command' || JSON.parse(options.body).type !== 'SettleDebt') return original(path, options);
        if (!firstBody) {
          firstBody = options.body;
          throw new TypeError('No response before settlement reached the server');
        }
        window.fetch = original;
        if (options.body !== firstBody) throw new Error('Retry changed the original intent');
        return new Response(JSON.stringify({ error: 'ActionRejected' }), { status: 400 });
      };
    })()`);
    await desktop.click(control('SettleDebt'));
    await desktop.wait("!document.querySelector('#local-retry').hidden && !document.querySelector('#retry-command').disabled");
    assert.equal(await desktop.run("document.querySelector('#local-handoff').hidden"), true);
    await desktop.click('#retry-command');
    await desktop.wait("document.querySelector('#local-retry').hidden && !document.querySelector('#local-handoff').hidden && !document.querySelector('#confirm-handoff').disabled");
    assert.match(await desktop.run("document.querySelector('#local-error').textContent"), /Thao tác không hợp lệ/);
    assert.equal(await desktop.run("document.activeElement.id === 'handoff-heading' && !document.querySelector('[data-command=SettleDebt]:enabled')"), true);
    assert.deepEqual(await snapshot(desktop), beforeRejectedRetry);
    await handoff(desktop);
    await desktop.wait(enabled('SettleDebt'));

    // Review a mortgaged trade, navigate back to edit, then let only the target accept.
    await seed((turn) => {
      turn.phase = 'AwaitEnd'; turn.pendingDebt = undefined; turn.trade = undefined; turn.seats[0].cash = 100; turn.seats[1].cash = 100;
      turn.ownership = { 'VN-S01': ids[0], 'VN-S39': ids[1] }; turn.mortgages = { 'VN-S01': true };
      turn.buildings = {}; turn.queue = [];
    });
    await desktop.click('#trade-details summary');
    await desktop.run(`(() => { document.querySelector('#trade-properties-${ids[0]}').options[0].selected = true; document.querySelector('#trade-cash-${ids[1]}').value = 20; })()`);
    await desktop.click(control('OfferTrade'));
    await desktop.wait("!document.querySelector('.trade-review').hidden");
    const review = await desktop.run("document.querySelector('.trade-review').textContent");
    assert.match(review, /Ngõ hoa Hà Nội.*đang thế chấp/i); assert.match(review, /Bình chọn giữ/); assert.match(review, /4 xu/);
    await desktop.click(".trade-review button.secondary"); assert.equal(await desktop.run("document.querySelector('.trade-review').hidden"), true);
    await desktop.run(`document.querySelector('#trade-cash-${ids[1]}').value = 22`);
    await desktop.click(control('OfferTrade')); await desktop.wait("!document.querySelector('.trade-review').hidden");
    const revisedReview = await desktop.run("document.querySelector('.trade-review').textContent");
    assert.match(revisedReview, /22 xu/); assert.equal(await desktop.run(`document.querySelector('#trade-cash-${ids[1]}').disabled`), true);
    await desktop.run(`document.querySelector('#trade-cash-${ids[1]}').value = 99`);
    await desktop.click(control('ConfirmOfferTrade')); await desktop.wait(enabled('TradeHandoff'));
    const proposerTerms = await desktop.run("document.querySelector('#local-actions').textContent");
    assert.match(proposerTerms, /Bình đưa: Tiền: 22 xu/); assert.doesNotMatch(proposerTerms, /99 xu/);
    await desktop.click(control('TradeHandoff')); await handoff(desktop);
    await desktop.wait(enabled('AcceptTrade'));
    const targetTerms = await desktop.run("document.querySelector('#local-actions').textContent");
    assert.match(targetTerms, /thế chấp/); assert.match(targetTerms, /giải chấp/);
    await desktop.click(control('AcceptTrade')); await desktop.wait(enabled('ChooseMortgage'));
    const acquisition = await desktop.run("document.querySelector('#local-actions').textContent");
    assert.match(acquisition, /trả ngay/); assert.match(acquisition, /giải chấp ngay/i);
    await desktop.click(control('ChooseMortgage')); await desktop.wait("!document.querySelector('#local-handoff').hidden"); await handoff(desktop); await desktop.wait(enabled('EndTurn'));
    const traded = await snapshot(desktop); assert.equal(traded.turn.ownership['VN-S01'], ids[1]);
    assert.equal(traded.turn.seats[1].cash, 74);

    // The recipient can cancel before any cash or property is committed.
    await seed((turn) => {
      turn.phase = 'AwaitEnd'; turn.trade = undefined; turn.pendingDebt = undefined; turn.seats[0].cash = 100; turn.seats[1].cash = 100;
      turn.ownership = { 'VN-S01': ids[0], 'VN-S39': ids[1] }; turn.mortgages = { 'VN-S01': true }; turn.buildings = {}; turn.queue = [];
    });
    await desktop.click('#trade-details summary');
    await desktop.run(`(() => { document.querySelector('#trade-cash-${ids[0]}').value = 10; document.querySelector('#trade-cash-${ids[1]}').value = 5; })()`);
    await desktop.click(control('OfferTrade')); await desktop.wait("!document.querySelector('.trade-review').hidden"); await desktop.click(control('ConfirmOfferTrade'));
    await desktop.wait(enabled('TradeHandoff')); await desktop.click(control('TradeHandoff')); await handoff(desktop);
    await desktop.wait(enabled('CancelTrade')); await desktop.click(control('CancelTrade'));
    await desktop.wait("document.querySelector('#local-history').textContent.includes('hủy đề nghị')");
    const canceled = await snapshot(desktop); assert.equal(canceled.turn.seats[0].cash, 100); assert.equal(canceled.turn.seats[1].cash, 100);

    const mobileBundle = await desktop.run("sessionStorage.getItem('local-game')");
    await phone.run(`sessionStorage.setItem('local-game', ${JSON.stringify(mobileBundle)})`); await phone.call('Page.reload');
    await phone.wait("document.querySelector('#local-match')?.dataset.revision === '" + canceled.revision + "'");
    await handoff(phone, true); await phone.tap('#trade-details summary');
    assert.equal(await phone.run("document.querySelector('#trade-details').open"), true);
    assert.equal(await phone.run(`(() => { const target = document.querySelector('#trade-properties-${ids[0]}'); if (!target?.options.length) throw Error('Expected an available mobile trade property'); target.options[0].selected = true; return target.options[0].selected; })()`), true);
    await phone.tap(control('OfferTrade')); await phone.wait("!document.querySelector('.trade-review').hidden");
    assert.ok(await phone.run("document.querySelector('[data-command=ConfirmOfferTrade]').getBoundingClientRect().height >= 44"));
    await phone.tap(control('ConfirmOfferTrade')); await phone.wait(enabled('TradeHandoff'));
    await phone.tap(control('TradeHandoff')); await handoff(phone, true); await phone.wait(enabled('AcceptTrade'));
    await phone.tap(control('AcceptTrade')); await phone.wait(enabled('ChooseMortgage'));
    await phone.tap(control('ChooseMortgage')); await phone.wait("!document.querySelector('#local-handoff').hidden"); await handoff(phone, true);
    await phone.wait("document.documentElement.scrollWidth === 360");
    assert.ok(await phone.run("document.querySelector('[data-command=EndTurn]').getBoundingClientRect().height >= 44"));
    console.log(JSON.stringify({ result: 'PASS', contracts: 'ST-205 / AC-11, AC-19–21, AC-24–32, AC-36–38', browser: 'Chrome desktop keyboard and 360px touch viewport, reduced motion', flows: ['debt identity and lawful mortgage liquidation', 'lost settlement response, refresh and exact retry', 'stale rejection retains debt context for fresh intent', 'same-revision rejected retry reopens handoff', 'two-sided mortgaged trade review with frozen confirmed terms', 'edit after review', 'recipient cancellation without settlement', 'target-only acceptance and acquisition charges', 'keyboard and touch handoffs', '360px trade review controls'] }, null, 2));
  } else {
  await desktop.run("document.querySelector('#confirm-handoff').focus()"); await desktop.key('Enter', 'Enter', 13);
  await desktop.wait(enabled('Roll'));
  if (st502Evidence) await assertTableLayouts(desktop, 'Roll', 'turn');
  await desktop.click(control('Roll'));
  if (st203Only) {
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'true' && !document.querySelector('#skip-local-motion').hidden");
    await desktop.click('#skip-local-motion');
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'false' && document.querySelector('#skip-local-motion').hidden");
  }
  await desktop.wait(enabled('Buy')); await assertCommittedRoll(desktop);
  const purchase = await snapshot(desktop); assert.equal(purchase.turn.phase, 'AwaitPurchase');
  if (st502Evidence) {
    assert.match(await desktop.run("document.querySelector('#local-actions .local-deed').textContent"), /Sân nhỏ Hà Nội.*Giá mua.*Tiền đang có.*Còn lại nếu mua.*Tiền thuê cơ bản/);
    await assertTableLayouts(desktop, 'Buy', 'purchase');
    await desktop.click('.local-deed > button');
    assert.equal(await desktop.run("document.activeElement.id"), 'local-space-heading');
    await desktop.key('Escape', 'Escape', 27);
    await desktop.wait("document.activeElement.matches('.local-deed > button')");
    await desktop.click('#open-local-history');
    assert.equal(await desktop.run("document.activeElement.id"), 'local-history-heading');
    await desktop.key('Escape', 'Escape', 27);
    await desktop.wait("document.activeElement.id === 'open-local-history'");
    await assertCanvasFallback(new URL('/local', server.url).href);
    await captureApprovedMock();
  }

  // Third consecutive double must present the committed forced-jail outcome,
  // even though the dice distance itself points somewhere else.
  dice.unshift([1, 1]);
  await seed((turn) => { turn.seats[0].position = 0; turn.seats[0].doubles = 2; });
  await desktop.click(control('Roll')); await desktop.wait(enabled('EndTurn'));
  await desktop.wait("document.querySelector('#local-roll-result').textContent.includes('máy chủ đưa người chơi đến Nhà chờ')");
  const jailed = await snapshot(desktop);
  assert.equal(jailed.turn.seats[0].position, 10); assert.equal(jailed.turn.seats[0].jailed, true);
  await assertCommittedRoll(desktop);
  if (st203Only) {
    await desktop.wait("document.querySelector('#local-board').dataset.animating === 'false'");
    assert.equal((await snapshot(desktop)).turn.seats[0].position, 10, 'direct jail transfer reconciles immediately without route motion');
  }
  const initialTurn = structuredClone(baseTurn);
  baseTurn = initialTurn;
  await seed((turn) => { turn.seats[0].position = 38; turn.seats[0].cash = 1040; turn.seats[0].doubles = 0; });
  dice.unshift([2, 3]);
  await desktop.click(control('Roll')); await desktop.wait(enabled('Buy'));
  await desktop.wait("document.querySelector('#local-roll-result').textContent.includes('qua quảng trường')");
  const wrapped = await snapshot(desktop);
  assert.equal(wrapped.turn.seats[0].position, 3); assert.equal(wrapped.turn.seats[0].cash, 1200);
  await assertCommittedRoll(desktop);
  const wrappedTurn = structuredClone(store.read().find((entry) => entry.id === roomId).turn);
  baseTurn = wrappedTurn; await seed(() => {}); await desktop.wait(enabled('Buy'));

  const origin = await desktop.run('performance.timeOrigin'); await desktop.call('Page.reload');
  await desktop.wait(`performance.timeOrigin !== ${origin}`); await desktop.wait("!document.querySelector('#local-handoff').hidden && !document.querySelector('#confirm-handoff').disabled");
  await desktop.wait("Boolean(document.querySelector('#local-board').dataset.revision && document.querySelector('#local-match').dataset.revision && document.querySelector('#local-board').dataset.revision === document.querySelector('#local-match').dataset.revision)");
  assert.equal((await snapshot(desktop)).roomId, roomId);
  if (st203Only) {
    assert.equal(await desktop.run("!document.querySelector('#local-handoff').hidden && document.querySelector('#local-controls').disabled"), true);
    await assertCommittedRoll(desktop);
    assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating === 'false'"), true);
    await shot(desktop, 'family-monopoly-st203-desktop.png'); await shot(phone, 'family-monopoly-st203-phone.png');
    console.log(JSON.stringify({ result: 'PASS', contracts: 'ST-203 / B-13', browser: 'Chrome desktop and 360px touch, reduced motion', flows: ['committed movement and skip', 'crossing start and award', 'third-double direct jail transfer reconciles immediately', 'reduced-motion snap', 'refresh recovery without animation', 'mobile board width and overflow', '40-space accessible list'], screenshots: ['/tmp/family-monopoly-st203-desktop.png', '/tmp/family-monopoly-st203-phone.png'] }, null, 2));
  } else {
  await handoff(desktop);
  await desktop.run(`(() => { const original = window.fetch; let lost = false; window.fetch = async (path, options) => {
    const response = await original(path, options);
    if (!lost && path === '/api/local/command' && JSON.parse(options.body).type === 'Buy') { lost = true; throw new TypeError('Injected lost response'); }
    return response;
  }; })()`);
  await desktop.click(control('Buy')); await desktop.wait("!document.querySelector('#local-retry').hidden && !document.querySelector('#retry-command').disabled");
  assert.equal((await snapshot(desktop)).turn.seats[0].cash, 1100);
  const savedIntent = await desktop.run("sessionStorage.getItem('local-command')");
  const retryOrigin = await desktop.run('performance.timeOrigin');
  await desktop.call('Page.reload');
  await desktop.wait(`performance.timeOrigin !== ${retryOrigin} && !document.querySelector('#local-retry').hidden && !document.querySelector('#retry-command').disabled`);
  assert.equal(await desktop.run("sessionStorage.getItem('local-command')"), savedIntent);
  assert.equal(await desktop.run("document.querySelector('#local-controls').disabled && document.querySelector('#local-board').dataset.animating === 'false'"), true);
  await desktop.click('#retry-command'); await handoff(desktop); await desktop.wait(enabled('EndTurn'));
  assert.equal((await snapshot(desktop)).turn.seats[0].cash, 1100);
  assert.equal(store.read().find((entry) => entry.id === roomId).history.flatMap(({ events }) => events).filter(({ type }) => type === 'PropertyBought').length, 1);
  assert.match(await desktop.run("document.querySelector('#local-outcome').textContent"), /An mua Sân nhỏ Hà Nội với 100 xu.*An: 1\.100 xu/);
  assert.match(await desktop.run("document.querySelector('#local-players .seat-1').textContent"), /1\.100 xu.*1 tài sản/);
  await desktop.click(control('EndTurn'));
  await desktop.wait("!document.querySelector('#local-handoff').hidden && document.querySelector('#handoff-heading').textContent.includes('Bình')");
  assert.equal(await desktop.run("document.querySelector('#local-controls').disabled"), true);
  await handoff(desktop); await desktop.click(control('Roll')); await desktop.wait(enabled('Decline'));
  await desktop.click(control('Decline')); await desktop.wait(enabled('Bid'));
  await choose(desktop, ids[2]); await desktop.click(control('Bid'));
  await desktop.wait("document.querySelector('#local-turn-heading').textContent.includes('Đấu giá') && document.querySelector('#local-history').textContent.includes('10 xu')");
  for (const id of [ids[0], ids[1], ids[3]]) { await choose(desktop, id); await desktop.click(control('Pass')); await desktop.wait("!document.querySelector('#local-controls').disabled || !document.querySelector('#local-handoff').hidden"); }
  await handoff(desktop); await desktop.wait(enabled('EndTurn'));
  const auction = await snapshot(desktop); assert.equal(auction.turn.activeSeatId, ids[1]); assert.equal(auction.turn.ownership['VN-S05'], ids[2]); assert.equal(auction.turn.seats[2].cash, 1190);
  await desktop.click(control('EndTurn')); await handoff(desktop); await desktop.click(control('Roll')); await desktop.wait(enabled('EndTurn'));
  assert.equal((await snapshot(desktop)).turn.seats[2].cash, 1184);
  const rent = store.read().find((entry) => entry.id === roomId).history.at(-1).events.find((event) => event.type === 'RentPaid');
  const current = await snapshot(desktop);
  const payer = current.seats.find(({ id }) => id === rent.from).name;
  const recipient = current.seats.find(({ id }) => id === rent.to).name;
  assert.ok((await desktop.run("document.querySelector('#local-outcome').textContent")).includes(`${payer} trả ${rent.amount} xu tiền thuê cho ${recipient}`));
  await shot(desktop, 'family-monopoly-local-desktop.png');
  // Submit a stale Roll against an advanced revision. It must generate no event or motion.
  baseTurn = initialTurn;
  await seed(() => {});
  await desktop.wait(enabled('Roll'));
  const staleRoll = store.read().find((entry) => entry.id === roomId);
  const existingRolls = staleRoll.history.flatMap(({ events }) => events).filter(({ type }) => type === 'Rolled').length;
  const untouchedDice = dice.length;
  staleRoll.revision += 1;
  staleRoll.history.push({ revision: staleRoll.revision, events: [] });
  store.write(store.read().map((entry) => entry.id === roomId ? staleRoll : entry));
  await desktop.click(control('Roll'));
  await desktop.wait("!document.querySelector('#local-error').hidden && document.querySelector('#local-error').textContent.includes('Ván chơi vừa thay đổi')");
  await desktop.wait("!document.querySelector('#local-handoff').hidden && document.querySelector('#local-controls').disabled");
  assert.equal(await desktop.run("document.querySelector('#local-board').dataset.animating"), 'false');
  assert.equal(store.read().find((entry) => entry.id === roomId).history.flatMap(({ events }) => events).filter(({ type }) => type === 'Rolled').length, existingRolls);
  assert.equal(dice.length, untouchedDice);
  await handoff(desktop);

  // Saved decision fixtures use the same four sessions and production HTTP/UI path.
  await seed((turn) => { turn.seats[0].jailed = true; turn.seats[0].position = 10; turn.retainedCards[ids[0]] = ['VN-C09']; turn.decks.chance = turn.decks.chance.filter((id) => id !== 'VN-C09'); });
  await desktop.wait(enabled('UseReleaseCard')); await desktop.click(control('UseReleaseCard')); await desktop.wait(enabled('Roll'));
  assert.equal((await snapshot(desktop)).turn.seats[0].jailed, false);
  await seed((turn) => { turn.seats[0].jailed = true; turn.seats[0].position = 10; });
  await desktop.wait(enabled('PayJail')); await desktop.click(control('PayJail')); await desktop.wait(enabled('Roll')); assert.equal((await snapshot(desktop)).turn.seats[0].cash, 1150);

  await seed((turn) => { turn.phase = 'AwaitDebt'; turn.seats[0].cash = 0; turn.ownership = { 'VN-S01': ids[0], 'VN-S39': ids[1] }; turn.pendingDebt = { kind: 'payment', from: ids[0], to: ids[1], amount: 40, ledgerType: 'RentPaid', sourceId: 'VN-S39' }; turn.queue = [{ kind: 'finishRoll', seatId: ids[0] }]; });
  await desktop.click('#asset-details summary'); await desktop.click(control('Mortgage')); await desktop.wait(enabled('SettleDebt')); await desktop.click(control('SettleDebt')); await desktop.wait(enabled('EndTurn'));
  assert.equal((await snapshot(desktop)).turn.seats[0].cash, 0);

  await seed((turn) => { turn.phase = 'AwaitAcquisition'; turn.ownership['VN-S14'] = ids[0]; turn.mortgages['VN-S14'] = true; turn.acquisition = { kind: 'acquisition', seatId: ids[0], spaceId: 'VN-S14' }; turn.queue = [{ kind: 'finishRoll', seatId: ids[0] }]; });
  await desktop.wait(enabled('ChooseMortgage')); await desktop.click(control('ChooseMortgage')); await desktop.wait(enabled('EndTurn')); assert.equal((await snapshot(desktop)).turn.seats[0].cash, 1191);

  await seed((turn) => { turn.ownership = { 'VN-S01': ids[0] }; });
  await desktop.click('#trade-details summary');
  await desktop.run(`(() => { document.querySelector('#trade-properties-${ids[0]}').options[0].selected = true; document.querySelector('#trade-cash-${ids[1]}').value = 20; })()`);
  await desktop.click(control('OfferTrade')); await desktop.wait(enabled('ConfirmOfferTrade')); await desktop.click(control('ConfirmOfferTrade'));
  await desktop.wait(enabled('TradeHandoff')); await desktop.click(control('TradeHandoff')); await handoff(desktop);
  await desktop.wait(enabled('AcceptTrade')); await desktop.click(control('AcceptTrade'));
  await desktop.wait("document.querySelector('#local-history').textContent.includes('hoàn tất giao dịch')"); assert.equal((await snapshot(desktop)).turn.ownership['VN-S01'], ids[1]);

  await seed((turn) => { turn.ownership = { 'VN-S01': ids[0], 'VN-S03': ids[0] }; }); await choose(desktop, ids[0]);
  await desktop.click('#asset-details summary'); await desktop.click(control('Build'));
  await desktop.wait("document.querySelector('#local-bank').textContent.includes('31 nhà')"); assert.equal((await snapshot(desktop)).turn.buildings['VN-S01'], 1);
  await desktop.click('#asset-details summary'); await desktop.click(control('SellBuilding')); await desktop.wait("document.querySelector('#local-bank').textContent.includes('32 nhà')");

  await seed((turn) => { turn.stock.houses = 1; turn.ownership = { 'VN-S01': ids[0], 'VN-S03': ids[0], 'VN-S06': ids[1], 'VN-S08': ids[1], 'VN-S09': ids[1] }; });
  await desktop.click('#asset-details summary'); await desktop.click(control('Build')); await handoff(desktop);
  await desktop.wait(enabled('BuildingDemand')); await desktop.click(control('BuildingDemand')); await desktop.wait(enabled('Bid')); await desktop.click(control('Bid'));
  await choose(desktop, ids[0]); await desktop.click(control('Pass')); await desktop.wait("document.querySelector('#local-bank').textContent.includes('0 nhà')"); assert.equal((await snapshot(desktop)).turn.buildings['VN-S06'], 1);

  await seed((turn) => { turn.stock = { houses: 0, hotels: 9 }; turn.ownership = { 'VN-S11': ids[0], 'VN-S13': ids[0], 'VN-S14': ids[0] }; turn.buildings = { 'VN-S11': 5, 'VN-S13': 5, 'VN-S14': 5 }; });
  await desktop.run("document.querySelector('[data-command=LiquidateHotels]').closest('details').open = true"); await desktop.click(control('LiquidateHotels'));
  await desktop.wait("document.querySelector('#local-bank').textContent.includes('12 khách sạn')"); assert.equal((await snapshot(desktop)).turn.seats[0].cash, 1320);

  await seed((turn) => { turn.phase = 'AwaitDebt'; turn.seats[0].cash = 0; turn.seats[2].eliminated = true; turn.seats[3].eliminated = true; turn.pendingDebt = { kind: 'payment', from: ids[0], to: ids[1], amount: 10 }; });
  await desktop.wait(enabled('Bankrupt')); await desktop.click(control('Bankrupt')); await desktop.wait("!document.querySelector('#local-winner').hidden");
  assert.match(await desktop.run("document.querySelector('#local-winner').textContent"), /Bình thắng/);

  assert.equal(await phone.run('document.documentElement.scrollWidth'), 360);
  dice[0] = [1, 2]; // Keep this phone purchase fixture on a non-double turn.
  await handoff(phone, true); await phone.tap(control('Roll')); await phone.wait(enabled('Buy')); await assertCommittedRoll(phone);
  await assertInspection(phone, true);
  await shot(phone, 'family-monopoly-st502-phone-purchase.png');
  await phone.tap(control('Buy')); await phone.wait(enabled('EndTurn'));
  await phone.run("window.originalFetch = window.fetch; window.fetch = (path, options) => path.startsWith('/api/local/sync') ? Promise.reject(new TypeError('Injected disconnect')) : window.originalFetch(path, options)");
  await phone.wait("!document.querySelector('#local-connection').hidden && document.querySelector('#local-controls').disabled");
  await phone.run('window.fetch = window.originalFetch'); await phone.wait(enabled('EndTurn'));
  assert.equal(await phone.run("document.querySelector('#local-error').hidden"), true);
  assert.equal(await phone.run('document.documentElement.scrollWidth'), 360);
  assert.ok(await phone.run("document.querySelector('[data-command=EndTurn]').getBoundingClientRect().height >= 44"));
  await phone.run("document.querySelector('#local-sheet-content').scrollTop = 0; window.scrollTo(0, 0)");
  await shot(phone, 'family-monopoly-local-phone.png');
  // The next seat lands on the same bought property in an uninterrupted two-turn flow.
  dice.unshift([1, 2]);
  const home = await snapshot(phone);
  const ownerId = home.turn.ownership['VN-S03'];
  const activeIndex = home.turn.seats.findIndex(({ id }) => id === ownerId);
  const nextId = home.turn.seats[(activeIndex + 1) % home.turn.seats.length].id;
  const ownerName = home.seats.find(({ id }) => id === ownerId).name;
  const nextName = home.seats.find(({ id }) => id === nextId).name;
  await phone.tap(control('EndTurn'));
  await phone.wait(`!document.querySelector('#local-handoff').hidden && document.querySelector('#handoff-heading').textContent.includes(${JSON.stringify(nextName)})`);
  await handoff(phone, true);
  await phone.tap(control('Roll'));
  await phone.wait(enabled('EndTurn'));
  assert.ok((await phone.run("document.querySelector('#local-outcome').textContent")).includes(`${nextName} trả 6 xu tiền thuê cho ${ownerName}. Sân nhỏ Hà Nội`));
  const paidRent = await snapshot(phone);
  assert.equal(paidRent.turn.seats.find(({ id }) => id === nextId).cash, 1194);
  assert.equal(paidRent.turn.seats.find(({ id }) => id === ownerId).cash, 1106);
  assert.equal(dice.length, 0);
  console.log(JSON.stringify({ result: 'PASS', contracts: 'ST-502 / AC-04, AC-06, AC-10, AC-33–38', browser: (await send('Browser.getVersion')).product, seats: [3, 4], layouts: ['1440×900', '1280×720', '1024×768', '768×1024', '360×800'], presentation: ['desktop keyboard and narrow touch', '200% browser reflow approximation', 'reduced motion', 'forced Canvas fallback', '40-space and history dialog focus return', 'accepted state and approved mock captures'], flows: ['setup', 'handoff', 'purchase refresh', 'lost-response retry', 'explicit auction actors', 'rent', 'jail fee and release card', 'debt liquidation and settlement', 'mortgage acquisition', 'trade confirmation', 'building and sale', 'building demand auction', 'hotel shortage liquidation', 'winner', 'offline recovery'], screenshots: ['/tmp/family-monopoly-local-desktop.png', '/tmp/family-monopoly-local-phone.png'] }, null, 2));
  }
  }
} finally {
  clearTimeout(deadline); socket?.close(); server?.stop(true);
  if (chrome) { chrome.kill(); await chrome.exited; }
  rmSync(directory, { recursive: true, force: true });
}
