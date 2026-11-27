import { DreidelLetter, GameState, Player, SpinOutcome } from '../types/game';

export function createInitialLobbyState(hostId: string, hostName: string, startingGelt = 10): GameState {
  return {
    phase: 'lobby',
    players: [
      {
        id: hostId,
        name: hostName.trim() || 'Host',
        gelt: startingGelt,
        isHost: true,
        isConnected: true,
        isEliminated: false,
      },
    ],
    activePlayerIndex: 0,
    pot: 0,
    startingGelt,
    turnNumber: 1,
    activeSpin: null,
    lastResult: null,
  };
}

export function startMatchState(state: GameState): GameState {
  const freshPlayers = state.players.map((p) => ({
    ...p,
    gelt: state.startingGelt,
    isEliminated: false,
  }));

  // Initial ante: every player puts 1 gelt into the pot
  let pot = 0;
  const antedPlayers = freshPlayers.map((p) => {
    if (p.gelt >= 1) {
      pot += 1;
      return { ...p, gelt: p.gelt - 1 };
    }
    return { ...p, isEliminated: true };
  });

  return {
    ...state,
    phase: 'awaiting_spin',
    players: antedPlayers,
    activePlayerIndex: 0,
    pot,
    turnNumber: 1,
    activeSpin: null,
    lastResult: null,
  };
}

function findNextActivePlayerIndex(players: Player[], currentIndex: number): number {
  const count = players.length;
  for (let offset = 1; offset <= count; offset++) {
    const idx = (currentIndex + offset) % count;
    if (!players[idx].isEliminated && players[idx].isConnected) {
      return idx;
    }
  }
  // Fallback: any non-eliminated player even if temporarily disconnected
  for (let offset = 1; offset <= count; offset++) {
    const idx = (currentIndex + offset) % count;
    if (!players[idx].isEliminated) {
      return idx;
    }
  }
  return currentIndex;
}

/**
 * Applies Classic Diaspora Dreidel rules when a spin lands on `letter`.
 */
export function resolveSpinOutcome(
  state: GameState,
  turnId: string,
  letter: DreidelLetter
): GameState {
  const activePlayer = state.players[state.activePlayerIndex];
  if (!activePlayer) return state;

  let pot = state.pot;
  let deltaPlayer = 0;
  let deltaPot = 0;

  if (letter === 'N') {
    // Nun: do nothing
    deltaPlayer = 0;
    deltaPot = 0;
  } else if (letter === 'G') {
    // Gimel: take entire pot
    deltaPlayer = pot;
    deltaPot = -pot;
    pot = 0;
  } else if (letter === 'H') {
    // Hey: take half rounded up
    const half = Math.ceil(pot / 2);
    deltaPlayer = half;
    deltaPot = -half;
    pot -= half;
  } else if (letter === 'S') {
    // Shin: put 1 into pot (if player has at least 1)
    if (activePlayer.gelt >= 1) {
      deltaPlayer = -1;
      deltaPot = 1;
      pot += 1;
    }
  }

  let updatedPlayers = state.players.map((p, idx) => {
    if (idx !== state.activePlayerIndex) return p;
    const nextGelt = Math.max(0, p.gelt + deltaPlayer);
    return { ...p, gelt: nextGelt };
  });

  const isSoloTable = updatedPlayers.length === 1;

  // Eliminate players who now have 0 gelt (in multiplayer; in solo keep playing while pot > 0)
  const newlyEliminated: string[] = [];
  updatedPlayers = updatedPlayers.map((p) => {
    if (!isSoloTable && !p.isEliminated && p.gelt <= 0) {
      newlyEliminated.push(p.id);
      return { ...p, isEliminated: true };
    }
    return p;
  });

  // Check if multiplayer match has 1 or fewer surviving players
  let remaining = updatedPlayers.filter((p) => !p.isEliminated);
  let winnerId: string | null = null;
  let anteTriggered = false;

  if (!isSoloTable && remaining.length <= 1) {
    // Award any remaining pot to the last surviving player
    if (remaining.length === 1 && pot > 0) {
      const winnerIdx = updatedPlayers.findIndex((p) => p.id === remaining[0].id);
      updatedPlayers = updatedPlayers.map((p, idx) =>
        idx === winnerIdx ? { ...p, gelt: p.gelt + pot } : p
      );
      pot = 0;
    }
    winnerId = remaining[0]?.id ?? activePlayer.id;
  } else if (pot === 0) {
    // Pot is empty: every non-eliminated player with >=1 gelt antes 1 gelt
    const canAnte = updatedPlayers.some((p) => !p.isEliminated && p.gelt >= 1);
    if (!canAnte && isSoloTable) {
      winnerId = activePlayer.id;
    } else {
      anteTriggered = true;
      updatedPlayers = updatedPlayers.map((p) => {
        if (!p.isEliminated && p.gelt >= 1) {
          pot += 1;
          return { ...p, gelt: p.gelt - 1 };
        }
        return p;
      });
    }
  }

  const outcome: SpinOutcome = {
    turnId,
    playerId: activePlayer.id,
    playerName: activePlayer.name,
    letter,
    deltaPlayer,
    deltaPot,
    anteTriggered,
    eliminatedPlayerIds: newlyEliminated,
    winnerId,
  };

  if (winnerId) {
    return {
      ...state,
      phase: 'game_over',
      players: updatedPlayers,
      pot,
      activeSpin: null,
      lastResult: outcome,
    };
  }

  const nextIdx = findNextActivePlayerIndex(updatedPlayers, state.activePlayerIndex);

  return {
    ...state,
    phase: 'settled',
    players: updatedPlayers,
    activePlayerIndex: nextIdx,
    pot,
    turnNumber: state.turnNumber + 1,
    activeSpin: null,
    lastResult: outcome,
  };
}
