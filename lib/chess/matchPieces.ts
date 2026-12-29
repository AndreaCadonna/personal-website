import type { Piece } from './rules';

/**
 * Pairs the pieces standing on a board with those of the next position, so a
 * view can slide each one to its new square. Works for any change: castling,
 * en passant, promotion, or a move taken back.
 */
export function matchPieces<T extends { square: string; piece: Piece }>(
  current: T[],
  next: Record<string, Piece>,
): {
  /** Pieces that go on, with their square in the next position. */
  kept: { item: T; square: string }[];
  /** Pieces to create. `from` is the one that each takes over from, as a queen does from a promoted pawn. */
  added: { square: string; piece: Piece; from?: T }[];
  removed: T[];
} {
  const same = (a: Piece, b: Piece | undefined) => a.color === b?.color && a.type === b.type;
  const kept: { item: T; square: string }[] = [];
  const added: { square: string; piece: Piece; from?: T }[] = [];
  const missing = new Map(Object.entries(next));

  let spare = current.filter((item) => {
    if (!same(item.piece, next[item.square])) return true;
    kept.push({ item, square: item.square });
    missing.delete(item.square);
    return false;
  });

  const claim = (test: (item: T) => boolean): T | undefined => {
    const found = spare.find(test);
    if (found) spare = spare.filter((item) => item !== found);
    return found;
  };
  for (const [square, piece] of missing) {
    const item = claim((s) => same(s.piece, piece));
    if (item) {
      kept.push({ item, square });
      missing.delete(square);
    }
  }
  for (const [square, piece] of missing) {
    added.push({ square, piece, from: claim((s) => s.piece.color === piece.color) });
  }
  return { kept, added, removed: spare };
}
