import React, { useState } from 'react';
import { QrCode, ScanLine, Trash2, Users, Play, X } from 'lucide-react';
import { HostPeerSlot } from '../p2p/qrWebRtc';
import { GameState } from '../types/game';
import { QRCodeDisplay } from './QRCodeDisplay';
import { QRScannerModal } from './QRScannerModal';

interface LobbyOverlayProps {
  gameState: GameState;
  isHost: boolean;
  localPlayerId: string;
  hostSlots: HostPeerSlot[];
  guestAnswerCode: string | null;
  guestHostName: string;
  guestStatus: 'idle' | 'connecting' | 'connected' | 'disconnected';
  pairingError: string | null;
  onCreateInvite: () => Promise<HostPeerSlot>;
  onAcceptGuestAnswer: (slotId: string, rawCode: string) => Promise<void>;
  onRemoveSlot: (slotId: string) => void;
  onChangeStartingGelt: (gelt: number) => void;
  onStartGame: () => void;
  onScanHostOffer: () => void;
  onLeaveLobby: () => void;
}

export const LobbyOverlay: React.FC<LobbyOverlayProps> = ({
  gameState,
  isHost,
  localPlayerId,
  hostSlots,
  guestAnswerCode,
  guestHostName,
  guestStatus,
  pairingError,
  onCreateInvite,
  onAcceptGuestAnswer,
  onRemoveSlot,
  onChangeStartingGelt,
  onStartGame,
  onScanHostOffer,
  onLeaveLobby,
}) => {
  const [activeInviteSlotId, setActiveInviteSlotId] = useState<string | null>(null);
  const [scanningAnswerSlotId, setScanningAnswerSlotId] = useState<string | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const activeSlot = hostSlots.find((s) => s.slotId === activeInviteSlotId) ?? null;

  const handleInviteClick = async () => {
    setLocalError(null);
    setIsGenerating(true);
    try {
      const slot = await onCreateInvite();
      setActiveInviteSlotId(slot.slotId);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Unable to prepare pairing QR.');
    } finally {
      setIsGenerating(false);
    }
  };

  const connectedPlayersCount = gameState.players.filter((p) => p.isConnected).length;

  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#1A1410]/80 p-4">
      <div className="w-full max-w-lg max-h-[88dvh] overflow-y-auto rounded-3xl border border-[#F4E8D3]/15 bg-[#241B15] p-5 sm:p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-semibold text-[#F7F1E5]">
              {isHost ? 'Table Lobby' : 'Joined Table'}
            </h2>
            <p className="mt-0.5 text-xs text-[#D6C9B4]">
              {isHost
                ? 'Pair friends face-to-face using two-way QR codes (no servers required).'
                : `Connected to ${guestHostName}'s table`}
            </p>
          </div>
          <button
            type="button"
            onClick={onLeaveLobby}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[#D6C9B4] hover:bg-[#F4E8D3]/10"
            aria-label="Leave lobby"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {(pairingError || localError) && (
          <div className="mt-4 rounded-xl border border-[#E06C53]/40 bg-[#3B1E18] px-4 py-3 text-xs text-[#FFD6CE]">
            {pairingError || localError}
          </div>
        )}

        {/* Guest Waiting Placeholder inside Lobby Card */}
        {!isHost && guestAnswerCode && guestStatus !== 'connected' && (
          <div className="mt-4 text-center text-xs text-[#D6C9B4]">
            Reply QR is open for {guestHostName} to scan.
          </div>
        )}

        {/* Player Roster */}
        {(isHost || guestStatus === 'connected') && (
          <>
            <div className="mt-5">
              <div className="flex items-center justify-between text-xs font-semibold text-[#D6C9B4]">
                <span className="inline-flex items-center gap-1.5">
                  <Users className="h-4 w-4 text-[#D99B26]" />
                  Players at Table ({gameState.players.length})
                </span>
                {isHost && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[#9E8F7B]">Starting Gelt:</span>
                    {[10, 15, 20].map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => onChangeStartingGelt(amt)}
                        className={`min-h-[36px] min-w-[36px] rounded-lg px-2 text-xs font-semibold tabular-nums transition ${
                          gameState.startingGelt === amt
                            ? 'bg-[#D99B26] text-[#1A1410]'
                            : 'bg-[#1A1410] text-[#D6C9B4] hover:text-[#F7F1E5]'
                        }`}
                      >
                        {amt}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="mt-2.5 divide-y divide-[#F4E8D3]/10 rounded-2xl border border-[#F4E8D3]/10 bg-[#1B1410]">
                {gameState.players.map((p) => (
                  <div key={p.id} className="flex items-center justify-between px-4 py-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="truncate text-sm font-medium text-[#F7F1E5]">
                        {p.name}
                        {p.id === localPlayerId && ' (You)'}
                      </span>
                      {p.isHost && (
                        <span className="text-xs font-medium text-[#D99B26]">· Host</span>
                      )}
                    </div>
                    <span className="text-xs font-medium text-[#A9D69A]">
                      {p.isConnected ? 'Ready' : 'Reconnecting'}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Host Pending Invites */}
            {isHost && hostSlots.some((s) => s.status !== 'connected') && (
              <div className="mt-4 space-y-2">
                <p className="text-xs font-semibold text-[#D6C9B4]">Pending QR Invites</p>
                {hostSlots
                  .filter((s) => s.status !== 'connected')
                  .map((slot) => (
                    <div
                      key={slot.slotId}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[#F4E8D3]/10 bg-[#1B1410] px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-[#F7F1E5]">
                          {slot.peerName}
                        </p>
                        <p className="text-[11px] text-[#D6C9B4]">
                          {slot.status === 'awaiting_answer'
                            ? 'Waiting for guest reply scan'
                            : slot.status === 'connecting'
                            ? 'Opening P2P channel…'
                            : slot.status === 'disconnected'
                            ? 'Connection lost — remove & create a fresh invite'
                            : 'Preparing invite…'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setActiveInviteSlotId(slot.slotId)}
                          className="min-h-[40px] rounded-lg bg-[#2E231B] px-3 text-xs font-semibold text-[#F6CE6E] hover:bg-[#3A2C22]"
                        >
                          Open QR
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveSlot(slot.slotId)}
                          className="flex h-10 w-10 items-center justify-center rounded-lg text-[#D6C9B4] hover:bg-[#F4E8D3]/10"
                          aria-label="Cancel invite"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            )}

            {/* Host Primary Actions */}
            {isHost ? (
              <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={isGenerating || gameState.players.length >= 8}
                  onClick={() => void handleInviteClick()}
                  className="flex h-12 items-center justify-center gap-2 rounded-xl border border-[#D99B26]/50 bg-[#2C211A] px-4 text-sm font-semibold text-[#F6CE6E] transition hover:bg-[#362820] disabled:opacity-45"
                >
                  <QrCode className="h-4 w-4" />
                  <span>{isGenerating ? 'Preparing QR…' : 'Invite Player'}</span>
                </button>
                <button
                  type="button"
                  disabled={connectedPlayersCount < 1}
                  onClick={onStartGame}
                  className="flex h-12 items-center justify-center gap-2 rounded-xl bg-[#D99B26] px-4 text-sm font-semibold text-[#1A1410] transition hover:bg-[#E8AC38] disabled:opacity-40"
                >
                  <Play className="h-4 w-4" />
                  <span>Start Game</span>
                </button>
              </div>
            ) : (
              <p className="mt-5 text-center text-xs font-medium text-[#D6C9B4]">
                Waiting for {guestHostName} to start the match…
              </p>
            )}

            {isHost && connectedPlayersCount === 1 && (
              <p className="mt-2.5 text-center text-xs text-[#9E8F7B]">
                Start now with 1 player, or invite friends via QR before starting.
              </p>
            )}
          </>
        )}
      </div>

      {/* Guest Reply QR Full-Viewport Scannable Overlay */}
      {!isHost && guestAnswerCode && guestStatus !== 'connected' && (
        <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-[#140F0C] p-3 sm:p-4">
          <div className="flex w-full max-w-[min(90vw,calc(100dvh-190px))] items-center justify-between gap-2 pb-2">
            <div className="min-w-0">
              <h3 className="truncate font-display text-base sm:text-lg font-semibold text-[#F6CE6E]">
                Show Reply QR to {guestHostName}
              </h3>
              <p className="truncate text-xs text-[#D6C9B4]">
                Table opens automatically once scanned.
              </p>
            </div>
            <button
              type="button"
              onClick={onLeaveLobby}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#D6C9B4] hover:bg-[#F4E8D3]/10"
              aria-label="Leave table"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <QRCodeDisplay
            value={guestAnswerCode}
            primaryAction={
              <button
                type="button"
                onClick={onScanHostOffer}
                className="flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-[#D99B26]/50 bg-[#2C211A] px-3 text-xs sm:text-sm font-semibold text-[#F6CE6E] transition hover:bg-[#382A21]"
              >
                <ScanLine className="h-4 w-4 shrink-0" />
                <span className="truncate">Scan Different QR</span>
              </button>
            }
          />
        </div>
      )}

      {/* Host Two-Step QR Invite Full-Viewport Scannable Overlay */}
      {isHost && activeSlot && activeSlot.status !== 'connected' && (
        <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-[#140F0C] p-3 sm:p-4">
          <div className="flex w-full max-w-[min(90vw,calc(100dvh-190px))] items-center justify-between gap-2 pb-2">
            <div className="min-w-0">
              <h3 className="truncate font-display text-base sm:text-lg font-semibold text-[#F7F1E5]">
                Pair New Player
              </h3>
              <p className="truncate text-xs text-[#D6C9B4]">
                1. Friend scans this · 2. Tap Scan Reply
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveInviteSlotId(null)}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#D6C9B4] hover:bg-[#F4E8D3]/10"
              aria-label="Close invite QR"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {activeSlot.offerCode ? (
            <QRCodeDisplay
              value={activeSlot.offerCode}
              primaryAction={
                <button
                  type="button"
                  onClick={() => setScanningAnswerSlotId(activeSlot.slotId)}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#D99B26] px-3 text-xs sm:text-sm font-semibold text-[#1A1410] transition hover:bg-[#E8AC38]"
                >
                  <ScanLine className="h-4 w-4 shrink-0" />
                  <span className="truncate">Scan Reply QR</span>
                </button>
              }
            />
          ) : (
            <div className="flex aspect-square w-[min(90vw,calc(100dvh-190px))] items-center justify-center rounded-2xl bg-[#1A1410] text-xs text-[#D6C9B4]">
              Generating peer invite…
            </div>
          )}
        </div>
      )}

      {/* Host Scanner for Guest Answer QR */}
      {scanningAnswerSlotId && (
        <QRScannerModal
          title="Scan Guest Reply QR"
          subtitle="Point your camera at the Reply QR code on your friend's screen."
          onClose={() => setScanningAnswerSlotId(null)}
          onScan={(raw) => {
            const slotId = scanningAnswerSlotId;
            setScanningAnswerSlotId(null);
            setActiveInviteSlotId(null);
            void onAcceptGuestAnswer(slotId, raw);
          }}
        />
      )}
    </div>
  );
};
