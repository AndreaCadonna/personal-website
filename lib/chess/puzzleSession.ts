import { ChessGame, parsePgn, toUci } from './rules.ts';
import type { Color, Move, MoveInput } from './rules.ts';
import type { LichessPuzzleResponse } from '../types/chess';

export type AttemptResult = 'illegal' | 'wrong' | 'correct' | 'solved';

/**
 * One Lichess puzzle being solved. It starts one move before the puzzle, so
 * that the opponent's last move can be shown with `playSetup`. After that the
 * player and the opponent alternate through the solution.
 */
export class PuzzleSession {
  readonly game: ChessGame;
  readonly playerColor: Color;
  readonly rating: number;
  readonly themes: string[];
  private readonly setupSan: string | undefined;
  private readonly solution: string[];
  private step = 0;

  constructor({ game, puzzle }: LichessPuzzleResponse) {
    const { tags, sans } = parsePgn(game.pgn);
    this.game = new ChessGame(tags.FEN);
    sans.slice(0, puzzle.initialPly).forEach((san) => {
      if (!this.game.moveSan(san)) throw new Error(`Puzzle ${puzzle.id}: can't play ${san} in ${this.game.fen()}`);
    });
    this.setupSan = sans[puzzle.initialPly];
    this.rating = puzzle.rating;
    this.themes = puzzle.themes;

    // Play it all through once, so a puzzle that can't be solved fails here and not halfway.
    const trial = new ChessGame(this.game.fen());
    if (this.setupSan && !trial.moveSan(this.setupSan)) {
      throw new Error(`Puzzle ${puzzle.id}: can't play ${this.setupSan} in ${trial.fen()}`);
    }
    this.playerColor = trial.turn();
    this.solution = puzzle.solution.map((uci) => {
      const move = trial.moveUci(castlingToKingMove(trial, uci));
      if (!move) throw new Error(`Puzzle ${puzzle.id}: can't play ${uci} in ${trial.fen()}`);
      return toUci(move);
    });
    if (this.solution.length === 0) throw new Error(`Puzzle ${puzzle.id}: no solution`);
  }

  /** Plays the opponent's move that leads into the puzzle, if there is one. */
  playSetup(): Move | null {
    return this.setupSan ? this.game.moveSan(this.setupSan) : null;
  }

  get solved(): boolean {
    return this.step >= this.solution.length;
  }

  /** The square of the piece to move next, for a hint. */
  hint(): string | null {
    return this.solved ? null : this.solution[this.step].slice(0, 2);
  }

  /**
   * Tries the player's move. A `wrong` move is left on the board so it can be
   * shown: call `game.undo()` to take it back. As on Lichess, any checkmate
   * solves the puzzle.
   */
  attempt(input: MoveInput): AttemptResult {
    if (this.solved) return 'illegal';
    const move = this.game.move(input);
    if (!move) return 'illegal';
    if (this.game.isCheckmate()) {
      this.step = this.solution.length;
    } else if (toUci(move) === this.solution[this.step]) {
      this.step++;
    } else {
      return 'wrong';
    }
    return this.solved ? 'solved' : 'correct';
  }

  /** Plays the opponent's answer from the solution. */
  playReply(): Move | null {
    if (this.solved) return null;
    return this.game.moveUci(this.solution[this.step++]);
  }
}

/** Rewrites castling given as "king takes own rook" (e1h1) as the king's own move (e1g1). */
function castlingToKingMove(game: ChessGame, uci: string): string {
  const from = game.get(uci.slice(0, 2));
  const to = game.get(uci.slice(2, 4));
  if (from?.type !== 'k' || to?.type !== 'r' || from.color !== to.color) return uci;
  return uci.slice(0, 2) + (uci[2] > uci[0] ? 'g' : 'c') + uci[1];
}
