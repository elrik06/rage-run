import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import {
  COURSES,
  getCourseById,
  type ClientMessage,
  type PlayerNetState,
  type RoomPhase,
  type RoomSnapshot,
  type ServerMessage,
} from './shared/gameData.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

interface RoomPlayer {
  id: string;
  slot: 1 | 2;
  name: string;
  ready: boolean;
  connected: boolean;
  socket: WebSocket | null;
  deaths: number;
  progress: number;
  finished: boolean;
  finishTimeMs: number | null;
  rematchVote: boolean;
  lastState: PlayerNetState | null;
}

interface Room {
  code: string;
  courseId: string;
  hardcore: boolean;
  phase: RoomPhase;
  countdown: number;
  raceStartAt: number | null;
  winnerSlot: 1 | 2 | null;
  players: RoomPlayer[];
  countdownTimer: ReturnType<typeof setInterval> | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  createdAt: number;
}

const rooms = new Map<string, Room>();
const socketMeta = new Map<WebSocket, { roomCode: string; playerId: string }>();

function makeCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  if (rooms.has(code)) return makeCode();
  return code;
}

function makeId(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Joueur';
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 16);
  return cleaned.length > 0 ? cleaned : 'Joueur';
}

function send(ws: WebSocket | null, msg: ServerMessage): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(msg));
  } catch {
    // ignore closed socket race
  }
}

function broadcast(room: Room, msg: ServerMessage, excludePlayerId?: string): void {
  for (const p of room.players) {
    if (excludePlayerId && p.id === excludePlayerId) continue;
    send(p.socket, msg);
  }
}

function buildSnapshot(room: Room): RoomSnapshot {
  return {
    code: room.code,
    courseId: room.courseId,
    hardcore: room.hardcore,
    phase: room.phase,
    countdown: room.countdown,
    raceStartAt: room.raceStartAt,
    serverNow: Date.now(),
    winnerSlot: room.winnerSlot,
    players: room.players
      .slice()
      .sort((a, b) => a.slot - b.slot)
      .map((p) => ({
        id: p.id,
        slot: p.slot,
        name: p.name,
        ready: p.ready,
        connected: p.connected,
        deaths: p.deaths,
        progress: p.progress,
        finished: p.finished,
        finishTimeMs: p.finishTimeMs,
        rematchVote: p.rematchVote,
      })),
  };
}

function clearCountdown(room: Room): void {
  if (room.countdownTimer) {
    clearInterval(room.countdownTimer);
    room.countdownTimer = null;
  }
}

function startCountdown(room: Room): void {
  clearCountdown(room);
  room.phase = 'countdown';
  room.countdown = 3;
  room.winnerSlot = null;
  const startAt = Date.now() + 3000;
  room.raceStartAt = startAt;

  for (const p of room.players) {
    p.deaths = 0;
    p.progress = 0;
    p.finished = false;
    p.finishTimeMs = null;
    p.rematchVote = false;
    p.lastState = null;
  }

  broadcast(room, { type: 'room:update', snapshot: buildSnapshot(room) });
  broadcast(room, { type: 'race:countdown', seconds: 3, startAt });

  let remaining = 3;
  room.countdownTimer = setInterval(() => {
    remaining -= 1;
    room.countdown = remaining;
    if (remaining > 0) {
      broadcast(room, { type: 'race:countdown', seconds: remaining, startAt });
    } else {
      clearCountdown(room);
      room.phase = 'racing';
      room.raceStartAt = Date.now();
      broadcast(room, { type: 'race:start', startAt: room.raceStartAt, serverNow: Date.now() });
      broadcast(room, { type: 'room:update', snapshot: buildSnapshot(room) });
    }
  }, 1000);
}

function removeFromRoom(ws: WebSocket): void {
  const meta = socketMeta.get(ws);
  if (!meta) return;
  socketMeta.delete(ws);

  const room = rooms.get(meta.roomCode);
  if (!room) return;

  const idx = room.players.findIndex((p) => p.id === meta.playerId);
  if (idx === -1) return;

  const player = room.players[idx];
  player.connected = false;
  player.socket = null;

  // Remove immediately so new opponents can join lobby cleanly
  room.players.splice(idx, 1);
  clearCountdown(room);

  if (room.players.length === 0) {
    if (room.cleanupTimer) clearTimeout(room.cleanupTimer);
    rooms.delete(room.code);
    return;
  }

  // Promote remaining player to slot 1 only if in lobby
  if (room.phase === 'lobby' && room.players.length === 1) {
    room.players[0].slot = 1;
    room.players[0].ready = false;
  } else if (room.phase === 'countdown' || room.phase === 'racing') {
    room.phase = 'lobby';
    room.countdown = 0;
    room.raceStartAt = null;
    for (const p of room.players) {
      p.ready = false;
    }
  }

  broadcast(room, { type: 'opponent:left', name: player.name });
  broadcast(room, { type: 'room:update', snapshot: buildSnapshot(room) });
}

function createRoom(ws: WebSocket, name: string, courseId: string, hardcore: boolean): void {
  removeFromRoom(ws);
  const code = makeCode();
  const validCourse = getCourseById(courseId).id;
  const playerId = makeId();
  const player: RoomPlayer = {
    id: playerId,
    slot: 1,
    name: sanitizeName(name),
    ready: false,
    connected: true,
    socket: ws,
    deaths: 0,
    progress: 0,
    finished: false,
    finishTimeMs: null,
    rematchVote: false,
    lastState: null,
  };
  const room: Room = {
    code,
    courseId: validCourse,
    hardcore: Boolean(hardcore),
    phase: 'lobby',
    countdown: 0,
    raceStartAt: null,
    winnerSlot: null,
    players: [player],
    countdownTimer: null,
    cleanupTimer: null,
    createdAt: Date.now(),
  };
  rooms.set(code, room);
  socketMeta.set(ws, { roomCode: code, playerId });
  send(ws, {
    type: 'room:joined',
    selfId: playerId,
    selfSlot: 1,
    snapshot: buildSnapshot(room),
  });
}

function joinRoom(ws: WebSocket, rawCode: string, name: string): void {
  const code = String(rawCode || '').trim().toUpperCase().slice(0, 6);
  const room = rooms.get(code);
  if (!room) {
    send(ws, { type: 'room:error', message: `Salon "${code}" introuvable.` });
    return;
  }
  if (room.players.length >= 2) {
    send(ws, { type: 'room:error', message: 'Ce salon est déjà complet (2/2 joueurs).' });
    return;
  }
  removeFromRoom(ws);

  const takenSlot = room.players[0]?.slot;
  const slot: 1 | 2 = takenSlot === 1 ? 2 : 1;
  const playerId = makeId();
  const player: RoomPlayer = {
    id: playerId,
    slot,
    name: sanitizeName(name),
    ready: false,
    connected: true,
    socket: ws,
    deaths: 0,
    progress: 0,
    finished: false,
    finishTimeMs: null,
    rematchVote: false,
    lastState: null,
  };
  room.players.push(player);
  room.phase = 'lobby';
  socketMeta.set(ws, { roomCode: room.code, playerId });

  send(ws, {
    type: 'room:joined',
    selfId: playerId,
    selfSlot: slot,
    snapshot: buildSnapshot(room),
  });
  broadcast(room, { type: 'room:update', snapshot: buildSnapshot(room) }, playerId);
}

function quickMatch(ws: WebSocket, name: string): void {
  // Look for an open lobby waiting for a 2nd player
  for (const room of rooms.values()) {
    if (room.phase === 'lobby' && room.players.length === 1) {
      joinRoom(ws, room.code, name);
      return;
    }
  }
  createRoom(ws, name, COURSES[0].id, false);
}

function handleMessage(ws: WebSocket, raw: string): void {
  let msg: ClientMessage;
  try {
    msg = JSON.parse(raw) as ClientMessage;
  } catch {
    return;
  }
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'room:create') {
    createRoom(ws, msg.name, msg.courseId, msg.hardcore);
    return;
  }
  if (msg.type === 'room:join') {
    joinRoom(ws, msg.code, msg.name);
    return;
  }
  if (msg.type === 'room:quick') {
    quickMatch(ws, msg.name);
    return;
  }
  if (msg.type === 'room:leave') {
    removeFromRoom(ws);
    return;
  }

  const meta = socketMeta.get(ws);
  if (!meta) return;
  const room = rooms.get(meta.roomCode);
  if (!room) return;
  const player = room.players.find((p) => p.id === meta.playerId);
  if (!player) return;

  switch (msg.type) {
    case 'room:config': {
      if (room.phase !== 'lobby' && room.phase !== 'finished') return;
      room.courseId = getCourseById(msg.courseId).id;
      room.hardcore = Boolean(msg.hardcore);
      for (const p of room.players) p.ready = false;
      broadcast(room, { type: 'room:update', snapshot: buildSnapshot(room) });
      break;
    }
    case 'room:ready': {
      if (room.phase !== 'lobby') return;
      player.ready = Boolean(msg.ready);
      broadcast(room, { type: 'room:update', snapshot: buildSnapshot(room) });
      if (room.players.length === 2 && room.players.every((p) => p.ready)) {
        startCountdown(room);
      }
      break;
    }
    case 'room:rematch': {
      if (room.phase !== 'finished') return;
      player.rematchVote = true;
      broadcast(room, { type: 'room:update', snapshot: buildSnapshot(room) });
      if (room.players.length === 2 && room.players.every((p) => p.rematchVote)) {
        startCountdown(room);
      }
      break;
    }
    case 'player:state': {
      if (typeof msg.x !== 'number' || typeof msg.y !== 'number') return;
      const clampedProgress = Math.max(0, Math.min(1, Number(msg.progress) || 0));
      player.deaths = Math.max(0, Math.floor(Number(msg.deaths) || 0));
      player.progress = clampedProgress;
      const state: PlayerNetState = {
        slot: player.slot,
        name: player.name,
        x: msg.x,
        y: msg.y,
        vx: Number(msg.vx) || 0,
        vy: Number(msg.vy) || 0,
        facing: msg.facing === -1 ? -1 : 1,
        grounded: Boolean(msg.grounded),
        dead: Boolean(msg.dead),
        dashTimer: Number(msg.dashTimer) || 0,
        checkpointIndex: Math.max(0, Math.floor(Number(msg.checkpointIndex) || 0)),
        deaths: player.deaths,
        progress: clampedProgress,
        finished: player.finished,
        finishTimeMs: player.finishTimeMs,
      };
      player.lastState = state;
      broadcast(room, { type: 'opponent:state', state }, player.id);
      break;
    }
    case 'player:trap': {
      if (typeof msg.trapId !== 'string') return;
      broadcast(room, { type: 'opponent:trap', trapId: msg.trapId, kind: msg.kind }, player.id);
      break;
    }
    case 'player:bump': {
      broadcast(
        room,
        {
          type: 'opponent:bump',
          pushVx: Math.max(-900, Math.min(900, Number(msg.pushVx) || 0)),
          pushVy: Math.max(-700, Math.min(300, Number(msg.pushVy) || -300)),
          fromX: Number(msg.fromX) || 0,
          fromY: Number(msg.fromY) || 0,
        },
        player.id,
      );
      break;
    }
    case 'player:emote': {
      const safeText = String(msg.text || '').trim().slice(0, 12);
      if (!safeText) return;
      broadcast(room, { type: 'opponent:emote', slot: player.slot, text: safeText });
      break;
    }
    case 'player:finish': {
      if (room.phase !== 'racing' || player.finished) return;
      const serverElapsed = room.raceStartAt ? Math.max(500, Date.now() - room.raceStartAt) : Number(msg.clientElapsedMs) || 1000;
      player.finished = true;
      player.progress = 1;
      player.deaths = Math.max(player.deaths, Math.floor(Number(msg.deaths) || 0));
      player.finishTimeMs = serverElapsed;

      if (room.winnerSlot === null) {
        room.winnerSlot = player.slot;
        room.phase = 'finished';
        broadcast(room, {
          type: 'race:finish',
          winnerSlot: player.slot,
          snapshot: buildSnapshot(room),
        });
      } else {
        broadcast(room, { type: 'room:update', snapshot: buildSnapshot(room) });
      }
      break;
    }
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    let activePlayers = 0;
    for (const r of rooms.values()) activePlayers += r.players.length;
    res.json({ ok: true, rooms: rooms.size, activePlayers });
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      handleMessage(ws, data.toString());
    });
    ws.on('close', () => {
      removeFromRoom(ws);
    });
    ws.on('error', () => {
      removeFromRoom(ws);
    });
  });

  // Periodic stale room cleanup
  setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms.entries()) {
      if (room.players.length === 0 && now - room.createdAt > 60_000) {
        clearCountdown(room);
        rooms.delete(code);
      }
    }
  }, 60_000);

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`RAGE RUN server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
