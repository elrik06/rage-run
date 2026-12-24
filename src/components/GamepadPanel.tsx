import { Gamepad2, Keyboard, Vibrate } from 'lucide-react';
import { inputManager, type ConnectedGamepadInfo } from '../game/input';

interface GamepadPanelProps {
  gamepads: ConnectedGamepadInfo[];
  compact?: boolean;
}

export function GamepadPanel({ gamepads, compact = false }: GamepadPanelProps) {
  return (
    <div className={compact ? 'space-y-4' : 'space-y-6'}>
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-3">
        <div className="flex items-center gap-2.5">
          <Gamepad2 className="h-5 w-5 text-amber-400 shrink-0" />
          <h3 className="font-display text-base font-bold tracking-tight text-stone-100">
            Manettes détectées
          </h3>
        </div>
        <span className="text-xs font-mono tabular-nums text-stone-400">
          {gamepads.length === 0
            ? 'Aucune · branchez et appuyez sur un bouton'
            : `${gamepads.length} connectée${gamepads.length > 1 ? 's' : ''}`}
        </span>
      </div>

      {gamepads.length > 0 ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {gamepads.map((pad, idx) => (
            <div
              key={pad.index}
              className="flex flex-col justify-between gap-3 rounded-lg border border-white/10 bg-white/[0.04] p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs text-stone-400">
                    Slot {idx + 1} · {idx === 0 ? 'Joueur 1' : 'Joueur 2'}
                  </div>
                  <div className="truncate font-display text-sm font-bold text-stone-100">
                    {pad.shortName}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => inputManager.rumble(pad.index, 0.7, 0.4, 180)}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 whitespace-nowrap"
                >
                  <Vibrate className="h-3.5 w-3.5" />
                  Tester
                </button>
              </div>

              {/* Live input preview */}
              <div className="flex items-center justify-between gap-3 pt-1 text-xs text-stone-300">
                <div className="flex items-center gap-2">
                  <span className="text-stone-400">Stick</span>
                  <div className="relative h-5 w-12 rounded-sm border border-white/15 bg-black/40">
                    <span
                      className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-amber-400 transition-transform duration-75"
                      style={{
                        left: `${50 + Math.max(-1, Math.min(1, pad.axesX)) * 36}%`,
                      }}
                    />
                  </div>
                </div>
                <div className="flex items-center gap-2 font-mono text-[11px]">
                  <span
                    className={
                      pad.jumpPressed ? 'font-bold text-emerald-400' : 'text-stone-500'
                    }
                  >
                    A
                  </span>
                  <span aria-hidden="true" className="text-stone-600">
                    /
                  </span>
                  <span
                    className={
                      pad.dashPressed ? 'font-bold text-rose-400' : 'text-stone-500'
                    }
                  >
                    X
                  </span>
                  <span aria-hidden="true" className="text-stone-600">
                    /
                  </span>
                  <span
                    className={
                      pad.respawnPressed ? 'font-bold text-amber-300' : 'text-stone-500'
                    }
                  >
                    Y
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm leading-relaxed text-stone-400">
          Compatible Xbox, PlayStation (DualShock / DualSense), Switch Pro et USB. Branchez votre manette puis appuyez sur n’importe quel bouton pour l’activer instantanément.
        </p>
      )}

      <div className="grid gap-6 border-t border-white/10 pt-5 sm:grid-cols-2">
        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-stone-200">
            <Gamepad2 className="h-3.5 w-3.5 text-amber-400" />
            Commandes manette
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
            <dt className="font-mono text-stone-300">Stick / D-Pad</dt>
            <dd className="text-stone-400">Courir</dd>
            <dt className="font-mono text-stone-300">A / Croix</dt>
            <dd className="text-stone-400">Sauter et double saut en l’air</dd>
            <dt className="font-mono text-stone-300">X / Carré / RB</dt>
            <dd className="text-stone-400">Dash et pousser l’adversaire</dd>
            <dt className="font-mono text-stone-300">Y / LB</dt>
            <dd className="text-stone-400">Retour instantané au checkpoint</dd>
            <dt className="font-mono text-stone-300">Haut / Bas</dt>
            <dd className="text-stone-400">Émote rapide en course</dd>
          </dl>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-2 text-xs font-semibold text-stone-200">
            <Keyboard className="h-3.5 w-3.5 text-stone-300" />
            Commandes clavier
          </div>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
            <dt className="font-mono text-stone-300">J1 (ou solo)</dt>
            <dd className="text-stone-400">Q/D ou A/D · Espace · Shift · R</dd>
            <dt className="font-mono text-stone-300">J2 (local)</dt>
            <dd className="text-stone-400">Flèches · Entrée / M · Suppr</dd>
            <dt className="font-mono text-stone-300">Émotes</dt>
            <dd className="text-stone-400">Touches 1 à 4</dd>
          </dl>
        </div>
      </div>
    </div>
  );
}
