export type PaginatedNavigationState = {
  atBookEnd: boolean;
  atBookStart: boolean;
  firstTurn: number;
  lastTurn: number;
  turn: number;
};

export function isAtPaginatedBookEdge(state: PaginatedNavigationState, direction: -1 | 1) {
  return direction < 0
    ? state.atBookStart && state.turn <= state.firstTurn
    : state.atBookEnd && state.turn >= state.lastTurn;
}

/** Each turn is a content column. Entering an adjacent window consumes one turn. */
export function planPaginatedNavigation(state: PaginatedNavigationState, direction: -1 | 1, turns = 1) {
  if (isAtPaginatedBookEdge(state, direction)) return { kind: "book-edge" } as const;
  const requested = state.turn + direction * Math.max(1, turns);
  const limit = direction < 0 ? state.firstTurn : state.lastTurn;
  const overflow = (requested - limit) * direction;
  if (overflow > 0 && !(direction < 0 ? state.atBookStart : state.atBookEnd)) {
    return { kind: "turn-and-cross", turn: limit, turnsAfterCross: overflow - 1 } as const;
  }
  return { kind: "turn", turn: overflow > 0 ? limit : requested } as const;
}
