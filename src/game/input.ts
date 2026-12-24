// Unified Keyboard + Gamepad API input manager.
// Supports Xbox, PlayStation (DualShock/DualSense), Switch Pro & generic controllers,
// including hot-plug detection, deadzones, D-pad, analog sticks, and haptic rumble.

export interface ControlState {
  moveX: number; // -1..1
  jumpHeld: boolean;
  jumpJustPressed: boolean;
  dashJustPressed: boolean;
  respawnJustPressed: boolean;
  emoteIndex: number | null; // 0..3 from D-pad? reserved or bumpers
}

export interface ConnectedGamepadInfo {
  index: number;
  id: string;
  shortName: string;
  axesX: number;
  axesY: number;
  jumpPressed: boolean;
  dashPressed: boolean;
  respawnPressed: boolean;
  connected: boolean;
}

const DEADZONE = 0.22;

function shortenGamepadName(id: string): string {
  const lower = id.toLowerCase();
  if (lower.includes('dualsense') || lower.includes('054c')) {
    if (lower.includes('0ce6') || lower.includes('dualsense')) return 'PlayStation DualSense';
    if (lower.includes('09cc') || lower.includes('05c4')) return 'PlayStation DualShock 4';
    return 'Manette PlayStation';
  }
  if (lower.includes('xbox') || lower.includes('xinput') || lower.includes('045e')) return 'Manette Xbox';
  if (lower.includes('nintendo') || lower.includes('switch') || lower.includes('pro controller')) {
    return 'Manette Switch Pro';
  }
  const cleaned = id.split('(')[0].trim();
  return cleaned.length > 26 ? `${cleaned.slice(0, 24)}…` : cleaned || 'Manette USB / BT';
}

function applyDeadzone(val: number): number {
  if (Math.abs(val) < DEADZONE) return 0;
  const sign = Math.sign(val);
  return sign * ((Math.abs(val) - DEADZONE) / (1 - DEADZONE));
}

interface PadPrevState {
  jump: boolean;
  dash: boolean;
  respawn: boolean;
  dpadUp: boolean;
  dpadDown: boolean;
}

export class InputManager {
  private keys = new Set<string>();
  private keyJustPressed = new Set<string>();
  private padPrev = new Map<number, PadPrevState>();
  private activePadIndices: number[] = [];
  private listeners = new Set<(pads: ConnectedGamepadInfo[]) => void>();
  private attached = false;

  // Touch controls for optional mobile/tablet play
  public touchState = {
    left: false,
    right: false,
    jumpHeld: false,
    jumpQueued: false,
    dashQueued: false,
  };

  private onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

    const code = e.code;
    if (
      code === 'Space' ||
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight'
    ) {
      e.preventDefault();
    }
    if (!this.keys.has(code)) {
      this.keyJustPressed.add(code);
    }
    this.keys.add(code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onBlur = () => {
    this.keys.clear();
    this.keyJustPressed.clear();
  };

  private onGamepadChange = () => {
    this.refreshPadList();
    this.emitPadUpdate();
  };

  public attach(): void {
    if (this.attached || typeof window === 'undefined') return;
    this.attached = true;
    window.addEventListener('keydown', this.onKeyDown, { passive: false });
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('gamepadconnected', this.onGamepadChange);
    window.addEventListener('gamepaddisconnected', this.onGamepadChange);
    this.refreshPadList();
  }

  public detach(): void {
    if (!this.attached || typeof window === 'undefined') return;
    this.attached = false;
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('gamepadconnected', this.onGamepadChange);
    window.removeEventListener('gamepaddisconnected', this.onGamepadChange);
  }

  public subscribePads(cb: (pads: ConnectedGamepadInfo[]) => void): () => void {
    this.listeners.add(cb);
    cb(this.getConnectedGamepads());
    return () => {
      this.listeners.delete(cb);
    };
  }

  private refreshPadList(): void {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) {
      this.activePadIndices = [];
      return;
    }
    const pads = navigator.getGamepads();
    const indices: number[] = [];
    for (let i = 0; i < pads.length; i++) {
      if (pads[i]?.connected) indices.push(i);
    }
    this.activePadIndices = indices;
  }

  public getConnectedGamepads(): ConnectedGamepadInfo[] {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return [];
    const pads = navigator.getGamepads();
    const list: ConnectedGamepadInfo[] = [];
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p || !p.connected) continue;
      const dpadLeft = p.buttons[14]?.pressed ?? false;
      const dpadRight = p.buttons[15]?.pressed ?? false;
      const axX = Math.abs(p.axes[0] ?? 0) > 0.1 ? (p.axes[0] ?? 0) : dpadRight ? 1 : dpadLeft ? -1 : 0;
      const axY = p.axes[1] ?? 0;
      list.push({
        index: p.index,
        id: p.id,
        shortName: shortenGamepadName(p.id),
        axesX: axX,
        axesY: axY,
        jumpPressed: Boolean(p.buttons[0]?.pressed || p.buttons[12]?.pressed),
        dashPressed: Boolean(p.buttons[2]?.pressed || p.buttons[1]?.pressed || p.buttons[5]?.pressed || p.buttons[7]?.pressed),
        respawnPressed: Boolean(p.buttons[3]?.pressed || p.buttons[4]?.pressed || p.buttons[8]?.pressed),
        connected: true,
      });
    }
    return list;
  }

  public emitPadUpdate(): void {
    const info = this.getConnectedGamepads();
    for (const cb of this.listeners) cb(info);
  }

  public rumble(padSlotIndex: number, strong = 0.55, weak = 0.35, durationMs = 140): void {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    const pads = navigator.getGamepads();
    const pad = pads[padSlotIndex];
    if (!pad) return;
    const actuator = (pad as Gamepad & {
      vibrationActuator?: {
        playEffect?: (
          type: string,
          params: { duration: number; strongMagnitude: number; weakMagnitude: number },
        ) => Promise<string>;
      };
    }).vibrationActuator;
    if (actuator?.playEffect) {
      actuator
        .playEffect('dual-rumble', {
          duration: durationMs,
          strongMagnitude: Math.min(1, Math.max(0, strong)),
          weakMagnitude: Math.min(1, Math.max(0, weak)),
        })
        .catch(() => {});
    }
  }

  public getPadIndexForPlayer(playerSlot: 1 | 2, mode: 'online' | 'solo' | 'local'): number | null {
    this.refreshPadList();
    if (mode === 'local') {
      if (playerSlot === 1) return this.activePadIndices[0] ?? null;
      return this.activePadIndices[1] ?? null;
    }
    // Online or Solo: any first connected gamepad controls the local player
    return this.activePadIndices[0] ?? null;
  }

  private pollGamepad(padIndex: number | null): {
    moveX: number;
    jumpHeld: boolean;
    jumpJust: boolean;
    dashJust: boolean;
    respawnJust: boolean;
    emoteIndex: number | null;
  } {
    if (padIndex === null || typeof navigator === 'undefined' || !navigator.getGamepads) {
      return { moveX: 0, jumpHeld: false, jumpJust: false, dashJust: false, respawnJust: false, emoteIndex: null };
    }
    const pad = navigator.getGamepads()[padIndex];
    if (!pad || !pad.connected) {
      return { moveX: 0, jumpHeld: false, jumpJust: false, dashJust: false, respawnJust: false, emoteIndex: null };
    }

    const prev = this.padPrev.get(padIndex) ?? {
      jump: false,
      dash: false,
      respawn: false,
      dpadUp: false,
      dpadDown: false,
    };

    const stickX = applyDeadzone(pad.axes[0] ?? 0);
    const dpadLeft = pad.buttons[14]?.pressed ?? false;
    const dpadRight = pad.buttons[15]?.pressed ?? false;
    const dpadUp = pad.buttons[12]?.pressed ?? false;
    const dpadDown = pad.buttons[13]?.pressed ?? false;

    const moveX = Math.abs(stickX) > 0.01 ? stickX : dpadRight ? 1 : dpadLeft ? -1 : 0;

    // A (0) on Xbox / Cross on PS, plus Up on D-pad if wanted? Let's keep A/Cross + Right Trigger? No, A (0) + Up(12)? Keep A (0) so players don't accidentally jump while emoting, wait: many players use D-pad left/right and A/Cross to jump! Keep LB/Y for respawn and X/B/RB/RT for dash.
    const jumpHeld = Boolean(pad.buttons[0]?.pressed);
    const dashHeld = Boolean(
      pad.buttons[2]?.pressed || pad.buttons[1]?.pressed || pad.buttons[5]?.pressed || pad.buttons[7]?.pressed,
    );
    const respawnHeld = Boolean(
      pad.buttons[3]?.pressed || pad.buttons[4]?.pressed || pad.buttons[8]?.pressed,
    );

    const jumpJust = jumpHeld && !prev.jump;
    const dashJust = dashHeld && !prev.dash;
    const respawnJust = respawnHeld && !prev.respawn;

    let emoteIndex: number | null = null;
    if (dpadUp && !prev.dpadUp) emoteIndex = 0; // RAGE !
    if (dpadDown && !prev.dpadDown) emoteIndex = 1; // AÏE !

    this.padPrev.set(padIndex, {
      jump: jumpHeld,
      dash: dashHeld,
      respawn: respawnHeld,
      dpadUp,
      dpadDown,
    });

    return { moveX, jumpHeld, jumpJust, dashJust, respawnJust, emoteIndex };
  }

  public readPlayerControl(playerSlot: 1 | 2, mode: 'online' | 'solo' | 'local'): ControlState {
    const padIndex = this.getPadIndexForPlayer(playerSlot, mode);
    const pad = this.pollGamepad(padIndex);

    let kbMoveX = 0;
    let kbJumpHeld = false;
    let kbJumpJust = false;
    let kbDashJust = false;
    let kbRespawnJust = false;
    let kbEmote: number | null = null;

    if (mode === 'local') {
      if (playerSlot === 1) {
        // Player 1 keyboard: ZQSD / WASD + Space / E / ShiftLeft
        const left = this.keys.has('KeyA') || this.keys.has('KeyQ');
        const right = this.keys.has('KeyD');
        kbMoveX = (right ? 1 : 0) - (left ? 1 : 0);
        kbJumpHeld = this.keys.has('KeyW') || this.keys.has('KeyZ') || this.keys.has('Space');
        kbJumpJust =
          this.keyJustPressed.has('KeyW') ||
          this.keyJustPressed.has('KeyZ') ||
          this.keyJustPressed.has('Space');
        kbDashJust = this.keyJustPressed.has('ShiftLeft') || this.keyJustPressed.has('KeyE');
        kbRespawnJust = this.keyJustPressed.has('KeyR');
      } else {
        // Player 2 keyboard: Arrows + Enter / Slash / ShiftRight / Backspace
        const left = this.keys.has('ArrowLeft');
        const right = this.keys.has('ArrowRight');
        kbMoveX = (right ? 1 : 0) - (left ? 1 : 0);
        kbJumpHeld = this.keys.has('ArrowUp');
        kbJumpJust = this.keyJustPressed.has('ArrowUp');
        kbDashJust =
          this.keyJustPressed.has('ShiftRight') ||
          this.keyJustPressed.has('Enter') ||
          this.keyJustPressed.has('KeyM') ||
          this.keyJustPressed.has('Slash');
        kbRespawnJust = this.keyJustPressed.has('Backspace') || this.keyJustPressed.has('KeyL');
      }
    } else {
      // Online / Solo: both WASD/ZQSD and Arrow keys work comfortably!
      const left = this.keys.has('KeyA') || this.keys.has('KeyQ') || this.keys.has('ArrowLeft');
      const right = this.keys.has('KeyD') || this.keys.has('ArrowRight');
      kbMoveX = (right ? 1 : 0) - (left ? 1 : 0);
      kbJumpHeld =
        this.keys.has('Space') ||
        this.keys.has('KeyW') ||
        this.keys.has('KeyZ') ||
        this.keys.has('ArrowUp');
      kbJumpJust =
        this.keyJustPressed.has('Space') ||
        this.keyJustPressed.has('KeyW') ||
        this.keyJustPressed.has('KeyZ') ||
        this.keyJustPressed.has('ArrowUp');
      kbDashJust =
        this.keyJustPressed.has('ShiftLeft') ||
        this.keyJustPressed.has('ShiftRight') ||
        this.keyJustPressed.has('KeyE') ||
        this.keyJustPressed.has('KeyX');
      kbRespawnJust = this.keyJustPressed.has('KeyR');

      if (this.keyJustPressed.has('Digit1')) kbEmote = 0;
      if (this.keyJustPressed.has('Digit2')) kbEmote = 1;
      if (this.keyJustPressed.has('Digit3')) kbEmote = 2;
      if (this.keyJustPressed.has('Digit4')) kbEmote = 3;
    }

    // Touch overlay merges into local / player 1 control
    let touchMove = 0;
    let touchJumpJust = false;
    let touchDashJust = false;
    if (mode !== 'local' || playerSlot === 1) {
      touchMove = (this.touchState.right ? 1 : 0) - (this.touchState.left ? 1 : 0);
      if (this.touchState.jumpQueued) {
        touchJumpJust = true;
        this.touchState.jumpQueued = false;
      }
      if (this.touchState.dashQueued) {
        touchDashJust = true;
        this.touchState.dashQueued = false;
      }
    }

    const moveX =
      Math.abs(pad.moveX) > 0.01 ? pad.moveX : Math.abs(touchMove) > 0 ? touchMove : kbMoveX;

    return {
      moveX,
      jumpHeld: pad.jumpHeld || kbJumpHeld || (mode !== 'local' && this.touchState.jumpHeld),
      jumpJustPressed: pad.jumpJust || kbJumpJust || touchJumpJust,
      dashJustPressed: pad.dashJust || kbDashJust || touchDashJust,
      respawnJustPressed: pad.respawnJust || kbRespawnJust,
      emoteIndex: pad.emoteIndex ?? kbEmote,
    };
  }

  public endFrame(): void {
    this.keyJustPressed.clear();
  }
}

export const inputManager = new InputManager();
