// Hybrid online multiplayer client:
// - Uses WebSocket (/ws) when running with the Express/Node server (AI Studio / localhost / Node host).
// - Automatically switches to serverless WebRTC P2P (PeerJS) on static hosts like GitHub Pages,
//   so "Créer un salon" and "Rejoindre" work online with zero backend!

import Peer, { type DataConnection } from 'peerjs';
import {
  getCourseById,
  type ClientMessage,
  type PlayerNetState,
  type RoomPhase,
  type RoomSnapshot,
  type ServerMessage,
} from '../../shared/gameData';

export type NetworkStatus = 'connecting' | 'connected' | 'disconnected';
export type NetworkTransport = 'detecting' | 'ws' | 'p2p';

type MessageHandler = (msg: ServerMessage) => void;
type StatusHandler = (status: NetworkStatus) => void;
type TransportHandler = (transport: NetworkTransport) => void;

const PEER_PREFIX = 'rr2d-';
const STATIC_HOSTS = ['github.io', 'netlify.app', 'vercel.app', 'pages.dev', 'gitlab.io'];

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

function isLikelyStaticHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return STATIC_HOSTS.some((suffix) => host.endsWith(suffix));
}

function makeCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

function sanitizeName(raw: string): string {
  const cleaned = String(raw || '').trim().replace(/\s+/g, ' ').slice(0, 16);
  return cleaned.length > 0 ? cleaned : 'Joueur';
}

interface P2PRoomPlayer {
  id: string;
  slot: 1 | 2;
  name: string;
  ready: boolean;
  connected: boolean;
  deaths: number;
  progress: number;
  finished: boolean;
  finishTimeMs: number | null;
  rematchVote: boolean;
}

interface P2PRoom {
  code: string;
  courseId: string;
  hardcore: boolean;
  phase: RoomPhase;
  countdown: number;
  raceStartAt: number | null;
  winnerSlot: 1 | 2 | null;
  players: P2PRoomPlayer[];
}

export class MultiplayerClient {
  private transport: NetworkTransport = 'detecting';
  private transportPromise: Promise<'ws' | 'p2p'> | null = null;

  private status: NetworkStatus = 'connecting';
  private onMessageHandlers = new Set<MessageHandler>();
  private onStatusHandlers = new Set<StatusHandler>();
  private onTransportHandlers = new Set<TransportHandler>();

  // WebSocket state
  private ws: WebSocket | null = null;
  private pendingWsQueue: ClientMessage[] = [];
  private manualClose = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  // PeerJS P2P state
  private peer: Peer | null = null;
  private isHost = false;
  private hostConn: DataConnection | null = null; // used by guest to talk to host
  private guestConn: DataConnection | null = null; // used by host to talk to guest
  private p2pRoom: P2PRoom | null = null;
  private p2pCountdownTimer: ReturnType<typeof setInterval> | null = null;
  private guestJoinTimeout: ReturnType<typeof setTimeout> | null = null;

  public getStatus(): NetworkStatus {
    return this.status;
  }

  public getTransport(): NetworkTransport {
    return this.transport;
  }

  private setStatus(s: NetworkStatus): void {
    this.status = s;
    for (const h of this.onStatusHandlers) h(s);
  }

  private setTransport(t: NetworkTransport): void {
    this.transport = t;
    for (const h of this.onTransportHandlers) h(t);
  }

  private emitLocal(msg: ServerMessage): void {
    for (const h of this.onMessageHandlers) h(msg);
  }

  public subscribe(handler: MessageHandler): () => void {
    this.onMessageHandlers.add(handler);
    return () => {
      this.onMessageHandlers.delete(handler);
    };
  }

  public subscribeStatus(handler: StatusHandler): () => void {
    this.onStatusHandlers.add(handler);
    handler(this.status);
    return () => {
      this.onStatusHandlers.delete(handler);
    };
  }

  public subscribeTransport(handler: TransportHandler): () => void {
    this.onTransportHandlers.add(handler);
    handler(this.transport);
    return () => {
      this.onTransportHandlers.delete(handler);
    };
  }

  private async detectTransport(): Promise<'ws' | 'p2p'> {
    if (this.transport === 'ws' || this.transport === 'p2p') {
      return this.transport;
    }
    if (this.transportPromise) {
      return this.transportPromise;
    }

    this.transportPromise = (async () => {
      if (isLikelyStaticHost()) {
        this.setTransport('p2p');
        this.setStatus('connected');
        return 'p2p' as const;
      }

      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1200);
        const res = await fetch('/api/health', {
          signal: ctrl.signal,
          cache: 'no-store',
        });
        clearTimeout(timer);
        if (res.ok) {
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            const data = (await res.json()) as { ok?: boolean };
            if (data?.ok) {
              this.setTransport('ws');
              return 'ws' as const;
            }
          }
        }
      } catch {
        // Static host or unreachable health route -> fall back to WebRTC P2P
      }

      this.setTransport('p2p');
      this.setStatus('connected');
      return 'p2p' as const;
    })();

    return this.transportPromise;
  }

  public connect(): void {
    void this.detectTransport().then((mode) => {
      if (mode === 'ws') {
        this.connectWs();
      } else {
        this.setStatus('connected');
      }
    });
  }

  // ---------------------------------------------------------------------------
  // WEBSOCKET TRANSPORT (Node.js server)
  // ---------------------------------------------------------------------------
  private connectWs(): void {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.manualClose = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;
    this.setStatus('connecting');

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        if (this.ws !== ws) return;
        this.setStatus('connected');
        while (this.pendingWsQueue.length > 0) {
          const item = this.pendingWsQueue.shift();
          if (item) ws.send(JSON.stringify(item));
        }
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        try {
          const msg = JSON.parse(String(event.data)) as ServerMessage;
          this.emitLocal(msg);
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.setStatus('disconnected');
        if (!this.manualClose) {
          this.reconnectTimer = setTimeout(() => {
            this.connectWs();
          }, 1800);
        }
      };

      ws.onerror = () => {
        // close event follows
      };
    } catch {
      this.setStatus('disconnected');
    }
  }

  // ---------------------------------------------------------------------------
  // PEERJS WEBRTC P2P TRANSPORT (GitHub Pages / Static hosting)
  // ---------------------------------------------------------------------------
  private cleanupP2P(): void {
    if (this.p2pCountdownTimer) {
      clearInterval(this.p2pCountdownTimer);
      this.p2pCountdownTimer = null;
    }
    if (this.guestJoinTimeout) {
      clearTimeout(this.guestJoinTimeout);
      this.guestJoinTimeout = null;
    }
    try {
      this.guestConn?.close();
    } catch {
      // ignore
    }
    try {
      this.hostConn?.close();
    } catch {
      // ignore
    }
    try {
      this.peer?.destroy();
    } catch {
      // ignore
    }
    this.guestConn = null;
    this.hostConn = null;
    this.peer = null;
    this.p2pRoom = null;
    this.isHost = false;
  }

  private buildP2PSnapshot(): RoomSnapshot {
    const room = this.p2pRoom!;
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
        .map((p) => ({ ...p })),
    };
  }

  private sendToGuest(msg: ServerMessage): void {
    if (this.guestConn && this.guestConn.open) {
      try {
        this.guestConn.send(msg);
      } catch {
        // ignore transient send failure
      }
    }
  }

  private broadcastP2P(msg: ServerMessage, excludeSlot?: 1 | 2): void {
    if (excludeSlot !== 1) this.emitLocal(msg);
    if (excludeSlot !== 2) this.sendToGuest(msg);
  }

  private startP2PCountdown(): void {
    if (!this.p2pRoom) return;
    if (this.p2pCountdownTimer) {
      clearInterval(this.p2pCountdownTimer);
      this.p2pCountdownTimer = null;
    }

    const room = this.p2pRoom;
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
    }

    this.broadcastP2P({ type: 'room:update', snapshot: this.buildP2PSnapshot() });
    this.broadcastP2P({ type: 'race:countdown', seconds: 3, startAt });

    let remaining = 3;
    this.p2pCountdownTimer = setInterval(() => {
      if (!this.p2pRoom) {
        if (this.p2pCountdownTimer) clearInterval(this.p2pCountdownTimer);
        return;
      }
      remaining -= 1;
      room.countdown = remaining;
      if (remaining > 0) {
        this.broadcastP2P({ type: 'race:countdown', seconds: remaining, startAt });
      } else {
        if (this.p2pCountdownTimer) {
          clearInterval(this.p2pCountdownTimer);
          this.p2pCountdownTimer = null;
        }
        room.phase = 'racing';
        room.raceStartAt = Date.now();
        this.broadcastP2P({
          type: 'race:start',
          startAt: room.raceStartAt,
          serverNow: Date.now(),
        });
        this.broadcastP2P({ type: 'room:update', snapshot: this.buildP2PSnapshot() });
      }
    }, 1000);
  }

  private hostCreateP2PRoom(name: string, courseId: string, hardcore: boolean, attemptsLeft = 4): void {
    this.cleanupP2P();
    this.isHost = true;
    const code = makeCode();
    const validCourse = getCourseById(courseId).id;
    const safeName = sanitizeName(name);

    this.setStatus('connecting');

    let peer: Peer;
    try {
      peer = new Peer(`${PEER_PREFIX}${code}`, {
        config: { iceServers: ICE_SERVERS },
      });
    } catch {
      this.setStatus('disconnected');
      this.emitLocal({
        type: 'room:error',
        message: 'Impossible d’initialiser la connexion P2P dans ce navigateur.',
      });
      return;
    }

    this.peer = peer;

    peer.on('open', () => {
      if (this.peer !== peer) return;
      this.p2pRoom = {
        code,
        courseId: validCourse,
        hardcore: Boolean(hardcore),
        phase: 'lobby',
        countdown: 0,
        raceStartAt: null,
        winnerSlot: null,
        players: [
          {
            id: 'p1',
            slot: 1,
            name: safeName,
            ready: false,
            connected: true,
            deaths: 0,
            progress: 0,
            finished: false,
            finishTimeMs: null,
            rematchVote: false,
          },
        ],
      };
      this.setStatus('connected');
      this.emitLocal({
        type: 'room:joined',
        selfId: 'p1',
        selfSlot: 1,
        snapshot: this.buildP2PSnapshot(),
      });
    });

    peer.on('connection', (conn) => {
      if (this.peer !== peer) return;

      if (this.guestConn && this.guestConn.open) {
        conn.on('open', () => {
          conn.send({
            type: 'room:error',
            message: 'Ce salon est déjà complet (2/2 joueurs).',
          } satisfies ServerMessage);
          setTimeout(() => conn.close(), 150);
        });
        return;
      }

      this.guestConn = conn;

      conn.on('data', (rawData) => {
        if (!rawData || typeof rawData !== 'object') return;
        this.handleP2PMessageAsHost(2, rawData as ClientMessage);
      });

      conn.on('close', () => {
        if (this.guestConn !== conn) return;
        this.guestConn = null;
        if (!this.p2pRoom) return;
        const guestIdx = this.p2pRoom.players.findIndex((p) => p.slot === 2);
        const guestName = guestIdx >= 0 ? this.p2pRoom.players[guestIdx].name : 'Adversaire';
        if (guestIdx >= 0) this.p2pRoom.players.splice(guestIdx, 1);

        if (this.p2pCountdownTimer) {
          clearInterval(this.p2pCountdownTimer);
          this.p2pCountdownTimer = null;
        }
        this.p2pRoom.phase = 'lobby';
        this.p2pRoom.countdown = 0;
        this.p2pRoom.raceStartAt = null;
        for (const p of this.p2pRoom.players) p.ready = false;

        this.emitLocal({ type: 'opponent:left', name: guestName });
        this.emitLocal({ type: 'room:update', snapshot: this.buildP2PSnapshot() });
      });
    });

    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      const errType = (err as { type?: string })?.type;
      if (errType === 'unavailable-id' && attemptsLeft > 0) {
        this.hostCreateP2PRoom(name, courseId, hardcore, attemptsLeft - 1);
        return;
      }
      this.setStatus('connected');
      this.emitLocal({
        type: 'room:error',
        message: 'Erreur de connexion au salon P2P. Réessayez.',
      });
    });
  }

  private guestJoinP2PRoom(rawCode: string, name: string): void {
    const code = String(rawCode || '').trim().toUpperCase().slice(0, 6);
    if (code.length < 3) {
      this.emitLocal({
        type: 'room:error',
        message: 'Entrez le code à 4 caractères du salon.',
      });
      return;
    }

    this.cleanupP2P();
    this.isHost = false;
    const safeName = sanitizeName(name);
    this.setStatus('connecting');

    let peer: Peer;
    try {
      peer = new Peer({
        config: { iceServers: ICE_SERVERS },
      });
    } catch {
      this.setStatus('connected');
      this.emitLocal({
        type: 'room:error',
        message: 'Impossible d’initialiser la connexion P2P dans ce navigateur.',
      });
      return;
    }

    this.peer = peer;

    this.guestJoinTimeout = setTimeout(() => {
      if (!this.hostConn?.open) {
        this.cleanupP2P();
        this.setStatus('connected');
        this.emitLocal({
          type: 'room:error',
          message: `Salon "${code}" introuvable ou inaccessible.`,
        });
      }
    }, 8000);

    peer.on('open', () => {
      if (this.peer !== peer) return;
      const conn = peer.connect(`${PEER_PREFIX}${code}`, { reliable: true });
      this.hostConn = conn;

      conn.on('open', () => {
        if (this.guestJoinTimeout) {
          clearTimeout(this.guestJoinTimeout);
          this.guestJoinTimeout = null;
        }
        this.setStatus('connected');
        conn.send({ type: 'room:join', code, name: safeName } satisfies ClientMessage);
      });

      conn.on('data', (rawData) => {
        if (!rawData || typeof rawData !== 'object') return;
        this.emitLocal(rawData as ServerMessage);
      });

      conn.on('close', () => {
        if (this.hostConn !== conn) return;
        this.hostConn = null;
        this.emitLocal({ type: 'opponent:left', name: 'Hôte' });
      });

      conn.on('error', () => {
        if (this.guestJoinTimeout) {
          clearTimeout(this.guestJoinTimeout);
          this.guestJoinTimeout = null;
        }
        this.setStatus('connected');
        this.emitLocal({
          type: 'room:error',
          message: `Impossible de rejoindre le salon "${code}".`,
        });
      });
    });

    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      if (this.guestJoinTimeout) {
        clearTimeout(this.guestJoinTimeout);
        this.guestJoinTimeout = null;
      }
      const errType = (err as { type?: string })?.type;
      this.setStatus('connected');
      if (errType === 'peer-unavailable') {
        this.emitLocal({
          type: 'room:error',
          message: `Salon "${code}" introuvable. Vérifiez le code avec l’hôte.`,
        });
      } else {
        this.emitLocal({
          type: 'room:error',
          message: 'Connexion P2P interrompue. Réessayez.',
        });
      }
    });
  }

  private handleP2PMessageAsHost(senderSlot: 1 | 2, msg: ClientMessage): void {
    const room = this.p2pRoom;
    if (!room) return;

    if (msg.type === 'room:join' && senderSlot === 2) {
      const existing = room.players.find((p) => p.slot === 2);
      if (!existing) {
        room.players.push({
          id: 'p2',
          slot: 2,
          name: sanitizeName(msg.name),
          ready: false,
          connected: true,
          deaths: 0,
          progress: 0,
          finished: false,
          finishTimeMs: null,
          rematchVote: false,
        });
      }
      const snap = this.buildP2PSnapshot();
      this.sendToGuest({
        type: 'room:joined',
        selfId: 'p2',
        selfSlot: 2,
        snapshot: snap,
      });
      this.emitLocal({ type: 'room:update', snapshot: snap });
      return;
    }

    const player = room.players.find((p) => p.slot === senderSlot);
    if (!player) return;

    switch (msg.type) {
      case 'room:config': {
        if (senderSlot !== 1) return;
        if (room.phase !== 'lobby' && room.phase !== 'finished') return;
        room.courseId = getCourseById(msg.courseId).id;
        room.hardcore = Boolean(msg.hardcore);
        for (const p of room.players) p.ready = false;
        this.broadcastP2P({ type: 'room:update', snapshot: this.buildP2PSnapshot() });
        break;
      }
      case 'room:ready': {
        if (room.phase !== 'lobby') return;
        player.ready = Boolean(msg.ready);
        this.broadcastP2P({ type: 'room:update', snapshot: this.buildP2PSnapshot() });
        if (room.players.length === 2 && room.players.every((p) => p.ready)) {
          this.startP2PCountdown();
        }
        break;
      }
      case 'room:rematch': {
        if (room.phase !== 'finished') return;
        player.rematchVote = true;
        this.broadcastP2P({ type: 'room:update', snapshot: this.buildP2PSnapshot() });
        if (room.players.length === 2 && room.players.every((p) => p.rematchVote)) {
          this.startP2PCountdown();
        }
        break;
      }
      case 'player:state': {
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
        this.broadcastP2P({ type: 'opponent:state', state }, senderSlot);
        break;
      }
      case 'player:trap': {
        this.broadcastP2P(
          { type: 'opponent:trap', trapId: msg.trapId, kind: msg.kind },
          senderSlot,
        );
        break;
      }
      case 'player:bump': {
        this.broadcastP2P(
          {
            type: 'opponent:bump',
            pushVx: Math.max(-900, Math.min(900, Number(msg.pushVx) || 0)),
            pushVy: Math.max(-700, Math.min(300, Number(msg.pushVy) || -300)),
            fromX: Number(msg.fromX) || 0,
            fromY: Number(msg.fromY) || 0,
          },
          senderSlot,
        );
        break;
      }
      case 'player:emote': {
        const safeText = String(msg.text || '').trim().slice(0, 12);
        if (!safeText) return;
        this.broadcastP2P({ type: 'opponent:emote', slot: senderSlot, text: safeText });
        break;
      }
      case 'player:finish': {
        if (room.phase !== 'racing' || player.finished) return;
        const elapsed = room.raceStartAt
          ? Math.max(500, Date.now() - room.raceStartAt)
          : Number(msg.clientElapsedMs) || 1000;
        player.finished = true;
        player.progress = 1;
        player.deaths = Math.max(player.deaths, Math.floor(Number(msg.deaths) || 0));
        player.finishTimeMs = elapsed;

        if (room.winnerSlot === null) {
          room.winnerSlot = player.slot;
          room.phase = 'finished';
          this.broadcastP2P({
            type: 'race:finish',
            winnerSlot: player.slot,
            snapshot: this.buildP2PSnapshot(),
          });
        } else {
          this.broadcastP2P({ type: 'room:update', snapshot: this.buildP2PSnapshot() });
        }
        break;
      }
    }
  }

  // ---------------------------------------------------------------------------
  // UNIFIED PUBLIC SEND / DISCONNECT
  // ---------------------------------------------------------------------------
  public send(msg: ClientMessage): void {
    void this.detectTransport().then((mode) => {
      if (mode === 'ws') {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify(msg));
        } else if (
          msg.type === 'room:create' ||
          msg.type === 'room:join' ||
          msg.type === 'room:quick'
        ) {
          this.pendingWsQueue.push(msg);
          this.connectWs();
        }
        return;
      }

      // P2P Mode (GitHub Pages / Static Hosting)
      if (msg.type === 'room:create') {
        this.hostCreateP2PRoom(msg.name, msg.courseId, msg.hardcore);
      } else if (msg.type === 'room:quick') {
        // Serverless hosts have no central matchmaker queue: open a shareable P2P room immediately!
        this.hostCreateP2PRoom(msg.name, 'usine', false);
      } else if (msg.type === 'room:join') {
        this.guestJoinP2PRoom(msg.code, msg.name);
      } else if (msg.type === 'room:leave') {
        this.cleanupP2P();
        this.setStatus('connected');
      } else if (this.isHost) {
        this.handleP2PMessageAsHost(1, msg);
      } else if (this.hostConn && this.hostConn.open) {
        try {
          this.hostConn.send(msg);
        } catch {
          // ignore
        }
      }
    });
  }

  public disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.pendingWsQueue = [];
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.cleanupP2P();
    this.setStatus('disconnected');
  }
}

export const mpClient = new MultiplayerClient();
