import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchPieces } from './matchPieces.ts';
import { ChessGame } from './rules.ts';

function after(fen: string, uci: string) {
  const game = new ChessGame(fen);
  const current = Object.entries(game.pieces()).map(([square, piece]) => ({ square, piece }));
  assert.ok(game.moveUci(uci));
  const { kept, added, removed } = matchPieces(current, game.pieces());
  return {
    moved: kept.filter(({ item, square }) => item.square !== square).map(({ item, square }) => item.square + square).sort(),
    added: added.map((a) => `${a.piece.type}${a.from?.square ?? ''}${a.square}`),
    removed: removed.map((r) => r.square),
  };
}

test('a capture moves one piece and removes one', () => {
  assert.deepEqual(after('4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1', 'e4d5'), { moved: ['e4d5'], added: [], removed: ['d5'] });
});

test('en passant removes the pawn that was passed', () => {
  assert.deepEqual(after('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1', 'e5d6'), { moved: ['e5d6'], added: [], removed: ['d5'] });
});

test('castling moves the king and the rook', () => {
  assert.deepEqual(after('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1', 'e1c1'), { moved: ['a1d1', 'e1c1'], added: [], removed: [] });
});

test('promotion with capture turns the pawn into the new piece', () => {
  assert.deepEqual(after('1r2k3/P7/8/8/8/8/8/4K3 w - - 0 1', 'a7b8q'), { moved: [], added: ['qa7b8'], removed: ['b8'] });
});
