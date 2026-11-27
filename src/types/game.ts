export type DreidelLetter = 'N' | 'G' | 'H' | 'S';

export interface LetterMeta {
  letter: DreidelLetter;
  hebrew: string;
  name: string;
  actionLabel: string;
  ruleSummary: string;
}

export const DREIDEL_LETTERS: Record<DreidelLetter, LetterMeta> = {
  N: {
    letter: 'N',
    hebrew: 'נ',
    name: 'Nun',
    actionLabel: 'Nothing',
    ruleSummary: 'Keep your gelt. Play passes to the next player.',
  },
  G: {
    letter: 'G',
    hebrew: 'ג',
    name: 'Gimel',
    actionLabel: 'Take All',
    ruleSummary: 'Sweep the entire pot! Everyone antes 1 gelt for the next round.',
  },
  H: {
    letter: 'H',
    hebrew: 'ה',
    name: 'Hey',
    actionLabel: 'Take Half',
    ruleSummary: 'Take half of the pot (rounded up to the nearest gelt).',
  },
  S: {
    letter: 'S',
    hebrew: 'ש',
    name: 'Shin',
    actionLabel: 'Put One In',
    ruleSummary: 'Place 1 gelt from your stack into the center pot.',
  },
};

export interface Player {
  id: string;
  name: string;
  gelt: number;
  isHost: boolean;
  isConnected: boolean;
  isEliminated: boolean;
}

export type GamePhase =
  | 'entry'
  | 'lobby'
  | 'awaiting_spin'
  | 'spinning'
  | 'settled'
  | 'game_over';

export interface SpinLaunchPayload {
  turnId: string;
  playerId: string;
  spinSpeed: number; // rad/s around dreidel spin axis (signed: + or - horizontal swipe)
  tiltAngle: number; // initial lean (radians)
  tiltAzimuth: number; // initial lean direction (radians)
  linearVx: number; // subtle horizontal drift impulse
  linearVz: number;
  seed: number;
}

export interface SpinOutcome {
  turnId: string;
  playerId: string;
  playerName: string;
  letter: DreidelLetter;
  deltaPlayer: number;
  deltaPot: number;
  anteTriggered: boolean;
  eliminatedPlayerIds: string[];
  winnerId: string | null;
}

export interface GameState {
  phase: GamePhase;
  players: Player[];
  activePlayerIndex: number;
  pot: number;
  startingGelt: number;
  turnNumber: number;
  activeSpin: SpinLaunchPayload | null;
  lastResult: SpinOutcome | null;
}

export type P2PMessage =
  | { type: 'HELLO'; playerId: string; name: string }
  | { type: 'STATE_SYNC'; state: GameState }
  | { type: 'SPIN_REQUEST'; launch: SpinLaunchPayload }
  | { type: 'SPIN_LAUNCH'; launch: SpinLaunchPayload; state: GameState }
  | { type: 'SPIN_SETTLED'; turnId: string; letter: DreidelLetter }
  | { type: 'REMATCH' };
