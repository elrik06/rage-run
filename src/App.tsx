import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Gamepad2,
  Play,
  Swords,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  COURSES,
  getCourseById,
  type RoomSnapshot,
  type ServerMessage,
} from '../shared/gameData';
import { GamepadPanel } from './components/GamepadPanel';
import { RaceView, type RaceControllerHandle } from './components/RaceView';
import { sound } from './game/audio';
import { inputManager, type ConnectedGamepadInfo } from './game/input';
import { mpClient, type NetworkTransport } from './game/network';

import backdropUrl from './assets/images/rage_canyon_backdrop_1798056052766.jpg';

type ScreenMode = 'menu' | 'lobby' | 'race';
type PlayTab = 'online' | 'local' | 'solo';

const BACKDROP_URL = backdropUrl;

export default function App() {
  const [screen, setScreen] = useState<ScreenMode>('menu');
  const [tab, setTab] = useState<PlayTab>('online');
  const [playerName, setPlayerName] = useState(() => {
    try {
      return localStorage.getItem('ragerun_name') || '';
    } catch {
      return '';
    }
  });
  const [p2LocalName, setP2LocalName] = useState('Joueur 2');
  const [joinCode, setJoinCode] = useState(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('room') || '').toUpperCase().slice(0, 6);
  });
  const [selectedCourseId, setSelectedCourseId] = useState<string>(COURSES[0].id);
  const [hardcore, setHardcore] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [opponentLeftName, setOpponentLeftName] = useState<string | null>(null);

  const [wsStatus, setWsStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const [netTransport, setNetTransport] = useState<NetworkTransport>('detecting');
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [roomSnapshot, setRoomSnapshot] = useState<RoomSnapshot | null>(null);
  const [selfSlot, setSelfSlot] = useState<1 | 2>(1);
  const [onlineCountdown, setOnlineCountdown] = useState(0);
  const [activeMode, setActiveMode] = useState<'online' | 'local' | 'solo'>('online');

  const [gamepads, setGamepads] = useState<ConnectedGamepadInfo[]>([]);
  const raceHandleRef = useRef<RaceControllerHandle | null>(null);
  const controlsSectionRef = useRef<HTMLDivElement | null>(null);
  const coursesSectionRef = useRef<HTMLDivElement | null>(null);

  // Persist nickname
  useEffect(() => {
    try {
      if (playerName.trim()) localStorage.setItem('ragerun_name', playerName.trim());
    } catch {
      // ignore storage errors
    }
  }, [playerName]);

  // Live Gamepad polling even in Menu / Lobby
  useEffect(() => {
    inputManager.attach();
    const unsub = inputManager.subscribePads((pads) => setGamepads(pads));
    const interval = window.setInterval(() => {
      inputManager.emitPadUpdate();
    }, 150);
    return () => {
      unsub();
      window.clearInterval(interval);
    };
  }, []);

  // WebSocket / P2P lifecycle & message routing
  useEffect(() => {
    const unsubStatus = mpClient.subscribeStatus(setWsStatus);
    const unsubTransport = mpClient.subscribeTransport(setNetTransport);
    const unsubMsg = mpClient.subscribe((msg: ServerMessage) => {
      switch (msg.type) {
        case 'room:joined':
          setOnlineBusy(false);
          setErrorMsg(null);
          setOpponentLeftName(null);
          setSelfSlot(msg.selfSlot);
          setRoomSnapshot(msg.snapshot);
          setSelectedCourseId(msg.snapshot.courseId);
          setHardcore(msg.snapshot.hardcore);
          setActiveMode('online');
          setScreen('lobby');
          break;
        case 'room:update':
          setRoomSnapshot(msg.snapshot);
          setSelectedCourseId(msg.snapshot.courseId);
          setHardcore(msg.snapshot.hardcore);
          if (msg.snapshot.phase === 'lobby' && msg.snapshot.players.length < 2) {
            setOnlineCountdown(0);
          }
          break;
        case 'room:error':
          setOnlineBusy(false);
          setErrorMsg(msg.message);
          break;
        case 'race:countdown':
          setOpponentLeftName(null);
          setOnlineCountdown(msg.seconds);
          sound.countdown(false);
          setActiveMode('online');
          setScreen('race');
          raceHandleRef.current?.resetRace(true);
          break;
        case 'race:start':
          setOnlineCountdown(0);
          sound.countdown(true);
          setScreen('race');
          raceHandleRef.current?.setFrozen(false);
          break;
        case 'race:finish':
          setRoomSnapshot(msg.snapshot);
          break;
        case 'opponent:state':
          raceHandleRef.current?.applyRemoteState(msg.state);
          break;
        case 'opponent:trap':
          raceHandleRef.current?.applyRemoteTrap(msg.trapId, msg.kind);
          break;
        case 'opponent:bump':
          raceHandleRef.current?.applyRemoteBump(msg.pushVx, msg.pushVy, msg.fromX, msg.fromY);
          break;
        case 'opponent:emote':
          raceHandleRef.current?.showEmote(msg.slot, msg.text);
          break;
        case 'opponent:left':
          setOpponentLeftName(msg.name);
          setOnlineCountdown(0);
          break;
      }
    });

    mpClient.connect();

    return () => {
      unsubStatus();
      unsubTransport();
      unsubMsg();
    };
  }, []);

  const safeName = playerName.trim() || 'Runner';
  const activeCourse = getCourseById(
    activeMode === 'online' && roomSnapshot ? roomSnapshot.courseId : selectedCourseId,
  );

  const handleCreateRoom = () => {
    sound.unlock();
    setErrorMsg(null);
    setOnlineBusy(true);
    mpClient.send({
      type: 'room:create',
      name: safeName,
      courseId: selectedCourseId,
      hardcore,
    });
  };

  const handleJoinRoom = () => {
    sound.unlock();
    const cleaned = joinCode.trim().toUpperCase();
    if (cleaned.length < 3) {
      setErrorMsg('Entrez le code à 4 caractères du salon.');
      return;
    }
    setErrorMsg(null);
    setOnlineBusy(true);
    mpClient.send({
      type: 'room:join',
      code: cleaned,
      name: safeName,
    });
  };

  const handleQuickMatch = () => {
    sound.unlock();
    setErrorMsg(null);
    setOnlineBusy(true);
    if (netTransport === 'p2p') {
      mpClient.send({
        type: 'room:create',
        name: safeName,
        courseId: selectedCourseId,
        hardcore,
      });
      return;
    }
    mpClient.send({ type: 'room:quick', name: safeName });
  };

  const handleStartLocal = () => {
    sound.unlock();
    setOpponentLeftName(null);
    setSelfSlot(1);
    setActiveMode('local');
    setScreen('race');
  };

  const handleStartSolo = () => {
    sound.unlock();
    setOpponentLeftName(null);
    setSelfSlot(1);
    setActiveMode('solo');
    setScreen('race');
  };

  const handleLeave = () => {
    if (activeMode === 'online') {
      mpClient.send({ type: 'room:leave' });
    }
    setRoomSnapshot(null);
    setOnlineCountdown(0);
    setOpponentLeftName(null);
    setScreen('menu');
  };

  const handleCopyInvite = () => {
    if (!roomSnapshot) return;
    const url = `${window.location.origin}${window.location.pathname}?room=${roomSnapshot.code}`;
    navigator.clipboard?.writeText(url).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  // ACTIVE RACE VIEW
  if (screen === 'race') {
    const oppName =
      activeMode === 'online'
        ? roomSnapshot?.players.find((p) => p.slot !== selfSlot)?.name || 'Adversaire'
        : activeMode === 'local'
          ? p2LocalName.trim() || 'Joueur 2'
          : '';

    return (
      <RaceView
        course={activeCourse}
        mode={activeMode}
        selfSlot={selfSlot}
        selfName={safeName}
        opponentName={oppName}
        hardcore={activeMode === 'online' && roomSnapshot ? roomSnapshot.hardcore : hardcore}
        countdown={onlineCountdown}
        roomSnapshot={roomSnapshot}
        gamepads={gamepads}
        opponentLeftName={opponentLeftName}
        onEngineReady={(handle) => {
          raceHandleRef.current = handle;
        }}
        onStateSend={(state) => {
          if (activeMode === 'online') {
            mpClient.send({ type: 'player:state', ...state });
          }
        }}
        onTrapTrigger={(trapId, kind) => {
          if (activeMode === 'online') {
            mpClient.send({ type: 'player:trap', trapId, kind });
          }
        }}
        onBumpOpponent={(pushVx, pushVy, fromX, fromY) => {
          if (activeMode === 'online') {
            mpClient.send({ type: 'player:bump', pushVx, pushVy, fromX, fromY });
          }
        }}
        onEmoteSend={(text) => {
          if (activeMode === 'online') {
            mpClient.send({ type: 'player:emote', text });
          }
        }}
        onFinish={(_slot, elapsedMs, deaths) => {
          if (activeMode === 'online') {
            mpClient.send({ type: 'player:finish', clientElapsedMs: elapsedMs, deaths });
          }
        }}
        onRematch={() => {
          if (activeMode === 'online') {
            mpClient.send({ type: 'room:rematch' });
          }
        }}
        onLeave={handleLeave}
      />
    );
  }

  // ONLINE LOBBY VIEW
  if (screen === 'lobby' && roomSnapshot) {
    const me = roomSnapshot.players.find((p) => p.slot === selfSlot);
    const other = roomSnapshot.players.find((p) => p.slot !== selfSlot);
    const isHost = selfSlot === 1;

    return (
      <div className="relative min-h-screen overflow-hidden bg-[#12161f]">
        <img
          src={BACKDROP_URL}
          alt=""
          referrerPolicy="no-referrer"
          className="fixed inset-0 h-full w-full object-cover opacity-35"
        />
        <div className="fixed inset-0 bg-gradient-to-b from-[#12161f]/80 via-[#12161f]/75 to-[#12161f]" />

        <div className="relative z-10 mx-auto max-w-5xl px-6 py-8">
          <header className="flex items-center justify-between gap-8 border-b border-white/10 pb-5">
            <span className="font-display text-xl font-extrabold tracking-tight text-white whitespace-nowrap shrink-0">
              RAGE RUN
            </span>
            <nav className="hidden md:flex items-center gap-6 text-sm text-stone-300">
              <span className="whitespace-nowrap shrink-0">Salon en ligne</span>
              <span aria-hidden="true" className="text-stone-600">·</span>
              <span className="font-mono text-amber-300 whitespace-nowrap shrink-0">{roomSnapshot.code}</span>
            </nav>
            <button
              type="button"
              onClick={handleLeave}
              className="rounded-lg border border-white/15 bg-white/5 px-4 py-2 text-xs font-medium text-stone-200 transition-colors hover:bg-white/10 whitespace-nowrap shrink-0"
            >
              Quitter le salon
            </button>
          </header>

          <main className="mt-10 grid gap-8 lg:grid-cols-[1.3fr_1fr] items-start">
            <section className="space-y-8 rounded-xl border border-white/10 bg-[#151a24]/90 p-7 backdrop-blur-md">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-5">
                <div>
                  <div className="text-xs text-stone-400">Code du salon</div>
                  <div className="mt-1 flex items-center gap-3">
                    <span className="font-mono text-4xl font-bold tracking-widest text-amber-300 tabular-nums">
                      {roomSnapshot.code}
                    </span>
                    <button
                      type="button"
                      onClick={handleCopyInvite}
                      className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-stone-200 transition-colors hover:bg-white/10 whitespace-nowrap"
                    >
                      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? 'Lien copié' : 'Copier le lien'}
                    </button>
                  </div>
                </div>
                <div className="text-right text-xs text-stone-400">
                  <div>{roomSnapshot.players.length}/2 joueurs connectés</div>
                  <div className="mt-1 text-stone-500">Partagez le code ou le lien</div>
                </div>
              </div>

              {/* Players Grid */}
              <div className="grid gap-4 sm:grid-cols-2">
                {[1, 2].map((slotNum) => {
                  const p = roomSnapshot.players.find((pl) => pl.slot === slotNum);
                  const isMe = slotNum === selfSlot;
                  return (
                    <div
                      key={slotNum}
                      className={`rounded-lg border p-5 ${
                        p
                          ? slotNum === 1
                            ? 'border-rose-500/35 bg-rose-950/20'
                            : 'border-emerald-500/35 bg-emerald-950/20'
                          : 'border-dashed border-white/15 bg-white/[0.02]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className={slotNum === 1 ? 'font-bold text-rose-300' : 'font-bold text-emerald-300'}>
                          Joueur {slotNum} {isMe ? '(Vous)' : ''}
                        </span>
                        <span className={p?.ready ? 'font-semibold text-emerald-300' : 'text-stone-400'}>
                          {p ? (p.ready ? 'Prêt' : 'En attente') : 'Libre'}
                        </span>
                      </div>
                      <div className="mt-2 font-display text-xl font-bold text-white truncate">
                        {p ? p.name : 'En attente d’un rival…'}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Course Selection (synced across room!) */}
              <div className="space-y-3 border-t border-white/10 pt-5">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-display text-sm font-bold text-stone-100">
                    Parcours sélectionné
                  </h3>
                  {!isHost && (
                    <span className="text-xs text-stone-400">Modifiable par le Joueur 1</span>
                  )}
                </div>
                <div className="grid gap-2.5 sm:grid-cols-3">
                  {COURSES.map((c) => {
                    const active = roomSnapshot.courseId === c.id;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        disabled={!isHost}
                        onClick={() =>
                          mpClient.send({
                            type: 'room:config',
                            courseId: c.id,
                            hardcore: roomSnapshot.hardcore,
                          })
                        }
                        className={`rounded-lg border p-3 text-left transition-colors disabled:cursor-default ${
                          active
                            ? 'border-amber-400/70 bg-amber-500/15 text-white'
                            : 'border-white/10 bg-white/[0.03] text-stone-300 hover:bg-white/[0.06]'
                        }`}
                      >
                        <div className="font-display text-sm font-bold">{c.name}</div>
                        <div className="mt-0.5 text-[11px] text-stone-400">{c.difficulty}</div>
                      </button>
                    );
                  })}
                </div>

                <label className="flex items-center gap-3 pt-2 text-sm text-stone-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={roomSnapshot.hardcore}
                    disabled={!isHost}
                    onChange={(e) =>
                      mpClient.send({
                        type: 'room:config',
                        courseId: roomSnapshot.courseId,
                        hardcore: e.target.checked,
                      })
                    }
                    className="h-4 w-4 rounded accent-rose-600"
                  />
                  <span>Mode Sans pitié (aucun checkpoint)</span>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/10 pt-5">
                <div className="text-xs text-stone-400">
                  {!other
                    ? 'La partie démarre dès que les 2 joueurs cliquent sur Prêt.'
                    : me?.ready && !other.ready
                      ? `En attente de ${other.name}…`
                      : 'Les deux joueurs sont là !'}
                </div>
                <button
                  type="button"
                  onClick={() => mpClient.send({ type: 'room:ready', ready: !me?.ready })}
                  className={`rounded-lg px-7 py-3 font-display text-sm font-bold transition-colors whitespace-nowrap ${
                    me?.ready
                      ? 'border border-white/15 bg-white/10 text-stone-100 hover:bg-white/15'
                      : 'bg-rose-600 text-white hover:bg-rose-500'
                  }`}
                >
                  {me?.ready ? 'Annuler Prêt' : 'Je suis prêt'}
                </button>
              </div>
            </section>

            <aside className="rounded-xl border border-white/10 bg-[#151a24]/90 p-6 backdrop-blur-md">
              <GamepadPanel gamepads={gamepads} compact />
            </aside>
          </main>
        </div>
      </div>
    );
  }

  // MAIN MENU / TITLE SCREEN
  return (
    <div className="relative min-h-screen bg-[#12161f] text-stone-100 overflow-x-hidden">
      {/* Generated Industrial Canyon Backdrop */}
      <img
        src={BACKDROP_URL}
        alt="Arène de parkour industriel au coucher du soleil"
        referrerPolicy="no-referrer"
        className="fixed inset-0 h-full w-full object-cover object-center opacity-50"
      />
      <div className="fixed inset-0 bg-gradient-to-b from-[#12161f]/70 via-[#12161f]/65 to-[#12161f]" />

      <div className="relative z-10 mx-auto max-w-6xl px-6 pb-20">
        {/* Strict 3-zone Top Bar Contract */}
        <header className="flex items-center justify-between gap-8 border-b border-white/10 py-5">
          <a
            href="#top"
            className="font-display text-xl font-extrabold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            RAGE RUN
          </a>
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-stone-300">
            <button
              type="button"
              onClick={() => coursesSectionRef.current?.scrollIntoView({ behavior: 'smooth' })}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Parcours
            </button>
            <button
              type="button"
              onClick={() => controlsSectionRef.current?.scrollIntoView({ behavior: 'smooth' })}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Manettes
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('local');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Duel local
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('solo');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Solo
            </button>
          </nav>
          <button
            type="button"
            onClick={handleQuickMatch}
            className="rounded-lg bg-rose-600 px-4 py-2 text-xs font-display font-bold text-white transition-colors hover:bg-rose-500 whitespace-nowrap shrink-0"
          >
            Match rapide
          </button>
        </header>

        {/* Hero Split */}
        <section
          id="top"
          className="mt-12 grid gap-10 lg:grid-cols-[1.15fr_1fr] items-stretch"
        >
          <div className="flex flex-col justify-center">
            <div className="flex flex-wrap items-center gap-2 text-xs text-stone-300">
              <span>Duel 1v1 en ligne</span>
              <span aria-hidden="true">·</span>
              <span>Manette & Clavier</span>
              <span aria-hidden="true">·</span>
              <span>{gamepads.length > 0 ? `${gamepads.length} manette connectée` : 'Prêt pour manette'}</span>
            </div>

            <h1 className="mt-4 font-display text-[clamp(2.5rem,5vw,4.25rem)] font-extrabold leading-[1.03] tracking-tight text-white [text-wrap:balance]">
              Premier arrivé. Tout le reste est piège.
            </h1>

            <p className="mt-5 max-w-xl text-base leading-relaxed text-stone-300">
              Affrontez un adversaire en temps réel sur des parcours 2D impitoyables. Sautez, évitez les piques cachées, poussez votre rival dans le vide et méfiez-vous des fausses lignes d’arrivée.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-6 text-xs text-stone-300 border-t border-white/10 pt-6">
              <div className="flex items-center gap-2">
                {wsStatus === 'connected' ? (
                  <Wifi className="h-4 w-4 text-emerald-400" />
                ) : (
                  <WifiOff className="h-4 w-4 text-stone-500" />
                )}
                <span>
                  {wsStatus === 'connected'
                    ? netTransport === 'p2p'
                      ? 'En ligne prêt (P2P direct)'
                      : 'Serveur en ligne prêt'
                    : wsStatus === 'connecting'
                      ? 'Connexion en cours…'
                      : 'Reconnexion…'}
                </span>
              </div>
              <span aria-hidden="true" className="text-stone-600">·</span>
              <div className="flex items-center gap-2">
                <Gamepad2 className={`h-4 w-4 ${gamepads.length > 0 ? 'text-amber-400' : 'text-stone-400'}`} />
                <span>
                  {gamepads.length > 0
                    ? gamepads.map((g) => g.shortName).join(', ')
                    : 'Branchez une manette Xbox / PS / Switch'}
                </span>
              </div>
            </div>
          </div>

          {/* Primary Play Console Card */}
          <div className="flex flex-col justify-between rounded-xl border border-white/12 bg-[#151a24]/92 p-7 shadow-2xl backdrop-blur-md">
            <div>
              {/* Segmented interactive mode tabs */}
              <div className="grid grid-cols-3 gap-1 rounded-lg bg-black/35 p-1">
                <button
                  type="button"
                  onClick={() => {
                    setTab('online');
                    setErrorMsg(null);
                  }}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-display font-bold transition-colors whitespace-nowrap ${
                    tab === 'online'
                      ? 'bg-rose-600 text-white'
                      : 'text-stone-300 hover:text-white'
                  }`}
                >
                  <Swords className="h-3.5 w-3.5" />
                  En ligne
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab('local');
                    setErrorMsg(null);
                  }}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-display font-bold transition-colors whitespace-nowrap ${
                    tab === 'local'
                      ? 'bg-rose-600 text-white'
                      : 'text-stone-300 hover:text-white'
                  }`}
                >
                  <Users className="h-3.5 w-3.5" />
                  Local 2J
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTab('solo');
                    setErrorMsg(null);
                  }}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-md py-2 text-xs font-display font-bold transition-colors whitespace-nowrap ${
                    tab === 'solo'
                      ? 'bg-rose-600 text-white'
                      : 'text-stone-300 hover:text-white'
                  }`}
                >
                  <Play className="h-3.5 w-3.5" />
                  Solo
                </button>
              </div>

              <div className="mt-6 space-y-4">
                <div>
                  <label htmlFor="playerName" className="block text-xs font-medium text-stone-300">
                    {tab === 'local' ? 'Pseudo Joueur 1' : 'Votre pseudo'}
                  </label>
                  <input
                    id="playerName"
                    type="text"
                    maxLength={16}
                    value={playerName}
                    onChange={(e) => setPlayerName(e.target.value)}
                    placeholder="Ex. Kaito, Alex..."
                    className="mt-1.5 w-full rounded-lg border border-white/15 bg-black/35 px-3.5 py-2.5 text-sm text-white placeholder:text-stone-500 focus:border-amber-400 focus:outline-none"
                  />
                </div>

                {tab === 'local' && (
                  <div>
                    <label htmlFor="p2Name" className="block text-xs font-medium text-stone-300">
                      Pseudo Joueur 2
                    </label>
                    <input
                      id="p2Name"
                      type="text"
                      maxLength={16}
                      value={p2LocalName}
                      onChange={(e) => setP2LocalName(e.target.value)}
                      placeholder="Joueur 2"
                      className="mt-1.5 w-full rounded-lg border border-white/15 bg-black/35 px-3.5 py-2.5 text-sm text-white placeholder:text-stone-500 focus:border-amber-400 focus:outline-none"
                    />
                  </div>
                )}

                {tab === 'online' && (
                  <>
                    <div className="grid gap-2.5 sm:grid-cols-2 pt-1">
                      <button
                        type="button"
                        disabled={onlineBusy}
                        onClick={handleCreateRoom}
                        className="rounded-lg bg-rose-600 px-4 py-2.5 font-display text-sm font-bold text-white transition-colors hover:bg-rose-500 disabled:opacity-60 whitespace-nowrap"
                      >
                        {onlineBusy ? 'Connexion…' : 'Créer un salon'}
                      </button>
                      <button
                        type="button"
                        disabled={onlineBusy}
                        onClick={handleQuickMatch}
                        className="rounded-lg border border-amber-400/50 bg-amber-500/15 px-4 py-2.5 font-display text-sm font-bold text-amber-200 transition-colors hover:bg-amber-500/25 disabled:opacity-60 whitespace-nowrap"
                      >
                        {netTransport === 'p2p' ? 'Salon instantané' : 'Match rapide'}
                      </button>
                    </div>

                    <div className="relative flex items-center py-1">
                      <div className="flex-1 border-t border-white/10" />
                      <span className="px-3 text-xs text-stone-500">ou rejoindre avec un code</span>
                      <div className="flex-1 border-t border-white/10" />
                    </div>

                    <div className="flex gap-2">
                      <input
                        type="text"
                        maxLength={6}
                        value={joinCode}
                        onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleJoinRoom();
                        }}
                        placeholder="CODE (ex. R4G3)"
                        className="flex-1 rounded-lg border border-white/15 bg-black/35 px-3.5 py-2.5 font-mono text-sm uppercase tracking-widest text-white placeholder:text-stone-500 placeholder:normal-case placeholder:tracking-normal focus:border-amber-400 focus:outline-none"
                      />
                      <button
                        type="button"
                        disabled={onlineBusy}
                        onClick={handleJoinRoom}
                        className="rounded-lg border border-white/15 bg-white/10 px-5 py-2.5 font-display text-sm font-bold text-white transition-colors hover:bg-white/15 disabled:opacity-60 whitespace-nowrap"
                      >
                        Rejoindre
                      </button>
                    </div>
                  </>
                )}

                {tab === 'local' && (
                  <div className="space-y-3 pt-1">
                    <p className="text-xs leading-relaxed text-stone-400">
                      Écran scindé horizontal. Jouez avec deux manettes, une manette + un clavier, ou deux côtés du clavier (Q/D/Espace contre Flèches/Entrée).
                    </p>
                    <button
                      type="button"
                      onClick={handleStartLocal}
                      className="w-full rounded-lg bg-rose-600 px-5 py-3 font-display text-sm font-bold text-white transition-colors hover:bg-rose-500"
                    >
                      Lancer le duel local
                    </button>
                  </div>
                )}

                {tab === 'solo' && (
                  <div className="space-y-3 pt-1">
                    <p className="text-xs leading-relaxed text-stone-400">
                      Mémorisez les pièges traîtres, perfectionnez vos sauts et vos dashs avant d’affronter votre prochain adversaire.
                    </p>
                    <button
                      type="button"
                      onClick={handleStartSolo}
                      className="w-full rounded-lg bg-rose-600 px-5 py-3 font-display text-sm font-bold text-white transition-colors hover:bg-rose-500"
                    >
                      Démarrer l’entraînement
                    </button>
                  </div>
                )}

                {errorMsg && (
                  <p className="rounded-lg border border-rose-500/40 bg-rose-950/50 px-3 py-2 text-xs text-rose-200">
                    {errorMsg}
                  </p>
                )}
              </div>
            </div>

            <label className="mt-6 flex items-center justify-between gap-3 border-t border-white/10 pt-4 text-xs text-stone-300 cursor-pointer">
              <span>Mode Sans pitié (retour au départ à chaque mort)</span>
              <input
                type="checkbox"
                checked={hardcore}
                onChange={(e) => setHardcore(e.target.checked)}
                className="h-4 w-4 rounded accent-rose-600"
              />
            </label>
          </div>
        </section>

        {/* Course Selector Section */}
        <section ref={coursesSectionRef} className="mt-16 space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4 border-b border-white/10 pb-3">
            <div>
              <h2 className="font-display text-2xl font-bold tracking-tight text-white">
                Choisir un parcours
              </h2>
              <p className="mt-1 text-sm text-stone-400">
                Trois courses remplies de pièges sadiques, piques cachées et fausses lignes d’arrivée.
              </p>
            </div>
            <span className="text-xs text-stone-400">
              Sélection : <strong className="text-amber-300">{getCourseById(selectedCourseId).name}</strong>
            </span>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            {COURSES.map((c, idx) => {
              const selected = c.id === selectedCourseId;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedCourseId(c.id)}
                  className={`flex flex-col justify-between rounded-xl border p-6 text-left transition-colors ${
                    selected
                      ? 'border-amber-400/70 bg-amber-500/10'
                      : 'border-white/10 bg-[#151a24]/80 hover:border-white/25 hover:bg-[#1a202d]/90'
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 text-xs text-stone-400">
                      <span className="font-mono">0{idx + 1}</span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          c.difficulty === 'Inhumain'
                            ? 'text-rose-400 font-medium'
                            : c.difficulty === 'Brutal'
                              ? 'text-amber-300 font-medium'
                              : 'text-emerald-300 font-medium'
                        }
                      >
                        {c.difficulty}
                      </span>
                    </div>
                    <h3 className="mt-3 font-display text-xl font-bold text-white">
                      {c.name}
                    </h3>
                    <p className="mt-2 text-sm leading-relaxed text-stone-400">
                      {c.subtitle}
                    </p>
                  </div>
                  <div className="mt-5 flex items-center justify-between text-xs font-medium">
                    <span className="font-mono tabular-nums text-stone-500">
                      {Math.round(c.lengthPx / 100)} m · {c.hazards.length} pièges
                    </span>
                    <span className={selected ? 'text-amber-300' : 'text-stone-400'}>
                      {selected ? 'Sélectionné' : 'Choisir'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {/* Gamepad & Controls Reference Section */}
        <section
          ref={controlsSectionRef}
          className="mt-12 rounded-xl border border-white/10 bg-[#151a24]/88 p-7 backdrop-blur-md"
        >
          <GamepadPanel gamepads={gamepads} />
        </section>
      </div>
    </div>
  );
}
