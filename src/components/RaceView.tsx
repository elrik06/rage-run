import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Flag,
  Gamepad2,
  RotateCcw,
  Skull,
  Trophy,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import {
  RAGE_EMOTES,
  type CourseDef,
  type PlayerNetState,
  type RoomSnapshot,
} from '../../shared/gameData';
import { sound } from '../game/audio';
import { RageGameEngine, type EngineMode, type HudSnapshot } from '../game/engine';
import { inputManager, type ConnectedGamepadInfo } from '../game/input';

export interface RaceControllerHandle {
  resetRace: (frozen: boolean) => void;
  setFrozen: (frozen: boolean) => void;
  applyRemoteState: (state: PlayerNetState) => void;
  applyRemoteTrap: (
    trapId: string,
    kind: 'crumble' | 'hidden_spike' | 'troll_drop' | 'troll_slide' | 'fake_goal',
  ) => void;
  applyRemoteBump: (pushVx: number, pushVy: number, fromX: number, fromY: number) => void;
  showEmote: (slot: 1 | 2, text: string) => void;
}

interface RaceViewProps {
  course: CourseDef;
  mode: EngineMode;
  selfSlot: 1 | 2;
  selfName: string;
  opponentName: string;
  hardcore: boolean;
  countdown: number;
  roomSnapshot: RoomSnapshot | null;
  gamepads: ConnectedGamepadInfo[];
  onEngineReady: (handle: RaceControllerHandle | null) => void;
  onStateSend?: (state: Omit<PlayerNetState, 'slot' | 'name' | 'finished' | 'finishTimeMs'>) => void;
  onTrapTrigger?: (
    trapId: string,
    kind: 'crumble' | 'hidden_spike' | 'troll_drop' | 'troll_slide' | 'fake_goal',
  ) => void;
  onBumpOpponent?: (pushVx: number, pushVy: number, fromX: number, fromY: number) => void;
  onEmoteSend?: (text: string) => void;
  onFinish?: (slot: 1 | 2, elapsedMs: number, deaths: number) => void;
  onRematch: () => void;
  onLeave: () => void;
  opponentLeftName: string | null;
}

function formatClock(ms: number): string {
  const totalSec = Math.max(0, ms) / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const tenths = Math.floor((totalSec * 100) % 100);
  return `${mins}:${secs.toString().padStart(2, '0')}.${tenths.toString().padStart(2, '0')}`;
}

export function RaceView({
  course,
  mode,
  selfSlot,
  selfName,
  opponentName,
  hardcore,
  countdown,
  roomSnapshot,
  gamepads,
  onEngineReady,
  onStateSend,
  onTrapTrigger,
  onBumpOpponent,
  onEmoteSend,
  onFinish,
  onRematch,
  onLeave,
  opponentLeftName,
}: RaceViewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const engineRef = useRef<RageGameEngine | null>(null);
  const [muted, setMuted] = useState(sound.isMuted());
  const [localCountdown, setLocalCountdown] = useState<number>(mode === 'online' ? 0 : 3);
  const [localWinner, setLocalWinner] = useState<{ slot: 1 | 2; ms: number; deaths: number } | null>(null);

  const [hud, setHud] = useState<HudSnapshot>({
    elapsedMs: 0,
    p1Progress: 0,
    p2Progress: 0,
    p1Deaths: 0,
    p2Deaths: 0,
    p1DashReady: 1,
    p2DashReady: 1,
    p1Checkpoint: 0,
    p2Checkpoint: 0,
    totalCheckpoints: hardcore ? 0 : course.checkpoints.length,
    p1Name: selfSlot === 1 ? selfName : opponentName,
    p2Name: selfSlot === 1 ? opponentName : selfName,
    frozen: true,
    localWinnerSlot: null,
    localFinishMs: null,
  });

  // Stable refs for callbacks
  const cbRef = useRef({ onStateSend, onTrapTrigger, onBumpOpponent, onEmoteSend, onFinish });
  cbRef.current = { onStateSend, onTrapTrigger, onBumpOpponent, onEmoteSend, onFinish };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    sound.unlock();
    const initialFrozen = mode === 'online' ? roomSnapshot?.phase !== 'racing' : true;

    const engine = new RageGameEngine(canvas, {
      course,
      mode,
      selfSlot,
      selfName,
      opponentName,
      hardcore,
      frozen: initialFrozen,
      callbacks: {
        onStateSend: (s) => cbRef.current.onStateSend?.(s),
        onTrapTrigger: (id, kind) => cbRef.current.onTrapTrigger?.(id, kind),
        onBumpOpponent: (pvx, pvy, fx, fy) => cbRef.current.onBumpOpponent?.(pvx, pvy, fx, fy),
        onEmoteSend: (t) => cbRef.current.onEmoteSend?.(t),
        onFinish: (slot, ms, deaths) => {
          if (mode === 'local' || mode === 'solo') {
            setLocalWinner({ slot, ms, deaths });
          }
          cbRef.current.onFinish?.(slot, ms, deaths);
        },
        onHudUpdate: (snapshot) => setHud(snapshot),
      },
    });

    engineRef.current = engine;
    engine.start();

    onEngineReady({
      resetRace: (f) => engine.resetRace(f),
      setFrozen: (f) => engine.setFrozen(f),
      applyRemoteState: (s) => engine.applyRemoteState(s),
      applyRemoteTrap: (id, k) => engine.applyRemoteTrap(id, k),
      applyRemoteBump: (pvx, pvy, fx, fy) => engine.applyRemoteBump(pvx, pvy, fx, fy),
      showEmote: (slot, text) => engine.showEmote(slot, text),
    });

    const handleResize = () => engine.resize();
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      onEngineReady(null);
      engine.destroy();
      engineRef.current = null;
    };
  }, [course.id, mode, selfSlot, hardcore]);

  // Local/Solo countdown runner
  useEffect(() => {
    if (mode === 'online') return;
    setLocalWinner(null);
    setLocalCountdown(3);
    engineRef.current?.resetRace(true);
    sound.countdown(false);

    let step = 3;
    const timer = window.setInterval(() => {
      step -= 1;
      if (step > 0) {
        setLocalCountdown(step);
        sound.countdown(false);
      } else {
        setLocalCountdown(0);
        sound.countdown(true);
        engineRef.current?.setFrozen(false);
        window.clearInterval(timer);
      }
    }, 900);

    return () => window.clearInterval(timer);
  }, [mode, course.id, hardcore]);

  const handleLocalRestart = () => {
    setLocalWinner(null);
    setLocalCountdown(3);
    engineRef.current?.resetRace(true);
    sound.countdown(false);
    let step = 3;
    const timer = window.setInterval(() => {
      step -= 1;
      if (step > 0) {
        setLocalCountdown(step);
        sound.countdown(false);
      } else {
        setLocalCountdown(0);
        sound.countdown(true);
        engineRef.current?.setFrozen(false);
        window.clearInterval(timer);
      }
    }, 900);
    onRematch();
  };

  const activeCountdown = mode === 'online' ? countdown : localCountdown;

  const isOnlineFinished = mode === 'online' && roomSnapshot?.phase === 'finished';
  const showFinish = isOnlineFinished || localWinner !== null;

  const winnerSlot = isOnlineFinished
    ? roomSnapshot?.winnerSlot ?? null
    : localWinner?.slot ?? null;

  const selfSummary = roomSnapshot?.players.find((p) => p.slot === selfSlot);
  const oppSummary = roomSnapshot?.players.find((p) => p.slot !== selfSlot);
  const selfVotedRematch = selfSummary?.rematchVote ?? false;
  const oppVotedRematch = oppSummary?.rematchVote ?? false;

  const winnerName =
    winnerSlot === null
      ? ''
      : mode === 'online'
        ? roomSnapshot?.players.find((p) => p.slot === winnerSlot)?.name || `Joueur ${winnerSlot}`
        : winnerSlot === 1
          ? hud.p1Name
          : hud.p2Name;

  const winnerTime =
    isOnlineFinished
      ? roomSnapshot?.players.find((p) => p.slot === winnerSlot)?.finishTimeMs ?? hud.elapsedMs
      : localWinner?.ms ?? hud.elapsedMs;

  const toggleSound = () => {
    const next = sound.toggleMute();
    setMuted(next);
  };

  return (
    <div className="fixed inset-0 flex flex-col bg-[#0f131b] overflow-hidden select-none">
      {/* Unobtrusive Top Race HUD */}
      <div className="relative z-20 flex flex-wrap items-center justify-between gap-4 border-b border-white/10 bg-[#12161f]/95 px-4 py-2.5 backdrop-blur-sm">
        <div className="flex items-center gap-4 min-w-0">
          <button
            type="button"
            onClick={onLeave}
            className="inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:bg-white/10 whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Quitter
          </button>
          <div className="hidden sm:flex items-center gap-2 text-xs text-stone-400 truncate">
            <span className="font-display font-bold text-stone-100">{course.name}</span>
            <span aria-hidden="true">·</span>
            <span className={hardcore ? 'text-rose-300' : 'text-emerald-300 font-mono tabular-nums'}>
              {hardcore ? 'Sans pitié' : `CP ${hud.p1Checkpoint}/${hud.totalCheckpoints}`}
            </span>
            {mode === 'online' && roomSnapshot && (
              <>
                <span aria-hidden="true">·</span>
                <span className="font-mono text-amber-300">{roomSnapshot.code}</span>
              </>
            )}
          </div>
        </div>

        {/* Center live race progress track */}
        <div className="flex-1 max-w-xl min-w-[180px] flex flex-col gap-1">
          <div className="flex items-center justify-between text-[11px] font-mono tabular-nums">
            <span className="text-rose-300 truncate max-w-[38%]">
              J1 {hud.p1Name} · {Math.round(hud.p1Progress * 100)}% · {hud.p1Deaths}☠
            </span>
            <span className="font-bold text-stone-100">{formatClock(hud.elapsedMs)}</span>
            {mode !== 'solo' ? (
              <span className="text-emerald-300 truncate max-w-[38%]">
                {hud.p2Deaths}☠ · {Math.round(hud.p2Progress * 100)}% · J2 {hud.p2Name}
              </span>
            ) : (
              <span className="text-stone-400">Solo</span>
            )}
          </div>
          <div className="relative h-2.5 w-full rounded-full bg-white/10 overflow-hidden">
            {/* Finish checker tick */}
            <Flag className="absolute right-0.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 text-amber-300/80" />
            {/* Player 1 marker */}
            <div
              className="absolute top-1/2 h-2.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-rose-500 ring-2 ring-white transition-all duration-100"
              style={{ left: `${Math.max(2, Math.min(98, hud.p1Progress * 100))}%` }}
            />
            {/* Player 2 marker */}
            {mode !== 'solo' && (
              <div
                className="absolute top-1/2 h-2.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-emerald-400 ring-2 ring-white transition-all duration-100"
                style={{ left: `${Math.max(2, Math.min(98, hud.p2Progress * 100))}%` }}
              />
            )}
          </div>
        </div>

        {/* Right utilities */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden lg:flex items-center gap-1.5 text-xs text-stone-400 mr-1">
            <Gamepad2 className={`h-3.5 w-3.5 ${gamepads.length > 0 ? 'text-amber-400' : 'text-stone-600'}`} />
            <span className="font-mono tabular-nums">{gamepads.length}</span>
          </div>
          <div className="hidden md:flex items-center gap-1.5 text-[11px] font-mono text-stone-300">
            <Zap className="h-3.5 w-3.5 text-amber-400" />
            <div className="h-1.5 w-10 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-amber-400 transition-all duration-75"
                style={{
                  width: `${Math.round((selfSlot === 2 && mode === 'online' ? hud.p2DashReady : hud.p1DashReady) * 100)}%`,
                }}
              />
            </div>
          </div>
          {(mode === 'local' || mode === 'solo') && (
            <button
              type="button"
              onClick={handleLocalRestart}
              title="Recommencer la course"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-white/5 text-stone-200 transition-colors hover:bg-white/10"
            >
              <RotateCcw className="h-4 w-4" />
            </button>
          )}
          <button
            type="button"
            onClick={toggleSound}
            title={muted ? 'Activer le son' : 'Couper le son'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-white/10 bg-white/5 text-stone-200 transition-colors hover:bg-white/10"
          >
            {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {/* Main Canvas Stage */}
      <div className="relative flex-1 min-h-0 w-full">
        <canvas ref={canvasRef} className="block h-full w-full" />

        {/* Quick emote bar (online) */}
        {mode === 'online' && !showFinish && (
          <div className="absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-lg border border-white/10 bg-[#12161f]/80 p-1 backdrop-blur-sm">
            {RAGE_EMOTES.slice(0, 4).map((text, idx) => (
              <button
                key={text}
                type="button"
                onClick={() => engineRef.current?.triggerLocalEmote(text)}
                className="rounded-md px-2.5 py-1 text-[11px] font-display font-bold text-stone-200 transition-colors hover:bg-white/15 hover:text-amber-300 whitespace-nowrap"
              >
                <span className="mr-1 font-mono text-[10px] text-stone-500">{idx + 1}</span>
                {text}
              </button>
            ))}
          </div>
        )}

        {/* Touch Controls (shown only on coarse pointer / narrow screens) */}
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex items-end justify-between px-4 md:hidden">
          <div className="pointer-events-auto flex items-center gap-2">
            <button
              type="button"
              onPointerDown={() => (inputManager.touchState.left = true)}
              onPointerUp={() => (inputManager.touchState.left = false)}
              onPointerLeave={() => (inputManager.touchState.left = false)}
              className="flex h-12 w-12 items-center justify-center rounded-lg border border-white/15 bg-black/55 text-white active:bg-white/20"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <button
              type="button"
              onPointerDown={() => (inputManager.touchState.right = true)}
              onPointerUp={() => (inputManager.touchState.right = false)}
              onPointerLeave={() => (inputManager.touchState.right = false)}
              className="flex h-12 w-12 items-center justify-center rounded-lg border border-white/15 bg-black/55 text-white active:bg-white/20"
            >
              <ArrowRight className="h-5 w-5" />
            </button>
          </div>
          <div className="pointer-events-auto flex items-center gap-2">
            <button
              type="button"
              onPointerDown={() => (inputManager.touchState.dashQueued = true)}
              className="flex h-12 px-4 items-center justify-center rounded-lg border border-amber-400/50 bg-amber-500/30 text-xs font-display font-bold text-amber-200 active:bg-amber-500/50"
            >
              Dash
            </button>
            <button
              type="button"
              onPointerDown={() => {
                inputManager.touchState.jumpHeld = true;
                inputManager.touchState.jumpQueued = true;
              }}
              onPointerUp={() => (inputManager.touchState.jumpHeld = false)}
              onPointerLeave={() => (inputManager.touchState.jumpHeld = false)}
              className="flex h-14 px-5 items-center justify-center rounded-lg border border-rose-400/50 bg-rose-600/50 text-xs font-display font-bold text-white active:bg-rose-600/75"
            >
              Saut
            </button>
          </div>
        </div>

        {/* Countdown Overlay */}
        {activeCountdown > 0 && !showFinish && (
          <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/35">
            <div className="font-display text-8xl font-extrabold tracking-tighter text-white drop-shadow-[0_6px_24px_rgba(0,0,0,0.85)] tabular-nums">
              {activeCountdown}
            </div>
            <div className="mt-2 text-sm font-medium text-amber-300">
              Préparez-vous à rager…
            </div>
          </div>
        )}

        {/* Opponent Left Toast */}
        {opponentLeftName && !showFinish && (
          <div className="absolute left-1/2 top-4 z-30 -translate-x-1/2 rounded-lg border border-rose-500/40 bg-[#1a1316]/95 px-4 py-2 text-xs font-medium text-rose-200">
            {opponentLeftName} a quitté la partie.
          </div>
        )}

        {/* Finish / Victory Overlay */}
        {showFinish && winnerSlot !== null && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/65 p-4 backdrop-blur-sm">
            <div className="w-full max-w-md rounded-xl border border-white/15 bg-[#151a24] p-7 text-center shadow-2xl">
              <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-amber-400/15 text-amber-400">
                <Trophy className="h-6 w-6" />
              </div>
              <div className="text-xs font-medium text-stone-400">
                {mode === 'solo'
                  ? 'Parcours terminé'
                  : winnerSlot === selfSlot || mode === 'local'
                    ? 'Victoire au sommet'
                    : 'Défaite amère'}
              </div>
              <h2 className="mt-1 font-display text-3xl font-extrabold tracking-tight text-white">
                {winnerName} gagne !
              </h2>

              <div className="mt-6 grid grid-cols-2 gap-4 border-y border-white/10 py-4 text-sm">
                <div>
                  <div className="text-xs text-stone-400">Chrono</div>
                  <div className="mt-0.5 font-mono text-lg font-bold tabular-nums text-amber-300">
                    {formatClock(winnerTime)}
                  </div>
                </div>
                <div>
                  <div className="text-xs text-stone-400">
                    <span className="inline-flex items-center gap-1">
                      <Skull className="h-3 w-3" /> Morts totales
                    </span>
                  </div>
                  <div className="mt-0.5 font-mono text-lg font-bold tabular-nums text-stone-100">
                    {mode === 'solo'
                      ? hud.p1Deaths
                      : `${hud.p1Deaths} / ${hud.p2Deaths}`}
                  </div>
                </div>
              </div>

              {mode === 'online' && (
                <div className="mt-4 text-xs text-stone-400">
                  {selfVotedRematch && !oppVotedRematch
                    ? 'En attente de la revanche de votre adversaire…'
                    : oppVotedRematch && !selfVotedRematch
                      ? 'Votre adversaire veut une revanche !'
                      : 'Votez pour relancer immédiatement.'}
                </div>
              )}

              <div className="mt-6 flex items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onLeave}
                  className="rounded-lg border border-white/15 bg-white/5 px-5 py-2.5 text-sm font-medium text-stone-200 transition-colors hover:bg-white/10 whitespace-nowrap"
                >
                  Menu
                </button>
                <button
                  type="button"
                  onClick={mode === 'online' ? onRematch : handleLocalRestart}
                  disabled={mode === 'online' && selfVotedRematch}
                  className="rounded-lg bg-rose-600 px-6 py-2.5 text-sm font-display font-bold text-white transition-colors hover:bg-rose-500 disabled:opacity-50 whitespace-nowrap"
                >
                  {mode === 'online' && selfVotedRematch ? 'Prêt…' : 'Rejouer'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
