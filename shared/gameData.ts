// Shared types, physics constants, and rage parkour course definitions.
// Compatible with Node native TS type-stripping (no enums or parameter properties).

export const PHYSICS = {
  PLAYER_W: 28,
  PLAYER_H: 38,
  GRAVITY: 1950,
  MAX_FALL: 980,
  RUN_SPEED: 365,
  GROUND_ACCEL: 2900,
  GROUND_DECEL: 3200,
  AIR_ACCEL: 2200,
  AIR_DECEL: 900,
  ICE_ACCEL: 720,
  ICE_DECEL: 240,
  ICE_MAX_SPEED: 440,
  JUMP_VY: -705,
  DOUBLE_JUMP_VY: -655,
  MAX_JUMPS: 2,
  JUMP_CUT_MULT: 0.48,
  BOUNCE_VY: -965,
  COYOTE_TIME: 0.1,
  JUMP_BUFFER: 0.12,
  DASH_SPEED: 690,
  DASH_DURATION: 0.16,
  DASH_COOLDOWN: 1.15,
  BUMP_VX: 520,
  BUMP_VY: -340,
  DEATH_RESPAWN_DELAY: 0.58,
  KILL_Y: 860,
} as const;

export type PlatformKind =
  | 'solid'
  | 'crumble'
  | 'ice'
  | 'moving'
  | 'troll_drop'
  | 'troll_slide'
  | 'fake_solid';

export interface PlatformDef {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: PlatformKind;
  // Moving / troll params
  moveDx?: number;
  moveDy?: number;
  moveSpeed?: number;
  movePhase?: number;
  triggerDist?: number;
  crumbleDelay?: number;
  label?: string;
}

export type HazardKind =
  | 'spike'
  | 'ceiling_spike'
  | 'hidden_spike'
  | 'saw'
  | 'crusher'
  | 'laser';

export interface HazardDef {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  kind: HazardKind;
  triggerX?: number;
  triggerY?: number;
  triggerDist?: number;
  // Saw / crusher movement
  dx?: number;
  dy?: number;
  speed?: number;
  phase?: number;
  // Laser timing (seconds)
  onTime?: number;
  offTime?: number;
  // Hidden spike direction
  dir?: 'up' | 'down';
}

export interface BouncePadDef {
  id: string;
  x: number;
  y: number;
  w: number;
  power?: number;
}

export interface CheckpointDef {
  id: string;
  index: number;
  x: number;
  y: number;
}

export interface SignDef {
  x: number;
  y: number;
  text: string;
  sub?: string;
  tone?: 'warn' | 'troll' | 'info';
}

export interface GoalDef {
  x: number;
  y: number;
  w: number;
  h: number;
  fake?: boolean;
  triggerDist?: number;
}

export interface CourseDef {
  id: string;
  name: string;
  subtitle: string;
  difficulty: 'Piquant' | 'Brutal' | 'Inhumain';
  lengthPx: number;
  spawnX: number;
  spawnY: number;
  theme: 'canyon' | 'foundry' | 'summit';
  platforms: PlatformDef[];
  hazards: HazardDef[];
  bounces: BouncePadDef[];
  checkpoints: CheckpointDef[];
  signs: SignDef[];
  goals: GoalDef[];
}

export const RAGE_EMOTES = ['RAGE !', 'AÏE !', 'BYE', 'HAHA', 'NON !', 'GG'] as const;
export type RageEmote = (typeof RAGE_EMOTES)[number];

export interface PlayerNetState {
  slot: 1 | 2;
  name: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: 1 | -1;
  grounded: boolean;
  dead: boolean;
  dashTimer: number;
  checkpointIndex: number;
  deaths: number;
  progress: number; // 0..1
  finished: boolean;
  finishTimeMs: number | null;
}

export interface RoomPlayerSummary {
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

export type RoomPhase = 'lobby' | 'countdown' | 'racing' | 'finished';

export interface RoomSnapshot {
  code: string;
  courseId: string;
  hardcore: boolean;
  phase: RoomPhase;
  countdown: number;
  raceStartAt: number | null;
  serverNow: number;
  winnerSlot: 1 | 2 | null;
  players: RoomPlayerSummary[];
}

export type ClientMessage =
  | { type: 'room:create'; name: string; courseId: string; hardcore: boolean }
  | { type: 'room:join'; code: string; name: string }
  | { type: 'room:quick'; name: string }
  | { type: 'room:leave' }
  | { type: 'room:ready'; ready: boolean }
  | { type: 'room:config'; courseId: string; hardcore: boolean }
  | { type: 'room:rematch' }
  | {
      type: 'player:state';
      x: number;
      y: number;
      vx: number;
      vy: number;
      facing: 1 | -1;
      grounded: boolean;
      dead: boolean;
      dashTimer: number;
      checkpointIndex: number;
      deaths: number;
      progress: number;
    }
  | { type: 'player:trap'; trapId: string; kind: 'crumble' | 'hidden_spike' | 'troll_drop' | 'troll_slide' | 'fake_goal' }
  | { type: 'player:bump'; pushVx: number; pushVy: number; fromX: number; fromY: number }
  | { type: 'player:emote'; text: string }
  | { type: 'player:finish'; clientElapsedMs: number; deaths: number };

export type ServerMessage =
  | { type: 'room:joined'; selfId: string; selfSlot: 1 | 2; snapshot: RoomSnapshot }
  | { type: 'room:update'; snapshot: RoomSnapshot }
  | { type: 'room:error'; message: string }
  | { type: 'race:countdown'; seconds: number; startAt: number }
  | { type: 'race:start'; startAt: number; serverNow: number }
  | { type: 'race:finish'; winnerSlot: 1 | 2; snapshot: RoomSnapshot }
  | { type: 'opponent:state'; state: PlayerNetState }
  | { type: 'opponent:trap'; trapId: string; kind: 'crumble' | 'hidden_spike' | 'troll_drop' | 'troll_slide' | 'fake_goal' }
  | { type: 'opponent:bump'; pushVx: number; pushVy: number; fromX: number; fromY: number }
  | { type: 'opponent:emote'; slot: 1 | 2; text: string }
  | { type: 'opponent:left'; name: string };

// ---------------------------------------------------------------------------
// COURSE 1: L'Usine à Nerfs (Classic Rage Parkour with sneaky traps!)
// ---------------------------------------------------------------------------
const COURSE_FACTORY: CourseDef = {
  id: 'usine',
  name: "L'Usine à Nerfs",
  subtitle: 'Piques traîtres, blocs qui s’effondrent et faux espoir garanti',
  difficulty: 'Piquant',
  lengthPx: 4920,
  spawnX: 90,
  spawnY: 420,
  theme: 'canyon',
  signs: [
    { x: 180, y: 390, text: 'SPRINT !', sub: 'A / Espace = Double saut · X = Pousser', tone: 'info' },
    { x: 960, y: 345, text: 'Solide ? Pas sûr...', tone: 'troll' },
    { x: 1840, y: 340, text: 'Saute vite', sub: 'ou regarde en haut', tone: 'warn' },
    { x: 2680, y: 325, text: 'Fais confiance au ressort', tone: 'troll' },
    { x: 3560, y: 315, text: 'Zone glissante', sub: 'Ne rage pas', tone: 'warn' },
    { x: 4210, y: 270, text: 'ARRIVÉE ?', tone: 'troll' },
    { x: 4680, y: 300, text: 'VRAIE ARRIVÉE !', tone: 'info' },
  ],
  platforms: [
    // Start deck
    { id: 'f_start', x: 0, y: 470, w: 420, h: 160, kind: 'solid' },
    // First simple jump + sneaky hidden spike right after landing
    { id: 'f_p1', x: 540, y: 470, w: 260, h: 160, kind: 'solid' },
    // Crumble bridge
    { id: 'f_c1', x: 920, y: 430, w: 120, h: 32, kind: 'crumble', crumbleDelay: 0.36 },
    { id: 'f_c2', x: 1120, y: 390, w: 120, h: 32, kind: 'crumble', crumbleDelay: 0.32 },
    // Checkpoint 1 platform
    { id: 'f_cp1', x: 1320, y: 430, w: 300, h: 200, kind: 'solid' },
    // Troll drop + fake block mid-gap
    { id: 'f_p2', x: 1740, y: 410, w: 230, h: 42, kind: 'solid' },
    { id: 'f_fake1', x: 2030, y: 370, w: 90, h: 30, kind: 'fake_solid', label: 'FAUX' },
    { id: 'f_troll1', x: 2030, y: 465, w: 140, h: 34, kind: 'troll_drop', triggerDist: 95 },
    { id: 'f_p3', x: 2230, y: 430, w: 210, h: 200, kind: 'solid' },
    // Crusher corridor
    { id: 'f_p4', x: 2540, y: 430, w: 340, h: 200, kind: 'solid' },
    // Bounce up to high deck
    { id: 'f_high1', x: 2940, y: 270, w: 260, h: 40, kind: 'solid' },
    // Low safety? nope, spike bed under moving platform
    { id: 'f_cp2', x: 3260, y: 380, w: 240, h: 250, kind: 'solid' },
    // Ice slide gauntlet
    { id: 'f_ice1', x: 3580, y: 390, w: 320, h: 42, kind: 'ice' },
    { id: 'f_move1', x: 3960, y: 360, w: 130, h: 28, kind: 'moving', moveDx: 0, moveDy: -110, moveSpeed: 2.0, movePhase: 0 },
    // Fake finish terrace
    { id: 'f_fakegoal_plat', x: 4140, y: 360, w: 280, h: 270, kind: 'solid' },
    // Sneaky bridge to real finish
    { id: 'f_last_crumble', x: 4480, y: 370, w: 120, h: 30, kind: 'crumble', crumbleDelay: 0.3 },
    { id: 'f_finish', x: 4640, y: 370, w: 320, h: 260, kind: 'solid' },
  ],
  hazards: [
    // Classic intro spike
    { id: 'f_h1', x: 645, y: 444, w: 36, h: 26, kind: 'spike' },
    // Hidden spike surprises on landing
    { id: 'f_hs1', x: 1380, y: 404, w: 36, h: 26, kind: 'hidden_spike', triggerDist: 92, dir: 'up' },
    // Crusher above f_p2
    { id: 'f_cr1', x: 1840, y: 150, w: 68, h: 86, kind: 'crusher', dy: 174, speed: 1.55, phase: 0 },
    // Saw patrolling f_p3
    { id: 'f_saw1', x: 2300, y: 402, w: 42, h: 42, kind: 'saw', dx: 110, dy: 0, speed: 2.6, phase: 0.4 },
    // Ceiling spike right above bounce pad landing so you have to steer right!
    { id: 'f_cs1', x: 2800, y: 100, w: 96, h: 30, kind: 'ceiling_spike' },
    // Hidden spike on high platform
    { id: 'f_hs2', x: 3060, y: 244, w: 38, h: 26, kind: 'hidden_spike', triggerDist: 105, dir: 'up' },
    // Laser on ice deck
    { id: 'f_las1', x: 3720, y: 220, w: 16, h: 170, kind: 'laser', onTime: 1.15, offTime: 1.05, phase: 0 },
    // Saw right after ice
    { id: 'f_saw2', x: 3850, y: 318, w: 44, h: 44, kind: 'saw', dx: 0, dy: -85, speed: 2.4, phase: 1.2 },
    // Crusher guarding the fake finish!
    { id: 'f_cr2', x: 4320, y: 120, w: 66, h: 80, kind: 'crusher', dy: 160, speed: 2.1, phase: 0.9 },
    // Hidden spike right in front of real finish (classic rage!)
    { id: 'f_hs3', x: 4680, y: 344, w: 36, h: 26, kind: 'hidden_spike', triggerDist: 86, dir: 'up' },
  ],
  bounces: [
    { id: 'f_b1', x: 2770, y: 416, w: 66, power: -960 },
  ],
  checkpoints: [
    { id: 'f_cp_1', index: 1, x: 1500, y: 430 },
    { id: 'f_cp_2', index: 2, x: 2620, y: 430 },
    { id: 'f_cp_3', index: 3, x: 3340, y: 380 },
    { id: 'f_cp_4', index: 4, x: 4185, y: 360 },
  ],
  goals: [
    { id: 'fake', x: 4230, y: 275, w: 54, h: 85, fake: true, triggerDist: 110 } as GoalDef,
    { x: 4820, y: 280, w: 60, h: 90 },
  ],
};

// ---------------------------------------------------------------------------
// COURSE 2: Le Gouffre Infernal (Precision jumps, moving saws & troll slides)
// ---------------------------------------------------------------------------
const COURSE_ABYSS: CourseDef = {
  id: 'gouffre',
  name: 'Le Gouffre Infernal',
  subtitle: 'Plateformes glissantes, sauts au millimètre et pièges mobiles',
  difficulty: 'Brutal',
  lengthPx: 5180,
  spawnX: 90,
  spawnY: 440,
  theme: 'foundry',
  signs: [
    { x: 170, y: 410, text: 'PRÉCISION', sub: 'Tiens le saut plus longtemps pour monter', tone: 'info' },
    { x: 1080, y: 280, text: 'Ne t’arrête pas', tone: 'warn' },
    { x: 2050, y: 300, text: 'Elle glisse…', tone: 'troll' },
    { x: 3150, y: 270, text: 'Double rebond !', tone: 'warn' },
    { x: 4350, y: 250, text: 'Dernier sprint', tone: 'troll' },
  ],
  platforms: [
    { id: 'g_start', x: 0, y: 490, w: 360, h: 160, kind: 'solid' },
    { id: 'g_m1', x: 460, y: 450, w: 120, h: 28, kind: 'moving', moveDx: 120, moveDy: 0, moveSpeed: 1.7, movePhase: 0 },
    { id: 'g_c1', x: 760, y: 390, w: 110, h: 28, kind: 'crumble', crumbleDelay: 0.28 },
    { id: 'g_c2', x: 960, y: 340, w: 110, h: 28, kind: 'crumble', crumbleDelay: 0.28 },
    { id: 'g_c3', x: 1160, y: 340, w: 110, h: 28, kind: 'crumble', crumbleDelay: 0.28 },
    // Checkpoint 1
    { id: 'g_cp1', x: 1380, y: 390, w: 280, h: 240, kind: 'solid' },
    // Vertical zig-zag with troll slide platform
    { id: 'g_p1', x: 1760, y: 360, w: 150, h: 32, kind: 'solid' },
    { id: 'g_ts1', x: 2010, y: 360, w: 140, h: 32, kind: 'troll_slide', triggerDist: 100, moveDx: 95 },
    { id: 'g_p2', x: 2290, y: 380, w: 200, h: 240, kind: 'solid' },
    // Ice speedway with saws
    { id: 'g_ice1', x: 2590, y: 380, w: 460, h: 42, kind: 'ice' },
    // Bounce chain
    { id: 'g_cp2', x: 3140, y: 430, w: 250, h: 220, kind: 'solid' },
    { id: 'g_mid_b', x: 3500, y: 450, w: 120, h: 34, kind: 'solid' },
    { id: 'g_high_p', x: 3720, y: 260, w: 220, h: 36, kind: 'solid' },
    // Laser bridge
    { id: 'g_lb1', x: 4040, y: 320, w: 190, h: 34, kind: 'solid' },
    { id: 'g_lb2', x: 4320, y: 320, w: 190, h: 34, kind: 'solid' },
    // Fake + final
    { id: 'g_td1', x: 4600, y: 340, w: 110, h: 30, kind: 'troll_drop', triggerDist: 85 },
    { id: 'g_finish', x: 4820, y: 340, w: 360, h: 290, kind: 'solid' },
  ],
  hazards: [
    { id: 'g_saw0', x: 640, y: 390, w: 42, h: 42, kind: 'saw', dx: 0, dy: -110, speed: 2.3, phase: 0 },
    { id: 'g_hs1', x: 1450, y: 364, w: 36, h: 26, kind: 'hidden_spike', triggerDist: 88, dir: 'up' },
    { id: 'g_cr1', x: 1790, y: 120, w: 66, h: 80, kind: 'crusher', dy: 160, speed: 1.9, phase: 0.2 },
    { id: 'g_saw1', x: 2690, y: 352, w: 42, h: 42, kind: 'saw', dx: 190, dy: 0, speed: 2.7, phase: 0 },
    { id: 'g_hs2', x: 2970, y: 354, w: 38, h: 26, kind: 'hidden_spike', triggerDist: 92, dir: 'up' },
    { id: 'g_cs1', x: 3520, y: 80, w: 92, h: 30, kind: 'ceiling_spike' },
    { id: 'g_las1', x: 3810, y: 90, w: 16, h: 170, kind: 'laser', onTime: 1.0, offTime: 1.0, phase: 0 },
    { id: 'g_las2', x: 4130, y: 150, w: 16, h: 170, kind: 'laser', onTime: 1.0, offTime: 0.9, phase: 0.5 },
    { id: 'g_cr2', x: 4380, y: 85, w: 72, h: 84, kind: 'crusher', dy: 150, speed: 2.2, phase: 0.4 },
    { id: 'g_hs3', x: 4860, y: 314, w: 36, h: 26, kind: 'hidden_spike', triggerDist: 90, dir: 'up' },
  ],
  bounces: [
    { id: 'g_b1', x: 3300, y: 416, w: 64, power: -880 },
    { id: 'g_b2', x: 3528, y: 436, w: 64, power: -1020 },
  ],
  checkpoints: [
    { id: 'g_cp_1', index: 1, x: 1540, y: 390 },
    { id: 'g_cp_2', index: 2, x: 2390, y: 380 },
    { id: 'g_cp_3', index: 3, x: 3210, y: 430 },
    { id: 'g_cp_4', index: 4, x: 3895, y: 260 },
  ],
  goals: [
    { x: 5040, y: 250, w: 60, h: 90 },
  ],
};

// ---------------------------------------------------------------------------
// COURSE 3: Tour du Chaos (Fast, merciless, dual fake-outs!)
// ---------------------------------------------------------------------------
const COURSE_CHAOS: CourseDef = {
  id: 'chaos',
  name: 'Tour du Chaos',
  subtitle: 'Rythme infernal, lasers rapides et double piège à l’arrivée',
  difficulty: 'Inhumain',
  lengthPx: 5340,
  spawnX: 90,
  spawnY: 440,
  theme: 'summit',
  signs: [
    { x: 160, y: 405, text: 'BONNE CHANCE', sub: 'Ici tout veut ta mort', tone: 'warn' },
    { x: 1420, y: 325, text: 'DASH POUR SURVIVRE', tone: 'info' },
    { x: 2680, y: 260, text: 'Vrai ou faux ?', tone: 'troll' },
    { x: 3960, y: 270, text: 'Encore un petit effort', tone: 'troll' },
    { x: 4720, y: 240, text: 'VRAIE LIGNE !', tone: 'info' },
  ],
  platforms: [
    { id: 'c_start', x: 0, y: 490, w: 320, h: 160, kind: 'solid' },
    { id: 'c_c1', x: 430, y: 440, w: 100, h: 28, kind: 'crumble', crumbleDelay: 0.25 },
    { id: 'c_ice1', x: 640, y: 410, w: 290, h: 36, kind: 'ice' },
    { id: 'c_m1', x: 1020, y: 390, w: 110, h: 28, kind: 'moving', moveDx: 0, moveDy: -120, moveSpeed: 2.5, movePhase: 0.2 },
    { id: 'c_cp1', x: 1250, y: 380, w: 250, h: 260, kind: 'solid' },
    // Fast crusher run
    { id: 'c_run1', x: 1600, y: 380, w: 460, h: 42, kind: 'solid' },
    { id: 'c_ts1', x: 2150, y: 360, w: 120, h: 30, kind: 'troll_slide', triggerDist: 95, moveDx: 80 },
    { id: 'c_p2', x: 2370, y: 350, w: 200, h: 280, kind: 'solid' },
    // Fake block choice
    { id: 'c_fake1', x: 2670, y: 310, w: 96, h: 28, kind: 'fake_solid', label: 'PIÈGE' },
    { id: 'c_real1', x: 2670, y: 420, w: 130, h: 30, kind: 'solid' },
    { id: 'c_c2', x: 2900, y: 380, w: 110, h: 28, kind: 'crumble', crumbleDelay: 0.26 },
    // Checkpoint 2
    { id: 'c_cp2', x: 3110, y: 390, w: 260, h: 260, kind: 'solid' },
    // High ice dash
    { id: 'c_ice2', x: 3480, y: 360, w: 380, h: 36, kind: 'ice' },
    { id: 'c_m2', x: 3950, y: 340, w: 120, h: 28, kind: 'moving', moveDx: 150, moveDy: 0, moveSpeed: 2.3, movePhase: 0.5 },
    // Fake goal 1 + troll drop
    { id: 'c_fg1', x: 4280, y: 340, w: 240, h: 280, kind: 'solid' },
    { id: 'c_td1', x: 4610, y: 330, w: 110, h: 28, kind: 'troll_drop', triggerDist: 80 },
    // Final sprint
    { id: 'c_c3', x: 4810, y: 330, w: 100, h: 28, kind: 'crumble', crumbleDelay: 0.24 },
    { id: 'c_finish', x: 4990, y: 330, w: 350, h: 300, kind: 'solid' },
  ],
  hazards: [
    { id: 'c_hs0', x: 740, y: 384, w: 36, h: 26, kind: 'hidden_spike', triggerDist: 90, dir: 'up' },
    { id: 'c_saw0', x: 860, y: 368, w: 42, h: 42, kind: 'saw', dx: 0, dy: -90, speed: 2.7, phase: 0 },
    { id: 'c_cr1', x: 1650, y: 120, w: 68, h: 86, kind: 'crusher', dy: 174, speed: 2.3, phase: 0 },
    { id: 'c_cr2', x: 1810, y: 120, w: 68, h: 86, kind: 'crusher', dy: 174, speed: 2.3, phase: 1.5 },
    { id: 'c_cr3', x: 1960, y: 120, w: 68, h: 86, kind: 'crusher', dy: 174, speed: 2.3, phase: 0.8 },
    { id: 'c_las1', x: 2460, y: 170, w: 16, h: 180, kind: 'laser', onTime: 0.9, offTime: 0.85, phase: 0 },
    { id: 'c_saw1', x: 2720, y: 392, w: 42, h: 42, kind: 'saw', dx: 70, dy: 0, speed: 3.1, phase: 0.2 },
    { id: 'c_las2', x: 3610, y: 180, w: 16, h: 180, kind: 'laser', onTime: 0.95, offTime: 0.8, phase: 0.2 },
    { id: 'c_las3', x: 3760, y: 180, w: 16, h: 180, kind: 'laser', onTime: 0.95, offTime: 0.8, phase: 0.7 },
    { id: 'c_cr4', x: 4440, y: 95, w: 68, h: 84, kind: 'crusher', dy: 160, speed: 2.4, phase: 0.1 },
    { id: 'c_hs1', x: 5030, y: 304, w: 36, h: 26, kind: 'hidden_spike', triggerDist: 86, dir: 'up' },
    { id: 'c_hs2', x: 5110, y: 304, w: 36, h: 26, kind: 'hidden_spike', triggerDist: 86, dir: 'up' },
  ],
  bounces: [
    { id: 'c_b1', x: 3250, y: 376, w: 64, power: -900 },
  ],
  checkpoints: [
    { id: 'c_cp_1', index: 1, x: 1360, y: 380 },
    { id: 'c_cp_2', index: 2, x: 2410, y: 350 },
    { id: 'c_cp_3', index: 3, x: 3170, y: 390 },
    { id: 'c_cp_4', index: 4, x: 4305, y: 340 },
  ],
  goals: [
    { x: 4340, y: 255, w: 54, h: 85, fake: true, triggerDist: 105 },
    { x: 5210, y: 240, w: 60, h: 90 },
  ],
};

export const COURSES: CourseDef[] = [COURSE_FACTORY, COURSE_ABYSS, COURSE_CHAOS];

export function getCourseById(id: string): CourseDef {
  return COURSES.find((c) => c.id === id) ?? COURSES[0];
}
