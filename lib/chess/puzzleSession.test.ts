import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PuzzleSession } from './puzzleSession.ts';

function lichess(pgn: string, solution: string[], initialPly = pgn.split(' ').length - 1) {
  return {
    game: { id: 'game', pgn },
    puzzle: { id: 'test', rating: 1500, plays: 1, initialPly, solution, themes: ['mate'] },
  };
}

// Légal's mate: Black has just taken the queen on d1.
const LEGAL = lichess('e4 e5 Nf3 d6 Bc4 Bg4 Nc3 g6 Nxe5 Bxd1', ['c4f7', 'e8e7', 'c3d5']);

test('plays a puzzle through, with replies', () => {
  const session = new PuzzleSession(LEGAL);
  assert.equal(session.playerColor, 'w');
  assert.equal(session.game.turn(), 'b');
  assert.equal(session.playSetup()?.to, 'd1');
  assert.equal(session.hint(), 'c4');
  assert.equal(session.attempt({ from: 'c4', to: 'f7' }), 'correct');
  assert.equal(session.playReply()?.to, 'e7');
  assert.equal(session.attempt({ from: 'c3', to: 'd5' }), 'solved');
  assert.ok(session.solved);
  assert.equal(session.hint(), null);
});

test('a wrong move can be taken back and tried again', () => {
  const session = new PuzzleSession(LEGAL);
  session.playSetup();
  const before = session.game.fen();
  assert.equal(session.attempt({ from: 'e5', to: 'f7' }), 'wrong');
  session.game.undo();
  assert.equal(session.game.fen(), before);
  assert.equal(session.attempt({ from: 'c4', to: 'c5' }), 'illegal');
  assert.equal(session.game.fen(), before);
  assert.equal(session.attempt({ from: 'c4', to: 'f7' }), 'correct');
});

test('accepts any checkmate, as Lichess does', () => {
  // Both Ra8 and Rb8 mate; the solution names one.
  const data = lichess('Kh8', ['a1a8'], 0);
  data.game.pgn = '[FEN "6k1/5ppp/8/8/8/8/8/RR4K1 b - - 0 1"]\n\nKh8';
  const session = new PuzzleSession(data);
  session.playSetup();
  assert.equal(session.attempt({ from: 'b1', to: 'b8' }), 'solved');
});

test('understands castling written as king takes rook', () => {
  const session = new PuzzleSession(lichess('e4 e5 Nf3 Nc6 Bc4 Bc5', ['e1h1']));
  session.playSetup();
  assert.equal(session.attempt({ from: 'e1', to: 'g1' }), 'solved');
});

test('fails at once on a puzzle that cannot be played', () => {
  assert.throws(() => new PuzzleSession(lichess('e4 e5', ['a1a5'])), /can't play a1a5/);
});
