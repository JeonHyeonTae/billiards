/*
 * LAN 대전 방 관리. 서버가 모든 샷을 계산(오차·미스큐·물리·판정)하고 결과를 두 사람에게 똑같이 보낸다.
 * 그래서 두 화면의 결과가 어긋나지 않고, 한쪽이 결과를 조작할 수도 없다.
 */
import { WebSocketServer, WebSocket } from 'ws';
import type { Server, IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { networkInterfaces } from 'node:os';
import * as Match from '../src/match.ts';
import * as Phys from '../src/physics.ts';
import * as Rules from '../src/rules.ts';
import * as Exec from '../src/execution.ts';
import { LAN_PATH } from '../src/protocol.ts';
import type { ClientMsg, ServerMsg, SeatInfo } from '../src/protocol.ts';
import type { MatchState } from '../src/match.ts';
import type { Shot } from '../src/physics.ts';

interface Client { ws: WebSocket; name: string; seat: number; room: Room | null }

interface Room {
  id: string;
  state: MatchState;
  seats: [Client | null, Client | null];
  names: [string, string];      // 자리 주인 이름 (끊겼다 다시 들어오면 같은 자리)
  clients: Set<Client>;
  busyUntil: number;            // 직전 샷 공이 굴러가는 동안은 다음 샷을 받지 않음
  picks: [Match.Rps | null, Match.Rps | null];   // 가위바위보 (둘 다 낼 때까지 서버만 앎)
}

const rooms = new Map<string, Room>();

/** 같은 와이파이에서 접속할 주소 목록 */
export function lanUrls(port: number): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family === 'IPv4' && !a.internal) out.push(`http://${a.address}:${port}`);
    }
  }
  return out;
}

function send(c: Client, m: ServerMsg): void {
  if (c.ws.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(m));
}
function broadcast(room: Room, m: ServerMsg, except?: Client): void {
  for (const c of room.clients) if (c !== except) send(c, m);
}
function seats(room: Room): SeatInfo[] {
  return room.names.map((name, i) => ({ name, connected: !!room.seats[i] }));
}
function syncNames(room: Room): void {
  room.state.players.forEach((p, i) => { p.name = room.names[i]; });
}
function pushState(room: Room, note?: string): void {
  syncNames(room);
  broadcast(room, { t: 'state', state: room.state, seats: seats(room), note });
}

function getRoom(id: string): Room {
  let room = rooms.get(id);
  if (!room) {
    room = {
      id, state: Match.newMatch('3c', 'large', 20, ['플레이어 1', '플레이어 2']),
      seats: [null, null], names: ['플레이어 1', '플레이어 2'], clients: new Set(), busyUntil: 0,
      picks: [null, null],
    };
    rooms.set(id, room);
  }
  return room;
}

const clean = (s: unknown, max: number, fallback: string) =>
  (typeof s === 'string' ? s.trim().slice(0, max) : '') || fallback;
const num = (x: unknown, a: number, b: number, d: number) =>
  (typeof x === 'number' && Number.isFinite(x) ? Math.max(a, Math.min(b, x)) : d);

/** 클라이언트가 보낸 샷·설정을 안전한 범위로 정리 */
function cleanShot(s: Partial<Shot> | undefined): Shot {
  const stroke = s?.stroke === 'punch' || s?.stroke === 'long' ? s.stroke : 'normal';
  return {
    angle: num(s?.angle, -10, 10, 0), power: num(s?.power, 0.01, 1, 0.35),
    a: num(s?.a, -Exec.TIP_MAX, Exec.TIP_MAX, 0), b: num(s?.b, -Exec.TIP_MAX, Exec.TIP_MAX, 0),
    stroke, elev: num(s?.elev, 0, Phys.ELEV_MAX, 0),
  };
}

function join(c: Client, roomId: string, name: string, port: number): void {
  leave(c);
  const room = getRoom(roomId);
  c.room = room; c.name = name;
  room.clients.add(c);
  // 같은 이름의 빈 자리 → (경기 전·끝난 뒤에만) 아무 빈 자리 → 관전
  // 경기 중에 빈 자리는 원래 주인(같은 이름)만 돌아올 수 있다 — 남이 들어와 점수를 이어받지 못하게
  let seat = room.names.findIndex((n, i) => n === name && !room.seats[i]);
  const inMatch = room.state.phase === 'play' && !room.state.gameOver;
  if (seat < 0 && !inMatch) seat = room.seats.findIndex((s) => !s);
  c.seat = seat;
  if (seat >= 0) { room.seats[seat] = c; room.names[seat] = name; }
  send(c, { t: 'welcome', seat, room: room.id, urls: lanUrls(port) });
  pushState(room, seat >= 0 ? `${name} 님이 들어왔습니다` : `${name} 님이 관전 중입니다`);
}

function leave(c: Client): void {
  const room = c.room;
  if (!room) return;
  room.clients.delete(c);
  if (c.seat >= 0 && room.seats[c.seat] === c) {
    room.seats[c.seat] = null;
    if (room.state.phase === 'ready') {
      const p = room.state.players[c.seat];
      p.ready = false; p.picked = false; room.picks[c.seat] = null;
    }
  }
  c.room = null;
  if (room.clients.size === 0) { rooms.delete(room.id); return; }
  pushState(room, `${c.name} 님이 나갔습니다`);
}

function onMessage(c: Client, m: ClientMsg, port: number): void {
  if (m.t === 'join') { join(c, clean(m.room, 20, '1'), clean(m.name, 16, '손님'), port); return; }
  const room = c.room;
  if (!room) return;
  const st = room.state;
  const myTurn = c.seat >= 0 && c.seat === st.turn && !st.gameOver && st.phase === 'play';
  const targets = (): [number, number] => [st.players[0].target, st.players[1].target];
  switch (m.t) {
    case 'aim':
      if (myTurn) broadcast(room, { t: 'aim', seat: c.seat, shot: cleanShot(m.shot) }, c);
      break;
    case 'chalk':
      if (c.seat >= 0) { st.players[c.seat].chalk = 1; pushState(room); }
      break;
    case 'prep': {
      if (c.seat < 0 || st.phase !== 'ready') return;
      const p = st.players[c.seat];
      p.target = Match.clampTarget(m.target);
      p.ready = m.ready === true;
      const go = st.first >= 0 && st.players.every((q, i) => q.ready && room.seats[i]);
      if (go) {
        // 가위바위보로 선이 정해졌고 두 사람 모두 준비 → 시작 (공 배치는 이미 초구 상태)
        st.phase = 'play';
        room.busyUntil = 0;
        pushState(room, `게임 시작! ${st.players[st.first].name} 선 · ${room.names[0]} ${st.players[0].target}점 vs ${room.names[1]} ${st.players[1].target}점`);
      } else {
        pushState(room);
      }
      break;
    }
    case 'rps': {
      if (c.seat < 0 || st.phase !== 'ready' || st.first >= 0 || !Match.isRps(m.pick)) return;
      room.picks[c.seat] = m.pick;
      st.players[c.seat].picked = true;
      const [a, b] = room.picks;
      if (a && b) {
        room.picks = [null, null];
        const n = Match.applyRps(st, [a, b]);
        pushState(room, n.text);
      } else pushState(room);
      break;
    }
    case 'finish': {
      if (c.seat < 0 || st.phase !== 'ready') return;
      st.finish = Match.clampFinish(m.n);
      for (const p of st.players) p.ready = false;   // 조건이 바뀌었으니 다시 준비
      pushState(room, st.game === '4b' ? `${c.name} 님이 마무리 쓰리쿠션을 ${st.finish ? st.finish + '개로' : '없음으로'} 바꿨습니다` : undefined);
      break;
    }
    case 'shot': {
      if (st.phase !== 'play') { send(c, { t: 'error', text: '두 사람이 모두 준비하면 시작합니다' }); return; }
      if (!myTurn) { send(c, { t: 'error', text: '지금은 상대 차례입니다' }); return; }
      if (Date.now() < room.busyUntil) { send(c, { t: 'error', text: '공이 멈춘 뒤에 치세요' }); return; }
      const outcome = Match.playShot(st, cleanShot(m.shot), Match.matchCfg(m.autoChalk === true), Match.tableParams(st.table));
      room.busyUntil = Date.now() + Math.min(outcome.time, 15) * 1000 * 0.6;
      syncNames(room);
      broadcast(room, { t: 'shot', outcome, state: st, seats: seats(room) });
      break;
    }
    case 'setup': {
      if (c.seat < 0) return;
      const game = m.game in Rules.GAMES ? m.game : '3c';
      const table = m.table in Phys.TABLES ? m.table : Rules.GAMES[game].table;
      room.state = Match.newMatch(game, table, targets(), room.names, st.finish);
      room.busyUntil = 0; room.picks = [null, null];
      pushState(room, `${c.name} 님이 ${Rules.GAMES[game].label}로 바꿨습니다 — 다마수를 정하고 준비하세요`);
      break;
    }
    case 'newGame':
      if (c.seat < 0) return;
      room.state = Match.newMatch(st.game, st.table, targets(), room.names, st.finish);
      room.busyUntil = 0; room.picks = [null, null];
      pushState(room, `새 게임 — 다마수를 정하고 준비하세요`);
      break;
  }
}

/** HTTP 서버에 LAN 대전용 WebSocket(경로 /lan)을 붙인다 */
export function attachLan(server: Server): void {
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if (!req.url?.startsWith(LAN_PATH)) return;   // 다른 업그레이드(Vite HMR 등)는 건드리지 않음
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
  wss.on('connection', (ws: WebSocket) => {
    const c: Client = { ws, name: '', seat: -1, room: null };
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    ws.on('message', (data) => {
      let m: ClientMsg;
      try { m = JSON.parse(String(data)) as ClientMsg; } catch { return; }
      try { onMessage(c, m, port); } catch (err) { console.error('[lan]', err); send(c, { t: 'error', text: '서버 오류' }); }
    });
    ws.on('close', () => leave(c));
  });
}
