// Dedicated Canvas 2D Rage Parkour Engine.
// Fixed-timestep physics (120Hz), snappy coyote/buffer/variable-jump platforming,
// online opponent sync + split-screen local 2-player support, juicy particles & traps.

import {
  PHYSICS,
  RAGE_EMOTES,
  type CourseDef,
  type HazardDef,
  type PlatformDef,
  type PlayerNetState,
} from '../../shared/gameData';
import { sound } from './audio';
import { inputManager } from './input';
import backdropSrc from '../assets/images/rage_canyon_backdrop_1798056052766.jpg';

export type EngineMode = 'online' | 'local' | 'solo';

export interface HudSnapshot {
  elapsedMs: number;
  p1Progress: number;
  p2Progress: number;
  p1Deaths: number;
  p2Deaths: number;
  p1DashReady: number; // 0..1
  p2DashReady: number; // 0..1
  p1Checkpoint: number;
  p2Checkpoint: number;
  totalCheckpoints: number;
  p1Name: string;
  p2Name: string;
  frozen: boolean;
  localWinnerSlot: 1 | 2 | null;
  localFinishMs: number | null;
}

export interface EngineCallbacks {
  onStateSend?: (state: Omit<PlayerNetState, 'slot' | 'name' | 'finished' | 'finishTimeMs'>) => void;
  onTrapTrigger?: (
    trapId: string,
    kind: 'crumble' | 'hidden_spike' | 'troll_drop' | 'troll_slide' | 'fake_goal',
  ) => void;
  onBumpOpponent?: (pushVx: number, pushVy: number, fromX: number, fromY: number) => void;
  onEmoteSend?: (text: string) => void;
  onFinish?: (slot: 1 | 2, elapsedMs: number, deaths: number) => void;
  onHudUpdate?: (hud: HudSnapshot) => void;
}

interface Runner {
  slot: 1 | 2;
  name: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  grounded: boolean;
  onIce: boolean;
  coyoteTimer: number;
  jumpBufferTimer: number;
  jumpsRemaining: number;
  dashTimer: number;
  dashCooldown: number;
  bumpCooldown: number;
  dead: boolean;
  respawnTimer: number;
  checkpointIndex: number;
  deaths: number;
  finished: boolean;
  finishTimeMs: number | null;
  squashX: number;
  squashY: number;
  runCycle: number;
  scarf: Array<{ x: number; y: number }>;
  ghosts: Array<{ x: number; y: number; life: number; facing: 1 | -1 }>;
  emoteText: string | null;
  emoteTimer: number;
  deathBanner: string | null;
  deathBannerTimer: number;
  progress: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  life: number;
  maxLife: number;
  gravity: number;
}

interface FloatingText {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
}

interface PlatformRuntime {
  def: PlatformDef;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  state: 'idle' | 'shaking' | 'fallen' | 'dropping' | 'sliding' | 'dissolved';
  timer: number;
  slideOffset: number;
  dropVelY: number;
}

interface HazardRuntime {
  def: HazardDef;
  x: number;
  y: number;
  active: boolean;
  reveal: number; // 0..1 for hidden spikes
  triggered: boolean;
  angle: number;
  laserOn: boolean;
}

interface FakeGoalRuntime {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  triggered: boolean;
  flash: number;
}

const FIXED_DT = 1 / 120;
const BACKDROP_SRC = backdropSrc;

const DEATH_QUIPS = [
  'OUCH !',
  'MORT !',
  'AÏE !',
  'TROP TARD',
  'CHUT...',
  'RAGE !',
  'PIÉGÉ !',
];

function rectsOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

function makeScarf(x: number, y: number): Array<{ x: number; y: number }> {
  return Array.from({ length: 5 }, (_, i) => ({ x: x - i * 5, y: y + 9 }));
}

function makeRunner(slot: 1 | 2, name: string, spawnX: number, spawnY: number): Runner {
  return {
    slot,
    name,
    x: spawnX + (slot === 2 ? 32 : 0),
    y: spawnY,
    vx: 0,
    vy: 0,
    facing: 1,
    grounded: false,
    onIce: false,
    coyoteTimer: 0,
    jumpBufferTimer: 0,
    jumpsRemaining: PHYSICS.MAX_JUMPS,
    dashTimer: 0,
    dashCooldown: 0,
    bumpCooldown: 0,
    dead: false,
    respawnTimer: 0,
    checkpointIndex: 0,
    deaths: 0,
    finished: false,
    finishTimeMs: null,
    squashX: 1,
    squashY: 1,
    runCycle: 0,
    scarf: makeScarf(spawnX, spawnY),
    ghosts: [],
    emoteText: null,
    emoteTimer: 0,
    deathBanner: null,
    deathBannerTimer: 0,
    progress: 0,
  };
}

export class RageGameEngine {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private course: CourseDef;
  private mode: EngineMode;
  private selfSlot: 1 | 2;
  private hardcore: boolean;
  private callbacks: EngineCallbacks;

  private p1: Runner;
  private p2: Runner | null = null;
  private remoteOpponent: PlayerNetState | null = null;
  private remoteInterp = { x: 0, y: 0, initialized: false };
  private remoteScarf: Array<{ x: number; y: number }> = [];
  private remoteEmote: { text: string; timer: number } | null = null;

  private platforms: PlatformRuntime[] = [];
  private hazards: HazardRuntime[] = [];
  private fakeGoals: FakeGoalRuntime[] = [];
  private particles: Particle[] = [];
  private floatingTexts: FloatingText[] = [];

  private rafId: number | null = null;
  private lastFrameMs = 0;
  private accumulator = 0;
  private worldTime = 0;
  private raceElapsedMs = 0;
  private frozen = true;
  private raceFinished = false;
  private localWinnerSlot: 1 | 2 | null = null;
  private localFinishMs: number | null = null;

  private sendAccum = 0;
  private hudAccum = 0;
  private padUiAccum = 0;

  private cam1 = { x: 0, y: 0, shake: 0 };
  private cam2 = { x: 0, y: 0, shake: 0 };

  private backdropImg: HTMLImageElement | null = null;
  private backdropLoaded = false;

  constructor(
    canvas: HTMLCanvasElement,
    options: {
      course: CourseDef;
      mode: EngineMode;
      selfSlot: 1 | 2;
      selfName: string;
      opponentName?: string;
      hardcore: boolean;
      frozen?: boolean;
      callbacks: EngineCallbacks;
    },
  ) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D indisponible');
    this.ctx = context;

    this.course = options.course;
    this.mode = options.mode;
    this.selfSlot = options.selfSlot;
    this.hardcore = options.hardcore;
    this.frozen = options.frozen ?? false;
    this.callbacks = options.callbacks;

    const p1Name = options.mode === 'local' ? options.selfName || 'Joueur 1' : options.selfSlot === 1 ? options.selfName : options.opponentName || 'Adversaire';
    const p2Name = options.mode === 'local' ? options.opponentName || 'Joueur 2' : options.selfSlot === 2 ? options.selfName : options.opponentName || 'Adversaire';

    if (this.mode === 'online') {
      this.p1 = makeRunner(this.selfSlot, options.selfName || `Joueur ${this.selfSlot}`, this.course.spawnX, this.course.spawnY);
    } else if (this.mode === 'local') {
      this.p1 = makeRunner(1, p1Name, this.course.spawnX, this.course.spawnY);
      this.p2 = makeRunner(2, p2Name, this.course.spawnX, this.course.spawnY);
    } else {
      this.p1 = makeRunner(1, options.selfName || 'Joueur', this.course.spawnX, this.course.spawnY);
    }

    this.resetLevelRuntime();
    this.loadBackdrop();
    this.resize();
  }

  private loadBackdrop(): void {
    const img = new Image();
    img.src = BACKDROP_SRC;
    img.onload = () => {
      this.backdropImg = img;
      this.backdropLoaded = true;
    };
    img.onerror = () => {
      this.backdropLoaded = false;
    };
  }

  private resetLevelRuntime(): void {
    this.platforms = this.course.platforms.map((def) => ({
      def,
      x: def.x,
      y: def.y,
      prevX: def.x,
      prevY: def.y,
      state: 'idle',
      timer: 0,
      slideOffset: 0,
      dropVelY: 0,
    }));

    this.hazards = this.course.hazards.map((def) => ({
      def,
      x: def.x,
      y: def.y,
      active: def.kind !== 'hidden_spike',
      reveal: def.kind === 'hidden_spike' ? 0 : 1,
      triggered: false,
      angle: 0,
      laserOn: true,
    }));

    this.fakeGoals = this.course.goals
      .map((g, i) => ({ g, i }))
      .filter((item) => item.g.fake)
      .map((item) => ({
        index: item.i,
        x: item.g.x,
        y: item.g.y,
        w: item.g.w,
        h: item.g.h,
        triggered: false,
        flash: 0,
      }));

    this.particles = [];
    this.floatingTexts = [];
    this.cam1 = { x: Math.max(0, this.p1.x - 180), y: 20, shake: 0 };
    if (this.p2) {
      this.cam2 = { x: Math.max(0, this.p2.x - 180), y: 20, shake: 0 };
    }
  }

  public start(): void {
    inputManager.attach();
    this.lastFrameMs = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - this.lastFrameMs) / 1000));
      this.lastFrameMs = now;
      this.update(dt);
      this.render();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  public destroy(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  public resize(): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.floor(rect.width));
    const h = Math.max(240, Math.floor(rect.height));
    if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
      this.canvas.width = Math.floor(w * dpr);
      this.canvas.height = Math.floor(h * dpr);
      this.canvas.style.width = `${w}px`;
      this.canvas.style.height = `${h}px`;
    }
  }

  public setFrozen(frozen: boolean): void {
    this.frozen = frozen;
  }

  public resetRace(frozen: boolean): void {
    this.frozen = frozen;
    this.raceElapsedMs = 0;
    this.worldTime = 0;
    this.raceFinished = false;
    this.localWinnerSlot = null;
    this.localFinishMs = null;
    this.p1 = makeRunner(this.p1.slot, this.p1.name, this.course.spawnX, this.course.spawnY);
    if (this.p2) {
      this.p2 = makeRunner(2, this.p2.name, this.course.spawnX, this.course.spawnY);
    }
    this.remoteOpponent = null;
    this.remoteInterp.initialized = false;
    this.remoteEmote = null;
    this.resetLevelRuntime();
    this.pushHud();
  }

  public applyRemoteState(state: PlayerNetState): void {
    this.remoteOpponent = state;
    if (!this.remoteInterp.initialized) {
      this.remoteInterp.x = state.x;
      this.remoteInterp.y = state.y;
      this.remoteInterp.initialized = true;
      this.remoteScarf = makeScarf(state.x, state.y);
    }
  }

  public applyRemoteTrap(
    trapId: string,
    kind: 'crumble' | 'hidden_spike' | 'troll_drop' | 'troll_slide' | 'fake_goal',
  ): void {
    if (kind === 'crumble' || kind === 'troll_drop' || kind === 'troll_slide') {
      const p = this.platforms.find((pl) => pl.def.id === trapId);
      if (p && p.state === 'idle') {
        if (kind === 'crumble') {
          p.state = 'shaking';
          p.timer = p.def.crumbleDelay ?? 0.34;
        } else if (kind === 'troll_drop') {
          p.state = 'dropping';
          p.dropVelY = 60;
        } else if (kind === 'troll_slide') {
          p.state = 'sliding';
          p.timer = 0;
        }
      }
    } else if (kind === 'hidden_spike') {
      const h = this.hazards.find((hz) => hz.def.id === trapId);
      if (h && !h.triggered) {
        h.triggered = true;
        h.active = true;
      }
    } else if (kind === 'fake_goal') {
      const fg = this.fakeGoals.find((g) => `fake_${g.index}` === trapId);
      if (fg && !fg.triggered) {
        fg.triggered = true;
        fg.flash = 1;
      }
    }
  }

  public applyRemoteBump(pushVx: number, pushVy: number, fromX: number, fromY: number): void {
    if (this.p1.dead || this.p1.finished) return;
    this.p1.vx = pushVx;
    this.p1.vy = Math.min(this.p1.vy, pushVy);
    this.p1.grounded = false;
    this.p1.squashX = 1.3;
    this.p1.squashY = 0.72;
    this.cam1.shake = Math.max(this.cam1.shake, 9);
    sound.bump();
    const pad = inputManager.getPadIndexForPlayer(this.p1.slot, this.mode);
    if (pad !== null) inputManager.rumble(pad, 0.7, 0.4, 150);
    this.spawnBurst((this.p1.x + fromX) * 0.5, (this.p1.y + fromY) * 0.5, '#fbbf24', 10, 260);
    this.floatingTexts.push({
      x: this.p1.x + PHYSICS.PLAYER_W / 2,
      y: this.p1.y - 14,
      vy: -65,
      text: 'POUSSÉ !',
      color: '#fde047',
      life: 0.75,
      maxLife: 0.75,
    });
  }

  public showEmote(slot: 1 | 2, text: string, isSelf = false): void {
    if (isSelf) {
      this.p1.emoteText = text;
      this.p1.emoteTimer = 1.8;
      sound.emote();
      return;
    }
    if (this.mode === 'local' && this.p2 && slot === 2) {
      this.p2.emoteText = text;
      this.p2.emoteTimer = 1.8;
      sound.emote();
      return;
    }
    if (slot === this.selfSlot) {
      this.p1.emoteText = text;
      this.p1.emoteTimer = 1.8;
    } else {
      this.remoteEmote = { text, timer: 1.8 };
    }
    sound.emote();
  }

  public triggerLocalEmote(text: string): void {
    this.showEmote(this.p1.slot, text, true);
    this.callbacks.onEmoteSend?.(text);
  }

  private update(dt: number): void {
    this.resize();
    this.worldTime += dt;

    if (!this.frozen && !this.raceFinished) {
      this.raceElapsedMs += dt * 1000;
    }

    // Read one-shot edge triggers once per rendered frame so 120Hz substeps never double-consume
    const c1 = inputManager.readPlayerControl(this.mode === 'local' ? 1 : this.selfSlot, this.mode);
    const c2 = this.p2 ? inputManager.readPlayerControl(2, 'local') : null;
    inputManager.endFrame();

    if (!this.frozen) {
      if (c1.jumpJustPressed) this.p1.jumpBufferTimer = PHYSICS.JUMP_BUFFER;
      if (c1.dashJustPressed && !this.p1.dead && !this.p1.finished) this.tryDash(this.p1);
      if (c1.respawnJustPressed && !this.p1.dead && !this.p1.finished) this.killRunner(this.p1, 'RESET');
      if (c1.emoteIndex !== null && RAGE_EMOTES[c1.emoteIndex]) {
        this.triggerLocalEmote(RAGE_EMOTES[c1.emoteIndex]);
      }

      if (this.p2 && c2) {
        if (c2.jumpJustPressed) this.p2.jumpBufferTimer = PHYSICS.JUMP_BUFFER;
        if (c2.dashJustPressed && !this.p2.dead && !this.p2.finished) this.tryDash(this.p2);
        if (c2.respawnJustPressed && !this.p2.dead && !this.p2.finished) this.killRunner(this.p2, 'RESET');
      }
    }

    this.accumulator += dt;
    while (this.accumulator >= FIXED_DT) {
      this.stepSimulation(FIXED_DT, c1.moveX, c1.jumpHeld, c2?.moveX ?? 0, c2?.jumpHeld ?? false);
      this.accumulator -= FIXED_DT;
    }

    // Smooth remote opponent interpolation
    if (this.remoteOpponent && this.remoteInterp.initialized) {
      const k = 1 - Math.exp(-18 * dt);
      this.remoteInterp.x += (this.remoteOpponent.x - this.remoteInterp.x) * k;
      this.remoteInterp.y += (this.remoteOpponent.y - this.remoteInterp.y) * k;
      this.updateScarf(this.remoteScarf, this.remoteInterp.x, this.remoteInterp.y, this.remoteOpponent.facing, dt);
    }
    if (this.remoteEmote) {
      this.remoteEmote.timer -= dt;
      if (this.remoteEmote.timer <= 0) this.remoteEmote = null;
    }

    // Particles & floating texts
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      p.vy += p.gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.life <= 0) this.particles.splice(i, 1);
    }

    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const f = this.floatingTexts[i];
      f.life -= dt;
      f.y += f.vy * dt;
      if (f.life <= 0) this.floatingTexts.splice(i, 1);
    }

    // Update cameras
    this.updateCamera(this.cam1, this.p1, dt);
    if (this.p2) this.updateCamera(this.cam2, this.p2, dt);

    // Emit network state ~30Hz
    if (this.mode === 'online' && this.callbacks.onStateSend) {
      this.sendAccum += dt;
      if (this.sendAccum >= 0.032) {
        this.sendAccum = 0;
        this.callbacks.onStateSend({
          x: Math.round(this.p1.x * 10) / 10,
          y: Math.round(this.p1.y * 10) / 10,
          vx: Math.round(this.p1.vx),
          vy: Math.round(this.p1.vy),
          facing: this.p1.facing,
          grounded: this.p1.grounded,
          dead: this.p1.dead,
          dashTimer: this.p1.dashTimer,
          checkpointIndex: this.p1.checkpointIndex,
          deaths: this.p1.deaths,
          progress: this.p1.progress,
        });
      }
    }

    // Push HUD ~12Hz
    this.hudAccum += dt;
    if (this.hudAccum >= 0.08) {
      this.hudAccum = 0;
      this.pushHud();
    }

    // Emit live gamepad state occasionally so lobby/HUD indicator stays live
    this.padUiAccum += dt;
    if (this.padUiAccum >= 0.14) {
      this.padUiAccum = 0;
      inputManager.emitPadUpdate();
    }
  }

  private pushHud(): void {
    if (!this.callbacks.onHudUpdate) return;
    const p1Slot = this.p1.slot;
    const p2Progress = this.mode === 'local' && this.p2 ? this.p2.progress : this.remoteOpponent?.progress ?? 0;
    const p2Deaths = this.mode === 'local' && this.p2 ? this.p2.deaths : this.remoteOpponent?.deaths ?? 0;
    const p2Name = this.mode === 'local' && this.p2 ? this.p2.name : this.remoteOpponent?.name ?? 'Adversaire';
    const p2Cp = this.mode === 'local' && this.p2 ? this.p2.checkpointIndex : this.remoteOpponent?.checkpointIndex ?? 0;

    this.callbacks.onHudUpdate({
      elapsedMs: this.raceElapsedMs,
      p1Progress: p1Slot === 1 ? this.p1.progress : p2Progress,
      p2Progress: p1Slot === 1 ? p2Progress : this.p1.progress,
      p1Deaths: p1Slot === 1 ? this.p1.deaths : p2Deaths,
      p2Deaths: p1Slot === 1 ? p2Deaths : this.p1.deaths,
      p1DashReady: p1Slot === 1 ? 1 - Math.min(1, this.p1.dashCooldown / PHYSICS.DASH_COOLDOWN) : this.p2 ? 1 - Math.min(1, this.p2.dashCooldown / PHYSICS.DASH_COOLDOWN) : 1,
      p2DashReady: this.p2 ? 1 - Math.min(1, this.p2.dashCooldown / PHYSICS.DASH_COOLDOWN) : p1Slot === 2 ? 1 - Math.min(1, this.p1.dashCooldown / PHYSICS.DASH_COOLDOWN) : 1,
      p1Checkpoint: this.p1.checkpointIndex,
      p2Checkpoint: p2Cp,
      totalCheckpoints: this.hardcore ? 0 : this.course.checkpoints.length,
      p1Name: p1Slot === 1 ? this.p1.name : p2Name,
      p2Name: p1Slot === 1 ? p2Name : this.p1.name,
      frozen: this.frozen,
      localWinnerSlot: this.localWinnerSlot,
      localFinishMs: this.localFinishMs,
    });
  }

  private tryDash(r: Runner): void {
    if (r.dashCooldown > 0) return;
    r.dashTimer = PHYSICS.DASH_DURATION;
    r.dashCooldown = PHYSICS.DASH_COOLDOWN;
    r.vx = r.facing * PHYSICS.DASH_SPEED;
    r.vy = Math.min(r.vy, -40);
    r.squashX = 1.38;
    r.squashY = 0.68;
    sound.dash();
    this.spawnBurst(r.x + PHYSICS.PLAYER_W / 2, r.y + PHYSICS.PLAYER_H / 2, r.slot === 1 ? '#fb7185' : '#6ee7b7', 8, 220);
  }

  private stepSimulation(dt: number, m1x: number, j1Held: boolean, m2x: number, j2Held: boolean): void {
    // 1. Update dynamic platforms
    for (const pl of this.platforms) {
      pl.prevX = pl.x;
      pl.prevY = pl.y;
      const d = pl.def;
      if (d.kind === 'moving') {
        const s = Math.sin(this.worldTime * (d.moveSpeed ?? 2) + (d.movePhase ?? 0));
        const t = (s + 1) * 0.5;
        pl.x = d.x + (d.moveDx ?? 0) * t;
        pl.y = d.y + (d.moveDy ?? 0) * t;
      } else if (d.kind === 'crumble') {
        if (pl.state === 'shaking') {
          pl.timer -= dt;
          if (pl.timer <= 0) {
            pl.state = 'fallen';
            pl.timer = 2.4;
            sound.crumble();
            this.spawnBurst(pl.x + d.w / 2, pl.y + d.h / 2, '#b45309', 12, 200);
          }
        } else if (pl.state === 'fallen') {
          pl.timer -= dt;
          if (pl.timer <= 0) {
            pl.state = 'idle';
          }
        }
      } else if (d.kind === 'troll_drop') {
        if (pl.state === 'dropping') {
          pl.dropVelY += 1100 * dt;
          pl.y += pl.dropVelY * dt;
          pl.timer += dt;
          if (pl.timer > 2.2) {
            pl.state = 'idle';
            pl.y = d.y;
            pl.dropVelY = 0;
            pl.timer = 0;
          }
        }
      } else if (d.kind === 'troll_slide') {
        if (pl.state === 'sliding') {
          pl.timer += dt;
          const target = d.moveDx ?? 90;
          pl.slideOffset += (target - pl.slideOffset) * Math.min(1, dt * 11);
          pl.x = d.x + pl.slideOffset;
          if (pl.timer > 2.8) {
            pl.state = 'idle';
            pl.x = d.x;
            pl.slideOffset = 0;
            pl.timer = 0;
          }
        }
      } else if (d.kind === 'fake_solid') {
        if (pl.state === 'dissolved') {
          pl.timer -= dt;
          if (pl.timer <= 0) pl.state = 'idle';
        }
      }
    }

    // 2. Update hazards
    for (const hz of this.hazards) {
      const d = hz.def;
      if (d.kind === 'saw') {
        const s = (Math.sin(this.worldTime * (d.speed ?? 2.4) + (d.phase ?? 0)) + 1) * 0.5;
        hz.x = d.x + (d.dx ?? 0) * s;
        hz.y = d.y + (d.dy ?? 0) * s;
        hz.angle += dt * 10;
      } else if (d.kind === 'crusher') {
        const cycle = (this.worldTime * (d.speed ?? 1.8) + (d.phase ?? 0)) % (Math.PI * 2);
        // Fast slam down, slow retract up!
        const norm = cycle / (Math.PI * 2);
        let t = 0;
        if (norm < 0.14) {
          // Slam!
          t = Math.pow(norm / 0.14, 2.2);
        } else if (norm < 0.36) {
          // Hold bottom
          t = 1;
        } else if (norm < 0.85) {
          // Slowly lift
          t = 1 - (norm - 0.36) / 0.49;
        } else {
          t = 0;
        }
        const prevY = hz.y;
        hz.y = d.y + (d.dy ?? 160) * t;
        if (t === 1 && prevY < hz.y - 0.1) {
          this.spawnBurst(hz.x + d.w / 2, hz.y + d.h, '#d6d3d1', 6, 130);
        }
      } else if (d.kind === 'laser') {
        const onT = d.onTime ?? 1.1;
        const offT = d.offTime ?? 1.0;
        const period = onT + offT;
        const cur = (this.worldTime + (d.phase ?? 0)) % period;
        hz.laserOn = cur < onT;
        hz.active = hz.laserOn;
      } else if (d.kind === 'hidden_spike') {
        if (hz.triggered) {
          hz.reveal = Math.min(1, hz.reveal + dt * 13);
        } else {
          hz.reveal = Math.max(0, hz.reveal - dt * 5);
        }
      }
    }

    for (const fg of this.fakeGoals) {
      if (fg.flash > 0) fg.flash = Math.max(0, fg.flash - dt * 2.5);
    }

    if (this.frozen) {
      this.updateScarf(this.p1.scarf, this.p1.x, this.p1.y, this.p1.facing, dt);
      if (this.p2) this.updateScarf(this.p2.scarf, this.p2.x, this.p2.y, this.p2.facing, dt);
      return;
    }

    // 3. Step runners
    this.stepRunner(this.p1, m1x, j1Held, dt);
    if (this.p2) {
      this.stepRunner(this.p2, m2x, j2Held, dt);
      this.handleRunnerCollision(this.p1, this.p2, false);
    } else if (this.mode === 'online' && this.remoteOpponent && !this.remoteOpponent.dead && !this.p1.dead) {
      // Check online bump collision against opponent
      const rx = this.remoteInterp.x;
      const ry = this.remoteInterp.y;
      if (
        this.p1.bumpCooldown <= 0 &&
        rectsOverlap(this.p1.x, this.p1.y, PHYSICS.PLAYER_W, PHYSICS.PLAYER_H, rx, ry, PHYSICS.PLAYER_W, PHYSICS.PLAYER_H)
      ) {
        const dir = this.p1.x + PHYSICS.PLAYER_W / 2 <= rx + PHYSICS.PLAYER_W / 2 ? 1 : -1;
        const isDashing = this.p1.dashTimer > 0;
        const isHeadStomp = this.p1.vy > 80 && this.p1.y + PHYSICS.PLAYER_H - 12 < ry + 12;

        if (isHeadStomp) {
          this.p1.vy = -560;
          this.p1.jumpsRemaining = PHYSICS.MAX_JUMPS - 1;
          this.p1.bumpCooldown = 0.28;
          sound.bounce();
          this.callbacks.onBumpOpponent?.(dir * 260, -140, this.p1.x, this.p1.y);
          this.spawnBurst(rx + PHYSICS.PLAYER_W / 2, ry, '#fde047', 8, 190);
        } else if (isDashing) {
          this.p1.bumpCooldown = 0.32;
          this.p1.vx = -dir * 160;
          sound.bump();
          this.cam1.shake = Math.max(this.cam1.shake, 7);
          const pad = inputManager.getPadIndexForPlayer(this.p1.slot, this.mode);
          if (pad !== null) inputManager.rumble(pad, 0.5, 0.3, 100);
          this.callbacks.onBumpOpponent?.(dir * PHYSICS.BUMP_VX, PHYSICS.BUMP_VY, this.p1.x, this.p1.y);
          this.spawnBurst((this.p1.x + rx) * 0.5 + 14, this.p1.y + 18, '#fde047', 12, 260);
        }
      }
    }
  }

  private handleRunnerCollision(a: Runner, b: Runner, _unused: boolean): void {
    if (a.dead || b.dead || a.finished || b.finished) return;
    if (a.bumpCooldown > 0 && b.bumpCooldown > 0) return;
    if (
      !rectsOverlap(
        a.x,
        a.y,
        PHYSICS.PLAYER_W,
        PHYSICS.PLAYER_H,
        b.x,
        b.y,
        PHYSICS.PLAYER_W,
        PHYSICS.PLAYER_H,
      )
    ) {
      return;
    }

    const dir = a.x <= b.x ? 1 : -1;
    const aStomp = a.vy > 80 && a.y + PHYSICS.PLAYER_H - 12 < b.y + 12;
    const bStomp = b.vy > 80 && b.y + PHYSICS.PLAYER_H - 12 < a.y + 12;

    if (aStomp && !bStomp) {
      a.vy = -560;
      a.jumpsRemaining = PHYSICS.MAX_JUMPS - 1;
      b.vx += dir * 240;
      a.bumpCooldown = 0.25;
      b.bumpCooldown = 0.25;
      sound.bounce();
      this.spawnBurst(b.x + PHYSICS.PLAYER_W / 2, b.y, '#fde047', 8, 200);
    } else if (bStomp && !aStomp) {
      b.vy = -560;
      b.jumpsRemaining = PHYSICS.MAX_JUMPS - 1;
      a.vx -= dir * 240;
      a.bumpCooldown = 0.25;
      b.bumpCooldown = 0.25;
      sound.bounce();
      this.spawnBurst(a.x + PHYSICS.PLAYER_W / 2, a.y, '#fde047', 8, 200);
    } else if (a.dashTimer > 0 && b.dashTimer <= 0) {
      b.vx = dir * PHYSICS.BUMP_VX;
      b.vy = Math.min(b.vy, PHYSICS.BUMP_VY);
      b.grounded = false;
      a.vx = -dir * 160;
      a.bumpCooldown = 0.3;
      b.bumpCooldown = 0.35;
      sound.bump();
      this.cam2.shake = 8;
      this.spawnBurst((a.x + b.x) * 0.5 + 14, a.y + 18, '#fde047', 11, 250);
    } else if (b.dashTimer > 0 && a.dashTimer <= 0) {
      a.vx = -dir * PHYSICS.BUMP_VX;
      a.vy = Math.min(a.vy, PHYSICS.BUMP_VY);
      a.grounded = false;
      b.vx = dir * 160;
      a.bumpCooldown = 0.35;
      b.bumpCooldown = 0.3;
      sound.bump();
      this.cam1.shake = 8;
      this.spawnBurst((a.x + b.x) * 0.5 + 14, b.y + 18, '#fde047', 11, 250);
    } else {
      // Gentle physical separation
      const overlap = 10;
      a.x -= dir * overlap * 0.5;
      b.x += dir * overlap * 0.5;
      const swap = (a.vx + b.vx) * 0.5;
      a.vx = swap - dir * 120;
      b.vx = swap + dir * 120;
      a.bumpCooldown = 0.14;
      b.bumpCooldown = 0.14;
      sound.bump();
    }
  }

  private stepRunner(r: Runner, moveX: number, jumpHeld: boolean, dt: number): void {
    if (r.emoteTimer > 0) {
      r.emoteTimer -= dt;
      if (r.emoteTimer <= 0) r.emoteText = null;
    }
    if (r.deathBannerTimer > 0) {
      r.deathBannerTimer -= dt;
      if (r.deathBannerTimer <= 0) r.deathBanner = null;
    }
    if (r.bumpCooldown > 0) r.bumpCooldown = Math.max(0, r.bumpCooldown - dt);
    if (r.dashCooldown > 0) r.dashCooldown = Math.max(0, r.dashCooldown - dt);

    // Ghost trail decay
    for (let i = r.ghosts.length - 1; i >= 0; i--) {
      r.ghosts[i].life -= dt * 4.5;
      if (r.ghosts[i].life <= 0) r.ghosts.splice(i, 1);
    }

    if (r.dead) {
      r.respawnTimer -= dt;
      if (r.respawnTimer <= 0) {
        this.respawnRunner(r);
      }
      return;
    }

    if (r.finished) {
      r.vx *= Math.exp(-8 * dt);
      r.vy += PHYSICS.GRAVITY * dt;
      r.y += r.vy * dt;
      this.resolvePlatformCollisions(r, dt);
      this.updateScarf(r.scarf, r.x, r.y, r.facing, dt);
      return;
    }

    // Recover squash/stretch
    r.squashX += (1 - r.squashX) * Math.min(1, dt * 16);
    r.squashY += (1 - r.squashY) * Math.min(1, dt * 16);

    // Horizontal movement
    if (r.dashTimer > 0) {
      r.dashTimer -= dt;
      r.ghosts.push({ x: r.x, y: r.y, life: 0.9, facing: r.facing });
    } else {
      const accel = r.grounded
        ? r.onIce
          ? PHYSICS.ICE_ACCEL
          : PHYSICS.GROUND_ACCEL
        : PHYSICS.AIR_ACCEL;
      const decel = r.grounded
        ? r.onIce
          ? PHYSICS.ICE_DECEL
          : PHYSICS.GROUND_DECEL
        : PHYSICS.AIR_DECEL;
      const maxSpd = r.onIce ? PHYSICS.ICE_MAX_SPEED : PHYSICS.RUN_SPEED;

      if (Math.abs(moveX) > 0.05) {
        r.facing = moveX > 0 ? 1 : -1;
        r.vx += moveX * accel * dt;
        if (Math.abs(r.vx) > maxSpd) {
          r.vx += (Math.sign(r.vx) * maxSpd - r.vx) * Math.min(1, dt * 8);
        }
      } else {
        if (Math.abs(r.vx) <= decel * dt) r.vx = 0;
        else r.vx -= Math.sign(r.vx) * decel * dt;
      }
    }

    // Timers
    if (r.grounded) {
      r.coyoteTimer = PHYSICS.COYOTE_TIME;
      r.jumpsRemaining = PHYSICS.MAX_JUMPS;
    } else {
      r.coyoteTimer = Math.max(0, r.coyoteTimer - dt);
    }

    if (r.jumpBufferTimer > 0) r.jumpBufferTimer = Math.max(0, r.jumpBufferTimer - dt);

    // Execute jump or mid-air double jump
    if (r.jumpBufferTimer > 0) {
      if (r.coyoteTimer > 0) {
        r.vy = PHYSICS.JUMP_VY;
        r.grounded = false;
        r.coyoteTimer = 0;
        r.jumpBufferTimer = 0;
        r.jumpsRemaining = PHYSICS.MAX_JUMPS - 1;
        r.squashX = 0.78;
        r.squashY = 1.28;
        sound.jump();
        this.spawnBurst(r.x + PHYSICS.PLAYER_W / 2, r.y + PHYSICS.PLAYER_H, '#e7e5e4', 5, 110);
      } else if (r.jumpsRemaining > 0) {
        r.vy = PHYSICS.DOUBLE_JUMP_VY;
        r.grounded = false;
        r.jumpBufferTimer = 0;
        r.jumpsRemaining -= 1;
        r.squashX = 0.74;
        r.squashY = 1.32;
        sound.doubleJump();
        // Horizontal air-ring puff under feet for unmistakable double jump feedback
        for (let i = -3; i <= 3; i++) {
          this.particles.push({
            x: r.x + PHYSICS.PLAYER_W / 2 + i * 5,
            y: r.y + PHYSICS.PLAYER_H - 2,
            vx: i * 38,
            vy: 45 + Math.abs(i) * 8,
            size: 4,
            color: i % 2 === 0 ? '#fde047' : '#f8fafc',
            life: 0.28,
            maxLife: 0.28,
            gravity: 120,
          });
        }
      }
    }

    // Variable jump height cut
    if (!jumpHeld && r.vy < -180) {
      r.vy *= Math.pow(PHYSICS.JUMP_CUT_MULT, dt * 10);
    }

    // Gravity
    if (r.dashTimer <= 0) {
      r.vy = Math.min(PHYSICS.MAX_FALL, r.vy + PHYSICS.GRAVITY * dt);
    }

    // Move & resolve collisions
    const wasGrounded = r.grounded;
    r.x += r.vx * dt;
    if (r.x < 8) {
      r.x = 8;
      r.vx = Math.max(0, r.vx);
    }
    this.resolveHorizontal(r);

    r.y += r.vy * dt;
    r.grounded = false;
    r.onIce = false;
    this.resolvePlatformCollisions(r, dt);

    if (!wasGrounded && r.grounded) {
      r.squashX = 1.28;
      r.squashY = 0.76;
      sound.land();
      this.spawnBurst(r.x + PHYSICS.PLAYER_W / 2, r.y + PHYSICS.PLAYER_H, '#d6d3d1', 4, 85);
    }

    // Run cycle animation
    if (r.grounded && Math.abs(r.vx) > 25) {
      r.runCycle += Math.abs(r.vx) * dt * 0.045;
    }

    // Rage steam when dying a lot!
    if (r.deaths >= 3 && Math.random() < dt * 8) {
      this.particles.push({
        x: r.x + PHYSICS.PLAYER_W / 2 + (Math.random() - 0.5) * 14,
        y: r.y - 4,
        vx: (Math.random() - 0.5) * 28,
        vy: -55 - Math.random() * 40,
        size: 3 + Math.random() * 3,
        color: 'rgba(255,255,255,0.65)',
        life: 0.45,
        maxLife: 0.45,
        gravity: -40,
      });
    }

    // Trap proximity triggers (hidden spikes, troll platforms, fake goals)
    this.checkTriggers(r);

    // Bounce pads
    for (const b of this.course.bounces) {
      if (rectsOverlap(r.x, r.y, PHYSICS.PLAYER_W, PHYSICS.PLAYER_H, b.x, b.y - 8, b.w, 22)) {
        if (r.vy >= -120) {
          r.vy = b.power ?? PHYSICS.BOUNCE_VY;
          r.grounded = false;
          r.jumpsRemaining = PHYSICS.MAX_JUMPS - 1;
          r.squashX = 0.72;
          r.squashY = 1.38;
          sound.bounce();
          const pad = inputManager.getPadIndexForPlayer(r.slot, this.mode);
          if (pad !== null) inputManager.rumble(pad, 0.35, 0.25, 90);
          this.spawnBurst(b.x + b.w / 2, b.y, '#f59e0b', 10, 230);
        }
      }
    }

    // Checkpoints
    if (!this.hardcore) {
      for (const cp of this.course.checkpoints) {
        if (cp.index > r.checkpointIndex && r.x >= cp.x - 16) {
          r.checkpointIndex = cp.index;
          sound.checkpoint();
          this.spawnBurst(cp.x, cp.y - 34, '#34d399', 14, 210);
          this.floatingTexts.push({
            x: cp.x,
            y: cp.y - 70,
            vy: -45,
            text: `CHECKPOINT ${cp.index}/${this.course.checkpoints.length}`,
            color: '#6ee7b7',
            life: 1.05,
            maxLife: 1.05,
          });
        }
      }
    }

    // Hazards
    for (const hz of this.hazards) {
      if (hz.def.kind === 'hidden_spike' && hz.reveal < 0.35) continue;
      if (hz.def.kind === 'laser' && !hz.laserOn) continue;

      const pad = hz.def.kind === 'saw' ? 6 : 4;
      if (
        rectsOverlap(
          r.x + 2,
          r.y + 2,
          PHYSICS.PLAYER_W - 4,
          PHYSICS.PLAYER_H - 4,
          hz.x + pad,
          hz.y + pad,
          hz.def.w - pad * 2,
          hz.def.h - pad * 2,
        )
      ) {
        this.killRunner(r);
        return;
      }
    }

    // Fall into canyon
    if (r.y > PHYSICS.KILL_Y) {
      this.killRunner(r, 'PLOUF !');
      return;
    }

    // Fake goals & Real goal
    const realGoal = this.course.goals.find((g) => !g.fake);
    if (realGoal) {
      const span = Math.max(100, realGoal.x - this.course.spawnX);
      r.progress = Math.max(0, Math.min(1, (r.x - this.course.spawnX) / span));
      if (rectsOverlap(r.x, r.y, PHYSICS.PLAYER_W, PHYSICS.PLAYER_H, realGoal.x, realGoal.y, realGoal.w, realGoal.h)) {
        r.finished = true;
        r.progress = 1;
        r.finishTimeMs = Math.round(this.raceElapsedMs);
        sound.victory();
        this.spawnBurst(realGoal.x + realGoal.w / 2, realGoal.y + 28, '#fbbf24', 28, 340);
        this.spawnBurst(realGoal.x + realGoal.w / 2, realGoal.y + 28, r.slot === 1 ? '#fb7185' : '#34d399', 24, 300);

        if (this.mode === 'local' || this.mode === 'solo') {
          if (!this.raceFinished) {
            this.raceFinished = true;
            this.localWinnerSlot = r.slot;
            this.localFinishMs = r.finishTimeMs;
            this.callbacks.onFinish?.(r.slot, r.finishTimeMs, r.deaths);
          }
        } else {
          this.callbacks.onFinish?.(r.slot, r.finishTimeMs, r.deaths);
        }
      }
    }

    this.updateScarf(r.scarf, r.x, r.y, r.facing, dt);
  }

  private resolveHorizontal(r: Runner): void {
    for (const pl of this.platforms) {
      if (pl.state === 'fallen' || pl.state === 'dissolved' || pl.def.kind === 'fake_solid') continue;
      if (rectsOverlap(r.x, r.y, PHYSICS.PLAYER_W, PHYSICS.PLAYER_H, pl.x, pl.y, pl.def.w, pl.def.h)) {
        if (r.vx > 0) {
          r.x = pl.x - PHYSICS.PLAYER_W;
          r.vx = 0;
        } else if (r.vx < 0) {
          r.x = pl.x + pl.def.w;
          r.vx = 0;
        }
      }
    }
  }

  private resolvePlatformCollisions(r: Runner, _dt: number): void {
    for (const pl of this.platforms) {
      if (pl.state === 'fallen' || pl.state === 'dissolved') continue;

      if (!rectsOverlap(r.x, r.y, PHYSICS.PLAYER_W, PHYSICS.PLAYER_H, pl.x, pl.y, pl.def.w, pl.def.h)) {
        continue;
      }

      if (pl.def.kind === 'fake_solid') {
        pl.state = 'dissolved';
        pl.timer = 2.6;
        sound.fakeGoal();
        this.spawnBurst(pl.x + pl.def.w / 2, pl.y + pl.def.h / 2, '#f97316', 14, 180);
        this.floatingTexts.push({
          x: pl.x + pl.def.w / 2,
          y: pl.y - 10,
          vy: -55,
          text: 'FAUX BLOC !',
          color: '#fb923c',
          life: 0.9,
          maxLife: 0.9,
        });
        continue;
      }

      const prevBottom = r.y + PHYSICS.PLAYER_H - r.vy * FIXED_DT;
      if (r.vy >= 0 && prevBottom <= pl.y + 20) {
        r.y = pl.y - PHYSICS.PLAYER_H;
        r.vy = 0;
        r.grounded = true;
        r.onIce = pl.def.kind === 'ice';

        // Carry player with moving/sliding platform
        if (pl.def.kind === 'moving' || pl.def.kind === 'troll_slide') {
          r.x += pl.x - pl.prevX;
          r.y += pl.y - pl.prevY;
        }

        // Trigger crumble on step
        if (pl.def.kind === 'crumble' && pl.state === 'idle') {
          pl.state = 'shaking';
          pl.timer = pl.def.crumbleDelay ?? 0.34;
          this.callbacks.onTrapTrigger?.(pl.def.id, 'crumble');
        }
      } else if (r.vy < 0) {
        r.y = pl.y + pl.def.h;
        r.vy = 0;
      }
    }
  }

  private checkTriggers(r: Runner): void {
    const cx = r.x + PHYSICS.PLAYER_W / 2;
    const cy = r.y + PHYSICS.PLAYER_H / 2;

    for (const hz of this.hazards) {
      if (hz.def.kind === 'hidden_spike' && !hz.triggered) {
        const dist = Math.hypot(cx - (hz.x + hz.def.w / 2), cy - (hz.y + hz.def.h / 2));
        if (dist < (hz.def.triggerDist ?? 95)) {
          hz.triggered = true;
          hz.active = true;
          sound.spikeTrap();
          this.callbacks.onTrapTrigger?.(hz.def.id, 'hidden_spike');
        }
      }
    }

    for (const pl of this.platforms) {
      if (pl.def.kind === 'troll_drop' && pl.state === 'idle') {
        const dist = Math.hypot(cx - (pl.x + pl.def.w / 2), cy - pl.y);
        if (dist < (pl.def.triggerDist ?? 90) && Math.abs(cx - (pl.x + pl.def.w / 2)) < pl.def.w * 0.65) {
          pl.state = 'dropping';
          pl.dropVelY = 65;
          sound.crumble();
          this.callbacks.onTrapTrigger?.(pl.def.id, 'troll_drop');
        }
      }
      if (pl.def.kind === 'troll_slide' && pl.state === 'idle') {
        const dist = Math.hypot(cx - (pl.x + pl.def.w / 2), cy - pl.y);
        if (dist < (pl.def.triggerDist ?? 100)) {
          pl.state = 'sliding';
          pl.timer = 0;
          sound.spikeTrap();
          this.callbacks.onTrapTrigger?.(pl.def.id, 'troll_slide');
        }
      }
    }

    for (const fg of this.fakeGoals) {
      if (!fg.triggered) {
        const dist = Math.hypot(cx - (fg.x + fg.w / 2), cy - (fg.y + fg.h / 2));
        if (dist < 115) {
          fg.triggered = true;
          fg.flash = 1;
          sound.fakeGoal();
          this.callbacks.onTrapTrigger?.(`fake_${fg.index}`, 'fake_goal');
          this.floatingTexts.push({
            x: fg.x + fg.w / 2,
            y: fg.y - 16,
            vy: -48,
            text: 'FAUSSE ARRIVÉE !',
            color: '#fb7185',
            life: 1.4,
            maxLife: 1.4,
          });
          this.spawnBurst(fg.x + fg.w / 2, fg.y + fg.h / 2, '#f43f5e', 18, 280);
        }
      }
    }
  }

  private killRunner(r: Runner, customLabel?: string): void {
    if (r.dead) return;
    r.dead = true;
    r.deaths += 1;
    r.respawnTimer = PHYSICS.DEATH_RESPAWN_DELAY;
    r.vx = 0;
    r.vy = 0;
    r.deathBanner = customLabel || DEATH_QUIPS[Math.floor(Math.random() * DEATH_QUIPS.length)];
    r.deathBannerTimer = 0.72;
    sound.death();

    const cam = r.slot === 2 && this.mode === 'local' ? this.cam2 : this.cam1;
    cam.shake = 12;

    const pad = inputManager.getPadIndexForPlayer(r.slot, this.mode);
    if (pad !== null) inputManager.rumble(pad, 0.85, 0.55, 220);

    const color = r.slot === 1 ? '#f43f5e' : '#10b981';
    this.spawnBurst(r.x + PHYSICS.PLAYER_W / 2, r.y + PHYSICS.PLAYER_H / 2, color, 22, 340);
    this.spawnBurst(r.x + PHYSICS.PLAYER_W / 2, r.y + PHYSICS.PLAYER_H / 2, '#fef08a', 10, 220);
    this.floatingTexts.push({
      x: r.x + PHYSICS.PLAYER_W / 2,
      y: Math.min(r.y, 580) - 10,
      vy: -65,
      text: r.deathBanner,
      color: '#ffffff',
      life: 0.72,
      maxLife: 0.72,
    });
  }

  private respawnRunner(r: Runner): void {
    r.dead = false;
    r.vx = 0;
    r.vy = 0;
    r.dashTimer = 0;
    r.dashCooldown = 0;
    r.grounded = false;
    r.jumpsRemaining = PHYSICS.MAX_JUMPS;
    r.squashX = 0.82;
    r.squashY = 1.24;

    if (!this.hardcore && r.checkpointIndex > 0) {
      const cp = this.course.checkpoints.find((c) => c.index === r.checkpointIndex);
      if (cp) {
        r.x = cp.x - PHYSICS.PLAYER_W / 2;
        r.y = cp.y - PHYSICS.PLAYER_H - 12;
      } else {
        r.x = this.course.spawnX;
        r.y = this.course.spawnY;
      }
    } else {
      r.x = this.course.spawnX + (r.slot === 2 ? 28 : 0);
      r.y = this.course.spawnY;
    }

    // Reset nearby hidden spikes/troll platforms so they stay fair for retry
    for (const pl of this.platforms) {
      if (pl.def.kind === 'crumble' && pl.state !== 'idle' && Math.abs(pl.def.x - r.x) < 900) {
        pl.state = 'idle';
      }
      if (pl.def.kind === 'troll_drop' && pl.state !== 'idle' && Math.abs(pl.def.x - r.x) < 900) {
        pl.state = 'idle';
        pl.y = pl.def.y;
        pl.dropVelY = 0;
      }
      if (pl.def.kind === 'troll_slide' && pl.state !== 'idle' && Math.abs(pl.def.x - r.x) < 900) {
        pl.state = 'idle';
        pl.x = pl.def.x;
        pl.slideOffset = 0;
      }
    }

    r.scarf = makeScarf(r.x, r.y);
    this.spawnBurst(r.x + PHYSICS.PLAYER_W / 2, r.y + PHYSICS.PLAYER_H / 2, '#f8fafc', 10, 170);
  }

  private updateScarf(scarf: Array<{ x: number; y: number }>, x: number, y: number, facing: 1 | -1, dt: number): void {
    if (scarf.length === 0) return;
    scarf[0].x = x + (facing === 1 ? 4 : PHYSICS.PLAYER_W - 4);
    scarf[0].y = y + 11;
    for (let i = 1; i < scarf.length; i++) {
      const prev = scarf[i - 1];
      const cur = scarf[i];
      cur.x += (prev.x - facing * 5.5 - cur.x) * Math.min(1, dt * 22);
      cur.y += (prev.y + Math.sin(this.worldTime * 10 + i) * 1.4 - cur.y) * Math.min(1, dt * 20);
    }
  }

  private spawnBurst(x: number, y: number, color: string, count: number, speed: number): void {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const spd = speed * (0.3 + Math.random() * 0.75);
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * spd,
        vy: Math.sin(angle) * spd - 90,
        size: 3 + Math.random() * 4.5,
        color,
        life: 0.32 + Math.random() * 0.38,
        maxLife: 0.7,
        gravity: 950,
      });
    }
  }

  private updateCamera(cam: { x: number; y: number; shake: number }, r: Runner, dt: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewW = this.canvas.width / dpr;
    const viewH = this.mode === 'local' ? this.canvas.height / dpr / 2 : this.canvas.height / dpr;
    const scale = this.mode === 'local' ? Math.max(0.56, Math.min(0.85, viewH / 470)) : Math.max(0.75, Math.min(1.12, viewH / 640));

    const worldViewW = viewW / scale;
    const worldViewH = viewH / scale;
    const targetX = Math.max(0, Math.min(this.course.lengthPx - worldViewW + 120, r.x - worldViewW * 0.34 + r.facing * 55));
    const targetY = Math.max(-80, Math.min(240, r.y - worldViewH * 0.56));

    cam.x += (targetX - cam.x) * Math.min(1, dt * 8.5);
    cam.y += (targetY - cam.y) * Math.min(1, dt * 6);
    cam.shake = Math.max(0, cam.shake - dt * 32);
  }

  // ---------------------------------------------------------------------------
  // RENDERING
  // ---------------------------------------------------------------------------
  private render(): void {
    const ctx = this.ctx;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;

    ctx.save();
    ctx.scale(dpr, dpr);

    if (this.mode === 'local' && this.p2) {
      const halfH = Math.floor(h / 2);
      // Top viewport: Player 1
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, w, halfH);
      ctx.clip();
      this.renderViewport(0, 0, w, halfH, this.cam1, 1);
      ctx.restore();

      // Bottom viewport: Player 2
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, halfH, w, h - halfH);
      ctx.clip();
      this.renderViewport(0, halfH, w, h - halfH, this.cam2, 2);
      ctx.restore();

      // Crisp split divider
      ctx.fillStyle = '#0c0f16';
      ctx.fillRect(0, halfH - 2, w, 4);
      ctx.fillStyle = '#e11d48';
      ctx.fillRect(0, halfH - 2, w * 0.5, 2);
      ctx.fillStyle = '#10b981';
      ctx.fillRect(w * 0.5, halfH, w * 0.5, 2);

      // Subtle viewport label
      ctx.font = '700 11px "Archivo", sans-serif';
      ctx.fillStyle = 'rgba(15,23,42,0.72)';
      ctx.fillRect(10, 8, 92, 20);
      ctx.fillRect(10, halfH + 8, 92, 20);
      ctx.fillStyle = '#fda4af';
      ctx.fillText(`J1 · ${this.p1.name.slice(0, 9)}`, 16, 22);
      ctx.fillStyle = '#6ee7b7';
      ctx.fillText(`J2 · ${this.p2.name.slice(0, 9)}`, 16, halfH + 22);
    } else {
      this.renderViewport(0, 0, w, h, this.cam1, this.selfSlot);
    }

    ctx.restore();
  }

  private renderViewport(
    vx: number,
    vy: number,
    vw: number,
    vh: number,
    cam: { x: number; y: number; shake: number },
    _focusSlot: 1 | 2,
  ): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.translate(vx, vy);

    // 1. Atmospheric backdrop with parallax
    if (this.backdropLoaded && this.backdropImg) {
      const img = this.backdropImg;
      const scaleCover = Math.max(vw / img.width, vh / img.height);
      const drawW = img.width * scaleCover;
      const drawH = img.height * scaleCover;
      const parallax = ((cam.x * 0.12) % Math.max(1, drawW - vw + 200));
      ctx.drawImage(img, -parallax * 0.25, (vh - drawH) * 0.5, drawW + 120, drawH);

      // Subtle theme tint overlay so courses feel distinct
      if (this.course.theme === 'foundry') {
        ctx.fillStyle = 'rgba(30, 20, 18, 0.28)';
      } else if (this.course.theme === 'summit') {
        ctx.fillStyle = 'rgba(18, 22, 42, 0.34)';
      } else {
        ctx.fillStyle = 'rgba(15, 19, 28, 0.18)';
      }
      ctx.fillRect(0, 0, vw, vh);
    } else {
      const grad = ctx.createLinearGradient(0, 0, 0, vh);
      grad.addColorStop(0, '#182032');
      grad.addColorStop(0.65, '#3b2e3a');
      grad.addColorStop(1, '#b85a3a');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, vw, vh);
    }

    const scale =
      this.mode === 'local'
        ? Math.max(0.56, Math.min(0.85, vh / 470))
        : Math.max(0.75, Math.min(1.12, vh / 640));

    const sx = cam.shake > 0.2 ? (Math.random() - 0.5) * cam.shake * 1.4 : 0;
    const sy = cam.shake > 0.2 ? (Math.random() - 0.5) * cam.shake * 1.4 : 0;

    ctx.scale(scale, scale);
    ctx.translate(-cam.x + sx, -cam.y + sy);

    // 2. Signs
    for (const sign of this.course.signs) {
      ctx.save();
      ctx.font = '700 13px "Archivo", sans-serif';
      const tw = ctx.measureText(sign.text).width;
      const boxW = Math.max(tw + 22, sign.sub ? 140 : 72);
      const boxH = sign.sub ? 42 : 28;
      // Pole
      ctx.fillStyle = '#334155';
      ctx.fillRect(sign.x - 3, sign.y, 6, 95);
      // Board
      ctx.fillStyle = sign.tone === 'troll' ? '#291a1c' : '#181e29';
      ctx.strokeStyle =
        sign.tone === 'troll' ? '#f43f5e' : sign.tone === 'warn' ? '#f59e0b' : '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.fillRect(sign.x - boxW / 2, sign.y - boxH, boxW, boxH);
      ctx.strokeRect(sign.x - boxW / 2, sign.y - boxH, boxW, boxH);
      ctx.textAlign = 'center';
      ctx.fillStyle = sign.tone === 'troll' ? '#fda4af' : sign.tone === 'warn' ? '#fcd34d' : '#f8fafc';
      ctx.fillText(sign.text, sign.x, sign.y - (sign.sub ? 22 : 9));
      if (sign.sub) {
        ctx.font = '500 10px "Plus Jakarta Sans", sans-serif';
        ctx.fillStyle = '#cbd5e1';
        ctx.fillText(sign.sub, sign.x, sign.y - 8);
      }
      ctx.restore();
    }

    // 3. Checkpoints
    if (!this.hardcore) {
      for (const cp of this.course.checkpoints) {
        const active =
          this.p1.checkpointIndex >= cp.index || (this.p2 && this.p2.checkpointIndex >= cp.index);
        ctx.fillStyle = '#475569';
        ctx.fillRect(cp.x - 3, cp.y - 68, 6, 68);
        ctx.fillStyle = active ? '#10b981' : '#64748b';
        ctx.beginPath();
        ctx.moveTo(cp.x + 3, cp.y - 66);
        ctx.lineTo(cp.x + 34, cp.y - 54);
        ctx.lineTo(cp.x + 3, cp.y - 40);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = active ? '#a7f3d0' : '#cbd5e1';
        ctx.beginPath();
        ctx.arc(cp.x, cp.y - 70, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.font = '700 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.fillStyle = active ? '#6ee7b7' : '#94a3b8';
        ctx.fillText(`CP${cp.index}`, cp.x, cp.y - 80);
      }
    }

    // 4. Goals (real & fake!)
    for (let i = 0; i < this.course.goals.length; i++) {
      const g = this.course.goals[i];
      if (g.fake) {
        const fg = this.fakeGoals.find((f) => f.index === i);
        const triggered = fg?.triggered ?? false;
        ctx.save();
        if (triggered) {
          // Reveals as X / brick wall trap!
          ctx.fillStyle = '#7f1d1d';
          ctx.strokeStyle = '#f43f5e';
          ctx.lineWidth = 3;
          ctx.fillRect(g.x, g.y, g.w, g.h);
          ctx.strokeRect(g.x, g.y, g.w, g.h);
          ctx.beginPath();
          ctx.moveTo(g.x + 8, g.y + 8);
          ctx.lineTo(g.x + g.w - 8, g.y + g.h - 8);
          ctx.moveTo(g.x + g.w - 8, g.y + 8);
          ctx.lineTo(g.x + 8, g.y + g.h - 8);
          ctx.stroke();
        } else {
          this.drawFinishArch(g.x, g.y, g.w, g.h, true);
        }
        ctx.restore();
      } else {
        this.drawFinishArch(g.x, g.y, g.w, g.h, false);
      }
    }

    // 5. Platforms
    for (const pl of this.platforms) {
      if (pl.state === 'fallen' || pl.state === 'dissolved') continue;
      this.drawPlatform(pl);
    }

    // 6. Bounce pads
    for (const b of this.course.bounces) {
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(b.x, b.y + 6, b.w, 8);
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(b.x + 4, b.y - 2, b.w - 8, 9);
      ctx.fillStyle = '#fef3c7';
      ctx.fillRect(b.x + 12, b.y - 4, b.w - 24, 3);
    }

    // 7. Hazards
    for (const hz of this.hazards) {
      this.drawHazard(hz);
    }

    // 8. Runners (remote opponent behind local player)
    if (this.mode === 'online' && this.remoteOpponent && this.remoteInterp.initialized && !this.remoteOpponent.dead) {
      const oppSlot: 1 | 2 = this.selfSlot === 1 ? 2 : 1;
      this.drawRunnerSprite(
        this.remoteInterp.x,
        this.remoteInterp.y,
        oppSlot,
        this.remoteOpponent.facing,
        1,
        1,
        this.remoteOpponent.name,
        this.remoteScarf,
        this.remoteOpponent.grounded ? 10 : 0,
        this.remoteEmote?.text ?? null,
        [],
        0.92,
      );
    }

    if (this.p2 && !this.p2.dead) {
      this.drawRunnerSprite(
        this.p2.x,
        this.p2.y,
        this.p2.slot,
        this.p2.facing,
        this.p2.squashX,
        this.p2.squashY,
        this.p2.name,
        this.p2.scarf,
        this.p2.runCycle,
        this.p2.emoteText,
        this.p2.ghosts,
        1,
      );
    }

    if (!this.p1.dead) {
      this.drawRunnerSprite(
        this.p1.x,
        this.p1.y,
        this.p1.slot,
        this.p1.facing,
        this.p1.squashX,
        this.p1.squashY,
        this.p1.name,
        this.p1.scarf,
        this.p1.runCycle,
        this.p1.emoteText,
        this.p1.ghosts,
        1,
      );
    }

    // 9. Particles
    for (const p of this.particles) {
      ctx.globalAlpha = Math.max(0, p.life / p.maxLife);
      ctx.fillStyle = p.color;
      ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
    }
    ctx.globalAlpha = 1;

    // 10. Floating texts
    for (const f of this.floatingTexts) {
      ctx.globalAlpha = Math.min(1, (f.life / f.maxLife) * 1.4);
      ctx.font = '800 15px "Archivo", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#0f172a';
      ctx.fillText(f.text, f.x + 1.5, f.y + 1.5);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
    }
    ctx.globalAlpha = 1;

    ctx.restore();
  }

  private drawFinishArch(x: number, y: number, w: number, h: number, isFake: boolean): void {
    const ctx = this.ctx;
    // Checkered banner pole
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(x, y, 7, h);
    ctx.fillRect(x + w - 7, y, 7, h);

    const tile = 10;
    const cols = Math.ceil((w - 14) / tile);
    for (let r = 0; r < 2; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? (isFake ? '#fef2f2' : '#fef9c3') : '#111827';
        ctx.fillRect(x + 7 + c * tile, y + r * tile, tile, tile);
      }
    }

    // Glowing tape
    ctx.fillStyle = isFake ? 'rgba(244,63,94,0.22)' : 'rgba(251,191,36,0.24)';
    ctx.fillRect(x + 7, y + 20, w - 14, h - 20);
  }

  private drawPlatform(pl: PlatformRuntime): void {
    const ctx = this.ctx;
    const { x, y, def } = pl;
    const jitterX = pl.state === 'shaking' ? (Math.random() - 0.5) * 6 : 0;
    const jitterY = pl.state === 'shaking' ? (Math.random() - 0.5) * 3 : 0;
    const px = x + jitterX;
    const py = y + jitterY;

    ctx.save();
    if (def.kind === 'ice') {
      ctx.fillStyle = '#1e3a5f';
      ctx.fillRect(px, py, def.w, def.h);
      ctx.fillStyle = '#bae6fd';
      ctx.fillRect(px, py, def.w, 8);
      ctx.strokeStyle = '#7dd3fc';
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, def.w - 2, def.h - 2);
    } else if (def.kind === 'crumble') {
      ctx.fillStyle = pl.state === 'shaking' ? '#7c2d12' : '#3f2e26';
      ctx.fillRect(px, py, def.w, def.h);
      // Hazard stripes top edge
      ctx.fillStyle = '#f59e0b';
      ctx.fillRect(px, py, def.w, 6);
      ctx.fillStyle = '#1c1917';
      for (let i = 0; i < def.w; i += 20) {
        ctx.fillRect(px + i, py, 9, 6);
      }
      ctx.strokeStyle = '#b45309';
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, def.w - 2, def.h - 2);
    } else if (def.kind === 'troll_drop' || def.kind === 'troll_slide') {
      ctx.fillStyle = '#2b2430';
      ctx.fillRect(px, py, def.w, def.h);
      ctx.fillStyle = '#fb923c';
      ctx.fillRect(px, py, def.w, 5);
      ctx.strokeStyle = '#57534e';
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, def.w - 2, def.h - 2);
    } else if (def.kind === 'moving') {
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(px, py, def.w, def.h);
      ctx.fillStyle = '#facc15';
      ctx.fillRect(px, py, def.w, 5);
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, def.w - 2, def.h - 2);
    } else {
      // Solid / Fake solid (intentionally identical to troll players!)
      ctx.fillStyle = '#181e27';
      ctx.fillRect(px, py, def.w, def.h);
      // Top deck bevel
      ctx.fillStyle = '#475569';
      ctx.fillRect(px, py, def.w, 6);
      ctx.fillStyle = '#cbd5e1';
      ctx.fillRect(px, py, def.w, 2);
      // Steel rivets
      ctx.fillStyle = '#334155';
      for (let rx = px + 14; rx < px + def.w - 10; rx += 32) {
        ctx.fillRect(rx, py + 14, 4, 4);
      }
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.strokeRect(px + 1, py + 1, def.w - 2, def.h - 2);
    }
    ctx.restore();
  }

  private drawHazard(hz: HazardRuntime): void {
    const ctx = this.ctx;
    const { x, y, def } = hz;

    if (def.kind === 'spike' || def.kind === 'hidden_spike') {
      const reveal = def.kind === 'hidden_spike' ? hz.reveal : 1;
      if (reveal <= 0.02) {
        // Subtle metallic seam clue on ground for sharp eyes
        ctx.fillStyle = '#94a3b8';
        ctx.fillRect(x + 4, y + def.h - 3, def.w - 8, 3);
        return;
      }
      const spikeCount = Math.max(2, Math.round(def.w / 14));
      const sw = def.w / spikeCount;
      const sh = def.h * reveal;
      ctx.fillStyle = def.kind === 'hidden_spike' ? '#f43f5e' : '#e2e8f0';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.5;
      for (let i = 0; i < spikeCount; i++) {
        ctx.beginPath();
        ctx.moveTo(x + i * sw, y + def.h);
        ctx.lineTo(x + i * sw + sw / 2, y + def.h - sh);
        ctx.lineTo(x + (i + 1) * sw, y + def.h);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    } else if (def.kind === 'ceiling_spike') {
      const spikeCount = Math.max(3, Math.round(def.w / 16));
      const sw = def.w / spikeCount;
      ctx.fillStyle = '#e2e8f0';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 1.5;
      for (let i = 0; i < spikeCount; i++) {
        ctx.beginPath();
        ctx.moveTo(x + i * sw, y);
        ctx.lineTo(x + i * sw + sw / 2, y + def.h);
        ctx.lineTo(x + (i + 1) * sw, y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    } else if (def.kind === 'saw') {
      const cx = x + def.w / 2;
      const cy = y + def.h / 2;
      const r = def.w / 2;
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(hz.angle);
      ctx.fillStyle = '#cbd5e1';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      const teeth = 10;
      ctx.beginPath();
      for (let i = 0; i < teeth * 2; i++) {
        const rad = i % 2 === 0 ? r : r * 0.72;
        const a = (i / (teeth * 2)) * Math.PI * 2;
        if (i === 0) ctx.moveTo(Math.cos(a) * rad, Math.sin(a) * rad);
        else ctx.lineTo(Math.cos(a) * rad, Math.sin(a) * rad);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#e11d48';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.28, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else if (def.kind === 'crusher') {
      // Piston shaft
      ctx.fillStyle = '#475569';
      ctx.fillRect(x + def.w / 2 - 9, def.y - 120, 18, y - (def.y - 120));
      // Heavy iron block
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(x, y, def.w, def.h);
      ctx.fillStyle = '#ef4444';
      ctx.fillRect(x, y + def.h - 12, def.w, 12);
      ctx.fillStyle = '#0f172a';
      for (let i = 0; i < def.w; i += 18) {
        ctx.fillRect(x + i, y + def.h - 12, 8, 12);
      }
      ctx.strokeStyle = '#64748b';
      ctx.lineWidth = 2;
      ctx.strokeRect(x + 1, y + 1, def.w - 2, def.h - 2);
    } else if (def.kind === 'laser') {
      // Top/bottom emitters
      ctx.fillStyle = '#334155';
      ctx.fillRect(x - 6, y - 6, def.w + 12, 10);
      ctx.fillRect(x - 6, y + def.h - 4, def.w + 12, 10);
      if (hz.laserOn) {
        ctx.fillStyle = 'rgba(244,63,94,0.38)';
        ctx.fillRect(x - 5, y, def.w + 10, def.h);
        ctx.fillStyle = '#fda4af';
        ctx.fillRect(x + 4, y, def.w - 8, def.h);
      } else {
        ctx.fillStyle = 'rgba(244,63,94,0.22)';
        ctx.fillRect(x + def.w / 2 - 1, y, 2, def.h);
      }
    }
  }

  private drawRunnerSprite(
    x: number,
    y: number,
    slot: 1 | 2,
    facing: 1 | -1,
    squashX: number,
    squashY: number,
    name: string,
    scarf: Array<{ x: number; y: number }>,
    runCycle: number,
    emoteText: string | null,
    ghosts: Array<{ x: number; y: number; life: number; facing: 1 | -1 }>,
    alpha: number,
  ): void {
    const ctx = this.ctx;
    const primary = slot === 1 ? '#e11d48' : '#10b981';
    const light = slot === 1 ? '#fda4af' : '#a7f3d0';
    const dark = slot === 1 ? '#881337' : '#065f46';

    ctx.save();
    ctx.globalAlpha = alpha;

    // Dash afterimages
    for (const g of ghosts) {
      ctx.globalAlpha = Math.max(0, g.life * 0.35);
      ctx.fillStyle = light;
      ctx.fillRect(g.x, g.y, PHYSICS.PLAYER_W, PHYSICS.PLAYER_H);
    }
    ctx.globalAlpha = alpha;

    // Trailing headband scarf
    if (scarf.length > 1) {
      ctx.strokeStyle = light;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(scarf[0].x, scarf[0].y);
      for (let i = 1; i < scarf.length; i++) {
        ctx.lineTo(scarf[i].x, scarf[i].y);
      }
      ctx.stroke();
    }

    const cx = x + PHYSICS.PLAYER_W / 2;
    const bottomY = y + PHYSICS.PLAYER_H;

    ctx.save();
    ctx.translate(cx, bottomY);
    ctx.scale(squashX, squashY);

    const legSwing = Math.sin(runCycle) * 5;
    // Legs
    ctx.fillStyle = dark;
    ctx.fillRect(-9 + legSwing, -8, 6, 8);
    ctx.fillRect(3 - legSwing, -8, 6, 8);

    // Body (crisp rounded athletic box)
    ctx.fillStyle = primary;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(-13, -36, 26, 30, 6);
    ctx.fill();
    ctx.stroke();

    // Headband
    ctx.fillStyle = light;
    ctx.fillRect(-13, -30, 26, 5);

    // Eyes (determined / slightly furious!)
    const ex = facing * 4;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(ex - 5, -23, 4, 5);
    ctx.fillRect(ex + 2, -23, 4, 5);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(ex - 4, -22, 1.5, 2);
    ctx.fillRect(ex + 3, -22, 1.5, 2);

    ctx.restore();

    // Name tag above head
    ctx.font = '700 10px "Archivo", sans-serif';
    ctx.textAlign = 'center';
    const tagY = y - 10;
    ctx.fillStyle = 'rgba(15,23,42,0.72)';
    const nw = ctx.measureText(name).width;
    ctx.fillRect(cx - nw / 2 - 4, tagY - 10, nw + 8, 13);
    ctx.fillStyle = light;
    ctx.fillText(name, cx, tagY);

    // Emote bubble
    if (emoteText) {
      ctx.font = '800 12px "Archivo", sans-serif';
      const ew = ctx.measureText(emoteText).width;
      const bx = cx - ew / 2 - 8;
      const by = y - 40;
      ctx.fillStyle = '#fef08a';
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(bx, by, ew + 16, 22, 6);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.fillText(emoteText, cx, by + 15);
    }

    ctx.restore();
  }
}
