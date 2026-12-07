import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const COLORS = {
  ink: 0x202a31,
  cream: 0xf3eadc,
  trim: 0xfff8ed,
  oak: 0xb98a5b,
  oakLight: 0xd4ad7e,
  walnut: 0x604633,
  brass: 0xc69b58,
  foliage: 0x507b63,
  glass: 0xb9d6d3,
};

export const DEPARTMENTS = [
  { id: 'technology', name: 'Technology & Development', short: 'TECHNOLOGY', color: 0x5b91c9, center: [-22, 3.2] },
  { id: 'research', name: 'Research & Analysis', short: 'RESEARCH', color: 0x6e9b86, center: [-7.3, 3.2] },
  { id: 'design', name: 'Design & Creative', short: 'DESIGN', color: 0xd58973, center: [7.3, 3.2] },
  { id: 'operations', name: 'Operations & Administration', short: 'OPERATIONS', color: 0xd2a84f, center: [22, 3.2] },
  { id: 'quality', name: 'Quality & Testing', short: 'QUALITY', color: 0x8b83bd, center: [-22, -5.3] },
  { id: 'strategy', name: 'Strategy & Planning', short: 'STRATEGY', color: 0x547c91, center: [-7.3, -5.3] },
  { id: 'content', name: 'Content & Communication', short: 'CONTENT', color: 0xc77d9a, center: [7.3, -5.3] },
  { id: 'other', name: 'Other Departments', short: 'FLEXIBLE POD', color: 0x8b9873, center: [22, -5.3] },
];

export const material = (color, roughness = 0.82, extra = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness, ...extra });

export function roundedBox(width, height, depth, color, radius = 0.12, segments = 2, extra = {}) {
  const geometry = new RoundedBoxGeometry(width, height, depth, segments, radius);
  return new THREE.Mesh(geometry, material(color, 0.8, extra));
}

export function box(width, height, depth, color, options = {}) {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(width, height, depth),
    material(color, options.roughness ?? 0.82, options.material ?? {}),
  );
  mesh.castShadow = options.castShadow ?? true;
  mesh.receiveShadow = options.receiveShadow ?? true;
  return mesh;
}

export function place(parent, mesh, x, y, z, rotationY = 0) {
  mesh.position.set(x, y, z);
  mesh.rotation.y = rotationY;
  parent.add(mesh);
  return mesh;
}

export function addPlant(parent, x, z, scale = 1) {
  const plant = new THREE.Group();
  plant.position.set(x, 0, z);
  parent.add(plant);
  const pot = roundedBox(0.82 * scale, 0.75 * scale, 0.82 * scale, 0xc58a63, 0.13 * scale);
  place(plant, pot, 0, 0.38 * scale, 0);
  const soil = new THREE.Mesh(new THREE.CylinderGeometry(0.3 * scale, 0.3 * scale, 0.06 * scale, 9), material(0x514438));
  place(plant, soil, 0, 0.78 * scale, 0);
  const leafMaterial = material(0x547c62);
  const leafGeometry = new THREE.SphereGeometry(0.34 * scale, 7, 5);
  for (let i = 0; i < 6; i += 1) {
    const angle = (i / 6) * Math.PI * 2;
    const leaf = new THREE.Mesh(leafGeometry, leafMaterial);
    leaf.scale.set(0.66, 1.2, 0.66);
    leaf.position.set(Math.cos(angle) * 0.3 * scale, (1.2 + (i % 3) * 0.18) * scale, Math.sin(angle) * 0.3 * scale);
    leaf.rotation.z = Math.cos(angle) * 0.35;
    plant.add(leaf);
  }
  return plant;
}

export function addPendant(parent, x, z, height = 6.8, color = 0xd7b16e) {
  const cord = new THREE.Mesh(
    new THREE.CylinderGeometry(0.025, 0.025, height - 5.8, 5),
    material(0x554b3c),
  );
  place(parent, cord, x, (height + 5.8) / 2, z);
  const shade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.48, 0.82, 0.55, 10, 1, true),
    new THREE.MeshStandardMaterial({ color: 0xd8c6a4, roughness: 0.68, side: THREE.DoubleSide }),
  );
  place(parent, shade, x, 5.72, z);
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), new THREE.MeshBasicMaterial({ color }));
  place(parent, bulb, x, 5.4, z);
  const light = new THREE.PointLight(color, 3.2, 11, 2);
  light.position.set(x, 5.3, z);
  parent.add(light);
  return light;
}

export function addChair(parent, x, z, rotationY = 0, scale = 1, color = 0x7d6250) {
  const chair = new THREE.Group();
  chair.position.set(x, 0, z);
  chair.rotation.y = rotationY;
  chair.scale.setScalar(scale);
  parent.add(chair);
  const seat = roundedBox(1.05, 0.2, 0.95, color, 0.13);
  place(chair, seat, 0, 1.05, 0);
  const back = roundedBox(1.05, 1.15, 0.22, color, 0.13);
  place(chair, back, 0, 1.64, 0.36);
  for (const xOffset of [-0.38, 0.38]) {
    const leg = box(0.09, 1.0, 0.09, 0x4e514d);
    place(chair, leg, xOffset, 0.5, 0);
  }
  return chair;
}

export function addSofa(parent, x, z, rotationY = 0, scale = 1, color = 0x727d70) {
  const sofa = new THREE.Group();
  sofa.position.set(x, 0, z);
  sofa.rotation.y = rotationY;
  sofa.scale.setScalar(scale);
  parent.add(sofa);
  place(sofa, roundedBox(4.5, 0.7, 1.65, 0x5c4c42, 0.24), 0, 0.65, 0);
  place(sofa, roundedBox(4.35, 0.8, 1.35, color, 0.24), 0, 1.28, 0.15);
  place(sofa, roundedBox(4.6, 1.45, 0.48, color, 0.2), 0, 1.3, 0.69);
  for (const xOffset of [-2.0, 2.0]) {
    place(sofa, roundedBox(0.52, 1.05, 1.7, color, 0.18), xOffset, 1.05, 0);
    place(sofa, roundedBox(0.14, 0.42, 0.14, 0x574438, 0.04), xOffset * 0.8, 0.22, -0.5);
  }
  return sofa;
}

export function addCoffeeTable(parent, x, z, width = 2.6, depth = 1.45) {
  const table = new THREE.Group();
  table.position.set(x, 0, z);
  parent.add(table);
  place(table, roundedBox(width, 0.18, depth, 0xb98758, 0.12), 0, 0.95, 0);
  for (const [lx, lz] of [[-width * .38, -depth * .32], [width * .38, -depth * .32], [-width * .38, depth * .32], [width * .38, depth * .32]]) {
    place(table, box(0.1, 0.9, 0.1, 0x614936), lx, 0.45, lz);
  }
  return table;
}

export function addWallSign(parent, text, x, y, z, width = 4, color = 0xc69b58, rotationY = Math.PI) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 144;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D context is unavailable for office signage.');
  context.fillStyle = '#ede2d1';
  context.beginPath();
  context.roundRect(4, 4, 504, 136, 18);
  context.fill();
  context.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  context.fillRect(22, 26, 7, 92);
  context.fillStyle = '#2c3435';
  context.font = '600 30px Arial, sans-serif';
  context.letterSpacing = '3px';
  context.fillText(text.toUpperCase(), 52, 85, 430);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(width, width * 0.28),
    new THREE.MeshStandardMaterial({ map: texture, roughness: 0.8 }),
  );
  sign.position.set(x, y, z);
  sign.rotation.y = rotationY;
  parent.add(sign);
  return sign;
}

/* ------------------------------------------------------------------ *
 * Cabin furniture. Everything below is built in a "seat frame": the sitter
 * faces local -Z (towards the desk/monitor) and the chair backrest is on +Z.
 * Static pieces are baked into a few vertex-coloured meshes (StaticBatch) so
 * a whole cabin costs only a handful of draw calls.
 * ------------------------------------------------------------------ */

export const SEAT_TOP = 0.82;
export const DESK_TOP = 1.28;

const FINISHES = {
  matte: { roughness: 0.86, metalness: 0 },
  satin: { roughness: 0.5, metalness: 0.05 },
  metal: { roughness: 0.38, metalness: 0.45 },
};
const batchMaterials = new Map();
const geometryCache = new Map();

export function batchMaterial(finish = 'matte') {
  let result = batchMaterials.get(finish);
  if (!result) {
    result = new THREE.MeshStandardMaterial({ vertexColors: true, ...FINISHES[finish] });
    batchMaterials.set(finish, result);
  }
  return result;
}

function cachedGeometry(key, factory) {
  let geometry = geometryCache.get(key);
  if (!geometry) {
    geometry = factory();
    geometryCache.set(key, geometry);
  }
  return geometry;
}

export function disposeFurnitureCache() {
  for (const geometry of geometryCache.values()) geometry.dispose();
  geometryCache.clear();
  for (const result of batchMaterials.values()) result.dispose();
  batchMaterials.clear();
}

export function disposeGroupGeometry(root) {
  root.traverse((object) => {
    if (object.isMesh || object.isSprite) object.geometry?.dispose();
  });
}

const tmpPosition = new THREE.Vector3();
const tmpQuaternion = new THREE.Quaternion();
const tmpScale = new THREE.Vector3();
const tmpEuler = new THREE.Euler();
const tmpColor = new THREE.Color();

export class StaticBatch {
  constructor() {
    this.parts = { matte: [], satin: [], metal: [] };
    this.base = new THREE.Matrix4();
    this.stack = [];
  }

  at(x, y, z, rotationY, callback) {
    this.stack.push(this.base.clone());
    this.base.multiply(new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotationY),
      new THREE.Vector3(1, 1, 1),
    ));
    callback();
    this.base.copy(this.stack.pop());
  }

  add(template, color, { pos = [0, 0, 0], rot = [0, 0, 0], scale = [1, 1, 1], finish = 'matte' } = {}) {
    tmpEuler.set(rot[0], rot[1], rot[2]);
    tmpQuaternion.setFromEuler(tmpEuler);
    tmpPosition.set(pos[0], pos[1], pos[2]);
    tmpScale.set(scale[0], scale[1], scale[2]);
    const matrix = new THREE.Matrix4().compose(tmpPosition, tmpQuaternion, tmpScale).premultiply(this.base);
    const geometry = template.index ? template.toNonIndexed() : template.clone();
    geometry.deleteAttribute('uv');
    geometry.applyMatrix4(matrix);
    const count = geometry.attributes.position.count;
    const colors = new Float32Array(count * 3);
    tmpColor.set(color);
    for (let i = 0; i < count; i += 1) {
      colors[i * 3] = tmpColor.r;
      colors[i * 3 + 1] = tmpColor.g;
      colors[i * 3 + 2] = tmpColor.b;
    }
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.parts[finish].push(geometry);
  }

  box(w, h, d, color, pos, options = {}) {
    this.add(cachedGeometry('box', () => new THREE.BoxGeometry(1, 1, 1)), color, { ...options, pos, scale: [w, h, d] });
  }

  rbox(w, h, d, color, radius, pos, options = {}) {
    const r = Math.min(radius, Math.min(w, h, d) * 0.48);
    const geometry = cachedGeometry(`rbox-${w}-${h}-${d}-${r}`, () => new RoundedBoxGeometry(w, h, d, 2, r));
    this.add(geometry, color, { ...options, pos });
  }

  cyl(radiusTop, radiusBottom, height, color, pos, options = {}) {
    const ratio = radiusBottom / radiusTop;
    this.add(cachedGeometry(`cyl-${ratio.toFixed(3)}`, () => new THREE.CylinderGeometry(1, ratio, 1, 12)), color, {
      ...options, pos, scale: [radiusTop, height, radiusTop],
    });
  }

  sphere(radius, color, pos, options = {}) {
    this.add(cachedGeometry('sphere', () => new THREE.SphereGeometry(1, 10, 7)), color, {
      ...options, pos, scale: [radius * (options.sx ?? 1), radius * (options.sy ?? 1), radius * (options.sz ?? 1)],
    });
  }

  build() {
    const group = new THREE.Group();
    for (const [finish, geometries] of Object.entries(this.parts)) {
      if (!geometries.length) continue;
      const merged = mergeGeometries(geometries, false);
      geometries.forEach((geometry) => geometry.dispose());
      const mesh = new THREE.Mesh(merged, batchMaterial(finish));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
    }
    return group;
  }
}

export function addSeatChair(batch, { color = 0x6f7f79, executive = false, swivel = 0 } = {}) {
  batch.at(0, 0, 0, swivel, () => {
    const radius = executive ? 0.6 : 0.5;
    for (let i = 0; i < 5; i += 1) {
      const angle = (i / 5) * Math.PI * 2 + 0.3;
      batch.box(0.09, 0.05, radius * 0.95, 0x30353a, [Math.sin(angle) * radius * 0.5, 0.17, Math.cos(angle) * radius * 0.5], { rot: [0, angle, 0], finish: 'metal' });
      batch.sphere(0.065, 0x25292d, [Math.sin(angle) * radius, 0.065, Math.cos(angle) * radius], { finish: 'metal' });
    }
    batch.cyl(0.065, 0.065, 0.5, 0x3d4349, [0, 0.46, 0], { finish: 'metal' });
    batch.rbox(executive ? 1.3 : 1.12, 0.22, executive ? 1.2 : 1.05, color, 0.1, [0, SEAT_TOP - 0.11, 0], { finish: 'satin' });
    if (executive) {
      batch.rbox(1.24, 1.4, 0.2, color, 0.1, [0, 1.62, 0.56], { rot: [0.12, 0, 0], finish: 'satin' });
      batch.rbox(0.72, 0.38, 0.18, color, 0.08, [0, 2.5, 0.64], { rot: [0.12, 0, 0], finish: 'satin' });
      for (const side of [-1, 1]) {
        batch.rbox(0.13, 0.09, 0.85, 0x2b2f33, 0.03, [side * 0.72, 1.12, 0.02], { finish: 'metal' });
        batch.box(0.07, 0.3, 0.07, 0x2b2f33, [side * 0.72, 0.96, 0.18], { finish: 'metal' });
      }
    } else {
      batch.rbox(1.02, 0.92, 0.15, color, 0.07, [0, 1.36, 0.5], { rot: [0.1, 0, 0], finish: 'satin' });
      batch.box(0.08, 0.42, 0.08, 0x3d4349, [0, 1.02, 0.48], { finish: 'metal' });
    }
  });
}

function addMonitor(batch, x, z, yaw, width, height, bodyColor) {
  const centerY = 0.4 + height / 2 + 0.06;
  batch.at(x, DESK_TOP, z, yaw, () => {
    batch.rbox(0.62, 0.05, 0.34, 0x4d5659, 0.02, [0, 0.025, 0], { finish: 'metal' });
    batch.box(0.1, 0.5, 0.08, 0x4d5659, [0, 0.27, -0.05], { finish: 'metal' });
    batch.rbox(width + 0.14, height + 0.14, 0.09, bodyColor, 0.035, [0, centerY, 0], { finish: 'satin' });
  });
  return { x, y: DESK_TOP + centerY, z, yaw, width, height };
}

export function addWorkDesk(batch, { chief = false, accent = 0xc69b58, variant = 0, monitorYaw = 0 } = {}) {
  const width = chief ? 4.4 : 2.3;
  const depth = chief ? 1.9 : 1.3;
  const topColor = chief ? 0x6b4a36 : 0xd2b185;
  const sideColor = chief ? 0x4f3626 : 0xe9e0cf;
  batch.rbox(width, 0.13, depth, topColor, 0.05, [0, DESK_TOP - 0.065, 0], { finish: 'satin' });
  for (const side of [-1, 1]) {
    batch.box(0.09, DESK_TOP - 0.13, depth - 0.1, sideColor, [side * (width / 2 - 0.1), (DESK_TOP - 0.13) / 2, 0]);
  }
  batch.box(width - 0.3, 0.62, 0.05, sideColor, [0, 0.82, -depth / 2 + 0.12]);
  const pedestalX = width / 2 - (chief ? 0.62 : 0.55);
  const pedestalSides = chief ? [-1, 1] : [1];
  for (const side of pedestalSides) {
    batch.rbox(chief ? 0.95 : 0.6, chief ? 0.95 : 0.78, depth - 0.3, sideColor, 0.03, [side * pedestalX, chief ? 0.55 : 0.52, 0.02]);
    batch.box(chief ? 0.5 : 0.3, 0.05, 0.04, 0xc69b58, [side * pedestalX, chief ? 0.85 : 0.76, depth / 2 - 0.12], { finish: 'metal' });
  }
  if (chief) {
    batch.box(width, 0.04, 0.05, 0xc69b58, [0, DESK_TOP + 0.01, -depth / 2 + 0.03], { finish: 'metal' });
    batch.rbox(1.6, 0.025, 0.7, 0x2c2723, 0.04, [0, DESK_TOP + 0.015, 0.42], { finish: 'satin' });
    batch.box(0.95, 0.22, 0.06, 0xc69b58, [1.35, DESK_TOP + 0.12, 0.7], { finish: 'metal', rot: [-0.25, 0, 0] });
    batch.cyl(0.11, 0.1, 0.3, 0x2c3033, [-1.55, DESK_TOP + 0.15, 0.55]);
    batch.cyl(0.04, 0.04, 0.5, 0x8c6a45, [-1.55, DESK_TOP + 0.2, 0.55], { rot: [0.2, 0, 0.1] });
    batch.cyl(0.05, 0.12, 0.05, 0xc69b58, [1.7, DESK_TOP + 0.03, -0.45], { finish: 'metal' });
    batch.cyl(0.02, 0.02, 0.62, 0xc69b58, [1.7, DESK_TOP + 0.34, -0.45], { finish: 'metal' });
    batch.sphere(0.2, 0xf6dfa3, [1.7, DESK_TOP + 0.72, -0.45], { sy: 0.8 });
  }

  const keyboardZ = chief ? 0.42 : 0.2;
  batch.rbox(chief ? 1.05 : 0.95, 0.05, 0.3, 0x2f3638, 0.02, [chief ? 0 : -0.05, DESK_TOP + 0.025, keyboardZ], { finish: 'satin' });
  batch.rbox(0.42, 0.016, 0.34, accent, 0.02, [chief ? 0.9 : 0.66, DESK_TOP + 0.008, keyboardZ], { finish: 'satin' });
  batch.sphere(0.11, 0x2f3638, [chief ? 0.9 : 0.66, DESK_TOP + 0.05, keyboardZ], { sy: 0.45, sz: 1.4, finish: 'satin' });

  const screens = [];
  if (chief) {
    for (const side of [-1, 1]) {
      screens.push(addMonitor(batch, side * 1.08, -0.5, monitorYaw + side * -0.3, 1.5, 0.86, 0x242c31));
    }
  } else {
    screens.push(addMonitor(batch, 0, -0.38, monitorYaw, 1.34, 0.76, 0x2b3439));
    batch.cyl(0.12, 0.1, 0.24, 0xeee3d0, [-0.86, DESK_TOP + 0.12, 0.28]);
    if (variant % 3 === 0) {
      for (let i = 0; i < 3; i += 1) {
        batch.rbox(0.42, 0.07, 0.3, [0x7f9aa8, 0xc4806a, 0x8c9f78][i], 0.02, [0.85, DESK_TOP + 0.04 + i * 0.07, -0.18]);
      }
    } else if (variant % 3 === 1) {
      batch.cyl(0.11, 0.09, 0.2, 0xc58a63, [0.87, DESK_TOP + 0.1, -0.2]);
      batch.sphere(0.2, 0x5f8d6b, [0.87, DESK_TOP + 0.3, -0.2]);
    } else {
      batch.cyl(0.04, 0.09, 0.05, 0x3f4549, [0.87, DESK_TOP + 0.03, -0.2], { finish: 'metal' });
      batch.cyl(0.015, 0.015, 0.45, 0x3f4549, [0.87, DESK_TOP + 0.27, -0.2], { finish: 'metal' });
      batch.cyl(0.13, 0.07, 0.14, accent, [0.87, DESK_TOP + 0.52, -0.3], { rot: [0.5, 0, 0] });
    }
  }
  return { width, depth, chairZ: chief ? 1.5 : 1.25, keyboardZ, screens };
}

export function addBookshelf(batch, width = 3.2, height = 2.7, seed = 1) {
  const depth = 0.7;
  const wood = 0x8a6445;
  batch.box(width, height, 0.06, 0x6d4d37, [0, height / 2, depth / 2 - 0.03]);
  for (const side of [-1, 1]) batch.box(0.08, height, depth, wood, [side * (width / 2 - 0.04), height / 2, 0]);
  const rows = 4;
  const palette = [0xc4806a, 0x7f9aa8, 0xd2b36e, 0x6f8f78, 0x9b86b8, 0xe6dccb];
  for (let row = 0; row <= rows; row += 1) {
    batch.box(width - 0.1, 0.07, depth - 0.04, wood, [0, 0.04 + row * ((height - 0.1) / rows), 0]);
  }
  for (let row = 0; row < rows - 1; row += 1) {
    let x = -width / 2 + 0.2;
    let index = row * 7 + seed;
    while (x < width / 2 - 0.35) {
      const bookWidth = 0.1 + ((index * 37) % 5) * 0.035;
      const bookHeight = 0.5 + ((index * 53) % 4) * 0.08;
      batch.box(bookWidth, bookHeight, 0.4, palette[index % palette.length], [x + bookWidth / 2, 0.08 + row * ((height - 0.1) / rows) + bookHeight / 2 + 0.03, 0.02]);
      x += bookWidth + 0.015;
      index += 3;
      if ((index + row) % 11 === 0) x += 0.5;
    }
  }
}

export function addPottedPlant(batch, scale = 1, potColor = 0xc58a63) {
  batch.cyl(0.42 * scale, 0.3 * scale, 0.7 * scale, potColor, [0, 0.35 * scale, 0]);
  batch.cyl(0.36 * scale, 0.36 * scale, 0.05 * scale, 0x514438, [0, 0.72 * scale, 0]);
  const greens = [0x4f8062, 0x5e9370, 0x44715a];
  for (let i = 0; i < 9; i += 1) {
    const angle = i * 2.4;
    const ring = 0.12 + (i % 3) * 0.12;
    batch.sphere(0.34 * scale, greens[i % 3], [Math.cos(angle) * ring * scale * 2, (1.1 + (i % 4) * 0.26) * scale, Math.sin(angle) * ring * scale * 2], { sx: 0.8, sy: 1.5, sz: 0.8, rot: [Math.sin(angle) * 0.3, 0, Math.cos(angle) * 0.3] });
  }
}
