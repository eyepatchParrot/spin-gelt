import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, QrCode, RotateCcw, Trophy, Volume2, VolumeX } from 'lucide-react';
import { WoodSpinAudioEngine } from './audio/woodAudio';
import { DreidelViewport } from './components/DreidelViewport';
import { LobbyOverlay } from './components/LobbyOverlay';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { QRScannerModal } from './components/QRScannerModal';
import { RulesModal } from './components/RulesModal';
import { createInitialLobbyState, resolveSpinOutcome, startMatchState } from './game/rules';
import { HostPeerSlot, P2PGuestSession, P2PHostSession } from './p2p/qrWebRtc';
import { DREIDEL_LETTERS, DreidelLetter, GameState, P2PMessage, SpinLaunchPayload } from './types/game';

function getOrCreatePlayerId(): string {
  const key = 'dreidel_peer_id';
  const existing = window.sessionStorage.getItem(key);
  if (existing) return existing;
  const created = `p_${Math.random().toString(36).slice(2, 9)}`;
  window.sessionStorage.setItem(key, created);
  return created;
}

export default function App() {
  const localPlayerId = useMemo(() => getOrCreatePlayerId(), []);
  const audioEngine = useMemo(() => new WoodSpinAudioEngine(), []);

  const [playerName, setPlayerName] = useState(() => {
    return window.localStorage.getItem('dreidel_player_name') || '';
  });
  const [role, setRole] = useState<'none' | 'host' | 'guest'>('none');
  const [gameState, setGameState] = useState<GameState>(() =>
    createInitialLobbyState(localPlayerId, 'Player', 10)
  );
  const gameStateRef = useRef(gameState);
  gameStateRef.current = gameState;

  const [hostSlots, setHostSlots] = useState<HostPeerSlot[]>([]);
  const [guestAnswerCode, setGuestAnswerCode] = useState<string | null>(null);
  const [guestHostName, setGuestHostName] = useState('Host');
  const [guestStatus, setGuestStatus] = useState<'idle' | 'connecting' | 'connected' | 'disconnected'>('idle');
  const [showJoinScanner, setShowJoinScanner] = useState(false);
  const [pairingError, setPairingError] = useState<string | null>(null);
  const [showRules, setShowRules] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [resetSignal, setResetSignal] = useState(0);

  const hostSessionRef = useRef<P2PHostSession | null>(null);
  const guestSessionRef = useRef<P2PGuestSession | null>(null);

  // Cleanup WebRTC & audio on unmount
  useEffect(() => {
    return () => {
      hostSessionRef.current?.dispose();
      guestSessionRef.current?.dispose();
      audioEngine.dispose();
    };
  }, [audioEngine]);

  const updateName = (name: string) => {
    setPlayerName(name);
    window.localStorage.setItem('dreidel_player_name', name);
  };

  const broadcastHostState = useCallback((nextState: GameState) => {
    setGameState(nextState);
    gameStateRef.current = nextState;
    hostSessionRef.current?.broadcast({ type: 'STATE_SYNC', state: nextState });
  }, []);

  // Handle incoming messages on Host
  const handleHostMessage = useCallback(
    (peerId: string, msg: P2PMessage) => {
      const current = gameStateRef.current;

      if (msg.type === 'HELLO') {
        const exists = current.players.some((p) => p.id === msg.playerId);
        const nextPlayers = exists
          ? current.players.map((p) =>
              p.id === msg.playerId ? { ...p, name: msg.name, isConnected: true } : p
            )
          : [
              ...current.players,
              {
                id: msg.playerId,
                name: msg.name,
                gelt: current.startingGelt,
                isHost: false,
                isConnected: true,
                isEliminated: false,
              },
            ];
        broadcastHostState({ ...current, players: nextPlayers });
        return;
      }

      if (msg.type === 'SPIN_REQUEST') {
        if (current.phase !== 'awaiting_spin') return;
        const activePlayer = current.players[current.activePlayerIndex];
        if (!activePlayer || activePlayer.id !== peerId) return;

        const launch: SpinLaunchPayload = {
          ...msg.launch,
          playerId: peerId,
        };
        const spinningState: GameState = {
          ...current,
          phase: 'spinning',
          activeSpin: launch,
        };
        setGameState(spinningState);
        gameStateRef.current = spinningState;
        hostSessionRef.current?.broadcast({
          type: 'SPIN_LAUNCH',
          launch,
          state: spinningState,
        });
      }
    },
    [broadcastHostState]
  );

  // Handle Host peer connection changes
  const handleHostSlotsChange = useCallback(
    (slots: HostPeerSlot[]) => {
      setHostSlots(slots);
      const current = gameStateRef.current;
      let changed = false;
      const updatedPlayers = current.players.map((p) => {
        if (p.isHost) return p;
        const matchingSlot = slots.find((s) => s.peerId === p.id);
        const nowConnected = matchingSlot?.status === 'connected';
        if (p.isConnected !== nowConnected) {
          changed = true;
          return { ...p, isConnected: nowConnected };
        }
        return p;
      });
      if (changed) {
        broadcastHostState({ ...current, players: updatedPlayers });
      }
    },
    [broadcastHostState]
  );

  const handleHostPeerConnected = useCallback(
    (peerId: string, peerName: string) => {
      const current = gameStateRef.current;
      const exists = current.players.some((p) => p.id === peerId);
      const nextPlayers = exists
        ? current.players.map((p) =>
            p.id === peerId ? { ...p, name: peerName || p.name, isConnected: true } : p
          )
        : [
            ...current.players,
            {
              id: peerId,
              name: peerName || 'Player',
              gelt: current.startingGelt,
              isHost: false,
              isConnected: true,
              isEliminated: false,
            },
          ];
      broadcastHostState({ ...current, players: nextPlayers });
    },
    [broadcastHostState]
  );

  const startHosting = () => {
    audioEngine.unlock();
    const cleanName = playerName.trim() || 'Host';
    updateName(cleanName);
    setPairingError(null);

    hostSessionRef.current?.dispose();
    guestSessionRef.current?.dispose();

    const session = new P2PHostSession(
      localPlayerId,
      cleanName,
      handleHostMessage,
      handleHostSlotsChange,
      handleHostPeerConnected
    );
    hostSessionRef.current = session;
    setHostSlots([]);
    setRole('host');
    const lobby = createInitialLobbyState(localPlayerId, cleanName, 10);
    setGameState(lobby);
    gameStateRef.current = lobby;
  };

  const openGuestJoin = () => {
    audioEngine.unlock();
    const cleanName = playerName.trim() || 'Player';
    updateName(cleanName);
    setPairingError(null);
    setShowJoinScanner(true);
  };

  const handleGuestScannedOffer = async (rawOffer: string) => {
    setShowJoinScanner(false);
    setPairingError(null);

    const cleanName = playerName.trim() || 'Player';
    hostSessionRef.current?.dispose();
    guestSessionRef.current?.dispose();

    const session = new P2PGuestSession(
      localPlayerId,
      cleanName,
      (msg) => {
        if (msg.type === 'STATE_SYNC') {
          setGameState((prev) => {
            if (prev.phase !== 'awaiting_spin' && msg.state.phase === 'awaiting_spin') {
              setResetSignal((n) => n + 1);
            }
            return msg.state;
          });
          gameStateRef.current = msg.state;
        } else if (msg.type === 'SPIN_LAUNCH') {
          setGameState(msg.state);
          gameStateRef.current = msg.state;
        }
      },
      (status) => {
        setGuestStatus(status);
      }
    );
    guestSessionRef.current = session;
    setRole('guest');
    setGameState((prev) => ({ ...prev, phase: 'lobby' }));

    try {
      const { answerCode, hostName } = await session.acceptOfferAndCreateAnswer(rawOffer);
      setGuestHostName(hostName);
      setGuestAnswerCode(answerCode);
    } catch (err) {
      setPairingError(err instanceof Error ? err.message : 'Could not read that Host QR code.');
    }
  };

  const handleCreateInvite = async (): Promise<HostPeerSlot> => {
    setPairingError(null);
    if (!hostSessionRef.current) throw new Error('Host session not active.');
    return hostSessionRef.current.createInviteSlot();
  };

  const handleAcceptGuestAnswer = async (slotId: string, rawCode: string) => {
    setPairingError(null);
    try {
      await hostSessionRef.current?.acceptGuestAnswer(slotId, rawCode);
    } catch (err) {
      setPairingError(err instanceof Error ? err.message : 'Invalid Reply QR code.');
    }
  };

  const handleLeaveToEntry = () => {
    hostSessionRef.current?.dispose();
    guestSessionRef.current?.dispose();
    hostSessionRef.current = null;
    guestSessionRef.current = null;
    setHostSlots([]);
    setGuestAnswerCode(null);
    setGuestStatus('idle');
    setRole('none');
    setPairingError(null);
    setResetSignal((n) => n + 1);
    setGameState({ ...createInitialLobbyState(localPlayerId, playerName || 'Player', 10), phase: 'entry' });
  };

  const handleStartMatch = () => {
    if (role !== 'host') return;
    setResetSignal((n) => n + 1);
    const started = startMatchState(gameStateRef.current);
    broadcastHostState(started);
  };

  const handleSwipeSpin = (launch: SpinLaunchPayload) => {
    const current = gameStateRef.current;
    if (current.phase !== 'awaiting_spin') return;
    const activePlayer = current.players[current.activePlayerIndex];
    if (!activePlayer || activePlayer.id !== localPlayerId) return;

    const fullLaunch: SpinLaunchPayload = {
      ...launch,
      playerId: localPlayerId,
    };

    if (role === 'host') {
      const spinningState: GameState = {
        ...current,
        phase: 'spinning',
        activeSpin: fullLaunch,
      };
      setGameState(spinningState);
      gameStateRef.current = spinningState;
      hostSessionRef.current?.broadcast({
        type: 'SPIN_LAUNCH',
        launch: fullLaunch,
        state: spinningState,
      });
    } else if (role === 'guest') {
      guestSessionRef.current?.send({ type: 'SPIN_REQUEST', launch: fullLaunch });
    }
  };

  const handleSpinSettled = useCallback(
    (turnId: string, letter: DreidelLetter) => {
      if (role !== 'host') return;
      const current = gameStateRef.current;
      if (current.phase !== 'spinning' || current.activeSpin?.turnId !== turnId) return;

      const resolved = resolveSpinOutcome(current, turnId, letter);
      broadcastHostState(resolved);
    },
    [role, broadcastHostState]
  );

  // Auto-advance from 'settled' to next 'awaiting_spin' cleanly on Host
  useEffect(() => {
    if (role !== 'host' || gameState.phase !== 'settled') return;

    const timer = window.setTimeout(() => {
      const curr = gameStateRef.current;
      if (curr.phase === 'settled') {
        setResetSignal((n) => n + 1);
        broadcastHostState({
          ...curr,
          phase: 'awaiting_spin',
          activeSpin: null,
        });
      }
    }, 3200);

    return () => clearTimeout(timer);
  }, [role, gameState.phase, gameState.turnNumber, broadcastHostState]);

  const handleNextTurnNow = () => {
    if (role !== 'host' || gameState.phase !== 'settled') return;
    setResetSignal((n) => n + 1);
    broadcastHostState({
      ...gameStateRef.current,
      phase: 'awaiting_spin',
      activeSpin: null,
    });
  };

  const toggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    audioEngine.setMuted(next);
  };

  const activePlayer = gameState.players[gameState.activePlayerIndex];
  const isMyTurn =
    gameState.phase === 'awaiting_spin' && activePlayer?.id === localPlayerId;
  const showLobby = role !== 'none' && gameState.phase === 'lobby';
  const isInMatch =
    gameState.phase === 'awaiting_spin' ||
    gameState.phase === 'spinning' ||
    gameState.phase === 'settled' ||
    gameState.phase === 'game_over';

  const winnerPlayer =
    gameState.phase === 'game_over' && gameState.lastResult?.winnerId
      ? gameState.players.find((p) => p.id === gameState.lastResult?.winnerId) ?? null
      : null;

  return (
    <div className="relative h-dvh w-full overflow-hidden bg-[#1A1410] text-[#F7F1E5]">
      {/* Full-Bleed 3D Tabletop Viewport */}
      <DreidelViewport
        canSpin={isMyTurn}
        activeSpin={gameState.activeSpin}
        potCount={gameState.pot}
        audioEngine={audioEngine}
        onSwipeSpin={handleSwipeSpin}
        onSpinSettled={handleSpinSettled}
        resetSignal={resetSignal}
      />

      {/* Compact Top Bar & Persistent Last Spin Indicator */}
      <header className="pointer-events-none fixed top-0 left-0 right-0 z-20 flex items-start justify-between gap-2 px-4 pt-safe pb-2">
        <div className="flex flex-col items-start gap-2">
          <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-[#F4E8D3]/10 bg-[#1F1712]/90 px-3.5 py-2 shadow-md">
            <span className="font-display text-base font-semibold tracking-tight text-[#F7F1E5] whitespace-nowrap">
              Spin &amp; Gelt
            </span>
            {isInMatch && (
              <>
                <span className="text-[#6F5F4E]" aria-hidden="true">
                  ·
                </span>
                <span className="text-xs font-semibold text-[#F6CE6E] tabular-nums whitespace-nowrap">
                  Pot {gameState.pot}
                </span>
              </>
            )}
          </div>

          {isInMatch && gameState.lastResult && (
            <div
              className="pointer-events-auto flex items-center gap-2.5 rounded-xl border border-[#F4E8D3]/12 bg-[#1F1712]/92 px-3 py-1.5 shadow-md"
              aria-live="polite"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#D99B26]/35 bg-[#17110D] font-display text-base font-bold text-[#F6CE6E]">
                {DREIDEL_LETTERS[gameState.lastResult.letter].hebrew}
              </span>
              <div className="min-w-0 leading-tight">
                <div className="text-[11px] font-semibold text-[#F7F1E5] whitespace-nowrap">
                  Last: {DREIDEL_LETTERS[gameState.lastResult.letter].name}
                </div>
                <div className="text-[11px] text-[#D6C9B4] whitespace-nowrap">
                  {gameState.lastResult.playerName} ·{' '}
                  {gameState.lastResult.deltaPlayer > 0
                    ? `Took ${gameState.lastResult.deltaPlayer}`
                    : gameState.lastResult.deltaPlayer < 0
                    ? 'Put 1'
                    : 'Nothing'}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="pointer-events-auto flex items-center gap-2">
          <PWAInstallButton />
          <button
            type="button"
            onClick={toggleMute}
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#F4E8D3]/10 bg-[#1F1712]/90 text-[#D6C9B4] transition hover:text-[#F7F1E5]"
            aria-label={isMuted ? 'Unmute audio' : 'Mute audio'}
          >
            {isMuted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={() => setShowRules(true)}
            className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#F4E8D3]/10 bg-[#1F1712]/90 text-[#D6C9B4] transition hover:text-[#F7F1E5]"
            aria-label="Dreidel rules"
          >
            <BookOpen className="h-4 w-4" />
          </button>
        </div>
      </header>

      <OfflineIndicator />

      {/* Entry Screen Over Live 3D Dreidel */}
      {role === 'none' && (
        <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center p-4 pb-safe">
          <div className="pointer-events-auto w-full max-w-md rounded-3xl border border-[#F4E8D3]/15 bg-[#221914]/95 p-5 sm:p-6 shadow-2xl">
            <h1 className="font-display text-2xl sm:text-3xl font-semibold text-[#F7F1E5] text-balance">
              Gather Round the Dreidel
            </h1>
            <p className="mt-1.5 text-xs sm:text-sm text-[#D6C9B4]">
              Connect phones peer-to-peer with two-way QR codes—no servers, works offline on local Wi-Fi.
            </p>

            <div className="mt-4">
              <label htmlFor="player-name" className="block text-xs font-medium text-[#D6C9B4]">
                Your Name
              </label>
              <input
                id="player-name"
                type="text"
                maxLength={18}
                value={playerName}
                onChange={(e) => updateName(e.target.value)}
                placeholder="Enter display name"
                className="mt-1.5 h-12 w-full rounded-xl border border-[#F4E8D3]/15 bg-[#16100D] px-4 text-sm text-[#F7F1E5] placeholder:text-[#7E6F5E] focus:border-[#D99B26] focus:outline-none"
              />
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={startHosting}
                className="flex h-12 items-center justify-center gap-2 rounded-xl bg-[#D99B26] px-4 text-sm font-semibold text-[#1A1410] transition hover:bg-[#E8AC38] active:scale-[0.98]"
              >
                <QrCode className="h-4 w-4" />
                <span>Host Table</span>
              </button>
              <button
                type="button"
                onClick={openGuestJoin}
                className="flex h-12 items-center justify-center gap-2 rounded-xl border border-[#D99B26]/50 bg-[#2C211A] px-4 text-sm font-semibold text-[#F6CE6E] transition hover:bg-[#382A21] active:scale-[0.98]"
              >
                <span>Join via QR</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Two-Way QR Lobby Modal */}
      {showLobby && (
        <LobbyOverlay
          gameState={gameState}
          isHost={role === 'host'}
          localPlayerId={localPlayerId}
          hostSlots={hostSlots}
          guestAnswerCode={guestAnswerCode}
          guestHostName={guestHostName}
          guestStatus={guestStatus}
          pairingError={pairingError}
          onCreateInvite={handleCreateInvite}
          onAcceptGuestAnswer={handleAcceptGuestAnswer}
          onRemoveSlot={(id) => hostSessionRef.current?.removeSlot(id)}
          onChangeStartingGelt={(amt) =>
            broadcastHostState({ ...gameStateRef.current, startingGelt: amt })
          }
          onStartGame={handleStartMatch}
          onScanHostOffer={() => setShowJoinScanner(true)}
          onLeaveLobby={handleLeaveToEntry}
        />
      )}

      {/* Active Match HUD: Unobstructed Center + Crisp Outcome & Bottom Player Strip */}
      {isInMatch && (
        <>
          {/* Turn Prompt / Settled Result Pill-Free Banner */}
          <div className="pointer-events-none fixed inset-x-0 bottom-20 z-20 flex justify-center px-4">
            {gameState.phase === 'awaiting_spin' && (
              <div className="rounded-2xl border border-[#F4E8D3]/15 bg-[#1F1712]/92 px-5 py-3 text-center shadow-xl">
                {isMyTurn ? (
                  <p className="text-sm font-semibold text-[#F6CE6E]">
                    Your turn · Swipe horizontally across the dreidel to spin
                  </p>
                ) : (
                  <p className="text-sm font-medium text-[#D6C9B4]">
                    Waiting for <span className="font-semibold text-[#F7F1E5]">{activePlayer?.name}</span> to spin…
                  </p>
                )}
              </div>
            )}

            {gameState.phase === 'spinning' && (
              <div className="rounded-2xl border border-[#F4E8D3]/12 bg-[#1F1712]/88 px-5 py-2.5 text-center shadow-lg">
                <p className="text-sm font-medium text-[#F7F1E5]">
                  {activePlayer?.name} spun the dreidel
                </p>
              </div>
            )}

            {gameState.phase === 'settled' && gameState.lastResult && (
              <div className="pointer-events-auto flex items-center gap-4 rounded-2xl border border-[#D99B26]/45 bg-[#221914]/95 px-5 py-3 shadow-2xl">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-[#D99B26]/40 bg-[#17110D] font-display text-2xl font-bold text-[#F6CE6E]">
                  {DREIDEL_LETTERS[gameState.lastResult.letter].hebrew}
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[#F7F1E5]">
                    {DREIDEL_LETTERS[gameState.lastResult.letter].name} ·{' '}
                    <span className="text-[#F6CE6E]">
                      {DREIDEL_LETTERS[gameState.lastResult.letter].actionLabel}
                    </span>
                  </div>
                  <p className="text-xs text-[#D6C9B4]">
                    {gameState.lastResult.playerName}{' '}
                    {gameState.lastResult.deltaPlayer > 0
                      ? `took ${gameState.lastResult.deltaPlayer} gelt`
                      : gameState.lastResult.deltaPlayer < 0
                      ? 'put 1 gelt in'
                      : 'kept stack'}
                    {gameState.lastResult.anteTriggered ? ' · Everyone anted 1' : ''}
                  </p>
                </div>
                {role === 'host' && (
                  <button
                    type="button"
                    onClick={handleNextTurnNow}
                    className="ml-1 min-h-[44px] shrink-0 rounded-xl bg-[#D99B26] px-3.5 text-xs font-semibold text-[#1A1410]"
                  >
                    Next
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Compact Bottom Player Strip */}
          <footer className="pointer-events-none fixed bottom-0 left-0 right-0 z-20 px-3 pb-safe">
            <div className="pointer-events-auto mx-auto flex max-w-2xl items-center gap-2 overflow-x-auto rounded-2xl border border-[#F4E8D3]/12 bg-[#1F1712]/92 p-1.5 shadow-xl">
              {gameState.players.map((p, idx) => {
                const isTurn =
                  idx === gameState.activePlayerIndex &&
                  (gameState.phase === 'awaiting_spin' || gameState.phase === 'spinning');
                return (
                  <div
                    key={p.id}
                    className={`flex min-w-[104px] flex-1 items-center justify-between gap-2 rounded-xl px-3 py-2 transition ${
                      isTurn
                        ? 'border border-[#D99B26]/65 bg-[#33251B]'
                        : 'border border-transparent bg-[#17110D]/70'
                    } ${p.isEliminated ? 'opacity-45' : ''}`}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold text-[#F7F1E5]">
                        {p.name}
                        {p.id === localPlayerId ? ' (You)' : ''}
                      </div>
                      <div className="text-[11px] text-[#9E8F7B]">
                        {p.isEliminated ? 'Out' : isTurn ? 'Spinning' : !p.isConnected ? 'Offline' : 'Active'}
                      </div>
                    </div>
                    <span className="font-mono text-sm font-bold text-[#F6CE6E] tabular-nums">
                      {p.gelt}
                    </span>
                  </div>
                );
              })}
            </div>
          </footer>
        </>
      )}

      {/* Game Over Celebration Modal */}
      {gameState.phase === 'game_over' && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-sm rounded-3xl border border-[#D99B26]/40 bg-[#241B15] p-6 text-center shadow-2xl">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-[#D99B26]/20 text-[#F6CE6E]">
              <Trophy className="h-7 w-7" />
            </div>
            <h2 className="mt-4 font-display text-2xl font-semibold text-[#F7F1E5]">
              {gameState.players.length === 1
                ? 'Out of Gelt'
                : `${winnerPlayer?.name ?? 'Winner'} Takes the Table`}
            </h2>
            <p className="mt-1.5 text-sm text-[#D6C9B4]">
              {gameState.players.length === 1 ? (
                'The pot and your stack are empty.'
              ) : (
                <>
                  Last player holding gelt with{' '}
                  <span className="font-semibold text-[#F6CE6E] tabular-nums">
                    {winnerPlayer?.gelt ?? 0}
                  </span>{' '}
                  coins.
                </>
              )}
            </p>

            <div className="mt-5 flex flex-col gap-2.5">
              {role === 'host' ? (
                <button
                  type="button"
                  onClick={handleStartMatch}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#D99B26] text-sm font-semibold text-[#1A1410] hover:bg-[#E8AC38]"
                >
                  <RotateCcw className="h-4 w-4" />
                  <span>Play Again</span>
                </button>
              ) : (
                <p className="py-2 text-xs text-[#D6C9B4]">Waiting for host to start a rematch…</p>
              )}
              <button
                type="button"
                onClick={handleLeaveToEntry}
                className="h-11 w-full rounded-xl border border-[#F4E8D3]/15 text-xs font-semibold text-[#D6C9B4] hover:text-[#F7F1E5]"
              >
                Leave Table
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Guest Camera QR Scanner */}
      {showJoinScanner && (
        <QRScannerModal
          title="Scan Host Invite QR"
          subtitle="Point your camera at the Offer QR code on the host's screen."
          onClose={() => setShowJoinScanner(false)}
          onScan={(raw) => void handleGuestScannedOffer(raw)}
        />
      )}

      {/* Rules Modal */}
      {showRules && <RulesModal onClose={() => setShowRules(false)} />}
    </div>
  );
}
