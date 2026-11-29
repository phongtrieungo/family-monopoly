import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRoomFileStore } from '../src/rooms/file-store.js';
import { createRoomService } from '../src/rooms/service.js';
import { createRequestHandler } from '../src/web/server.js';
import { vnNeighborhoodBoard, vnOriginalRules } from '../src/domain/vn-original-content.js';
import { board, rules } from '../src/domain/synthetic-board.js';

const dirs = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'family-monopoly-local-')); dirs.push(dir);
  const store = createRoomFileStore(join(dir, 'rooms.json')); let diceCalls = 0;
  const settings = { board: vnNeighborhoodBoard, rules: vnOriginalRules, startingCash: 1200, rollDice: () => [[6, 6], [5, 5], [4, 4], [3, 3]][diceCalls++ % 4], shuffleDeck: (ids) => ids };
  const open = (selectedStore = store) => createRoomService({ ...settings, store: selectedStore });
  const local = open(); const online = createRoomService({ store, board, rules, startingCash: 100 });
  const handler = createRequestHandler(online, { localRooms: local });
  const request = async (path, body, session, extra = {}) => {
    const response = await handler(new Request(`http://127.0.0.1${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(session ? { Authorization: `Bearer ${session}` } : {}), ...extra }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json() };
  };
  return { store, open, local, online, request, calls: () => diceCalls };
}

test.each([2, 3, 4])('AC-33: %i people start atomically with distinct sessions and retry setup without new dice', (count) => {
  const { local, store, calls } = fixture(); const names = Array.from({ length: count }, (_, i) => `Người ${i + 1}`); const requestId = crypto.randomUUID();
  const first = local.createLocal(names, requestId); const diceCalls = calls();
  expect(first.sessions).toHaveLength(count); expect(new Set(first.sessions.map(({ session }) => session)).size).toBe(count);
  expect(first.snapshot.mode).toBe('Local'); expect(first.snapshot.status).toBe('InMatch'); expect(first.snapshot.profile.rules.id).toBe('vn-original-v1');
  expect(first.snapshot.turn.seats.every(({ cash }) => cash === 1200)).toBe(true);
  expect(local.createLocal(names, requestId)).toEqual(first); expect(calls()).toBe(diceCalls); expect(store.read()).toHaveLength(1);
  expect(() => local.createLocal(names.map((name) => `${name}x`), requestId)).toThrow('CommandIdConflict');
  expect(() => local.join(null, 'Guest')).toThrow('InvalidInvite');
});

test('AC-33: invalid setup and failed commits leave no partial match or issued seats', () => {
  const { local, store, open } = fixture();
  for (const names of [[], ['A'], ['A', 'B', 'C', 'D', 'E'], ['A', ' a '], ['A', ''], ['A', 'x'.repeat(33)]]) {
    expect(() => local.createLocal(names, crypto.randomUUID())).toThrow('InvalidLocalSetup');
  }
  const failing = open({ read: store.read, write: () => { throw new Error('Injected storage failure'); } });
  expect(() => failing.createLocal(['A', 'B'], crypto.randomUUID())).toThrow('Injected storage failure'); expect(store.read()).toEqual([]);
});

test('AC-34: local routes authenticate the acting seat, reject nonlocal sessions and enforce revisions', async () => {
  const { request, store, online } = fixture();
  const result = await request('/api/local/create', { names: ['A', 'B', 'C', 'D'], requestId: crypto.randomUUID() }); expect(result.status).toBe(201);
  const { sessions, snapshot } = result.body; const before = store.read();
  const bad = await request('/api/local/command', { id: 'wrong-seat', expectedRevision: snapshot.revision, type: 'Roll', payload: {}, actorId: sessions[0].seatId }, sessions[1].session);
  expect(bad.status).toBe(400); expect(store.read()).toEqual(before);
  expect((await request('/api/local/sync', undefined, 'invalid')).status).toBe(401);
  const remote = online.create('Guest'); expect((await request('/api/local/sync', undefined, remote.session)).status).toBe(401);
  expect((await request('/api/local/create', { names: ['A', 'B'], requestId: crypto.randomUUID() }, undefined, { Origin: 'https://unrelated.example' })).status).toBe(403);
  const stale = await request('/api/local/command', { id: 'stale', expectedRevision: 0, type: 'Roll' }, sessions[0].session); expect(stale.status).toBe(409);
});

test('AC-36: public snapshots and history hide the seat bundle and deck work; exact command retries survive reopening', async () => {
  const { request, open, local, store } = fixture();
  const { sessions, snapshot } = local.createLocal(['A', 'B'], crypto.randomUUID()); const primary = sessions[0].session;
  const command = { id: 'lost-roll', expectedRevision: snapshot.revision, type: 'Roll', payload: {} };
  const accepted = await request('/api/local/command', command, primary); expect(accepted.status).toBe(200);
  const movement = accepted.body.events.find(({ type }) => type === 'MovementAccepted');
  const steps = accepted.body.events.find(({ type }) => type === 'Rolled').dice.reduce((sum, die) => sum + die, 0);
  expect(movement).toEqual({ type: 'MovementAccepted', kind: 'traversed', seatId: sessions[0].seatId,
    fromPosition: 0, positions: Array.from({ length: steps }, (_, index) => index + 1), toPosition: steps, reason: 'dice' });
  expect(open().submit(primary, command)).toEqual(accepted.body);
  const synced = await request('/api/local/sync?since=0', undefined, primary);
  expect(synced.body.history.find(({ revision }) => revision === accepted.body.revision).events).toContainEqual(movement);
  const publicText = JSON.stringify(synced.body);
  for (const { session } of sessions) expect(publicText).not.toContain(session);
  for (const secret of ['decks', 'initialDecks', 'content', 'queue', 'localCreationId']) expect(synced.body.snapshot.turn).not.toHaveProperty(secret);
  expect(store.read()[0].receipts.filter(({ id }) => id === 'lost-roll')).toHaveLength(1);
});

test('AC-36: one shared-device disconnect and reconnect changes all local seats together', () => {
  const { local, open } = fixture(); const { sessions } = local.createLocal(['A', 'B', 'C', 'D'], crypto.randomUUID());
  const before = local.reconnect(sessions[0].session); const disconnected = local.disconnect(sessions[1].session);
  expect(disconnected.seats.every(({ connected }) => !connected)).toBe(true); expect(disconnected.revision).toBe(before.revision + 1);
  const resumed = open().reconnect(sessions[3].session);
  expect(resumed.seats.every(({ connected }) => connected)).toBe(true); expect(resumed.turn).toEqual(before.turn);
});

test('AC-37: full-match public asset controls distinguish lawful construction, sale and mortgages', async () => {
  const { propertyOptions } = await import('../src/web/local-controls.js');
  const turn = { ownership: { 'VN-S01': 'a', 'VN-S03': 'a', 'VN-S06': 'a' }, mortgages: {}, buildings: { 'VN-S01': 1 }, stock: { houses: 31, hotels: 12 } };
  let choices = propertyOptions(turn, vnNeighborhoodBoard, 'a');
  expect(choices.find(({ space }) => space.id === 'VN-S01').canBuild).toBe(false);
  expect(choices.find(({ space }) => space.id === 'VN-S03').canBuild).toBe(true);
  expect(choices.find(({ space }) => space.id === 'VN-S01').canMortgage).toBe(false);
  expect(choices.find(({ space }) => space.id === 'VN-S03').canMortgage).toBe(false);
  expect(choices.find(({ space }) => space.id === 'VN-S01').canSell).toBe(true);
  expect(choices.find(({ space }) => space.id === 'VN-S06').canMortgage).toBe(true);
  turn.mortgages['VN-S06'] = true;
  choices = propertyOptions(turn, vnNeighborhoodBoard, 'a');
  expect(choices.find(({ space }) => space.id === 'VN-S03').canBuild).toBe(true);
  expect(choices.find(({ space }) => space.id === 'VN-S06').canMortgage).toBe(false);
});

test('AC-23, AC-37: final acquisition resolves through HTTP, terminal commands preserve the accepted result', async () => {
  const { local, store, request } = fixture();
  const { sessions, snapshot } = local.createLocal(['An', 'Bình'], crypto.randomUUID());
  const records = store.read(); const room = records.find(({ id }) => id === snapshot.roomId);
  const [debtor, creditor] = sessions.map(({ seatId }) => seatId);
  room.turn.phase = 'AwaitDebt'; room.turn.seats[0].cash = 0;
  room.turn.ownership = { 'VN-S14': debtor }; room.turn.mortgages = { 'VN-S14': true };
  room.turn.pendingDebt = { kind: 'payment', from: debtor, to: creditor, amount: 10 };
  store.write(records);
  const bankruptcy = await request('/api/local/command', { id: 'final-bankruptcy', expectedRevision: room.revision, type: 'Bankrupt', payload: {} }, sessions[0].session);
  expect(bankruptcy.status).toBe(200);
  const pending = (await request('/api/local/sync?since=0', undefined, sessions[1].session)).body.snapshot;
  expect(pending.status).toBe('InMatch'); expect(pending.turn.phase).toBe('AwaitAcquisition'); expect(pending.turn.winnerSeatId).toBeUndefined();
  const choice = { id: 'final-acquisition', expectedRevision: pending.revision, type: 'ChooseMortgage', payload: { choice: 'keep' } };
  const accepted = await request('/api/local/command', choice, sessions[1].session); expect(accepted.status).toBe(200);
  const finished = (await request('/api/local/sync?since=0', undefined, sessions[1].session)).body;
  expect(finished.snapshot.status).toBe('Finished'); expect(finished.snapshot.turn.winnerSeatId).toBe(creditor);
  expect(finished.snapshot.turn.seats[1].cash).toBe(1191); expect(finished.snapshot.turn.ownership['VN-S14']).toBe(creditor);
  expect(await request('/api/local/command', choice, sessions[1].session)).toEqual(accepted);
  const before = store.read();
  const rejected = await request('/api/local/command', { id: 'terminal-roll', expectedRevision: finished.snapshot.revision, type: 'Roll', payload: {} }, sessions[1].session);
  expect(rejected.status).toBe(400); expect(store.read()).toEqual(before);
  expect((await request('/api/local/sync?since=0', undefined, sessions[1].session)).body).toEqual(finished);
});

test('ST-604: coreTurnDecision covers roll, jail attempts, release cards, purchase facts, disabled Buy and off-turn null', async () => {
  const { coreTurnDecision } = await import('../src/web/local-controls.js');
  const { local, request } = fixture();
  const clientBoard = (await request('/api/local/board')).body;
  const { snapshot } = local.createLocal(['An', 'Bình'], crypto.randomUUID());
  const [p1, p2] = snapshot.turn.seats.map(({ id }) => id);
  const makeState = (patch) => {
    const copy = structuredClone(snapshot);
    patch(copy.turn);
    return copy;
  };

  // Ordinary roll
  const roll = coreTurnDecision({ state: makeState(() => {}), board: clientBoard, actorId: p1 });
  expect(roll.phase).toBe('AwaitRoll');
  expect(roll.inspect).toBeNull();
  expect(roll.choices.map((c) => [c.id, c.enabled, c.command.type])).toEqual([['roll', true, 'Roll']]);

  // Jail attempts 0..2, fee affordability, and release-card filtering
  const jail0 = coreTurnDecision({
    state: makeState((t) => { t.seats[0].jailed = true; t.seats[0].jailAttempts = 0; t.seats[0].cash = 1200; }),
    board: clientBoard,
    actorId: p1,
  });
  expect(jail0.facts).toContainEqual(['Lần thử còn lại', '3/3']);
  expect(jail0.choices.find((c) => c.id === 'pay-jail').enabled).toBe(true);

  const jail1Poor = coreTurnDecision({
    state: makeState((t) => { t.seats[0].jailed = true; t.seats[0].jailAttempts = 1; t.seats[0].cash = 49; }),
    board: clientBoard,
    actorId: p1,
  });
  expect(jail1Poor.facts).toContainEqual(['Lần thử còn lại', '2/3']);
  expect(jail1Poor.facts).toContainEqual(['Sau khi trả phí', 'Không đủ tiền trả phí']);
  expect(jail1Poor.choices.find((c) => c.id === 'pay-jail').enabled).toBe(false);
  expect(jail1Poor.choices.find((c) => c.id === 'pay-jail').disabledReason).toBeTruthy();

  const jail2Cards = coreTurnDecision({
    state: makeState((t) => {
      t.seats[0].jailed = true;
      t.seats[0].jailAttempts = 2;
      t.seats[0].cash = 50;
      t.retainedCards[p1] = ['VN-C09', 'VN-M10', 'VN-C10'];
    }),
    board: clientBoard,
    actorId: p1,
  });
  expect(jail2Cards.facts).toContainEqual(['Lần thử còn lại', '1/3']);
  expect(jail2Cards.notes.some((n) => n.includes('50 xu') && n.includes('nợ'))).toBe(true);
  expect(jail2Cards.choices.map((c) => c.id)).toEqual(['pay-jail', 'use-release-card-VN-C09', 'use-release-card-VN-M10', 'roll']);
  expect(jail2Cards.choices.find((c) => c.id === 'use-release-card-VN-C09').command).toEqual({ type: 'UseReleaseCard', payload: { cardId: 'VN-C09' } });

  // Street purchase (unaffordable)
  const streetPos = clientBoard.spaces.find((s) => s.type === 'street').position;
  const streetBuy = coreTurnDecision({
    state: makeState((t) => { t.phase = 'AwaitPurchase'; t.seats[0].position = streetPos; t.seats[0].cash = 10; }),
    board: clientBoard,
    actorId: p1,
  });
  expect(streetBuy.facts.map(([k]) => k)).toEqual(['Giá mua', 'Tiền đang có', 'Còn lại nếu mua', 'Tiền thuê cơ bản']);
  expect(streetBuy.facts[2][1]).toBe('Không đủ tiền');
  expect(streetBuy.inspect).toEqual({ id: 'inspect-deed', label: 'Xem đầy đủ khu đất', spaceId: clientBoard.spaces[streetPos].id });
  expect(streetBuy.notes.some((n) => n.includes('đấu giá'))).toBe(true);
  expect(streetBuy.choices.find((c) => c.id === 'buy').enabled).toBe(false);
  expect(streetBuy.choices.find((c) => c.id === 'buy').disabledReason).toBeTruthy();
  expect(streetBuy.choices.find((c) => c.id === 'decline')).toMatchObject({ kind: 'secondary', enabled: true, command: { type: 'Decline', payload: {} } });

  // Transit purchase
  const transitPos = clientBoard.spaces.find((s) => s.type === 'transit').position;
  const transitBuy = coreTurnDecision({
    state: makeState((t) => { t.phase = 'AwaitPurchase'; t.seats[0].position = transitPos; }),
    board: clientBoard,
    actorId: p1,
  });
  expect(transitBuy.subtitle).toBe('Bến xe');
  expect(transitBuy.facts[3][1]).toBe('20 xu');

  // Service purchase
  const servicePos = clientBoard.spaces.find((s) => s.type === 'service').position;
  const serviceBuy = coreTurnDecision({
    state: makeState((t) => { t.phase = 'AwaitPurchase'; t.seats[0].position = servicePos; }),
    board: clientBoard,
    actorId: p1,
  });
  expect(serviceBuy.subtitle).toBe('Dịch vụ');
  expect(serviceBuy.facts[3][1]).toBe('4 hoặc 10 lần tổng một lần gieo riêng');

  // AwaitEnd
  const endTurn = coreTurnDecision({
    state: makeState((t) => { t.phase = 'AwaitEnd'; }),
    board: clientBoard,
    actorId: p1,
  });
  expect(endTurn.choices.map((c) => [c.id, c.enabled, c.command.type])).toEqual([['end-turn', true, 'EndTurn']]);

  // Pending, offline and error status projections
  const pendingRoll = coreTurnDecision({
    state: makeState(() => {}),
    board: clientBoard,
    actorId: p1,
    status: { pending: true, busy: true },
  });
  expect(pendingRoll.choices[0].enabled).toBe(false);
  expect(pendingRoll.statusText).toBeTruthy();

  const offlineRoll = coreTurnDecision({
    state: makeState(() => {}),
    board: clientBoard,
    actorId: p1,
    status: { online: false },
  });
  expect(offlineRoll.choices[0].enabled).toBe(false);
  expect(offlineRoll.choices[0].disabledReason).toBeTruthy();
  expect(offlineRoll.statusText).toBe('Mất kết nối. Đang thử đồng bộ lại…');

  const errorRoll = coreTurnDecision({
    state: makeState(() => {}),
    board: clientBoard,
    actorId: p1,
    status: { errorMessage: 'Lỗi thử nghiệm' },
  });
  expect(errorRoll.choices[0].enabled).toBe(true);
  expect(errorRoll.statusText).toBe('Lỗi thử nghiệm');

  // Off-turn & non-core phase return null
  expect(coreTurnDecision({ state: makeState(() => {}), board: clientBoard, actorId: p2 })).toBeNull();
  expect(coreTurnDecision({ state: makeState((t) => { t.phase = 'Auction'; }), board: clientBoard, actorId: p1 })).toBeNull();
  expect(coreTurnDecision({ state: makeState((t) => { t.phase = 'Finished'; }), board: clientBoard, actorId: p1 })).toBeNull();
});
