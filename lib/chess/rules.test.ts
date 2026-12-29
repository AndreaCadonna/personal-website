import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Chess } from 'chess.js';
import { ChessGame, parsePgn, START_FEN } from './rules.ts';

function perft(game: ChessGame, depth: number): number {
  const moves = game.moves();
  if (depth === 1) return moves.length;
  let nodes = 0;
  for (const move of moves) {
    game.move(move);
    nodes += perft(game, depth - 1);
    game.undo();
  }
  return nodes;
}

// Published counts: https://www.chessprogramming.org/Perft_Results
const PERFT: [name: string, fen: string, counts: number[]][] = [
  ['start', START_FEN, [20, 400, 8902, 197281]],
  ['castling, pins and en passant', 'r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1', [48, 2039, 97862]],
  ['en passant that uncovers check', '8/2p5/3p4/KP5r/1R3p1k/8/4P1P1/8 w - - 0 1', [14, 191, 2812, 43238]],
  ['promotions', 'r3k2r/Pppp1ppp/1b3nbN/nP6/BBP1P3/q4N2/Pp1P2PP/R2Q1RK1 w kq - 0 1', [6, 264, 9467]],
  ['promotion with capture', 'rnbq1k1r/pp1Pbppp/2p5/8/2B5/8/PPP1NnPP/RNBQK2R w KQ - 1 8', [44, 1486, 62379]],
  ['middlegame', 'r4rk1/1pp1qppp/p1np1n2/2b1p1B1/2B1P1b1/P1NP1N2/1PP1QPPP/R4RK1 w - - 0 10', [46, 2079, 89890]],
];

for (const [name, fen, counts] of PERFT) {
  test(`perft: ${name}`, () => {
    counts.forEach((count, i) => assert.equal(perft(new ChessGame(fen), i + 1), count, `depth ${i + 1}`));
  });
}

test('random games match chess.js at every move', () => {
  let seed = 20260101;
  const random = (n: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return (seed >>> 8) % n;
  };
  for (let g = 0; g < 12; g++) {
    const ours = new ChessGame();
    const theirs = new Chess();
    for (let ply = 0; ply < 160 && !theirs.isGameOver(); ply++) {
      const moves = ours.moves();
      assert.deepEqual(moves.map((m) => ours.san(m)).sort(), theirs.moves().sort(), ours.fen());
      const san = ours.san(moves[random(moves.length)]);
      assert.ok(ours.moveSan(san), san);
      theirs.move(san);
      assert.equal(ours.fen(), theirs.fen());
      assert.equal(ours.inCheck(), theirs.inCheck());
      assert.equal(ours.isCheckmate(), theirs.isCheckmate());
      assert.equal(ours.isDraw(), theirs.isDraw(), ours.fen());
    }
    while (ours.undo());
    assert.equal(ours.fen(), START_FEN);
  }
});

test('refuses illegal moves and leaves the position alone', () => {
  const game = new ChessGame();
  for (const [from, to] of [['e2', 'e5'], ['e7', 'e5'], ['e4', 'e5'], ['a1', 'a3'], ['z9', 'e4']]) {
    assert.equal(game.move({ from, to }), null);
  }
  assert.equal(game.moveSan('Qh5'), null);
  assert.equal(game.fen(), START_FEN);
});

test('a promotion must name its piece', () => {
  const game = new ChessGame('8/P6k/8/8/8/8/8/K7 w - - 0 1');
  assert.equal(game.move({ from: 'a7', to: 'a8' }), null);
  assert.equal(game.moveUci('a7a8n')?.promotion, 'n');
  assert.deepEqual(game.get('a8'), { color: 'w', type: 'n' });
});

test('recognises how games end', () => {
  const mate = new ChessGame();
  ['f3', 'e5', 'g4', 'Qh4#'].forEach((san) => assert.ok(mate.moveSan(san)));
  assert.ok(mate.isCheckmate());
  assert.ok(new ChessGame('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1').isStalemate());
  assert.ok(new ChessGame('7k/8/8/8/8/8/8/KB6 w - - 0 1').isInsufficientMaterial());
  assert.ok(!new ChessGame('7k/8/8/8/8/8/8/KR6 w - - 0 1').isInsufficientMaterial());
  const shuffle = new ChessGame();
  for (let i = 0; i < 2; i++) ['Nf3', 'Nf6', 'Ng1', 'Ng8'].forEach((san) => shuffle.moveSan(san));
  assert.ok(shuffle.isThreefoldRepetition());
});

test('rejects malformed FENs', () => {
  for (const fen of ['', '8/8/8/8/8/8/8/8 w - - 0 1', START_FEN.replace(' w ', ' x '), START_FEN.replace('8', '7')]) {
    assert.throws(() => new ChessGame(fen), /Invalid FEN/);
  }
});

test('reads the main line of a PGN', () => {
  const { tags, sans } = parsePgn(`[Event "A \\"big\\" one"]
[FEN "${START_FEN}"]

1. e4 {best (by test)} e5 2.Nf3 (2. f4 exf4 (2... d5)) 2... Nc6 $1 3. Bb5 ; Ruy Lopez
a6 4. O-O 1/2-1/2`);
  assert.equal(tags.Event, 'A "big" one');
  assert.equal(tags.FEN, START_FEN);
  assert.deepEqual(sans, ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'O-O']);
});
