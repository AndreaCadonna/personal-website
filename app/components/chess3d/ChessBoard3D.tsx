'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Color, Piece } from '../../../lib/chess/rules';
import { BoardScene, loadChessSet } from './BoardScene';
import type { BoardHandlers, BoardView, Mark } from './BoardScene';

interface ChessBoard3DProps extends BoardHandlers {
  pieces: Record<string, Piece>;
  marks: Mark[];
  /** Whose side of the board the camera is on. */
  side: Color;
  view: BoardView;
  /** Called once the board is on screen. */
  onReady?: () => void;
  /** Called if the model can't load or the browser has no WebGL. */
  onError?: (error: unknown) => void;
}

/** A 3D chessboard. Fills its parent, and leaves the rules to whoever handles its events. */
export default function ChessBoard3D(props: ChessBoard3DProps) {
  const { pieces, marks, side, view } = props;
  const container = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<BoardScene | null>(null);

  // The scene lives longer than one render, so it calls whatever the latest props hold.
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });

  useEffect(() => {
    let created: BoardScene | null = null;
    let cancelled = false;
    loadChessSet().then((geometries) => {
      if (cancelled || !container.current) return;
      created = new BoardScene(container.current, geometries, {
        canMove: (square) => latest.current.canMove(square),
        onClick: (square) => latest.current.onClick(square),
        onDragStart: (square) => latest.current.onDragStart(square),
        onDrop: (from, to) => latest.current.onDrop(from, to),
      });
      created.setCamera(latest.current.side, latest.current.view, false);
      setScene(created);
      latest.current.onReady?.();
    }).catch((error) => {
      if (!cancelled) latest.current.onError?.(error);
    });
    return () => {
      cancelled = true;
      created?.dispose();
    };
  }, []);

  useEffect(() => { scene?.setPieces(pieces); }, [scene, pieces]);
  useEffect(() => { scene?.setMarks(marks); }, [scene, marks]);
  useEffect(() => { scene?.setCamera(side, view, true); }, [scene, side, view]);

  return <div ref={container} className="absolute inset-0" />;
}
