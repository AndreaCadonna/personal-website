import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { matchPieces } from '../../../lib/chess/matchPieces';
import type { Color, Piece, PieceType } from '../../../lib/chess/rules';

export type MarkKind = 'last' | 'selected' | 'move' | 'capture' | 'hint' | 'wrong';
export interface Mark { square: string; kind: MarkKind }
export type BoardView = 'angled' | 'top';

export interface BoardHandlers {
  /** Whether the player may pick up the piece on this square now. */
  canMove(square: string): boolean;
  onClick(square: string): void;
  onDragStart(square: string): void;
  onDrop(from: string, to: string | null): void;
}

interface PieceItem {
  square: string;
  piece: Piece;
  mesh: THREE.Mesh;
}

interface Tween {
  start: number;
  duration: number;
  step(t: number): void;
  done?(): void;
}

const MODEL_URL = '/models/chess-set.glb';
const MODEL_NAMES: Record<PieceType, string> = {
  p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king',
};

const COLORS = {
  w: '#ccd8c4', b: '#17211c',
  light: '#86a68c', dark: '#27452f', frame: '#0d130f', inlay: '#00c832',
};
const MARKS: Record<MarkKind, { color: string; opacity: number; shape: 'square' | 'dot' | 'ring' }> = {
  last: { color: '#00ff41', opacity: 0.3, shape: 'square' },
  selected: { color: '#00ff41', opacity: 0.55, shape: 'square' },
  hint: { color: '#00aaff', opacity: 0.7, shape: 'square' },
  wrong: { color: '#ff3c3c', opacity: 0.7, shape: 'square' },
  move: { color: '#00ff41', opacity: 0.85, shape: 'dot' },
  capture: { color: '#ffd93d', opacity: 0.95, shape: 'ring' },
};

const MOVE_MS = 320;
const DRAG_THRESHOLD_PX = 6;
const DRAG_LIFT = 0.35;
const ANGLED_POLAR = (34 * Math.PI) / 180; // from straight above
const KNIGHT_TURN = (55 * Math.PI) / 180; // so players see its profile, not its back
const HALF_BOARD = 4.64; // out to the frame's edge
const TALLEST_PIECE = 2.05;

let modelPromise: Promise<Record<string, THREE.BufferGeometry>> | undefined;

/** Loads the chess set once. A failed download can be tried again. */
export function loadChessSet(): Promise<Record<string, THREE.BufferGeometry>> {
  modelPromise ??= new GLTFLoader().loadAsync(MODEL_URL).then(({ scene }) => {
    const geometries: Record<string, THREE.BufferGeometry> = {};
    scene.traverse((node) => { if (node instanceof THREE.Mesh) geometries[node.name] = node.geometry; });
    return geometries;
  }).catch((error) => {
    modelPromise = undefined;
    throw error;
  });
  return modelPromise;
}

function squareCenter(square: string): THREE.Vector3 {
  return new THREE.Vector3('abcdefgh'.indexOf(square[0]) - 3.5, 0, 4.5 - Number(square[1]));
}

function squareAt(point: THREE.Vector3): string | null {
  const file = Math.floor(point.x + 4);
  const rank = Math.floor(4 - point.z);
  if (file < 0 || file > 7 || rank < 0 || rank > 7) return null;
  return 'abcdefgh'[file] + (rank + 1);
}

/**
 * The 3D board: draws the pieces it is given and reports clicks and drags.
 * It knows nothing about the rules. White sits at +Z, and a square is one unit.
 */
export class BoardScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  private readonly controls: OrbitControls;
  private readonly raycaster = new THREE.Raycaster();
  private readonly resizeObserver: ResizeObserver;
  private readonly listeners = new AbortController();
  private readonly disposables: { dispose(): void }[] = [];

  private readonly pieceMaterials: Record<Color, THREE.Material>;
  private readonly markShapes: Record<'square' | 'dot' | 'ring', THREE.BufferGeometry>;
  private readonly markMaterials: Record<MarkKind, THREE.Material>;
  private readonly markGroup = new THREE.Group();
  private readonly hover: THREE.Mesh;

  private items: PieceItem[] = [];
  private targets = new Set<string>();
  private side: Color = 'w';
  private view: BoardView = 'angled';
  private shift = 0;
  private tweens = new Map<object, Tween>();
  private frame = 0;
  private press: { x: number; y: number; id: number; item: PieceItem | null; dragging: boolean } | null = null;
  private readonly instant = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(
    private readonly container: HTMLElement,
    private readonly geometries: Record<string, THREE.BufferGeometry>,
    private readonly handlers: BoardHandlers,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const canvas = this.renderer.domElement;
    canvas.style.display = 'block';
    container.appendChild(canvas);

    this.pieceMaterials = {
      w: this.own(new THREE.MeshPhysicalMaterial({ color: COLORS.w, roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.3 })),
      b: this.own(new THREE.MeshPhysicalMaterial({ color: COLORS.b, roughness: 0.32, clearcoat: 0.6, clearcoatRoughness: 0.25 })),
    };
    this.markShapes = {
      square: this.own(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
      dot: this.own(new THREE.CircleGeometry(0.16, 32).rotateX(-Math.PI / 2)),
      ring: this.own(new THREE.RingGeometry(0.41, 0.48, 48).rotateX(-Math.PI / 2)),
    };
    const markMaterial = (kind: MarkKind) => this.own(new THREE.MeshBasicMaterial({
      color: MARKS[kind].color, opacity: MARKS[kind].opacity, transparent: true, depthWrite: false, toneMapped: false,
    }));
    this.markMaterials = {
      last: markMaterial('last'), selected: markMaterial('selected'), hint: markMaterial('hint'),
      wrong: markMaterial('wrong'), move: markMaterial('move'), capture: markMaterial('capture'),
    };
    this.hover = new THREE.Mesh(this.markShapes.ring, this.markMaterials.selected);
    this.hover.visible = false;
    this.scene.add(this.markGroup, this.hover);

    this.addLights();
    this.addBoard();

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enablePan = false;
    this.controls.enableZoom = false;
    this.controls.maxPolarAngle = (75 * Math.PI) / 180;
    this.controls.addEventListener('change', () => this.invalidate());

    this.listen();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.listeners.abort();
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.disposables.forEach((item) => item.dispose());
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // --- What to show -------------------------------------------------------

  setPieces(pieces: Record<string, Piece>): void {
    const first = this.items.length === 0;
    const { kept, added, removed } = matchPieces(this.items, pieces);

    removed.forEach((item) => this.fadeOut(item));
    this.items = kept.map(({ item, square }) => {
      const moves = item.square !== square;
      item.square = square;
      if (moves) this.slide(item);
      return item;
    });
    for (const { square, piece, from } of added) {
      const mesh = new THREE.Mesh(this.geometries[MODEL_NAMES[piece.type]], this.pieceMaterials[piece.color]);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.rotation.y = (piece.color === 'b' ? Math.PI : 0) + (piece.type === 'n' ? KNIGHT_TURN : 0);
      const item: PieceItem = { square, piece, mesh };
      this.scene.add(mesh);
      this.items.push(item);
      if (from) {
        mesh.position.copy(from.mesh.position);
        this.removeMesh(from.mesh);
        this.slide(item);
      } else {
        mesh.position.copy(squareCenter(square));
        if (!first) this.tween(mesh, MOVE_MS, (t) => mesh.scale.setScalar(Math.max(t, 0.01)));
      }
    }
    this.invalidate();
  }

  setMarks(marks: Mark[]): void {
    this.targets = new Set(marks.filter((m) => m.kind === 'move' || m.kind === 'capture').map((m) => m.square));
    this.markGroup.clear();
    marks.forEach(({ square, kind }, i) => {
      const mesh = new THREE.Mesh(this.markShapes[MARKS[kind].shape], this.markMaterials[kind]);
      mesh.position.copy(squareCenter(square)).setY(0.004 + i * 0.0002);
      mesh.renderOrder = i + 1;
      this.markGroup.add(mesh);
    });
    this.invalidate();
  }

  setCamera(side: Color, view: BoardView, animate: boolean): void {
    this.side = side;
    this.view = view;
    const goal = this.cameraGoal();
    if (!animate) {
      this.placeCamera(goal);
      return;
    }
    const from = new THREE.Spherical().setFromVector3(this.camera.position);
    const fromShift = this.shift;
    // Turn the short way round.
    const turn = THREE.MathUtils.euclideanModulo(goal.theta - from.theta + Math.PI, Math.PI * 2) - Math.PI;
    this.tween(this.camera, 500, (t) => {
      this.placeCamera({
        radius: THREE.MathUtils.lerp(from.radius, goal.radius, t),
        phi: THREE.MathUtils.lerp(from.phi, goal.phi, t),
        theta: from.theta + turn * t,
        shift: THREE.MathUtils.lerp(fromShift, goal.shift, t),
      });
    });
  }

  // --- Camera -------------------------------------------------------------

  private cameraGoal() {
    const phi = this.view === 'top' ? 0.001 : ANGLED_POLAR;
    const theta = this.side === 'w' ? 0 : Math.PI;
    return { phi, theta, ...this.fit(phi, theta) };
  }

  /**
   * The closest distance that keeps the whole board, and pieces on its edge, in
   * the picture. `shift` is how far up to look, in half picture heights, to
   * center it: perspective makes the near half of the board the larger one.
   */
  private fit(phi: number, theta: number): { radius: number; shift: number } {
    const probe = new THREE.PerspectiveCamera(this.camera.fov, this.camera.aspect, 0.1, 100);
    const corners = [-1, 1].flatMap((x) => [-1, 1].flatMap((z) => [
      new THREE.Vector3(x * HALF_BOARD, 0, z * HALF_BOARD),
      new THREE.Vector3(x * 3.9, TALLEST_PIECE, z * 3.9),
    ]));
    let near = 8;
    let far = 60;
    let shift = 0;
    for (let i = 0; i < 20; i++) {
      const radius = (near + far) / 2;
      probe.position.setFromSphericalCoords(radius, phi, theta);
      probe.lookAt(0, 0, 0);
      probe.updateMatrixWorld();
      const seen = new THREE.Box3().setFromPoints(corners.map((corner) => corner.clone().project(probe)));
      if (Math.max(seen.max.x, -seen.min.x, (seen.max.y - seen.min.y) / 2) < 0.98) {
        far = radius;
        shift = (seen.max.y + seen.min.y) / 2;
      } else {
        near = radius;
      }
    }
    return { radius: far, shift };
  }

  private placeCamera({ radius, phi, theta, shift }: ReturnType<BoardScene['cameraGoal']>): void {
    const { width, height } = this.renderer.getSize(new THREE.Vector2());
    this.shift = shift;
    this.camera.setViewOffset(width, height, 0, (-shift * height) / 2, width, height);
    this.camera.position.setFromSphericalCoords(radius, phi, theta);
    this.controls.update();
    this.invalidate();
  }

  private resize(): void {
    const { clientWidth: width, clientHeight: height } = this.container;
    if (!width || !height) return;
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.tweens.delete(this.camera);
    this.placeCamera(this.cameraGoal());
  }

  // --- Building the scene -------------------------------------------------

  private own<T extends { dispose(): void }>(item: T): T {
    this.disposables.push(item);
    return item;
  }

  private addLights(): void {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const room = new RoomEnvironment();
    const environment = this.own(pmrem.fromScene(room, 0.04));
    room.dispose();
    pmrem.dispose();
    this.scene.environment = environment.texture;
    this.scene.environmentIntensity = 0.55;

    const key = this.own(new THREE.DirectionalLight('#fff6e8', 2));
    key.position.set(-5, 10, 3);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.radius = 4;
    key.shadow.normalBias = 0.02;
    Object.assign(key.shadow.camera, { left: -6.5, right: 6.5, top: 6.5, bottom: -6.5, near: 1, far: 25 });

    // Phosphor green from both ends, to pick out the edges of dark pieces.
    const glows = [-1, 1].map((z) => {
      const glow = this.own(new THREE.DirectionalLight('#00ff41', 0.7));
      glow.position.set(z * 6, 2.5, z * 8);
      return glow;
    });
    this.scene.add(key, ...glows);
  }

  private addBoard(): void {
    const parts: [name: string, color: string, roughness: number][] = [
      ['board_light', COLORS.light, 0.55], ['board_dark', COLORS.dark, 0.55], ['board_frame', COLORS.frame, 0.4],
    ];
    for (const [name, color, roughness] of parts) {
      const mesh = new THREE.Mesh(this.geometries[name], this.own(new THREE.MeshStandardMaterial({ color, roughness })));
      mesh.receiveShadow = true;
      this.scene.add(mesh);
    }
    // The coordinates glow, like text on the terminal.
    this.scene.add(new THREE.Mesh(this.geometries.board_inlay, this.own(new THREE.MeshStandardMaterial({
      color: COLORS.inlay, emissive: COLORS.inlay, emissiveIntensity: 0.6, roughness: 0.4,
    }))));
  }

  // --- Animation ----------------------------------------------------------

  /** Draws on the next frame. Nothing is drawn while nothing changes. */
  private invalidate(): void {
    this.frame ||= requestAnimationFrame((now) => {
      this.frame = 0;
      for (const [key, tween] of [...this.tweens]) {
        const t = Math.min((now - tween.start) / tween.duration, 1);
        tween.step(t * t * (3 - 2 * t));
        if (t === 1) {
          this.tweens.delete(key);
          tween.done?.();
        }
      }
      this.renderer.render(this.scene, this.camera);
      if (this.tweens.size) this.invalidate();
    });
  }

  /** Runs one animation per key: a new one replaces the last. */
  private tween(key: object, duration: number, step: (t: number) => void, done?: () => void): void {
    if (this.instant) {
      this.tweens.delete(key);
      step(1);
      done?.();
    } else {
      this.tweens.set(key, { start: performance.now(), duration, step, done });
    }
    this.invalidate();
  }

  /** Moves a piece from wherever it is to its square. Knights jump, and the rest glide. */
  private slide({ mesh, piece, square }: PieceItem): void {
    const from = mesh.position.clone();
    const to = squareCenter(square);
    mesh.scale.setScalar(1);
    const hop = from.y > 0.01 ? 0 : piece.type === 'n' ? 1.6 : 0.12;
    this.tween(mesh, MOVE_MS, (t) => {
      mesh.position.lerpVectors(from, to, t);
      mesh.position.y += Math.sin(t * Math.PI) * hop;
    });
  }

  private fadeOut({ mesh }: PieceItem): void {
    this.tween(mesh, MOVE_MS, (t) => mesh.scale.setScalar(Math.max(1 - t, 0.01)), () => this.removeMesh(mesh));
  }

  private removeMesh(mesh: THREE.Mesh): void {
    this.tweens.delete(mesh);
    this.scene.remove(mesh);
  }

  // --- Pointer ------------------------------------------------------------

  private listen(): void {
    const { signal } = this.listeners;
    // On the container and in the capture phase, so it runs before the camera controls.
    this.container.addEventListener('pointerdown', (event) => this.onPointerDown(event), { capture: true, signal });
    window.addEventListener('pointermove', (event) => this.onPointerMove(event), { signal });
    window.addEventListener('pointerup', (event) => this.onPointerUp(event), { signal });
    window.addEventListener('pointercancel', (event) => { if (event.pointerId === this.press?.id) this.release(); }, { signal });
  }

  private onPointerDown(event: PointerEvent): void {
    if (this.press || !event.isPrimary || event.button !== 0) return;
    const square = this.pick(event).square;
    const item = square && this.handlers.canMove(square) ? this.items.find((i) => i.square === square) ?? null : null;
    if (item) this.controls.enabled = false;
    this.press = { x: event.clientX, y: event.clientY, id: event.pointerId, item, dragging: false };
  }

  private onPointerMove(event: PointerEvent): void {
    const { press } = this;
    if (!press) {
      if (event.pointerType === 'mouse' && event.target === this.renderer.domElement) {
        const { square } = this.pick(event);
        this.renderer.domElement.style.cursor = square && (this.targets.has(square) || this.handlers.canMove(square)) ? 'pointer' : 'grab';
      }
      return;
    }
    if (event.pointerId !== press.id || !press.item) return;
    if (!press.dragging) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD_PX) return;
      press.dragging = true;
      this.tweens.delete(press.item.mesh);
      this.renderer.domElement.style.cursor = 'grabbing';
      this.handlers.onDragStart(press.item.square);
    }
    const { square, ground } = this.pick(event, press.item);
    if (ground) press.item.mesh.position.set(ground.x, DRAG_LIFT, ground.z);
    this.hover.visible = !!square && this.targets.has(square);
    if (square) this.hover.position.copy(squareCenter(square)).setY(0.012);
    this.invalidate();
  }

  private onPointerUp(event: PointerEvent): void {
    const { press } = this;
    if (!press || event.pointerId !== press.id) return;
    if (press.dragging && press.item) {
      const from = press.item.square;
      const { square } = this.pick(event, press.item);
      this.release();
      this.handlers.onDrop(from, square);
    } else {
      const still = Math.hypot(event.clientX - press.x, event.clientY - press.y) < DRAG_THRESHOLD_PX;
      this.release();
      const { square } = this.pick(event);
      if (still && square) this.handlers.onClick(square);
    }
  }

  /** Ends a press. A piece in hand goes back to its square, unless the drop then moves it on. */
  private release(): void {
    if (this.press?.dragging && this.press.item) this.slide(this.press.item);
    this.press = null;
    this.hover.visible = false;
    this.controls.enabled = true;
    this.invalidate();
  }

  /**
   * The square that is meant by a pointer position. Pieces hide the squares
   * behind them, so a legal target wins over whatever stands in front of it.
   */
  private pick(event: PointerEvent, inHand?: PieceItem): { square: string | null; ground: THREE.Vector3 | null } {
    const box = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(
      ((event.clientX - box.left) / box.width) * 2 - 1,
      1 - ((event.clientY - box.top) / box.height) * 2,
    ), this.camera);
    const ground = this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0)), new THREE.Vector3());
    const under = ground && squareAt(ground);

    const others = this.items.filter((item) => item !== inHand);
    const [hit] = this.raycaster.intersectObjects(others.map((item) => item.mesh), false);
    const onPiece = hit ? others.find((item) => item.mesh === hit.object)!.square : null;

    if (onPiece && this.targets.has(onPiece)) return { square: onPiece, ground };
    if (under && this.targets.has(under) && (inHand || !onPiece || !this.handlers.canMove(onPiece))) return { square: under, ground };
    return { square: onPiece ?? under, ground };
  }
}
