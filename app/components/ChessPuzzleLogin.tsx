'use client';

import React, { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { PuzzleSession } from '../../lib/chess/puzzleSession';
import type { Piece } from '../../lib/chess/rules';
import type { LichessPuzzleResponse } from '../../lib/types/chess';
import type { BoardView, Mark } from './chess3d/BoardScene';

// three.js is only downloaded by visitors who choose the puzzle.
const loadBoard = () => import('./chess3d/ChessBoard3D');
const ChessBoard3D = dynamic(loadBoard, { ssr: false });

interface ChessPuzzleLoginProps {
  onPuzzleSolved: () => void;
}

type Tone = 'info' | 'ok' | 'error';
const TONE_CLASS: Record<Tone, string> = { info: 'p-yellow', ok: 'p-ok', error: 'p-red' };

/** How long a move stays on the board before the next thing happens. */
const MOVE_PAUSE_MS = 600;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const PROMOTION_PIECES = [
  { piece: 'q', white: '\u2655', black: '\u265B', label: 'Queen' },
  { piece: 'r', white: '\u2656', black: '\u265C', label: 'Rook' },
  { piece: 'b', white: '\u2657', black: '\u265D', label: 'Bishop' },
  { piece: 'n', white: '\u2658', black: '\u265E', label: 'Knight' },
] as const;

const MATRIX_RAIN_COLS = Array.from({ length: 10 }, (_, i) => ({
  duration: 12 + ((i * 7 + 3) % 18),
  delay: -((i * 13 + 5) % 20),
  bits: Array.from({ length: 160 }, (_, j) => ((i * 31 + j * 17 + 7) * 2654435761 >>> 31) & 1).join(''),
}));

export default function ChessPuzzleLogin({ onPuzzleSolved }: ChessPuzzleLoginProps) {
  const t = useTranslations('puzzle');
  const [session, setSession] = useState<PuzzleSession | null>(null);
  const [pieces, setPieces] = useState<Record<string, Piece>>({});
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<{ text: string; tone: Tone }>({ text: '...', tone: 'info' });
  const [boardReady, setBoardReady] = useState(false);
  const [locked, setLocked] = useState(true);
  const [view, setView] = useState<BoardView>('angled');
  const [selected, setSelected] = useState<string | null>(null);
  const [lastMove, setLastMove] = useState<{ from: string; to: string } | null>(null);
  const [wrongSquare, setWrongSquare] = useState<string | null>(null);
  const [hintSquare, setHintSquare] = useState<string | null>(null);
  const [pendingPromotion, setPendingPromotion] = useState<{ from: string; to: string } | null>(null);
  const [loadingLine, setLoadingLine] = useState(0);
  const isLoading = !session && !error;

  const LOADING_FRAMES = [
    t('loadingFrames.connecting'),
    t('loadingFrames.fetching'),
    t('loadingFrames.parsing'),
    t('loadingFrames.computing'),
    t('loadingFrames.rendering'),
  ];

  useEffect(() => {
    if (!isLoading) return;
    const interval = setInterval(() => {
      setLoadingLine(prev => (prev + 1) % LOADING_FRAMES.length);
    }, 600);
    return () => clearInterval(interval);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLoading]);

  useEffect(() => {
    let cancelled = false;
    void loadBoard(); // start the download while the puzzle is on its way
    async function fetchPuzzle() {
      try {
        const response = await fetch('https://lichess.org/api/puzzle/daily');
        if (!response.ok) throw new Error('Failed to fetch puzzle');
        const loaded = new PuzzleSession(await response.json() as LichessPuzzleResponse);
        if (cancelled) return;
        setPieces(loaded.game.pieces());
        setSession(loaded);
      } catch (err) {
        if (cancelled) return;
        console.error('Error fetching puzzle:', err);
        setError(t('connectionFailed'));
      }
    }
    fetchPuzzle();
    return () => { cancelled = true; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Once the board is on screen, show the opponent's move that sets up the puzzle.
  useEffect(() => {
    if (!session || !boardReady) return;
    const timer = setTimeout(() => {
      const move = session.playSetup();
      if (move) setLastMove(move);
      setPieces(session.game.pieces());
      setStatus({ text: session.playerColor === 'w' ? t('whiteToMove') : t('blackToMove'), tone: 'info' });
      setLocked(false);
    }, MOVE_PAUSE_MS);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, boardReady]);

  async function grantAccess() {
    setStatus({ text: t('accessGranted'), tone: 'ok' });
    await pause(1500);
    onPuzzleSolved();
  }

  async function playMove(from: string, to: string, promotion?: string) {
    if (!session) return;
    const result = session.attempt({ from, to, promotion });
    if (result === 'illegal') return;

    setLocked(true);
    setHintSquare(null);
    setPieces(session.game.pieces());

    if (result === 'wrong') {
      setWrongSquare(to);
      setStatus({ text: t('wrongMove'), tone: 'error' });
      await pause(MOVE_PAUSE_MS);
      session.game.undo();
      setPieces(session.game.pieces());
      setWrongSquare(null);
      setLocked(false);
      return;
    }

    setLastMove({ from, to });
    if (result === 'solved') return grantAccess();

    setStatus({ text: t('correctMove'), tone: 'ok' });
    await pause(MOVE_PAUSE_MS);
    const reply = session.playReply();
    if (reply) setLastMove(reply);
    setPieces(session.game.pieces());
    if (session.solved) return grantAccess();
    setStatus({ text: t('correctContinue', { turn: session.playerColor === 'w' ? t('white') : t('black') }), tone: 'ok' });
    setLocked(false);
  }

  const legalMoves = (from: string) => (locked || pendingPromotion || !session ? [] : session.game.moves(from));
  const canMove = (square: string) => legalMoves(square).length > 0;

  /** Plays the move, or asks for the promotion piece first. Returns false if it isn't legal. */
  function tryMove(from: string, to: string): boolean {
    const move = legalMoves(from).find((m) => m.to === to);
    if (!move) return false;
    setSelected(null);
    if (move.promotion) setPendingPromotion({ from, to });
    else void playMove(from, to);
    return true;
  }

  function handleClick(square: string) {
    if (locked || pendingPromotion) return;
    setHintSquare(null);
    if (selected && selected !== square && tryMove(selected, square)) return;
    setSelected(selected !== square && canMove(square) ? square : null);
  }

  function handleDrop(from: string, to: string | null) {
    // Dropped back where it was, it stays selected, so that a click can finish the move.
    if (to === from) return;
    if (!to || !tryMove(from, to)) setSelected(null);
  }

  const marks = useMemo(() => {
    const list: Mark[] = [];
    if (lastMove) list.push({ square: lastMove.from, kind: 'last' }, { square: lastMove.to, kind: 'last' });
    if (hintSquare) list.push({ square: hintSquare, kind: 'hint' });
    if (wrongSquare) list.push({ square: wrongSquare, kind: 'wrong' });
    if (selected && session) {
      list.push({ square: selected, kind: 'selected' });
      const moves = new Map(session.game.moves(selected).map((move) => [move.to, move]));
      moves.forEach((move, square) => list.push({ square, kind: move.captured ? 'capture' : 'move' }));
    }
    return list;
  }, [session, lastMove, hintSquare, wrongSquare, selected]);

  const terminalStyles = (
    <style>{`
      @import url('https://fonts.googleapis.com/css2?family=Fira+Code:wght@300;400;500;700&display=swap');
      .puzzle-terminal { font-family: 'Fira Code', 'Courier New', monospace; background: #0a0a0a; color: #00ff41; min-height: 100vh; position: relative; overflow: hidden; font-size: 13px; line-height: 1.6; }
      .puzzle-terminal::before { content: ''; position: fixed; inset: 0; background: repeating-linear-gradient(0deg, transparent, transparent 2px, rgba(0,255,65,0.02) 2px, rgba(0,255,65,0.02) 4px); pointer-events: none; z-index: 100; }
      .puzzle-terminal::after { content: ''; position: fixed; inset: 0; background: radial-gradient(ellipse at center, transparent 50%, rgba(0,0,0,0.6) 100%); pointer-events: none; z-index: 99; }
      .p-phosphor { text-shadow: 0 0 3px #00ff4144, 0 0 6px #00ff4111; }
      .p-dim { color: #444; } .p-blue { color: #00aaff; } .p-yellow { color: #ffd93d; } .p-red { color: #ff6b6b; } .p-ok { color: #28c840; }
      @keyframes pBlink { 0%, 100% { opacity: 1; } 50% { opacity: 0; } }
      .p-matrix-col { position: absolute; top: -100%; font-size: 12px; color: #00ff4110; writing-mode: vertical-rl; animation: pMatrixFall linear infinite; white-space: nowrap; }
      @keyframes pMatrixFall { 0% { transform: translateY(-100%); } 100% { transform: translateY(calc(100vh + 100%)); } }
      @keyframes pPulse { 0%, 100% { opacity: 0.6; } 50% { opacity: 1; } }
      .p-loading-pulse { animation: pPulse 1.5s ease-in-out infinite; }
      @keyframes pFadeIn { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
      .p-fade-in { animation: pFadeIn 0.4s ease-out both; }
      .p-hint-btn { font-family: 'Fira Code', monospace; font-size: 12px; color: #00aaff; background: transparent; border: 1px solid #00aaff33; padding: 6px 16px; cursor: pointer; transition: all 0.2s; }
      .p-hint-btn:hover:not(:disabled) { border-color: #00aaff; box-shadow: 0 0 10px #00aaff22; color: #ffd93d; }
      .p-hint-btn:disabled { color: #333; border-color: #1a1a1a; cursor: not-allowed; }
      .p-promo-btn { font-family: 'Fira Code', monospace; width: 56px; height: 56px; background: #111; border: 1px solid #00ff4133; color: #00ff41; font-size: 28px; cursor: pointer; transition: all 0.2s; display: flex; align-items: center; justify-content: center; }
      .p-promo-btn:hover { background: #1a2a1a; border-color: #00ff41; box-shadow: 0 0 12px #00ff4122; }
    `}</style>
  );

  if (isLoading) {
    return (
      <>{terminalStyles}
        <div className="puzzle-terminal">
          <div className="fixed inset-0 overflow-hidden pointer-events-none opacity-30">
            {MATRIX_RAIN_COLS.map((col, i) => (<div key={i} className="p-matrix-col" style={{ left: `${i * 10}%`, animationDuration: `${col.duration}s`, animationDelay: `${col.delay}s` }}>{col.bits}</div>))}
          </div>
          <div className="relative z-10 min-h-screen flex items-center justify-center">
            <div className="p-phosphor text-center">
              <pre className="text-[10px] sm:text-xs p-yellow mb-6">{`
   ♚ ♛ ♜ ♝ ♞ ♟
  CHESS  PUZZLE
  AUTH  SYSTEM
   ♙ ♘ ♗ ♖ ♕ ♔
`}</pre>
              <div className="text-left inline-block">
                {LOADING_FRAMES.slice(0, loadingLine + 1).map((line, i) => (
                  <div key={i} className={i < loadingLine ? 'p-dim' : 'p-loading-pulse'}>
                    {i < loadingLine && <span className="p-ok">[OK] </span>}
                    {i === loadingLine && <span className="p-yellow">[..] </span>}
                    {line}
                  </div>
                ))}
              </div>
              <div className="mt-4 p-dim text-xs">{t('fetchingFrom')}</div>
            </div>
          </div>
        </div>
      </>
    );
  }

  if (error) {
    return (
      <>{terminalStyles}
        <div className="puzzle-terminal">
          <div className="relative z-10 min-h-screen flex items-center justify-center">
            <div className="p-phosphor text-center max-w-md">
              <div className="p-red text-lg mb-4">{t('systemError')}</div>
              <div className="p-red mb-6">{error}</div>
              <div className="p-dim mb-6">
                <div>{t('possibleCauses')}</div>
                <div className="ml-4">{t('networkIssues')}</div>
                <div className="ml-4">{t('rateLimiting')}</div>
                <div className="ml-4">{t('serviceUnavailable')}</div>
              </div>
              <button onClick={() => window.location.reload()} className="p-hint-btn">$ sudo retry --force</button>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>{terminalStyles}
      <div className="puzzle-terminal">
        <div className="fixed inset-0 overflow-hidden pointer-events-none opacity-20">
          {MATRIX_RAIN_COLS.map((col, i) => (<div key={i} className="p-matrix-col" style={{ left: `${i * 10}%`, animationDuration: `${col.duration}s`, animationDelay: `${col.delay}s` }}>{col.bits}</div>))}
        </div>
        <div className="relative z-10 min-h-screen flex flex-col items-center justify-center gap-4 p-4">
          <div className="p-phosphor text-center p-fade-in">
            <div className="text-xs p-dim mb-1">$ ./chess-auth --puzzle daily</div>
            <div className="text-lg sm:text-xl p-yellow mb-1">{t('title')}</div>
            {session && (
              <div className="text-xs p-dim">
                <span className="p-blue">{t('rating')}:</span> {session.rating}
                <span className="mx-2">|</span>
                <span className="p-blue">{t('theme')}:</span>{' '}
                <span className="capitalize">{session.themes[0] || 'tactical'}</span>
              </div>
            )}
          </div>
          <div className="p-fade-in w-full max-w-[min(94vw,760px,80vh)] aspect-[10/9] relative" style={{ animationDelay: '0.1s' }}>
            {!boardReady && (
              <div className="absolute inset-0 flex items-center justify-center p-dim text-xs p-loading-pulse">
                {t('loadingFrames.rendering')}
              </div>
            )}
            {session && (
              <ChessBoard3D
                pieces={pieces}
                marks={marks}
                side={session.playerColor}
                view={view}
                canMove={canMove}
                onClick={handleClick}
                onDragStart={(square) => { setHintSquare(null); setSelected(square); }}
                onDrop={handleDrop}
                onReady={() => setBoardReady(true)}
                onError={(err) => {
                  console.error('Error showing the 3D board:', err);
                  setError(t('boardFailed'));
                }}
              />
            )}
            {pendingPromotion && (
              <div className="absolute inset-0 bg-black/80 flex items-center justify-center z-10">
                <div className="border border-[#00ff4133] bg-[#0a0a0a] p-4">
                  <p className="p-blue text-xs mb-3 text-center">{t('selectPromotion')}</p>
                  <div className="flex gap-2">
                    {PROMOTION_PIECES.map(({ piece, white, black, label }) => (
                      <button key={piece} onClick={() => { const { from, to } = pendingPromotion; setPendingPromotion(null); void playMove(from, to, piece); }} className="p-promo-btn" title={label}>
                        {session?.playerColor === 'w' ? white : black}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
          <div className="p-phosphor text-center p-fade-in" style={{ animationDelay: '0.2s' }}>
            <div role="status" className={`text-sm font-medium mb-1 ${TONE_CLASS[status.tone]}`}>
              {status.text}
            </div>
            <div className="text-xs p-dim mb-3">{t('clickOrDrag')}</div>
            <div className="flex gap-2 justify-center">
              <button onClick={() => setHintSquare(session?.hint() ?? null)} disabled={locked} className="p-hint-btn">--hint</button>
              <button onClick={() => setView(view === 'top' ? 'angled' : 'top')} className="p-hint-btn">
                {view === 'top' ? '--view=3d' : '--view=top'}
              </button>
            </div>
          </div>
          <div className="text-[10px] p-dim text-center">{t('fetchingFrom')}</div>
        </div>
      </div>
    </>
  );
}
