// Packs the chess set's STL files into the one GLB that the 3D board loads.
//
//   node scripts/stl-to-glb.mjs <folder with the STLs> public/models/chess-set.glb
//
// The STLs are in mm with Z up and 50 mm squares. The GLB has Y up, one unit
// per square, and the playing surface at Y = 0.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MeshoptSimplifier } from 'meshoptimizer';
import { BufferAttribute, Mesh, MeshStandardMaterial, Scene } from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// GLTFExporter reads its own Blob through this browser class.
globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
};

const SQUARE_MM = 50;
const CREASE = (35 * Math.PI) / 180;
const PIECES = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
const BOARD = ['board_light', 'board_dark', 'board_frame', 'board_inlay'];
/** Triangles to keep, and how far the surface may stray, as a fraction of the part's size. */
const MAX_TRIANGLES = 5000;
const MAX_ERROR = 0.004;

const [folder, output] = process.argv.slice(2);
if (!folder || !output) {
  console.error('Usage: node scripts/stl-to-glb.mjs <stl folder> <output.glb>');
  process.exit(1);
}

function load(name) {
  const file = readFileSync(join(folder, `${name}.stl`));
  const raw = new STLLoader().parse(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
  raw.deleteAttribute('normal');
  const geometry = mergeVertices(raw, 1e-3);
  const [indices] = MeshoptSimplifier.simplify(
    new Uint32Array(geometry.index.array), geometry.attributes.position.array, 3,
    Math.min(MAX_TRIANGLES * 3, geometry.index.count), MAX_ERROR,
  );
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.rotateX(-Math.PI / 2).scale(1 / SQUARE_MM, 1 / SQUARE_MM, 1 / SQUARE_MM);
  const smooth = mergeVertices(toCreasedNormals(geometry, CREASE), 1e-4);
  // Normals need only a byte per axis, not a float.
  const normals = smooth.attributes.normal;
  const packed = new BufferAttribute(new Int8Array(normals.count * 3), 3, true);
  for (let i = 0; i < normals.count; i++) packed.setXYZ(i, normals.getX(i), normals.getY(i), normals.getZ(i));
  smooth.setAttribute('normal', packed);
  return smooth;
}

await MeshoptSimplifier.ready;

const geometries = Object.fromEntries([...PIECES, ...BOARD].map((name) => [name, load(name)]));
geometries.board_light.computeBoundingBox();
const surface = geometries.board_light.boundingBox.max.y;
BOARD.forEach((name) => geometries[name].translate(0, -surface, 0));

const scene = new Scene();
const material = new MeshStandardMaterial();
for (const [name, geometry] of Object.entries(geometries)) {
  const mesh = new Mesh(geometry, material);
  mesh.name = name;
  scene.add(mesh);
  geometry.computeBoundingBox();
  const { min, max } = geometry.boundingBox;
  const size = [max.x - min.x, max.y - min.y, max.z - min.z].map((n) => n.toFixed(2)).join(' x ');
  console.log(`${name.padEnd(12)} ${String(geometry.index.count / 3).padStart(6)} triangles  ${size}`);
}
const glb = await new GLTFExporter().parseAsync(scene, { binary: true });
writeFileSync(output, Buffer.from(glb));
console.log(`${output}: ${(glb.byteLength / 1024).toFixed(0)} KB`);
