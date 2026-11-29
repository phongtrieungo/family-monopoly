import { auctionMinimum, coreTurnDecision, decisionControls, node, renderCoreDecision } from './local-controls.js';
import { money, cardCopy, phases, errors, pieces, transactionCopy, recoveryCopy } from './local-vi.js';
import { createBoardView, createPanelView } from './local-board.bundle.js';
const $ = (id) => document.getElementById(id);
const read = (key) => { try { return JSON.parse(sessionStorage.getItem(key)); } catch { return null; } };
let game = read('local-game');
let board = game?.board;
let state = game?.snapshot;
let history = game?.history ?? [];
let pending = read('local-command');
let actorId;
let acknowledgedSeatId;
let requiredKey;
let busy = false;
let online = false;
let syncing;
let errorCode;
let boardView;
let previewView;
let inspectedSpaceId;
const portfolioSelection = new Map();
const inspectionOpen = () => Boolean(document.querySelector('.local-page dialog[open]'));
let renderedFinished = false;
let soundEnabled = false;
let audioContext;
let audioOutput;
let lastRoll = game?.lastRoll ?? null;
const credential = (id) => game?.sessions.find((entry) => entry.seatId === id)?.session;
const person = (id) => state?.seats.find((entry) => entry.id === id)?.name ?? 'Ngân hàng';
const spaceName = (id) => board?.copy[board.spaces.find((space) => space.id === id)?.labelKey] ?? id ?? '';
function save() {
  if (game) sessionStorage.setItem('local-game', JSON.stringify({ ...game, board, snapshot: state, history, lastRoll }));
  if (pending) sessionStorage.setItem('local-command', JSON.stringify(pending)); else sessionStorage.removeItem('local-command');
}
function error(code) {
  errorCode = code;
  const message = code ? errors[code] ?? errors.Unknown : '';
  for (const id of ['local-error', 'local-setup-error']) {
    const line = $(id);
    line.hidden = !code || (id === 'local-error' ? !game : !!game);
    line.textContent = message;
  }
}
function playEffect(kind) {
  if (!soundEnabled) return;
  try {
    audioContext ??= new (window.AudioContext || window.webkitAudioContext)();
    if (kind === 'toggle' && audioContext.state === 'suspended') {
      void audioContext.resume().then(() => playEffect('preview')).catch(() => {});
      return;
    }
    if (audioContext.state !== 'running') return;
    if (!audioOutput) {
      audioOutput = audioContext.createGain();
      audioOutput.connect(audioContext.destination);
    }
    audioOutput.gain.value = 1;
    const oscillator = audioContext.createOscillator(); const gain = audioContext.createGain();
    const now = audioContext.currentTime;
    oscillator.type = 'sine'; oscillator.frequency.setValueAtTime(kind === 'finish' ? 660 : 520, now);
    if (kind === 'finish') oscillator.frequency.exponentialRampToValueAtTime(880, now + .22);
    gain.gain.setValueAtTime(.0001, now); gain.gain.exponentialRampToValueAtTime(.045, now + .025);
    gain.gain.exponentialRampToValueAtTime(.0001, now + (kind === 'finish' ? .32 : .16));
    oscillator.connect(gain); gain.connect(audioOutput);
    oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
    oscillator.start(now); oscillator.stop(now + (kind === 'finish' ? .34 : .18));
  } catch { /* Sound is optional; text remains authoritative. */ }
}
async function api(path, body, session) {
  let response;
  try {
    response = await fetch(path, { method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(session ? { Authorization: `Bearer ${session}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(5000) });
  } catch { throw new Error('Network'); }
  let result;
  try { result = await response.json(); } catch { throw new Error('Network'); }
  if (!response.ok) throw new Error(result.error ?? 'Unknown'); return result;
}
let boardRequest;
function getBoard() {
  boardRequest ??= api('/api/local/board').catch((failure) => { boardRequest = undefined; throw failure; });
  return boardRequest;
}
function candidates() {
  const { turn } = state; const live = turn.seats.filter((seat) => !seat.eliminated).map((seat) => seat.id);
  if (turn.phase === 'Finished') return [];
  if (turn.phase === 'Auction') return turn.auction.eligibleSeatIds;
  if (turn.phase === 'BuildingDemand') return turn.buildingDemand.eligibleSeatIds.filter((id) => !Object.hasOwn(turn.buildingDemand.responses, id));
  if (turn.phase === 'BuildingOffer') return [turn.buildingDemand.offeredSeatId];
  if (turn.phase === 'AwaitAcquisition') return [turn.acquisition.seatId];
  if (turn.phase === 'AwaitDebt') return [...new Set([turn.pendingDebt.from, turn.trade?.proposerSeatId, turn.trade?.targetSeatId])].filter((id) => live.includes(id));
  return live;
}
function preferred() {
  const { turn } = state;
  return turn.pendingDebt?.from ?? turn.acquisition?.seatId ?? turn.buildingDemand?.offeredSeatId ?? turn.activeSeatId;
}
function selectActor(id) {
  if (busy || pending || !online || !candidates().includes(id)) return;
  actorId = id; render();
}
function setRetryContext() {
  $('local-retry').hidden = !pending;
  $('retry-context').textContent = pending ? `Chưa xác nhận được thao tác của ${person(pending.actorId)}. Gửi lại dùng đúng yêu cầu đã lưu, không tạo thêm lần thanh toán.` : '';
}
let lastCoreSignature = '';
function statusProjection() {
  return {
    turnOwnerId: state?.turn.activeSeatId ?? null,
    actorId: actorId ?? null,
    confirmedHolderId: acknowledgedSeatId ?? null,
    gated: Boolean(state && state.turn.phase !== 'Finished' && acknowledgedSeatId !== actorId),
    busy,
    online,
    pending: Boolean(pending),
    errorCode: errorCode ?? null,
    errorMessage: errorCode ? (errors[errorCode] ?? errors.Unknown) : '',
  };
}
function renderCore() {
  if (!state || !board) return;
  const status = statusProjection();
  const coreDecision = status.gated ? null : coreTurnDecision({ state, board, actorId, status });
  const signature = status.gated ? 'gated' : JSON.stringify(coreDecision);
  if (signature !== lastCoreSignature) {
    lastCoreSignature = signature;
    renderCoreDecision({
      decision: coreDecision,
      container: $('local-core-decision'),
      purchaseActions: $('local-purchase-actions'),
      submit,
      inspectSpace,
    });
  }
  $('local-purchase-actions').hidden = status.gated || !$('local-purchase-actions').querySelector('button');
}
function locks() {
  setRetryContext();
  $('local-connection').hidden = online || !game;
  $('local-controls').hidden = state?.turn.phase === 'Finished';
  $('local-controls').disabled = state?.turn.phase === 'Finished' || busy || !online || !!pending || acknowledgedSeatId !== actorId;
  $('local-decision-lock').textContent = !state || state.turn.phase === 'Finished' || !online || pending || acknowledgedSeatId !== actorId || !busy
    ? '' : recoveryCopy.syncing;
  $('local-purchase-actions').disabled = $('local-controls').disabled;
  $('local-actor').disabled = busy || !online || !!pending;
  $('confirm-handoff').disabled = busy || !online || !!pending;
  $('retry-command').disabled = busy || !online;
  $('new-local').disabled = busy;
  $('start-local').disabled = busy;
  renderCore();
}
function cause(sourceId) {
  if (cardCopy[sourceId]) return cardCopy[sourceId].replace(/\.$/, '');
  if (sourceId === 'jail') return 'Phí ra nhà chờ';
  if (board?.spaces.some(({ id }) => id === sourceId)) return spaceName(sourceId);
  return 'Khoản thanh toán đã xác nhận';
}
function balances(ids) {
  return [...new Set(ids)].flatMap((id) => {
    const seat = state.turn.seats.find((entry) => entry.id === id);
    return seat ? [`${person(id)}: ${money(seat.cash)}`] : [];
  }).join(' · ');
}
function auctionSubject(event) {
  if (event.spaceId) return spaceName(event.spaceId);
  // Building auctions do not carry a property ID in their settlement event.
  return transactionCopy.lastBuilding;
}
const payments = new Set(['RentPaid', 'PaymentSettled', 'BankPaid']);
const auctionResults = new Set(['AuctionSettled', 'AuctionEndedWithoutBid']);
const outcomeTypes = new Set(['PropertyBought', 'StartAwarded', 'CardDrawn', 'MovementAccepted', ...payments, ...auctionResults]);

function outcomeItem(event, row) {
  if (payments.has(event.type)) {
    const ids = event.type === 'BankPaid' ? [event.seatId] : [event.from, event.to];
    const item = node('li', '', 'local-feedback local-feedback-payment');
    item.append(node('h3', transactionCopy.payment), node('p', describe(event)), balanceLine(ids));
    return item;
  }
  if (auctionResults.has(event.type)) {
    const building = event.type === 'AuctionSettled' && !event.spaceId && row.events.find(
      (entry) => entry.type === 'BuildingBought' && entry.seatId === event.from,
    );
    const result = building ? `${person(event.from)} thắng với ${money(event.amount)} và xây tại ${spaceName(building.spaceId)}.` : describe(event);
    const item = node('li', '', 'local-feedback local-feedback-auction');
    item.append(node('h3', transactionCopy.auctionResult), node('p', result));
    if (event.type === 'AuctionSettled') item.append(balanceLine([event.from]));
    return item;
  }
  const item = node('li', describe(event), 'local-feedback');
  if (event.type === 'PropertyBought') item.append(balanceLine([event.from]));
  return item;
}

function balanceLine(ids) {
  return node('p', `${transactionCopy.balances} · ${balances(ids)}.`, 'local-feedback-balances');
}

function cardOutcome(event, row, lastCard) {
  const item = node('li', '', 'local-feedback local-feedback-card');
  item.append(node('h3', transactionCopy.drawnCard), node('p', describe(event), 'local-card-copy'));
  const seat = state.turn.seats.find(({ id }) => id === event.seatId);
  const movedSince = history.some(({ revision, events }) => revision > row.revision && events.some(
    (entry) => (entry.type === 'Rolled' || entry.type === 'Jailed') && entry.seatId === event.seatId,
  ));
  if (seat && event === lastCard && !movedSince) item.append(node('p', `Hiện tại: ${spaceName(board.spaces[seat.position]?.id)}.`));
  if (state.turn.retainedCards[event.seatId]?.includes(event.cardId)) item.append(node('p', 'Đang giữ giấy ra nhà chờ.'));
  const debt = state.turn.pendingDebt;
  if (debt?.sourceId === event.cardId) item.append(node('p', `Đang chờ ${person(debt.from)} trả ${money(debt.amount)} cho ${person(debt.to)}.`));
  return item;
}

function renderOutcome() {
  const row = history.findLast(({ events }) => events.some(({ type }) => outcomeTypes.has(type)));
  const newerRoll = row && history.some(({ revision, events }) => revision > row.revision && events.some(({ type }) => type === 'Rolled'));
  const events = newerRoll ? [] : row?.events ?? [];
  const lastCard = events.findLast(({ type }) => type === 'CardDrawn');
  const lines = [];
  let card;
  let cardEffects;
  for (const event of events) {
    if (event.type === 'CardDrawn') {
      card = cardOutcome(event, row, lastCard);
      cardEffects = undefined;
      lines.push(card);
    } else if (card && (payments.has(event.type) || event.type === 'StartAwarded' || event.type === 'Jailed')) {
      if (!cardEffects) {
        cardEffects = node('ol', '', 'local-card-effects');
        card.append(cardEffects);
      }
      cardEffects.append(outcomeItem(event, row));
    } else if (outcomeTypes.has(event.type)) {
      lines.push(outcomeItem(event, row));
    }
  }
  $('local-outcome').hidden = !lines.length;
  $('local-outcome-items').replaceChildren(...lines);
}

function renderAuction() {
  const { turn } = state;
  const auction = turn.auction;
  $('local-auction').hidden = turn.phase !== 'Auction' || !auction;
  if ($('local-auction').hidden) return;
  const { highBid } = auction;
  const actor = turn.seats.find(({ id }) => id === actorId);
  const target = auction.targets?.[actorId];
  $('local-auction-item').textContent = target
    ? (turn.buildings[target] === 4 ? transactionCopy.lastHotel : transactionCopy.lastHouse)
    : auctionSubject(auction);
  $('local-auction-leader').textContent = highBid
    ? `${person(highBid.seatId)} dẫn đầu với ${money(highBid.amount)}.`
    : transactionCopy.noBid;
  const facts = [[highBid ? transactionCopy.minimumBid : transactionCopy.openingBid, money(auctionMinimum(auction))]];
  if (actor) facts.push([transactionCopy.bidder, person(actorId)], [transactionCopy.bidderCash, money(actor.cash)]);
  if (target) {
    facts.push([transactionCopy.buildingTarget, spaceName(target)],
      [recoveryCopy.stock, `${turn.stock.houses} nhà · ${turn.stock.hotels} khách sạn`]);
    for (const id of auction.eligibleSeatIds) {
      if (id !== actorId && auction.targets[id]) facts.push([person(id), spaceName(auction.targets[id])]);
    }
  }
  $('local-auction-terms').replaceChildren(...facts.map(([label, value]) => {
    const term = node('div');
    term.append(node('dt', label), node('dd', value));
    return term;
  }));
}
function describe(event) {
  const name = person(event.seatId ?? event.from);
  switch (event.type) {
    case 'MatchStarted': return 'Đã bắt đầu ván chơi chung. Mỗi người có 1.200 xu.';
    case 'Rolled': return `${name} gieo ${event.dice.join(' + ')}.`;
    case 'JailRollFailed': return `${name} chưa ra khỏi Nhà chờ (${event.attempts}/3 lần thử).`;
    case 'MovementAccepted': {
      const causeText = event.reason === 'dice' ? 'theo xúc xắc' : event.reason === 'jail-release-roll'
        ? 'sau lần thử thứ ba ở Nhà chờ' : event.reason === 'jail' ? 'do lệnh đến nhà chờ'
          : (cardCopy[event.reason] ?? event.reason);
      return event.kind === 'direct-transfer'
        ? `${name} được chuyển thẳng đến ${spaceName(board.spaces[event.toPosition]?.id)} (${causeText}).`
        : `${name} di chuyển đến ${spaceName(board.spaces[event.toPosition]?.id)} (${causeText}).`;
    }
    case 'StartAwarded': return `${name} nhận ${money(event.amount)} khi qua quảng trường.`;
    case 'PropertyBought': return `${name} mua ${spaceName(event.spaceId)} với ${money(event.amount)}.`;
    case 'RentPaid': return `${name} trả ${money(event.amount)} tiền thuê cho ${person(event.to)}. ${cause(event.sourceId)}.`;
    case 'PaymentSettled': return `${name} trả ${money(event.amount)} cho ${person(event.to)}. ${cause(event.sourceId)}.`;
    case 'CardDrawn': return `${name}: ${cardCopy[event.cardId] ?? transactionCopy.unknownCard}`;
    case 'BankPaid': return `${name} nhận ${money(event.amount)} từ Ngân hàng. ${cause(event.cardId)}.`;
    case 'Jailed': return `${name} đến nhà chờ và kết thúc lượt.`;
    case 'JailFeePaid': return `${name} trả phí ra nhà chờ ${money(event.amount)}.`;
    case 'ServiceRolled': return `Xúc xắc tính tiền dịch vụ: ${event.dice.join(' + ')}.`;
    case 'AuctionStarted': return event.kind === 'building' ? 'Mở đấu giá công trình cuối.' : `Mở đấu giá ${spaceName(event.spaceId)}.`;
    case 'AuctionBidAccepted': return `${name} đặt giá ${money(event.amount)}.`;
    case 'AuctionPassed': return `${name} bỏ lượt đấu giá.`;
    case 'AuctionSettled': return `${name} thắng đấu giá ${auctionSubject(event)} với ${money(event.amount)}.`;
    case 'AuctionEndedWithoutBid': return `Không có giá đặt; ${auctionSubject(event)} vẫn ở ngân hàng.`;
    case 'PropertyMortgaged': return `${name} thế chấp ${spaceName(event.spaceId)}, nhận ${money(event.amount)}.`;
    case 'MortgageReleased': return `${name} giải chấp ${spaceName(event.spaceId)}, trả ${money(event.amount)}.`;
    case 'BuildingBought': return `${name} xây tại ${spaceName(event.spaceId)}, trả ${money(event.amount)}.`;
    case 'BuildingSold': return `${name} bán công trình tại ${spaceName(event.spaceId)}, nhận ${money(event.amount)}.`;
    case 'HotelsLiquidated': return `${name} bán khách sạn nhóm ${event.groupId}, nhận ${money(event.amount)}.`;
    case 'TradeOffered': return `${name} gửi đề nghị giao dịch cho ${person(event.to)}.`;
    case 'TradeSettled': return `${name} và ${person(event.to)} hoàn tất giao dịch.`;
    case 'TradeCanceled': return `${name} hủy đề nghị giao dịch.`;
    case 'SeatBankrupted': return `${name} phá sản và rời ván chơi.`;
    case 'MatchFinished': return `${person(event.winnerSeatId)} thắng ván chơi!`;
    default: return '';
  }
}
function rollText(roll) {
  if (!roll) return '';
  const name = person(roll.seatId);
  if (roll.jailFailed) return `${name} gieo ${roll.dice.join(' + ')} nhưng chưa ra khỏi Nhà chờ; vị trí vẫn giữ nguyên.`;
  if (roll.forcedJail) return `${name} gieo ${roll.dice.join(' + ')}; máy chủ đưa người chơi đến Nhà chờ.`;
  const destination = board.spaces[roll.toPosition];
  return `${name} gieo ${roll.dice.join(' + ')}; đến ô ${roll.toPosition + 1} · ${board.copy[destination.labelKey]}.${roll.startAward ? ` Nhận ${money(roll.startAward)} khi qua quảng trường.` : ''}`;
}
function render({ motion } = {}) {
  if (!state || !board) return;
  const oldActor = $('local-actor').value;
  const wasHandoff = !$('local-handoff').hidden;
  const { turn } = state;
  const finished = state.status === 'Finished' && turn.phase === 'Finished';
  const enteringFinish = finished && !renderedFinished;
  renderedFinished = finished;
  $('local-phase-label').textContent = finished ? 'ĐÃ HOÀN THÀNH' : `Lượt của ${person(turn.activeSeatId)}`;
  const required = preferred(); const key = `${turn.phase}:${required}`;
  const allowed = candidates();
  if (requiredKey !== key && !['Auction', 'BuildingDemand'].includes(turn.phase)) actorId = required;
  requiredKey = key;
  if (!allowed.includes(actorId)) actorId = allowed[0];
  $('local-match').dataset.revision = state.revision;
  previewView?.destroy(); previewView = undefined;
  $('local-setup').hidden = true; $('local-match').hidden = false; $('new-local').hidden = false;
  $('local-turn-heading').textContent = phases[turn.phase] ?? 'Đang chờ quyết định';
  $('local-bank').textContent = `Ngân hàng còn ${turn.stock.houses} nhà và ${turn.stock.hotels} khách sạn.`;
  const active = turn.seats.find((seat) => seat.id === turn.activeSeatId);
  if (lastRoll && lastRoll.seatId !== turn.activeSeatId) lastRoll = null;
  let context = `Vị trí của ${person(turn.activeSeatId)} · ${spaceName(board.spaces[active.position].id)}.`;
  if (turn.pendingDebt) context = `${person(turn.pendingDebt.from)} cần trả ${money(turn.pendingDebt.amount)} cho ${person(turn.pendingDebt.to)}. ${cardCopy[turn.pendingDebt.sourceId] ?? (turn.pendingDebt.sourceId === 'jail' ? 'Phí ra nhà chờ' : spaceName(turn.pendingDebt.sourceId))}`;
  if (turn.phase === 'Auction') context = '';
  if (turn.phase === 'BuildingDemand') context = 'Công trình cuối được giữ lại. Mọi người được mời cần đăng ký ô hợp lệ hoặc từ chối.';
  if (turn.phase === 'AwaitAcquisition') context = `${person(turn.acquisition.seatId)} cần chọn cách nhận ${spaceName(turn.acquisition.spaceId)}.`;
  $('local-context').textContent = finished ? 'Ván chơi đã kết thúc. Không còn lượt hoặc quyết định cần thực hiện.' : context;
  $('local-roll-result').textContent = finished ? '' : rollText(lastRoll);
  const chooser = $('local-actor'); chooser.replaceChildren(...allowed.map((id) => { const option = node('option', person(id)); option.value = id; return option; })); chooser.value = actorId;
  const actorLabel = $('local-actor-label');
  actorLabel.hidden = allowed.length <= 1;
  actorLabel.firstElementChild.textContent = turn.phase === 'Auction' ? transactionCopy.bidder : 'Người đang cầm máy';
  const core = ['AwaitRoll', 'AwaitPurchase', 'AwaitEnd'].includes(turn.phase) && actorId === turn.activeSeatId;
  if (core) $('local-controls').after(actorLabel);
  else $('local-handoff').before(actorLabel);
  $('local-holder').textContent = finished ? 'Ván đã kết thúc' : acknowledgedSeatId === actorId
    ? `Người cầm máy · ${person(actorId)}`
    : `Chờ ${person(actorId)} nhận máy`;
  const gate = acknowledgedSeatId !== actorId && turn.phase !== 'Finished';
  $('local-handoff').hidden = !gate;
  $('handoff-heading').textContent = `Chuyền máy cho ${person(actorId)}`;
  $('handoff-context').textContent = finished ? '' : actorId === turn.activeSeatId
    ? 'Chuyền máy cho người này trước khi tiếp tục.'
    : `Lượt của ${person(turn.activeSeatId)}. ${person(actorId)} cần quyết định.`;
  $('confirm-handoff').textContent = `Tôi là ${person(actorId)} · tiếp tục`;
  const keepPortfolioOpen = actorId === oldActor && $('asset-details')?.open;
  $('local-interim-actions').replaceChildren(decisionControls({ state, board, actorId, submit, selectActor, inspectSpace, portfolioSelection }));
  if (keepPortfolioOpen && $('asset-details')) $('asset-details').open = true;
  if (turn.phase !== 'Finished' && actorId !== required && allowed.includes(required) && !['Auction', 'BuildingDemand'].includes(turn.phase)) {
    const back = node('button', `Chuyền về ${person(required)} để tiếp tục lượt`); back.type = 'button'; back.addEventListener('click', () => selectActor(required)); $('local-interim-actions').prepend(back);
  }
  $('local-winner').hidden = !finished;
  if (finished && !$('local-announcement').textContent) $('local-announcement').textContent = `${person(turn.winnerSeatId)} thắng ván chơi! Cảm ơn cả nhà đã cùng chơi.`;
  $('local-finish-heading').textContent = finished && turn.winnerSeatId ? `${person(turn.winnerSeatId)} thắng ván chơi!` : '';
  $('local-final-seats').replaceChildren(...turn.seats.map((seat) => {
    const properties = board.spaces.filter((space) => turn.ownership[space.id] === seat.id).map((space) => {
      const level = turn.buildings[space.id] ?? 0;
      return `${spaceName(space.id)}${turn.mortgages[space.id] ? ' (thế chấp)' : ''}${level ? ` · ${level === 5 ? '1 khách sạn' : level + ' nhà'}` : ''}`;
    });
    return node('li', `${person(seat.id)} · ${money(seat.cash)} · ${seat.eliminated ? 'Đã phá sản' : 'Không phá sản'}. Tài sản: ${properties.length ? properties.join('; ') : 'Không có'}.`);
  }));
  const focusedSeat = document.activeElement?.dataset.inspectSeat;
  $('local-players').replaceChildren(...turn.seats.map((seat, index) => {
    const current = !finished && seat.id === turn.activeSeatId;
    const item = node('li', '', `player-card seat-${index + 1}${current ? ' selected' : ''}`);
    const piece = node('span', pieces[index].icon, 'local-piece');
    piece.setAttribute('aria-hidden', 'true');
    const name = node('strong', person(seat.id));
    const held = (turn.retainedCards[seat.id] ?? []).map((id) => cardCopy[id]).join(' · ');
    const count = Object.values(turn.ownership).filter((owner) => owner === seat.id).length;
    const summary = node('div', '', 'seat-summary');
    summary.append(name, node('small', pieces[index].name, 'seat-piece-name'), node('span', money(seat.cash), 'seat-cash'),
      node('small', `${count} tài sản`));
    const inspect = node('button', 'Xem tài sản', 'secondary');
    inspect.type = 'button';
    inspect.dataset.inspectSeat = seat.id;
    inspect.setAttribute('aria-label', `Xem tài sản của ${person(seat.id)}`);
    inspect.addEventListener('click', () => {
      inspectedSeatId = seat.id;
      renderSeatDetail();
      openInspection($('local-seat-dialog'), $('local-seat-heading'), inspect);
    });
    item.append(piece, summary, inspect);
    if (current) item.append(node('small', 'đang đến lượt', 'seat-status'));
    if (seat.eliminated || seat.jailed) item.append(node('small', seat.eliminated ? 'Đã phá sản' : `Nhà chờ · ${seat.jailAttempts}/3 lần thử`, 'seat-status'));
    if (held) item.append(node('small', `Giấy ra: ${held}`, 'seat-status'));
    return item;
  }));
  if (focusedSeat) {
    Array.from($('local-players').querySelectorAll('[data-inspect-seat]'))
      .find(({ dataset }) => dataset.inspectSeat === focusedSeat)?.focus({ preventScroll: true });
  }
  if (!boardView) boardView = createBoardView($('local-board'));
  boardView.render({ board, state, activeSeatId: turn.activeSeatId, person, roll: lastRoll, motion,
    onInspect: (id) => inspectSpace(id, $('open-local-spaces')),
    onMotionChange: (playing) => { $('skip-local-motion').hidden = !playing; } });
  if (!$('local-spaces').childElementCount) {
    $('local-spaces').replaceChildren(...board.spaces.map((space) => {
      const item = node('li');
      const trigger = node('button', `${space.position + 1}. ${spaceName(space.id)}`, 'secondary');
      trigger.type = 'button'; trigger.dataset.spaceId = space.id;
      trigger.addEventListener('click', () => inspectSpace(space.id, trigger));
      item.append(trigger);
      return item;
    }));
  }
  if (inspectedSpaceId) renderSpaceDetail();
  if ($('local-seat-dialog').open) renderSeatDetail();
  $('local-history').replaceChildren(...history.flatMap(({ events }) => events.map(describe)).filter(Boolean).slice(-12).reverse().map((message) => node('li', message)));
  renderAuction();
  renderOutcome();
  if (finished) $('local-outcome').hidden = true;
  locks();
  if (enteringFinish && !inspectionOpen()) $('local-finish-heading').focus();
  if (!inspectionOpen() && gate && (!wasHandoff || oldActor !== actorId)) $('handoff-heading').focus();
  save();
}
let inspectedSeatId;
function renderSeatDetail() {
  const { turn } = state;
  const seat = turn.seats.find(({ id }) => id === inspectedSeatId);
  if (!seat) return;
  $('local-seat-heading').textContent = person(seat.id);
  const lines = [`Tiền: ${money(seat.cash)}.`];
  if (seat.eliminated) lines.push('Đã phá sản.');
  else if (seat.jailed) lines.push('Đang ở nhà chờ.');
  const holdings = board.spaces.filter(({ id }) => turn.ownership[id] === seat.id);
  if (!holdings.length) lines.push('Chưa có tài sản.');
  for (const { id } of holdings) {
    const level = turn.buildings[id] ?? 0;
    const mortgage = turn.mortgages[id] ? ' · Đang thế chấp' : '';
    const buildings = level === 5 ? ' · 1 khách sạn' : level ? ` · ${level} nhà` : '';
    lines.push(`${spaceName(id)}${mortgage}${buildings}`);
  }
  $('local-seat-detail').replaceChildren(...lines.map((line) => node('p', line)));
}

function renderSpaceDetail() {
  const space = board.spaces.find(({ id }) => id === inspectedSpaceId);
  const { turn } = state;
  const owner = turn.ownership[space.id];
  const level = turn.buildings[space.id] ?? 0;
  const occupants = turn.seats.filter((seat) => !seat.eliminated && seat.position === space.position).map((seat) => person(seat.id));
  const title = `Ô ${space.position + 1} · ${spaceName(space.id)}`;
  $('local-space-heading').textContent = title;
  const lines = [`${space.id}${space.groupId ? ` · Nhóm ${space.groupId}` : ''}`];
  if (occupants.length) lines.push(`Đang ở đây: ${occupants.join(', ')}.`);
  if (space.position === turn.seats.find(({ id }) => id === turn.activeSeatId)?.position && state.status !== 'Finished') lines.push('Vị trí của người đang đến lượt.');
  if (space.economy) {
    lines.push(`Giá ${money(space.economy.price)} · Xây mỗi công trình ${money(space.economy.buildingCost)}.`);
    const stages = ['Thuê cơ bản', 'Đủ nhóm', '1 nhà', '2 nhà', '3 nhà', '4 nhà', 'Khách sạn'];
    lines.push(...space.economy.rents.map((rent, index) => `${stages[index]} · ${money(rent)}`));
  }
  if (space.type === 'transit') lines.push(`Giá ${money(space.price)} · Thuê theo 1–4 bến: ${board.transit.rents.map(money).join(', ')}.`);
  if (space.type === 'service') lines.push(`Giá ${money(space.price)} · Thuê bằng ${board.service.multipliers.join(' hoặc ')} lần tổng một lần gieo riêng.`);
  if (space.type === 'tax') lines.push(`Nộp ${money(space.amount)}.`);
  const special = { start: 'Nhận xu khi đến hoặc đi qua quảng trường theo kết quả lượt.', rest: 'Dừng chân, không mất phí.',
    jail: 'Ghé thăm hoặc ở nhà chờ, tùy theo tình trạng người chơi.', 'go-to-jail': 'Đến nhà chờ.',
    deck: space.deckId === 'chance' ? 'Rút thẻ Bước ngoặt.' : 'Rút thẻ Chuyện xóm mình.' };
  if (special[space.type]) lines.push(special[space.type]);
  if (owner || space.economy || space.price) lines.push(owner ? `Chủ: ${person(owner)}. ${turn.mortgages[space.id] ? 'Đang thế chấp.' : 'Chưa thế chấp.'}` : 'Chưa có chủ.');
  if (level) lines.push(level === 5 ? '1 khách sạn.' : `${level} nhà.`);
  $('local-space-copy').replaceChildren(...lines.map((line) => node('p', line)));
}
function showSpaceList() {
  const previous = inspectedSpaceId;
  inspectedSpaceId = undefined;
  $('local-spaces').hidden = false;
  $('local-space-detail').hidden = true;
  $('local-space-heading').textContent = '40 ô trong khu phố';
  const trigger = Array.from($('local-spaces').querySelectorAll('button')).find(({ dataset }) => dataset.spaceId === previous);
  (trigger ?? $('local-space-heading')).focus();
}
function inspectSpace(id, trigger) {
  const dialog = $('local-space-details');
  inspectedSpaceId = id;
  $('local-spaces').hidden = true;
  $('local-space-detail').hidden = false;
  $('back-local-spaces').hidden = !dialog.open;
  renderSpaceDetail();
  if (!dialog.open) openInspection(dialog, $('local-space-heading'), trigger);
  else $('local-space-heading').focus();
}
function openInspection(dialog, heading, trigger) {
  dialog.showModal();
  heading.focus();
  dialog.addEventListener('close', () => {
    if (dialog.id === 'local-space-details') inspectedSpaceId = undefined;
    const seatTrigger = Array.from($('local-players').querySelectorAll('[data-inspect-seat]'))
      .find(({ dataset }) => dataset.inspectSeat === trigger.dataset.inspectSeat);
    const triggerById = trigger?.id ? $(trigger.id) : null;
    if (seatTrigger) seatTrigger.focus();
    else if (trigger?.isConnected && !trigger.matches(':disabled')) trigger.focus();
    else if (triggerById && !triggerById.matches(':disabled')) triggerById.focus();
    else if (!$('local-handoff').hidden) $('handoff-heading').focus();
    else if (!$('local-core-decision').hidden && $('local-core-heading')) $('local-core-heading').focus();
    else $('local-turn-heading').focus();
  }, { once: true });
}
$('open-local-spaces').addEventListener('click', (event) => {
  openInspection($('local-space-details'), $('local-space-heading'), event.currentTarget);
  showSpaceList();
});
$('back-local-spaces').addEventListener('click', showSpaceList);
$('open-local-history').addEventListener('click', (event) => {
  openInspection($('local-history-dialog'), $('local-history-heading'), event.currentTarget);
});
async function syncNow({ animate = true } = {}) {
  if (!game) return;
  let resynced = false;
  try {
    board ??= await getBoard();
    const session = game.sessions[0].session;
    let result;
    try { result = await api(`/api/local/sync?since=${state?.revision ?? 0}`, undefined, session); }
    catch (failure) { if (failure.message !== 'ResyncRequired') throw failure; result = await api('/api/local/sync?since=0', undefined, session); history = []; resynced = true; }
    online = true;
    if (errorCode === 'Network' && !pending) error();
    if (resynced || !state || state.revision !== result.snapshot.revision || $('local-match').hidden) {
      const before = state; state = result.snapshot;
      const knownRevisions = new Set(history.map(({ revision }) => revision));
      const accepted = result.history.filter(({ revision }) => {
        if (knownRevisions.has(revision)) return false;
        knownRevisions.add(revision); return true;
      });
      history = [...history, ...accepted].slice(-60);
      let motion;
      const supersedesMotion = $('local-board').dataset.animating === 'true';
      if (!resynced && before && result.history.length === 1) {
        const row = result.history[0];
        const routes = row.events.filter((event) => event.type === 'MovementAccepted');
        const rolled = row.events.find((event) => event.type === 'Rolled');
        if (rolled) {
          lastRoll = { seatId: rolled.seatId, dice: rolled.dice,
            toPosition: state.turn.seats.find(({ id }) => id === rolled.seatId)?.position,
            forcedJail: row.events.some((event) => event.type === 'Jailed' && event.seatId === rolled.seatId),
            jailFailed: row.events.some((event) => event.type === 'JailRollFailed' && event.seatId === rolled.seatId),
            startAward: row.events.find((event) => event.type === 'StartAwarded' && event.seatId === rolled.seatId)?.amount };
        } else if (lastRoll) {
          const movement = routes.findLast((event) => event.seatId === lastRoll.seatId);
          if (movement) lastRoll = { ...lastRoll, toPosition: movement.toPosition, jailFailed: false };
        }
        if (row.revision === before.revision + 1 && routes.length) {
          const cursor = new Map(before.turn.seats.map(({ id, position }) => [id, position]));
          let valid = true;
          for (const route of routes) {
            const position = cursor.get(route.seatId);
            if (!Number.isInteger(position) || route.fromPosition !== position || !Number.isInteger(route.toPosition) ||
                route.toPosition < 0 || route.toPosition >= board.spaces.length || !Array.isArray(route.positions) ||
                typeof route.reason !== 'string' || !route.reason) { valid = false; break; }
            if (route.kind === 'traversed') {
              if (!route.positions.length || route.positions.some((cell) => !Number.isInteger(cell) || cell < 0 || cell >= board.spaces.length) ||
                  route.positions.at(-1) !== route.toPosition) { valid = false; break; }
              let direction;
              const cells = [route.fromPosition, ...route.positions];
              for (let index = 1; index < cells.length; index += 1) {
                const step = (cells[index] - cells[index - 1] + board.spaces.length) % board.spaces.length;
                if (step !== 1 && step !== board.spaces.length - 1) { valid = false; break; }
                const nextDirection = step === 1 ? 1 : -1;
                if (direction && direction !== nextDirection) { valid = false; break; }
                direction = nextDirection;
              }
              if (!valid) break;
              cursor.set(route.seatId, route.toPosition);
            } else if (route.kind === 'direct-transfer' && route.positions.length === 0) cursor.set(route.seatId, route.toPosition);
            else { valid = false; break; }
          }
          for (const [id, position] of cursor) {
            const accepted = state.turn.seats.find((seat) => seat.id === id);
            if (!accepted || accepted.position !== position) { valid = false; break; }
          }
          const traversed = routes.filter((route) => route.kind === 'traversed');
          if (valid && traversed.length && routes.every((route) => route.seatId === traversed[0].seatId) &&
              routes.every((route) => route.kind === 'traversed') && animate && !pending && !supersedesMotion && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
            motion = { seatId: traversed[0].seatId, routes: traversed, dice: rolled?.dice ?? [] };
          }
        }
      }
      if (lastRoll && state.turn.activeSeatId !== lastRoll.seatId) lastRoll = null;
      render({ motion });
      if (!resynced && before?.status === 'InMatch' && state.status === 'Finished' &&
          accepted.some(({ events }) => events.some(({ type }) => type === 'MatchFinished'))) playEffect('finish');
      const announcement = (resynced || !before ? [] : accepted).flatMap(({ events }) => events.map(describe)).filter(Boolean).join(' ');
      const finishedAnnouncement = state.status === 'Finished' ? `${person(state.turn.winnerSeatId)} thắng ván chơi! Cảm ơn cả nhà đã cùng chơi.` : '';
      $('local-announcement').textContent = announcement || finishedAnnouncement || (before?.turn.phase !== state.turn.phase ? `${phases[state.turn.phase]} · ${person(preferred())}` : '');
    }
    locks();
  } catch (failure) { online = false; if (failure.message !== 'Network' || pending) error(failure.message); else error(); locks(); }
}
function sync(options) { syncing ??= syncNow(options).finally(() => { syncing = undefined; }); return syncing; }
async function sendPending({ retry = false } = {}) {
  if (!pending || busy || !online) return;
  const origin = document.activeElement;
  const fromPortfolio = $('asset-details')?.contains(origin);
  if (retry) acknowledgedSeatId = undefined;
  busy = true; locks(); error();
  let accepted = false;
  try {
    await api('/api/local/command', pending.command, credential(pending.actorId));
    accepted = true; pending = null; save();
  } catch (failure) {
    if (failure.message !== 'Network') {
      if (failure.message === 'ResyncRequired') acknowledgedSeatId = undefined;
      pending = null; save();
    }
    else online = false;
    error(failure.message);
  } finally {
    const before = state;
    await sync({ animate: accepted }); busy = false;
    if (retry || accepted || before !== state || errorCode === 'ResyncRequired') render();
    locks();
    if (inspectionOpen()) return;
    if (!$('local-handoff').hidden) $('handoff-heading').focus();
    else if (state.turn.phase === 'Finished') $('local-finish-heading').focus();
    else if (pending) $('retry-context').focus();
    else if (!accepted && errorCode === 'ActionRejected' && fromPortfolio && $('asset-details')?.open) $('asset-space').focus();
    else if (!accepted && errorCode === 'ActionRejected' && origin?.isConnected && !origin.matches(':disabled')) origin.focus();
    else if (!$('local-core-decision').hidden && $('local-core-heading')) $('local-core-heading').focus();
    else $('local-turn-heading').focus();
  }
}
async function submit(type, payload = {}) {
  if (state?.turn.phase === 'Finished' || pending || busy || !online || acknowledgedSeatId !== actorId) return;
  pending = { actorId, command: { id: crypto.randomUUID(), expectedRevision: state.revision, type, payload } }; save();
  await sendPending();
}
$('local-actor').addEventListener('change', (event) => selectActor(event.target.value));
$('local-sound-toggle').addEventListener('click', () => {
  soundEnabled = !soundEnabled;
  $('local-sound-toggle').setAttribute('aria-pressed', String(soundEnabled));
  $('local-sound-toggle').textContent = soundEnabled ? 'Âm thanh: bật' : 'Âm thanh: tắt';
  if (soundEnabled) playEffect('toggle');
  else if (audioOutput) audioOutput.gain.value = 0;
});
$('confirm-handoff').addEventListener('click', () => {
  if (!online || busy || pending) return;
  acknowledgedSeatId = actorId;
  render();
  if (!$('local-core-decision').hidden && $('local-core-heading')) $('local-core-heading').focus();
  else $('local-turn-heading').focus();
});
$('skip-local-motion').addEventListener('click', () => boardView?.skipMotion());
$('celebrate-local').addEventListener('click', () => {
  $('local-winner').classList.add('celebrating');
  $('local-celebration-message').hidden = false;
  $('celebrate-local').hidden = true;
  $('stop-local-celebration').textContent = 'Dừng chúc mừng';
  $('stop-local-celebration').focus();
});
$('stop-local-celebration').addEventListener('click', () => {
  $('local-winner').classList.remove('celebrating');
  $('local-celebration-message').hidden = true;
  $('celebrate-local').hidden = true;
  $('stop-local-celebration').hidden = true;
  $('local-finish-heading').focus();
});
$('retry-command').addEventListener('click', () => { void sendPending({ retry: true }); });
$('local-setup-form').noValidate = true;
$('local-setup-form').addEventListener('submit', async (event) => {
  event.preventDefault(); if (busy) return; error();
  const fields = [...new FormData(event.currentTarget).values()].map((name) => name.trim());
  const names = fields.filter(Boolean);
  if (!fields[0] || !fields[1] || new Set(names.map((name) => name.toLocaleLowerCase('vi'))).size !== names.length) {
    const line = $('local-setup-error');
    line.textContent = 'Nhập tên khác nhau cho 2–4 người chơi.';
    line.hidden = false;
    event.currentTarget.querySelector('input').focus();
    return;
  }
  busy = true; locks();
  const saved = read('local-creation'); const creation = saved && JSON.stringify(saved.names) === JSON.stringify(names) ? saved : { names, requestId: crypto.randomUUID() };
  sessionStorage.setItem('local-creation', JSON.stringify(creation));
  try {
    const result = await api('/api/local/create', creation);
    game = { sessions: result.sessions }; state = result.snapshot; history = []; lastRoll = null; pending = null; acknowledgedSeatId = undefined; requiredKey = undefined;
    save(); sessionStorage.removeItem('local-creation');
    board ??= await getBoard(); online = true; render(); await sync();
  } catch (failure) { error(failure.message); }
  finally { busy = false; locks(); }
});
$('new-local').addEventListener('click', () => {
  if (busy || !confirm('Bắt đầu ván mới? Ván hiện tại sẽ không còn được mở từ trang này.')) return;
  sessionStorage.removeItem('local-game'); sessionStorage.removeItem('local-command'); sessionStorage.removeItem('local-creation'); location.reload();
});
const creation = read('local-creation');
if (creation && !game) creation.names.forEach((name, index) => { $('local-setup-form').elements[`player${index + 1}`].value = name; });
if (state && board) render();
const setupPanel = !game && createPanelView($('local-setup-sheet'),
  '.eyebrow, h2, p, label > span, input, button');
createPanelView($('local-handoff'), 'h3, p, button');
createPanelView($('local-player-panel'), '.player-card, .local-piece, .seat-summary strong, .seat-summary small, .seat-cash, .seat-status, button');
createPanelView($('local-core-decision'), 'h3, p, dt, dd, button');
createPanelView($('local-purchase-actions'), 'button');
createPanelView($('local-retry'), 'p, button');
for (const id of ['local-space-details', 'local-history-dialog', 'local-seat-dialog']) {
  const dialog = $(id);
  let view;
  // Wait until the dialog has a layout. Reopening gets a fresh presentation.
  new MutationObserver(() => {
    if (dialog.open) view ??= createPanelView(dialog, 'h2, button, #local-history li, #local-space-copy p, #local-seat-detail p');
    else { view?.destroy(); view = undefined; }
  }).observe(dialog, { attributes: true, attributeFilter: ['open'] });
}
if (setupPanel) new MutationObserver((_, observer) => {
  if (!$('local-setup').hidden) return;
  setupPanel.destroy();
  observer.disconnect();
}).observe($('local-setup'), { attributes: true, attributeFilter: ['hidden'] });
if (!game) {
  previewView = createBoardView($('local-preview'));
  void getBoard().then((previewBoard) => previewView?.render({ board: previewBoard })).catch(() => {});
}
await sync();
setInterval(() => { if (!busy && game) sync(); }, 1000);
