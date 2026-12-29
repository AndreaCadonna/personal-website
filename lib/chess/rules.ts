/**
 * Chess rules, written from scratch: board state, legal move generation,
 * making and unmaking moves, game-end detection, FEN, SAN and PGN.
 *
 * The board is a 0x88 array: a square is `rank * 16 + file`, with a1 = 0, so
 * `square & 0x88` is non-zero exactly when a step has left the board.
 */

export type Color = 'w' | 'b';
export type PieceType = 'p' | 'n' | 'b' | 'r' | 'q' | 'k';
export type PromotionType = 'n' | 'b' | 'r' | 'q';

export interface Piece {
  color: Color;
  type: PieceType;
}

export interface Move {
  from: string;
  to: string;
  color: Color;
  piece: PieceType;
  captured?: PieceType;
  promotion?: PromotionType;
  enPassant?: boolean;
  castle?: 'k' | 'q';
}

export interface MoveInput {
  from: string;
  to: string;
  promotion?: string;
}

/** What `undo` needs beyond the move itself. */
interface Undo {
  move: Move;
  castling: number;
  epSquare: number;
  halfmoves: number;
  fullmoves: number;
}

export const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const KNIGHT_STEPS = [33, 31, 18, 14, -33, -31, -18, -14];
const BISHOP_STEPS = [17, 15, -17, -15];
const ROOK_STEPS = [16, 1, -16, -1];
const KING_STEPS = [...BISHOP_STEPS, ...ROOK_STEPS];
const PROMOTIONS: PromotionType[] = ['q', 'r', 'b', 'n'];

// Castling rights, one bit each.
const WK = 1, WQ = 2, BK = 4, BQ = 8;
const A1 = 0, E1 = 4, H1 = 7, A8 = 112, E8 = 116, H8 = 119;

/** A move from or to one of these squares ends the rights listed for it. */
const RIGHTS_LOST: Record<number, number> = {
  [A1]: WQ, [E1]: WK | WQ, [H1]: WK,
  [A8]: BQ, [E8]: BK | BQ, [H8]: BK,
};

const NO_SQUARE = -1;

const opposite = (color: Color): Color => (color === 'w' ? 'b' : 'w');
const fileOf = (sq: number) => sq & 7;
const rankOf = (sq: number) => sq >> 4;

function toName(sq: number): string {
  return 'abcdefgh'[fileOf(sq)] + (rankOf(sq) + 1);
}

function toIndex(name: string): number {
  if (!/^[a-h][1-8]$/.test(name)) return NO_SQUARE;
  return (Number(name[1]) - 1) * 16 + 'abcdefgh'.indexOf(name[0]);
}

export class ChessGame {
  private board: (Piece | null)[] = [];
  private kings: Record<Color, number> = { w: NO_SQUARE, b: NO_SQUARE };
  private side: Color = 'w';
  private castling = 0;
  /** Square a pawn just skipped, whether or not anything can capture there. */
  private epSquare = NO_SQUARE;
  private halfmoves = 0;
  private fullmoves = 1;
  private undoStack: Undo[] = [];

  constructor(fen: string = START_FEN) {
    this.load(fen);
  }

  // --- Position -----------------------------------------------------------

  load(fen: string): void {
    const [placement, side, castling = '-', ep = '-', half = '0', full = '1'] = fen.trim().split(/\s+/);
    const fail = (why: string): never => { throw new Error(`Invalid FEN (${why}): ${fen}`); };

    const rows = placement.split('/');
    if (rows.length !== 8) fail('needs 8 ranks');
    if (side !== 'w' && side !== 'b') fail('side to move');

    const board: (Piece | null)[] = new Array(128).fill(null);
    const kings: Record<Color, number> = { w: NO_SQUARE, b: NO_SQUARE };
    rows.forEach((row, i) => {
      const rank = 7 - i;
      let file = 0;
      for (const ch of row) {
        if (/[1-8]/.test(ch)) { file += Number(ch); continue; }
        if (!/[pnbrqk]/i.test(ch) || file > 7) fail(`rank ${rank + 1}`);
        const type = ch.toLowerCase() as PieceType;
        const color: Color = ch === type ? 'b' : 'w';
        const sq = rank * 16 + file;
        if (type === 'k') {
          if (kings[color] !== NO_SQUARE) fail('two kings of one color');
          kings[color] = sq;
        }
        if (type === 'p' && (rank === 0 || rank === 7)) fail('pawn on the last rank');
        board[sq] = { color, type };
        file++;
      }
      if (file !== 8) fail(`rank ${rank + 1}`);
    });
    if (kings.w === NO_SQUARE || kings.b === NO_SQUARE) fail('missing king');

    this.board = board;
    this.kings = kings;
    this.side = side as Color;
    this.castling = 0;
    // Keep only the rights that the pieces' places allow.
    const at = (sq: number, color: Color, type: PieceType) => board[sq]?.color === color && board[sq]?.type === type;
    if (castling.includes('K') && at(E1, 'w', 'k') && at(H1, 'w', 'r')) this.castling |= WK;
    if (castling.includes('Q') && at(E1, 'w', 'k') && at(A1, 'w', 'r')) this.castling |= WQ;
    if (castling.includes('k') && at(E8, 'b', 'k') && at(H8, 'b', 'r')) this.castling |= BK;
    if (castling.includes('q') && at(E8, 'b', 'k') && at(A8, 'b', 'r')) this.castling |= BQ;
    this.epSquare = toIndex(ep);
    this.halfmoves = Number(half) || 0;
    this.fullmoves = Number(full) || 1;
    this.undoStack = [];
  }

  fen(): string {
    const rows: string[] = [];
    for (let rank = 7; rank >= 0; rank--) {
      let row = '';
      let empty = 0;
      for (let file = 0; file < 8; file++) {
        const piece = this.board[rank * 16 + file];
        if (!piece) { empty++; continue; }
        if (empty) { row += empty; empty = 0; }
        row += piece.color === 'w' ? piece.type.toUpperCase() : piece.type;
      }
      rows.push(row + (empty || ''));
    }
    const rights = (this.castling & WK ? 'K' : '') + (this.castling & WQ ? 'Q' : '')
      + (this.castling & BK ? 'k' : '') + (this.castling & BQ ? 'q' : '');
    // Name the en passant square only when a capture there is legal, so that
    // equal positions have equal FENs.
    const ep = this.moves().some((m) => m.enPassant) ? toName(this.epSquare) : '-';
    return `${rows.join('/')} ${this.side} ${rights || '-'} ${ep} ${this.halfmoves} ${this.fullmoves}`;
  }

  turn(): Color {
    return this.side;
  }

  get(square: string): Piece | null {
    const sq = toIndex(square);
    return sq === NO_SQUARE ? null : this.board[sq];
  }

  /** Every occupied square, keyed by its name. */
  pieces(): Record<string, Piece> {
    const result: Record<string, Piece> = {};
    this.board.forEach((piece, sq) => { if (piece) result[toName(sq)] = { ...piece }; });
    return result;
  }

  // --- Moves --------------------------------------------------------------

  /** Legal moves for the side to move, or only those from one square. */
  moves(from?: string): Move[] {
    const only = from === undefined ? undefined : toIndex(from);
    if (only === NO_SQUARE) return [];
    const us = this.side;
    return this.pseudoMoves(only).filter((move) => {
      this.apply(move);
      const legal = !this.attacked(this.kings[us], opposite(us));
      this.undo();
      return legal;
    });
  }

  /** Plays a move if it is legal, and returns it. Returns null otherwise. */
  move(input: MoveInput): Move | null {
    const move = this.moves(input.from).find(
      (m) => m.to === input.to && m.promotion === (m.promotion ? input.promotion : undefined),
    );
    if (move) this.apply(move);
    return move ?? null;
  }

  /** Plays a move in UCI notation, such as `e2e4` or `e7e8q`. */
  moveUci(uci: string): Move | null {
    return this.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  }

  /** Plays a move in SAN, such as `Nbd7`, `exd6`, `O-O` or `e8=Q+`. */
  moveSan(san: string): Move | null {
    const text = san.replace(/[+#!?]+$/, '').replace(/0/g, 'O');
    let move: Move | undefined;
    if (text === 'O-O' || text === 'O-O-O') {
      const wing = text === 'O-O' ? 'k' : 'q';
      move = this.moves().find((m) => m.castle === wing);
    } else {
      const parts = /^([NBRQK])?([a-h])?([1-8])?x?([a-h][1-8])(?:=?([NBRQ]))?$/.exec(text);
      if (!parts) return null;
      const [, letter, file, rank, to, promotion] = parts;
      const matches = this.moves().filter((m) =>
        m.piece === (letter?.toLowerCase() ?? 'p')
        && m.to === to
        && m.promotion === promotion?.toLowerCase()
        && (!file || m.from[0] === file)
        && (!rank || m.from[1] === rank));
      if (matches.length !== 1) return null; // illegal or ambiguous
      move = matches[0];
    }
    if (move) this.apply(move);
    return move ?? null;
  }

  /** SAN for a legal move in the current position. */
  san(move: Move): string {
    let text: string;
    if (move.castle) {
      text = move.castle === 'k' ? 'O-O' : 'O-O-O';
    } else {
      let origin = '';
      if (move.piece === 'p') {
        if (move.captured) origin = move.from[0];
      } else {
        const rivals = this.moves().filter((m) => m.piece === move.piece && m.to === move.to && m.from !== move.from);
        if (rivals.length) {
          if (!rivals.some((m) => m.from[0] === move.from[0])) origin = move.from[0];
          else if (!rivals.some((m) => m.from[1] === move.from[1])) origin = move.from[1];
          else origin = move.from;
        }
      }
      text = (move.piece === 'p' ? '' : move.piece.toUpperCase()) + origin
        + (move.captured ? 'x' : '') + move.to
        + (move.promotion ? `=${move.promotion.toUpperCase()}` : '');
    }
    this.apply(move);
    if (this.isCheckmate()) text += '#';
    else if (this.inCheck()) text += '+';
    this.undo();
    return text;
  }

  /** Takes back the last move. Returns it, or null at the start. */
  undo(): Move | null {
    const last = this.undoStack.pop();
    if (!last) return null;
    const { move } = last;
    const from = toIndex(move.from);
    const to = toIndex(move.to);
    const us = move.color;

    this.board[from] = { color: us, type: move.piece };
    this.board[to] = null;
    if (move.captured) {
      this.board[move.enPassant ? this.passedPawn(to, us) : to] = { color: opposite(us), type: move.captured };
    }
    if (move.piece === 'k') this.kings[us] = from;
    if (move.castle) {
      const [rookFrom, rookTo] = this.castlingRook(from, move.castle);
      this.board[rookFrom] = this.board[rookTo];
      this.board[rookTo] = null;
    }
    this.side = us;
    this.castling = last.castling;
    this.epSquare = last.epSquare;
    this.halfmoves = last.halfmoves;
    this.fullmoves = last.fullmoves;
    return move;
  }

  // --- State of the game --------------------------------------------------

  inCheck(): boolean {
    return this.attacked(this.kings[this.side], opposite(this.side));
  }

  isCheckmate(): boolean {
    return this.inCheck() && this.moves().length === 0;
  }

  isStalemate(): boolean {
    return !this.inCheck() && this.moves().length === 0;
  }

  /** True when no sequence of moves can mate: K v K, K+minor v K, or only bishops all on one color. */
  isInsufficientMaterial(): boolean {
    const extras: { type: PieceType; shade: number }[] = [];
    this.board.forEach((piece, sq) => {
      if (piece && piece.type !== 'k') extras.push({ type: piece.type, shade: (fileOf(sq) + rankOf(sq)) % 2 });
    });
    if (extras.length === 0) return true;
    if (extras.length === 1) return extras[0].type === 'n' || extras[0].type === 'b';
    return extras.every((p) => p.type === 'b' && p.shade === extras[0].shade);
  }

  isFiftyMoves(): boolean {
    return this.halfmoves >= 100;
  }

  isThreefoldRepetition(): boolean {
    const key = () => this.fen().split(' ').slice(0, 4).join(' ');
    const now = key();
    let count = 1;
    const undone: Move[] = [];
    // A capture or pawn move can't be repeated, so there's no need to look past one.
    for (let left = this.halfmoves; left > 0 && this.undoStack.length > 0; left--) {
      undone.push(this.undo()!);
      if (key() === now) count++;
    }
    while (undone.length) this.apply(undone.pop()!);
    return count >= 3;
  }

  isDraw(): boolean {
    return this.isStalemate() || this.isInsufficientMaterial() || this.isFiftyMoves() || this.isThreefoldRepetition();
  }

  // --- Internals ----------------------------------------------------------

  /** Moves that follow how pieces move, but may leave their own king in check. */
  private pseudoMoves(only?: number): Move[] {
    const us = this.side;
    const moves: Move[] = [];

    const add = (from: number, to: number, extra: Partial<Move> = {}) => {
      const target = this.board[to];
      moves.push({
        from: toName(from), to: toName(to), color: us, piece: this.board[from]!.type,
        ...(target ? { captured: target.type } : {}),
        ...extra,
      });
    };

    for (let from = 0; from < 128; from++) {
      if (from & 0x88 || (only !== undefined && from !== only)) continue;
      const piece = this.board[from];
      if (!piece || piece.color !== us) continue;

      switch (piece.type) {
        case 'p': this.pawnMoves(from, add); break;
        case 'n': this.stepMoves(from, KNIGHT_STEPS, false, add); break;
        case 'b': this.stepMoves(from, BISHOP_STEPS, true, add); break;
        case 'r': this.stepMoves(from, ROOK_STEPS, true, add); break;
        case 'q': this.stepMoves(from, KING_STEPS, true, add); break;
        case 'k':
          this.stepMoves(from, KING_STEPS, false, add);
          this.castlingMoves(from, add);
          break;
      }
    }
    return moves;
  }

  private pawnMoves(from: number, add: (from: number, to: number, extra?: Partial<Move>) => void): void {
    const us = this.side;
    const forward = us === 'w' ? 16 : -16;
    const startRank = us === 'w' ? 1 : 6;
    const lastRank = us === 'w' ? 7 : 0;
    const addPawn = (to: number, extra: Partial<Move> = {}) => {
      if (rankOf(to) === lastRank) PROMOTIONS.forEach((promotion) => add(from, to, { promotion }));
      else add(from, to, extra);
    };

    const one = from + forward;
    if (!(one & 0x88) && !this.board[one]) {
      addPawn(one);
      if (rankOf(from) === startRank && !this.board[one + forward]) addPawn(one + forward);
    }
    for (const side of [-1, 1]) {
      const to = one + side;
      if (to & 0x88) continue;
      const target = this.board[to];
      if (target) {
        if (target.color !== us) addPawn(to);
      } else if (to === this.epSquare) {
        const passed = this.board[this.passedPawn(to, us)];
        if (passed?.type === 'p' && passed.color !== us) addPawn(to, { captured: 'p', enPassant: true });
      }
    }
  }

  private stepMoves(from: number, steps: number[], slides: boolean, add: (from: number, to: number) => void): void {
    for (const step of steps) {
      for (let to = from + step; !(to & 0x88); to += step) {
        const target = this.board[to];
        if (target?.color !== this.side) add(from, to);
        if (target || !slides) break;
      }
    }
  }

  private castlingMoves(from: number, add: (from: number, to: number, extra?: Partial<Move>) => void): void {
    const us = this.side;
    const them = opposite(us);
    const [kingside, queenside] = us === 'w' ? [WK, WQ] : [BK, BQ];
    if (!(this.castling & (kingside | queenside)) || this.attacked(from, them)) return;
    const empty = (...squares: number[]) => squares.every((sq) => !this.board[sq]);
    // The king may not pass through check. `moves` tests the square it lands on.
    if (this.castling & kingside && empty(from + 1, from + 2) && !this.attacked(from + 1, them)) {
      add(from, from + 2, { castle: 'k' });
    }
    if (this.castling & queenside && empty(from - 1, from - 2, from - 3) && !this.attacked(from - 1, them)) {
      add(from, from - 2, { castle: 'q' });
    }
  }

  /** Whether any piece of color `by` attacks a square. */
  private attacked(sq: number, by: Color): boolean {
    const isAt = (at: number, ...types: PieceType[]) => {
      if (at & 0x88) return false;
      const piece = this.board[at];
      return !!piece && piece.color === by && types.includes(piece.type);
    };
    // A white pawn attacks upward, so look for it one rank below.
    const back = by === 'w' ? -16 : 16;
    if (isAt(sq + back - 1, 'p') || isAt(sq + back + 1, 'p')) return true;
    if (KNIGHT_STEPS.some((step) => isAt(sq + step, 'n'))) return true;
    if (KING_STEPS.some((step) => isAt(sq + step, 'k'))) return true;

    const slidesFrom = (steps: number[], type: PieceType) => steps.some((step) => {
      let at = sq + step;
      while (!(at & 0x88) && !this.board[at]) at += step;
      return isAt(at, type, 'q');
    });
    return slidesFrom(BISHOP_STEPS, 'b') || slidesFrom(ROOK_STEPS, 'r');
  }

  private apply(move: Move): void {
    this.undoStack.push({
      move, castling: this.castling, epSquare: this.epSquare, halfmoves: this.halfmoves, fullmoves: this.fullmoves,
    });
    const from = toIndex(move.from);
    const to = toIndex(move.to);
    const us = move.color;

    this.board[from] = null;
    if (move.enPassant) this.board[this.passedPawn(to, us)] = null;
    this.board[to] = { color: us, type: move.promotion ?? move.piece };
    if (move.piece === 'k') this.kings[us] = to;
    if (move.castle) {
      const [rookFrom, rookTo] = this.castlingRook(from, move.castle);
      this.board[rookTo] = this.board[rookFrom];
      this.board[rookFrom] = null;
    }

    this.castling &= ~((RIGHTS_LOST[from] ?? 0) | (RIGHTS_LOST[to] ?? 0));
    this.epSquare = move.piece === 'p' && Math.abs(to - from) === 32 ? (from + to) / 2 : NO_SQUARE;
    this.halfmoves = move.piece === 'p' || move.captured ? 0 : this.halfmoves + 1;
    if (us === 'b') this.fullmoves++;
    this.side = opposite(us);
  }

  /** Where the pawn stands that an en passant capture onto `to` removes. */
  private passedPawn(to: number, us: Color): number {
    return us === 'w' ? to - 16 : to + 16;
  }

  private castlingRook(kingFrom: number, wing: 'k' | 'q'): [from: number, to: number] {
    return wing === 'k' ? [kingFrom + 3, kingFrom + 1] : [kingFrom - 4, kingFrom - 1];
  }
}

export function toUci(move: Move): string {
  return move.from + move.to + (move.promotion ?? '');
}

/**
 * Reads a PGN's tags and its main line, skipping comments, variations,
 * annotation codes, move numbers and the result. The moves are not checked.
 */
export function parsePgn(pgn: string): { tags: Record<string, string>; sans: string[] } {
  const tags: Record<string, string> = {};
  const body = pgn.replace(/^\s*\[(\w+)\s+"((?:[^"\\]|\\.)*)"\]\s*$/gm, (_, name: string, value: string) => {
    tags[name] = value.replace(/\\(.)/g, '$1');
    return '';
  });

  let depth = 0;
  let mainLine = '';
  for (const ch of body.replace(/\{[^}]*\}/g, ' ').replace(/;.*$/gm, ' ')) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0) mainLine += ch;
  }

  const sans = mainLine
    .replace(/\$\d+/g, ' ')
    .replace(/\b\d+\.+/g, ' ')
    .split(/\s+/)
    .filter((token) => token && !/^(1-0|0-1|1\/2-1\/2|\*|[!?]+)$/.test(token));
  return { tags, sans };
}
