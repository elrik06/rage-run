// WebSocket multiplayer client with automatic reconnect handling and typed events.

import type { ClientMessage, ServerMessage } from '../../shared/gameData';

type MessageHandler = (msg: ServerMessage) => void;
type StatusHandler = (status: 'connecting' | 'connected' | 'disconnected') => void;

export class MultiplayerClient {
  private ws: WebSocket | null = null;
  private onMessageHandlers = new Set<MessageHandler>();
  private onStatusHandlers = new Set<StatusHandler>();
  private status: 'connecting' | 'connected' | 'disconnected' = 'disconnected';
  private pendingQueue: ClientMessage[] = [];
  private manualClose = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  public getStatus(): 'connecting' | 'connected' | 'disconnected' {
    return this.status;
  }

  private setStatus(s: 'connecting' | 'connected' | 'disconnected'): void {
    this.status = s;
    for (const h of this.onStatusHandlers) h(s);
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

  public connect(): void {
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
        while (this.pendingQueue.length > 0) {
          const item = this.pendingQueue.shift();
          if (item) this.send(item);
        }
      };

      ws.onmessage = (event) => {
        if (this.ws !== ws) return;
        try {
          const msg = JSON.parse(String(event.data)) as ServerMessage;
          for (const h of this.onMessageHandlers) h(msg);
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
            this.connect();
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

  public send(msg: ClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    } else if (
      msg.type === 'room:create' ||
      msg.type === 'room:join' ||
      msg.type === 'room:quick'
    ) {
      this.pendingQueue.push(msg);
      this.connect();
    }
  }

  public disconnect(): void {
    this.manualClose = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.pendingQueue = [];
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.setStatus('disconnected');
  }
}

export const mpClient = new MultiplayerClient();
