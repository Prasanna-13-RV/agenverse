import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { StaticBatch, DESK_TOP } from './furniture.js';

const STATUS_COLORS = {
  idle: '#858e8b',
  working: '#79bf83',
  handoff: '#79aee2',
  waiting: '#e1b45f',
  blocked: '#d8776c',
  rejected: '#d8776c',
  done: '#f0eee7',
};
const SKIN_TONES = [0xf0c6a5, 0xd9a77f, 0xc98e69, 0x9d694f, 0xf3d5bc, 0x7f5746];
const HAIR_COLORS = [0x3c302c, 0x6a4934, 0x282b2c, 0x8c6441, 0xb28b56, 0x5b453f];
const CLOTHING_COLORS = [0x426b78, 0x7c5e70, 0x536b52, 0x735f46, 0x42546d, 0x9a684f];

function hash(value) {
  let result = 2166136261;
  for (const character of value) result = Math.imul(result ^ character.charCodeAt(0), 16777619);
  return result >>> 0;
}

function mesh(geometry, color, options = {}) {
  return new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.82, ...options }));
}

function capsuleBetween(start, end, radius, color) {
  const direction = new THREE.Vector3().subVectors(end, start);
  const object = mesh(new THREE.CylinderGeometry(radius, radius, direction.length(), 7), color);
  object.position.copy(start).add(end).multiplyScalar(0.5);
  object.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  return object;
}

function createNamePill(agent, status) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 112;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D context is unavailable for agent labels.');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
  sprite.scale.set(2.45, 0.54, 1);
  sprite.position.set(0, 3.22, 0);

  function draw(name, currentStatus) {
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = 'rgba(27, 33, 35, .92)';
    context.beginPath();
    context.roundRect(4, 8, 504, 96, 28);
    context.fill();
    context.strokeStyle = 'rgba(255, 247, 230, .32)';
    context.lineWidth = 3;
    context.stroke();
    context.fillStyle = STATUS_COLORS[currentStatus] || STATUS_COLORS.idle;
    context.beginPath();
    context.arc(44, 56, 12, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = '#f5ead7';
    context.font = '600 32px Segoe UI, sans-serif';
    context.fillText(name.slice(0, 25), 72, 67, 392);
    texture.needsUpdate = true;
  }

  draw(agent.displayName, status);
  return { sprite, draw, dispose: () => { texture.dispose(); sprite.material.dispose(); } };
}

export function createAgentCharacter(agent, departmentColor) {
  const seed = hash(agent.id);
  const skin = SKIN_TONES[seed % SKIN_TONES.length];
  const hair = HAIR_COLORS[(seed >>> 4) % HAIR_COLORS.length];
  const clothes = agent.tier === 1 ? 0x343e45 : CLOTHING_COLORS[(seed >>> 8) % CLOTHING_COLORS.length];
  const root = new THREE.Group();
  root.name = `Agent ${agent.displayName}`;
  root.userData.agentId = agent.id;
  const pose = new THREE.Group();
  root.add(pose);

  const torso = mesh(new RoundedBoxGeometry(0.65, 0.72, 0.38, 2, 0.12), clothes);
  torso.position.set(0, 1.85, 0.02);
  pose.add(torso);
  if (agent.tier === 1) {
    const lapel = mesh(new THREE.ConeGeometry(0.11, 0.38, 4), 0xc9a25f);
    lapel.position.set(0.03, 1.95, -0.2);
    lapel.rotation.z = Math.PI;
    pose.add(lapel);
  } else {
    const badge = mesh(new THREE.SphereGeometry(0.07, 8, 6), departmentColor || 0xc69b58, { metalness: 0.18 });
    badge.position.set(0.21, 2.03, -0.2);
    pose.add(badge);
  }

  const head = mesh(new THREE.SphereGeometry(0.34, 10, 8), skin);
  head.scale.set(0.94, 1.02, 0.88);
  head.position.set(0, 2.48, -0.01);
  pose.add(head);
  const hairCap = mesh(new THREE.SphereGeometry(0.34, 9, 6), hair);
  hairCap.scale.set(1.02, 0.52, 0.95);
  hairCap.position.set(0, 2.69, 0.01);
  pose.add(hairCap);
  const hairstyle = (seed >>> 12) % 4;
  if (hairstyle !== 2) {
    const fringe = mesh(new THREE.SphereGeometry(0.2, 7, 5), hair);
    fringe.scale.set(hairstyle === 1 ? 0.72 : 1.25, 0.5, 0.5);
    fringe.position.set(hairstyle === 1 ? -0.13 : 0.04, 2.63, -0.23);
    pose.add(fringe);
  }
  if (hairstyle === 3) {
    const ponytail = mesh(new THREE.SphereGeometry(0.12, 7, 5), hair);
    ponytail.scale.set(0.8, 1.65, 0.8);
    ponytail.position.set(0.2, 2.49, 0.22);
    pose.add(ponytail);
  }
  for (const eyeX of [-0.11, 0.11]) {
    const eye = mesh(new THREE.SphereGeometry(0.025, 6, 5), 0x342e2a, { roughness: 0.45 });
    eye.position.set(eyeX, 2.49, -0.3);
    pose.add(eye);
  }
  if ((seed >>> 16) % 3 === 0) {
    const glasses = new THREE.Group();
    for (const eyeX of [-0.11, 0.11]) {
      const lens = mesh(new THREE.TorusGeometry(0.075, 0.012, 4, 9), 0x594e43, { metalness: 0.15 });
      lens.position.set(eyeX, 2.49, -0.32);
      glasses.add(lens);
    }
    const bridge = mesh(new THREE.BoxGeometry(0.08, 0.018, 0.018), 0x594e43);
    bridge.position.set(0, 2.49, -0.32);
    glasses.add(bridge);
    pose.add(glasses);
  }

  const shoulders = [];
  for (const side of [-1, 1]) {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.34, 2.08, -0.02);
    pose.add(shoulder);
    const arm = capsuleBetween(new THREE.Vector3(0, 0, 0), new THREE.Vector3(side * 0.02, -0.28, -0.35), 0.105, clothes);
    shoulder.add(arm);
    const forearm = capsuleBetween(new THREE.Vector3(side * 0.02, -0.25, -0.32), new THREE.Vector3(side * 0.02, -0.72, -0.5), 0.085, skin);
    shoulder.add(forearm);
    shoulders.push(shoulder);

    const thigh = mesh(new THREE.CylinderGeometry(0.13, 0.16, 0.62, 7), clothes);
    thigh.position.set(side * 0.19, 1.22, -0.18);
    thigh.rotation.x = Math.PI / 2;
    pose.add(thigh);
    const shin = mesh(new THREE.CylinderGeometry(0.09, 0.1, 0.55, 7), clothes);
    shin.position.set(side * 0.19, 0.83, -0.4);
    shin.rotation.x = Math.PI / 2;
    pose.add(shin);
    const shoe = mesh(new RoundedBoxGeometry(0.2, 0.13, 0.36, 1, 0.05), 0x413b36);
    shoe.position.set(side * 0.19, 0.52, -0.65);
    pose.add(shoe);
  }

  const badgeColor = agent.tier === 1 ? 0xcda55f : departmentColor || clothes;
  const badge = mesh(new THREE.SphereGeometry(0.09, 7, 6), badgeColor, { metalness: 0.2 });
  badge.position.set(0, 1.92, -0.23);
  pose.add(badge);
  const label = createNamePill(agent, agent.status);
  const characterHeight = 0.92 + ((seed >>> 20) % 17) / 100;
  pose.scale.y = characterHeight;

  const state = {
    mode: agent.status === 'working' ? 'working' : 'idle',
    baseMode: agent.status === 'working' ? 'working' : 'idle',
    transient: 0,
    elapsed: 0,
    speech: null,
  };
  root.add(label.sprite);
  root.traverse((object) => {
    if (object.isMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });

  return {
    root,
    shoulders,
    label,
    setStatus(status) {
      label.draw(agent.displayName, status);
      state.baseMode = status === 'working' ? 'working' : status === 'waiting' ? 'waiting' : status === 'handoff' ? 'handing-off' : status === 'sleeping' ? 'sleeping' : 'idle';
      if (state.transient <= 0) state.mode = state.baseMode;
    },
    setAnimation(mode) {
      state.mode = mode;
    },
    celebrate() {
      state.transient = 2.5;
      state.mode = 'celebrating';
    },
    update(delta, camera) {
      state.elapsed += delta;
      if (state.transient > 0) {
        state.transient -= delta;
        if (state.transient <= 0) state.mode = state.baseMode;
      }
      label.sprite.quaternion.copy(camera.quaternion);
      for (const shoulder of shoulders) {
        shoulder.rotation.set(0, 0, 0);
      }
      const breathing = Math.sin(state.elapsed * 2.2) * 0.018;
      torso.scale.y = 1 + breathing;
      const typing = state.mode === 'working' ? Math.sin(state.elapsed * 11) * 0.12 : 0;
      shoulders[0].rotation.x = typing;
      shoulders[1].rotation.x = -typing;
      if (state.mode === 'handing-off') {
        shoulders[1].rotation.z = -0.9 + Math.sin(state.elapsed * 5) * 0.04;
      }
      if (state.mode === 'raising-hand' || state.mode === 'collaborating') shoulders[1].rotation.z = -1.35;
      if (state.mode === 'celebrating') {
        shoulders[0].rotation.z = 1.05;
        shoulders[1].rotation.z = -1.05;
      }
      if (state.mode === 'coffee') shoulders[1].rotation.z = -0.72;
      if (state.mode === 'carrying-files' || state.mode === 'reviewing') shoulders[0].rotation.z = 0.2;
      if (state.mode === 'walking' || state.mode === 'standing') {
        pose.position.y = 0.28 + Math.abs(Math.sin(state.elapsed * 8)) * 0.08;
        pose.rotation.x = 0;
      } else if (state.mode === 'sleeping') {
        pose.position.y = 0;
        pose.rotation.x = 0.18;
        torso.scale.y = 1 + Math.sin(state.elapsed * 0.75) * 0.04;
      } else {
        pose.position.y = 0;
        pose.rotation.x = state.mode === 'waiting' || state.mode === 'leaning-back' ? 0.08 : 0;
      }
      if (state.speech) {
        state.speech.remaining -= delta;
        if (state.speech.remaining <= 0) {
          root.remove(state.speech.sprite);
          state.speech.texture.dispose();
          state.speech.sprite.material.dispose();
          state.speech = null;
        }
      }
    },
    say(text) {
      if (typeof text !== 'string' || text.trim().length === 0 || text.length > 180) {
        throw new Error('Agent messages must contain between 1 and 180 characters.');
      }
      if (state.speech) {
        root.remove(state.speech.sprite);
        state.speech.texture.dispose();
        state.speech.sprite.material.dispose();
      }
      const canvas = document.createElement('canvas');
      canvas.width = 512;
      canvas.height = 96;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas 2D context is unavailable for agent messages.');
      context.fillStyle = 'rgba(255, 249, 235, .96)';
      context.beginPath();
      context.roundRect(4, 5, 504, 82, 25);
      context.fill();
      context.fillStyle = '#28302f';
      context.font = '600 27px Segoe UI, sans-serif';
      context.fillText(text.trim().slice(0, 54), 22, 53, 465);
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
      sprite.position.set(0, 3.78, 0);
      sprite.scale.set(2.6, 0.49, 1);
      root.add(sprite);
      state.speech = { sprite, texture, remaining: 4 };
    },
    dispose() {
      label.dispose();
      if (state.speech) {
        state.speech.texture.dispose();
        state.speech.sprite.material.dispose();
      }
      root.traverse((object) => {
        if (object.isMesh) {
          object.geometry.dispose();
          object.material.dispose();
        }
      });
    },
  };
}

/* ------------------------------------------------------------------ *
 * Seated cabin characters.
 * Local frame: origin on the floor below the sitter's hips, the character
 * FACES -Z (towards the desk and monitor); the chair backrest is on +Z.
 * ------------------------------------------------------------------ */

const SEATED_STATUS = {
  idle: '#9aa6a2',
  working: '#79bf83',
  waiting: '#e8b85a',
  done: '#8fd0e8',
  failed: '#e0786c',
  stopped: '#7c8683',
};
const SKIN = [0xf1c9a8, 0xdcab83, 0xc68e66, 0x9a684c, 0xf5d9c2, 0x7d5442];
const HAIR = [0x2f2623, 0x6a4934, 0x1f2224, 0x9a6b3f, 0xc29a5d, 0x5a3f3a, 0xb8512f, 0x8d8f93];
const SHIRTS = [0x4f7f93, 0x8c6a86, 0x5e8a62, 0xb27a4c, 0x4d5f86, 0xc0674f, 0x6b9a8f, 0x8b7fb8, 0xd0a54a, 0x5c6f78];
const PANTS = [0x3a424d, 0x4b4036, 0x2e3a46, 0x56575c];
const HIP_Y = 0.98;
// Standing hip height in body units; walking lifts the body by STAND_HIP - HIP_Y.
const STAND_HIP = 1.45;
const WALK_SPEED = 8.5;
const STAND_SECONDS = 0.14;
const SHOULDER = new THREE.Vector3(0.47, 0.8, 0);
const ARM_LENGTH = 0.64;
const UP = new THREE.Vector3(0, 1, 0);

function glyphTexture(glyph, background, color = '#ffffff') {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext('2d');
  context.fillStyle = background;
  context.beginPath();
  context.arc(64, 64, 52, 0, Math.PI * 2);
  context.fill();
  context.lineWidth = 6;
  context.strokeStyle = 'rgba(255,255,255,.85)';
  context.stroke();
  context.fillStyle = color;
  context.font = '700 74px Segoe UI, Arial, sans-serif';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(glyph, 64, 70);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createCharacterKit() {
  const geometries = {
    limb: new THREE.CylinderGeometry(1, 0.86, 1, 8),
    hand: new THREE.SphereGeometry(1, 8, 6),
    ring: new THREE.TorusGeometry(1, 0.1, 5, 14),
  };
  const materials = new Map();
  const markerTextures = {
    question: glyphTexture('?', '#d9a03d'),
    alert: glyphTexture('!', '#d2564a'),
    check: glyphTexture('✓', '#4aa56a'),
    zzz: glyphTexture('z', '#5a69a8'),
  };
  const markers = Object.fromEntries(Object.entries(markerTextures).map(([key, map]) => [
    key, new THREE.SpriteMaterial({ map, transparent: true, depthTest: false }),
  ]));
  return {
    geometries,
    markers,
    material(hex) {
      let result = materials.get(hex);
      if (!result) {
        result = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.82 });
        materials.set(hex, result);
      }
      return result;
    },
    dispose() {
      Object.values(geometries).forEach((geometry) => geometry.dispose());
      materials.forEach((result) => result.dispose());
      Object.values(markers).forEach((result) => result.dispose());
      Object.values(markerTextures).forEach((texture) => texture.dispose());
    },
  };
}

export function characterLook(id, isChief = false) {
  const seed = hash(String(id));
  return {
    skin: SKIN[seed % SKIN.length],
    hair: isChief ? 0xb9bcc0 : HAIR[(seed >>> 4) % HAIR.length],
    shirt: isChief ? 0x2b3540 : SHIRTS[(seed >>> 8) % SHIRTS.length],
    pants: isChief ? 0x1f262d : PANTS[(seed >>> 12) % PANTS.length],
    hairStyle: isChief ? 0 : (seed >>> 14) % 8,
    outfit: isChief ? 9 : (seed >>> 18) % 4,
    glasses: isChief || (seed >>> 22) % 3 === 0,
    height: isChief ? 1.08 : 0.94 + ((seed >>> 24) % 9) / 100,
    phase: (seed % 628) / 100,
  };
}

function addHair(batch, look, kit) {
  const hair = look.hair;
  const cap = (scaleY = 0.72, y = 0.52) => batch.sphere(0.4, hair, [0, y, 0.03], { sx: 1, sy: scaleY, sz: 1.02 });
  switch (look.hairStyle) {
    case 0:
      cap();
      batch.rbox(0.74, 0.12, 0.14, hair, 0.05, [0, 0.69, -0.28]);
      break;
    case 1:
      cap(0.7, 0.54);
      batch.rbox(0.1, 0.55, 0.62, hair, 0.04, [-0.37, 0.34, 0.05]);
      batch.rbox(0.1, 0.55, 0.62, hair, 0.04, [0.37, 0.34, 0.05]);
      batch.rbox(0.82, 0.55, 0.14, hair, 0.05, [0, 0.36, 0.34]);
      batch.rbox(0.56, 0.12, 0.12, hair, 0.04, [-0.12, 0.7, -0.3], { rot: [0, 0, 0.2] });
      break;
    case 2:
      batch.sphere(0.385, hair, [0, 0.56, 0.0], { sy: 0.55 });
      break;
    case 3:
      cap();
      batch.sphere(0.13, hair, [0, 0.42, 0.45], { sy: 1.9 });
      batch.sphere(0.15, 0xd56f8c, [0, 0.72, 0.4], { sy: 0.6 });
      break;
    case 4:
      cap(0.74, 0.53);
      batch.rbox(0.9, 1.0, 0.22, hair, 0.08, [0, 0.12, 0.3]);
      batch.rbox(0.1, 0.5, 0.4, hair, 0.04, [-0.38, 0.35, 0.0]);
      batch.rbox(0.1, 0.5, 0.4, hair, 0.04, [0.38, 0.35, 0.0]);
      break;
    case 5:
      for (let i = 0; i < 7; i += 1) {
        const angle = (i / 7) * Math.PI * 2;
        batch.sphere(0.21, hair, [Math.cos(angle) * 0.24, 0.66 + (i % 2) * 0.06, Math.sin(angle) * 0.22 + 0.04]);
      }
      batch.sphere(0.25, hair, [0, 0.76, 0.04]);
      break;
    case 6:
      cap();
      batch.sphere(0.17, hair, [0, 0.86, 0.12]);
      break;
    default:
      cap(0.62, 0.5);
      for (let i = 0; i < 6; i += 1) {
        const angle = (i / 6) * Math.PI * 2;
        batch.cyl(0.04, 0.12, 0.3, hair, [Math.cos(angle) * 0.2, 0.84, Math.sin(angle) * 0.2], { rot: [Math.sin(angle) * 0.4, 0, -Math.cos(angle) * 0.4] });
      }
  }
}

function buildHead(look, kit) {
  const batch = new StaticBatch();
  const skin = look.skin;
  batch.sphere(0.37, skin, [0, 0.4, 0], { sx: 0.95, sy: 1.04, sz: 0.95 });
  for (const side of [-1, 1]) {
    batch.sphere(0.07, skin, [side * 0.35, 0.4, 0.03]);
    batch.sphere(0.065, 0xffffff, [side * 0.14, 0.45, -0.31], { sy: 1.1, finish: 'satin' });
    batch.sphere(0.038, 0x2b2623, [side * 0.14, 0.45, -0.365], { finish: 'satin' });
    batch.rbox(0.14, 0.035, 0.03, look.hair === 0xb9bcc0 ? 0x8d8f93 : look.hair, 0.012, [side * 0.14, 0.57, -0.33], { rot: [0, 0, -side * 0.12] });
  }
  batch.sphere(0.055, skin, [0, 0.37, -0.365], { sy: 0.9 });
  batch.rbox(0.15, 0.03, 0.03, 0xa5584e, 0.012, [0, 0.24, -0.33]);
  addHair(batch, look, kit);
  if (look.glasses) {
    const frame = look.outfit === 9 ? 0xc9a25f : 0x3b3833;
    for (const side of [-1, 1]) batch.add(kit.geometries.ring, frame, { pos: [side * 0.14, 0.45, -0.375], scale: [0.1, 0.1, 0.1], finish: 'metal' });
    batch.box(0.07, 0.018, 0.018, frame, [0, 0.46, -0.38], { finish: 'metal' });
  }
  return batch.build();
}

function buildLower(look) {
  const batch = new StaticBatch();
  batch.rbox(0.82, 0.32, 0.58, look.pants, 0.12, [0, HIP_Y - 0.01, 0.02]);
  const segment = (a, b, radiusTop, radiusBottom, color) => {
    const start = new THREE.Vector3(...a);
    const end = new THREE.Vector3(...b);
    const direction = new THREE.Vector3().subVectors(start, end);
    const quaternion = new THREE.Quaternion().setFromUnitVectors(UP, direction.clone().normalize());
    const euler = new THREE.Euler().setFromQuaternion(quaternion);
    const mid = start.clone().add(end).multiplyScalar(0.5);
    batch.cyl(radiusTop, radiusBottom, direction.length(), color, mid.toArray(), { rot: [euler.x, euler.y, euler.z] });
  };
  for (const side of [-1, 1]) {
    const x = side * 0.21;
    segment([x, HIP_Y, 0.05], [x, HIP_Y, -0.75], 0.17, 0.14, look.pants);
    batch.sphere(0.145, look.pants, [x, HIP_Y, -0.75]);
    segment([x, HIP_Y - 0.02, -0.76], [x, 0.22, -0.9], 0.135, 0.1, look.pants);
    batch.rbox(0.27, 0.15, 0.46, 0xf2eee6, 0.06, [x, 0.12, -0.98], { finish: 'satin' });
    batch.rbox(0.275, 0.07, 0.47, look.shirt, 0.03, [x, 0.06, -0.98], { finish: 'satin' });
  }
  return batch.build();
}

function buildTorso(look) {
  const batch = new StaticBatch();
  const chief = look.outfit === 9;
  const { shirt } = look;
  batch.rbox(0.88, 0.9, 0.52, shirt, 0.18, [0, 0.5, 0]);
  batch.rbox(0.82, 0.14, 0.5, look.pants, 0.05, [0, 0.07, 0]);
  for (const side of [-1, 1]) batch.sphere(0.21, shirt, [side * 0.47, 0.8, 0]);
  batch.cyl(0.14, 0.15, 0.22, look.skin, [0, 1.02, -0.01]);
  if (chief) {
    batch.rbox(0.26, 0.66, 0.03, 0xf5f1ea, 0.01, [0, 0.62, -0.262]);
    batch.rbox(0.1, 0.52, 0.03, 0xb0382f, 0.01, [0, 0.55, -0.278]);
    batch.rbox(0.13, 0.1, 0.04, 0xb0382f, 0.02, [0, 0.84, -0.275]);
    for (const side of [-1, 1]) batch.rbox(0.14, 0.62, 0.035, 0x1a2128, 0.01, [side * 0.2, 0.6, -0.265], { rot: [0, 0, side * 0.16] });
    batch.sphere(0.055, 0xd9b26a, [0.28, 0.72, -0.28], { finish: 'metal' });
    batch.box(0.16, 0.12, 0.03, 0xf5f1ea, [0.3, 0.52, -0.268]);
  } else {
    batch.sphere(0.065, 0xe3c079, [0.25, 0.68, -0.265], { finish: 'metal' });
    if (look.outfit === 1) batch.sphere(0.24, shirt, [0, 0.98, 0.26], { sy: 0.7 });
    if (look.outfit === 2) batch.box(0.88, 0.1, 0.53, 0xf2ece0, [0, 0.55, 0]);
    if (look.outfit === 3) {
      for (const side of [-1, 1]) batch.rbox(0.18, 0.04, 0.12, 0xf5f1ea, 0.015, [side * 0.1, 0.96, -0.2], { rot: [0.4, 0, side * 0.55] });
    }
  }
  return batch.build();
}

function easeOutBack(t) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
}

function lerpAngle(from, to, t) {
  const delta = Math.atan2(Math.sin(to - from), Math.cos(to - from));
  return from + delta * t;
}

export function createSeatedCharacter(kit, { id, name, role, isChief = false, accent = 0xc69b58, reachZ = 1.05, keyboardY = DESK_TOP + 0.08 }) {
  const look = characterLook(id, isChief);
  const root = new THREE.Group();
  root.name = `Agent ${name || id}`;
  root.userData.agentId = id;
  const body = new THREE.Group();
  body.scale.setScalar(look.height);
  root.add(body);

  const seatedLower = buildLower(look);
  body.add(seatedLower);
  // Standing legs swing from the hips while walking; the seated lower body is shown otherwise.
  const walkLegs = new THREE.Group();
  walkLegs.visible = false;
  const pantsMaterial = kit.material(look.pants);
  const shoeMaterial = kit.material(0xf2eee6);
  const legPivots = [-1, 1].map((side) => {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.21, HIP_Y, 0);
    const leg = new THREE.Mesh(kit.geometries.limb, pantsMaterial);
    leg.scale.set(0.16, STAND_HIP - 0.1, 0.16);
    leg.position.y = -(STAND_HIP - 0.1) / 2;
    const shoe = new THREE.Mesh(kit.geometries.hand, shoeMaterial);
    shoe.scale.set(0.15, 0.09, 0.26);
    shoe.position.set(0, -STAND_HIP + 0.08, -0.1);
    pivot.add(leg, shoe);
    walkLegs.add(pivot);
    return pivot;
  });
  walkLegs.add(new THREE.Mesh(kit.geometries.hand, pantsMaterial));
  walkLegs.children.at(-1).scale.set(0.42, 0.18, 0.3);
  walkLegs.children.at(-1).position.set(0, HIP_Y, 0.02);
  body.add(walkLegs);
  const upper = new THREE.Group();
  upper.position.set(0, HIP_Y, 0);
  body.add(upper);
  upper.add(buildTorso(look));
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 1.0, 0);
  headPivot.add(buildHead(look, kit));
  upper.add(headPivot);
  let badgeMaterial = null;
  if (!isChief) {
    badgeMaterial = new THREE.MeshStandardMaterial({ color: accent, roughness: 0.5 });
    const badge = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 6), badgeMaterial);
    badge.position.set(-0.26, 0.68, -0.265);
    upper.add(badge);
  }

  const longSleeves = isChief || look.outfit === 1 || look.outfit === 2;
  const sleeve = kit.material(look.shirt);
  const skinMaterial = kit.material(look.skin);
  const arms = [-1, 1].map((side) => {
    const upperArm = new THREE.Mesh(kit.geometries.limb, sleeve);
    const foreArm = new THREE.Mesh(kit.geometries.limb, longSleeves ? sleeve : skinMaterial);
    const hand = new THREE.Mesh(kit.geometries.hand, skinMaterial);
    hand.scale.setScalar(0.105);
    upper.add(upperArm, foreArm, hand);
    return { side, upperArm, foreArm, hand, shoulder: new THREE.Vector3(side * SHOULDER.x, SHOULDER.y, SHOULDER.z), wrist: new THREE.Vector3(), elbow: new THREE.Vector3() };
  });
  root.traverse((object) => {
    if (object.isMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });

  // Floating UI: name pill, status marker and activity bubble.
  const pillCanvas = document.createElement('canvas');
  pillCanvas.width = 512;
  pillCanvas.height = 136;
  const pillTexture = new THREE.CanvasTexture(pillCanvas);
  pillTexture.colorSpace = THREE.SRGBColorSpace;
  const pill = new THREE.Sprite(new THREE.SpriteMaterial({ map: pillTexture, transparent: true, depthTest: false }));
  pill.renderOrder = 20;
  pill.position.set(0, 3.45, 0);
  root.add(pill);
  const marker = new THREE.Sprite(kit.markers.question);
  marker.renderOrder = 21;
  marker.visible = false;
  root.add(marker);
  let bubble = null;

  const identity = { name: name || id, role: role || '' };
  let displayStatus = 'idle';
  function drawPill() {
    const context = pillCanvas.getContext('2d');
    context.clearRect(0, 0, 512, 136);
    context.fillStyle = 'rgba(24, 29, 33, .93)';
    context.beginPath();
    context.roundRect(4, 6, 504, 124, 38);
    context.fill();
    context.strokeStyle = isChief ? 'rgba(217,178,106,.9)' : 'rgba(255,247,230,.3)';
    context.lineWidth = isChief ? 5 : 3;
    context.stroke();
    context.fillStyle = SEATED_STATUS[displayStatus] || SEATED_STATUS.idle;
    context.beginPath();
    context.arc(52, 68, 16, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = 'rgba(255,255,255,.55)';
    context.lineWidth = 3;
    context.stroke();
    context.fillStyle = '#f7ecd9';
    context.font = '700 40px Segoe UI, Arial, sans-serif';
    context.textBaseline = 'alphabetic';
    context.fillText(identity.name.slice(0, 20), 84, identity.role ? 66 : 82, 400);
    if (identity.role) {
      context.fillStyle = isChief ? '#e2c58a' : '#a9b3ae';
      context.font = '500 27px Segoe UI, Arial, sans-serif';
      context.fillText(identity.role.slice(0, 28), 84, 104, 400);
    }
    pillTexture.needsUpdate = true;
  }
  drawPill();

  function drawBubble(text) {
    if (!bubble) {
      const canvas = document.createElement('canvas');
      canvas.width = 768;
      canvas.height = 168;
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false }));
      sprite.renderOrder = 22;
      root.add(sprite);
      bubble = { canvas, texture, sprite, remaining: 0 };
    }
    const context = bubble.canvas.getContext('2d');
    context.clearRect(0, 0, 768, 168);
    context.fillStyle = 'rgba(255, 250, 238, .97)';
    context.strokeStyle = 'rgba(45, 52, 55, .35)';
    context.lineWidth = 4;
    context.beginPath();
    context.roundRect(6, 6, 756, 120, 34);
    context.fill();
    context.stroke();
    context.beginPath();
    context.moveTo(366, 124);
    context.lineTo(384, 160);
    context.lineTo(404, 124);
    context.closePath();
    context.fill();
    context.fillStyle = '#273033';
    context.font = '600 34px Segoe UI, Arial, sans-serif';
    context.textBaseline = 'middle';
    context.textAlign = 'center';
    const words = text.split(' ');
    let lines = [text];
    if (context.measureText(text).width > 690) {
      let split = Math.ceil(words.length / 2);
      for (let i = 1; i < words.length; i += 1) {
        const first = words.slice(0, i).join(' ');
        if (context.measureText(first).width > 345 || i === words.length - 1) { split = i; break; }
      }
      lines = [words.slice(0, split).join(' '), words.slice(split).join(' ')];
    }
    lines.forEach((line, index) => context.fillText(line, 384, lines.length === 1 ? 66 : 42 + index * 44, 700));
    bubble.texture.needsUpdate = true;
    bubble.remaining = 5.5;
    bubble.sprite.visible = true;
    bubble.sprite.material.opacity = 1;
  }

  const kbZ = -reachZ;
  const kbLeft = new THREE.Vector3(-0.3, keyboardY, kbZ);
  const kbRight = new THREE.Vector3(0.28, keyboardY, kbZ);
  const mouse = new THREE.Vector3(0.7, keyboardY, kbZ - 0.02);
  const pose = {
    lean: 0, pitch: 0.1, yaw: 0, roll: 0, bob: 0,
    left: kbLeft.clone(), right: mouse.clone(), typing: 0,
  };
  const target = { lean: 0, pitch: 0.1, yaw: 0, roll: 0, bob: 0, left: kbLeft.clone(), right: mouse.clone(), typing: 0 };
  const lifecycle = { age: 0, leaving: false, gone: false, leaveAge: 0, exitAfterWalk: false };
  const status = { state: 'idle', relaxation: null, celebrate: 0, checkFor: 0, activity: null };
  const motion = { route: [], yaw: 0, stand: 0, phase: 0, wait: 0, hidden: false };
  const scratch = {
    a: new THREE.Vector3(), b: new THREE.Vector3(), c: new THREE.Vector3(), dir: new THREE.Vector3(), pole: new THREE.Vector3(), q: new THREE.Quaternion(),
  };
  root.scale.setScalar(0.001);

  function solveArm(arm, rootTarget) {
    const { a, b, c, dir, pole } = scratch;
    const cos = Math.cos(pose.lean);
    const sin = Math.sin(pose.lean);
    // Root-space target -> body space (undo height scale) -> upper-torso space (undo lean about the hip).
    const relY = (rootTarget.y - body.position.y) / look.height - HIP_Y - pose.bob;
    const relZ = rootTarget.z / look.height;
    a.set(rootTarget.x / look.height, relY * cos + relZ * sin, -relY * sin + relZ * cos);
    dir.subVectors(a, arm.shoulder);
    let distance = dir.length();
    const maxReach = ARM_LENGTH * 2 - 0.002;
    distance = Math.min(Math.max(distance, 0.12), maxReach);
    dir.normalize();
    const along = distance / 2;
    const height = Math.sqrt(Math.max(ARM_LENGTH * ARM_LENGTH - along * along, 0));
    pole.set(arm.side * 0.55, -1, 0.25);
    pole.addScaledVector(dir, -pole.dot(dir)).normalize();
    b.copy(arm.shoulder).addScaledVector(dir, along).addScaledVector(pole, height);
    c.copy(arm.shoulder).addScaledVector(dir, distance);
    arm.elbow.copy(b);
    arm.wrist.copy(c);
    const orient = (mesh, from, to, radius) => {
      scratch.dir.subVectors(from, to);
      const length = scratch.dir.length();
      mesh.position.copy(from).add(to).multiplyScalar(0.5);
      mesh.scale.set(radius, length, radius);
      mesh.quaternion.setFromUnitVectors(UP, scratch.dir.divideScalar(length || 1));
    };
    orient(arm.upperArm, arm.shoulder, arm.elbow, 0.115);
    orient(arm.foreArm, arm.elbow, arm.wrist, 0.095);
    arm.hand.position.copy(arm.wrist);
  }

  function chooseTargets(time) {
    const phase = look.phase;
    target.bob = 0;
    target.typing = 0;
    target.left.copy(kbLeft);
    target.right.copy(mouse);
    if (motion.route.length || motion.stand > 0.02) {
      // Arms hang and swing opposite to the legs; targets include the standing lift.
      const lift = (STAND_HIP - HIP_Y) * look.height * motion.stand;
      const swing = Math.sin(motion.phase) * 0.32 * look.height;
      const handY = 0.66 * look.height + lift;
      target.lean = 0.04; target.pitch = 0.02; target.yaw = 0; target.roll = 0;
      target.bob = Math.abs(Math.sin(motion.phase)) * 0.035;
      target.left.set(-0.56 * look.height, handY, swing);
      target.right.set(0.56 * look.height, handY, -swing);
      return;
    }
    if (status.celebrate > 0) {
      target.lean = 0.03; target.pitch = -0.12; target.yaw = Math.sin(time * 5) * 0.2; target.roll = Math.sin(time * 6) * 0.08;
      target.bob = Math.abs(Math.sin(time * 7)) * 0.06;
      target.left.set(-0.62, 2.7 + Math.sin(time * 9) * 0.08, -0.25);
      target.right.set(0.62, 2.7 + Math.cos(time * 9) * 0.08, -0.25);
      return;
    }
    if (status.state === 'failed') {
      target.lean = -0.4; target.pitch = 0.55; target.yaw = 0; target.roll = 0.14 + Math.sin(time * 14) * 0.012;
      target.left.set(-0.36, 1.12, -0.4);
      target.right.set(0.36, 1.12, -0.4);
      return;
    }
    if (status.relaxation === 'game') {
      target.lean = -0.08; target.pitch = 0.16; target.yaw = Math.sin(time * 0.7 + phase) * 0.08; target.roll = 0;
      target.left.set(-0.3, 1.35, -0.65);
      target.right.set(0.3 + Math.sin(time * 1.8 + phase) * 0.08, 1.35, -0.68);
      return;
    }
    if (status.relaxation === 'sofa') {
      target.lean = 0.1; target.pitch = -0.04; target.yaw = Math.sin(time * 0.7 + phase) * 0.14; target.roll = 0.03;
      target.left.set(-0.42, 1.18, -0.42);
      target.right.set(0.42, 1.18, -0.42);
      return;
    }
    if (status.state === 'working') {
      target.lean = -0.1 + Math.sin(time * 1.6 + phase) * 0.012;
      target.pitch = 0.22 + Math.sin(time * 2.4 + phase) * 0.045;
      target.yaw = Math.sin(time * 0.7 + phase) * 0.07;
      target.roll = Math.sin(time * 0.9 + phase) * 0.05;
      target.typing = 1;
      target.right.copy(kbRight);
      return;
    }
    if (status.state === 'waiting') {
      target.lean = -0.02; target.pitch = -0.02; target.yaw = Math.sin(time * 1.1) * 0.12; target.roll = 0.1;
      target.right.set(0.55 + Math.sin(time * 4.2) * 0.1, 2.72 + Math.sin(time * 2.1) * 0.05, -0.28);
      return;
    }
    target.lean = -0.04 + Math.sin(time * 1.9 + phase) * 0.01;
    target.pitch = 0.1;
    target.yaw = Math.sin(time * 0.32 + phase) * 0.2 * Math.max(0, Math.sin(time * 0.11 + phase * 2) + 0.4);
    target.roll = 0;
  }

  const smooth = (current, goal, k) => current + (goal - current) * k;

  return {
    root,
    id,
    look,
    get isGone() { return lifecycle.gone; },
    get isLeaving() { return lifecycle.leaving; },
    setIdentity({ name: nextName, role: nextRole }) {
      if (nextName === identity.name && (nextRole || '') === identity.role) return;
      identity.name = nextName || identity.name;
      identity.role = nextRole || '';
      root.name = `Agent ${identity.name}`;
      drawPill();
    },
    setState(next) {
      const state = SEATED_STATUS[next] ? next : 'idle';
      if (state === status.state) return;
      if (state === 'done' && status.state !== 'done') {
        status.celebrate = 2.4;
        status.checkFor = 6;
      }
      status.state = state;
      displayStatus = state;
      drawPill();
    },
    setRelaxation(value) {
      status.relaxation = value;
    },
    setActivity(text) {
      const clean = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
      if (!clean || clean === status.activity) {
        if (!clean) status.activity = null;
        return;
      }
      status.activity = clean;
      drawBubble(clean.length > 60 ? `${clean.slice(0, 59)}…` : clean);
    },
    leave(route, wait = 0) {
      if (lifecycle.leaving || lifecycle.exitAfterWalk) return;
      if (route?.length) {
        motion.route = route.map((point) => ({ ...point }));
        motion.wait = Math.max(motion.wait, wait);
        lifecycle.exitAfterWalk = true;
        return;
      }
      lifecycle.leaving = true;
      lifecycle.leaveAge = 0;
    },
    /** Walk along cabin-space waypoints, then turn to `yaw` and sit. */
    walk(route, yaw) {
      motion.route = route.map((point) => ({ ...point }));
      motion.yaw = yaw;
      if (lifecycle.age < 0.55) lifecycle.age = 0.55;
    },
    /** Place instantly (initial load) without walking. */
    place(x, z, yaw, standing = false, wait = 0) {
      motion.route = [];
      motion.yaw = yaw;
      motion.stand = standing ? 1 : 0;
      motion.wait = wait;
      motion.hidden = wait > 0;
      root.visible = !motion.hidden;
      root.position.set(x, 0, z);
      root.rotation.set(0, yaw, 0);
    },
    get isWalking() { return motion.route.length > 0; },
    getHeadWorld(out) {
      return root.localToWorld(out.set(0, 2.45 * look.height, 0));
    },
    getLabelWorld(out) {
      return pill.getWorldPosition(out);
    },
    setLabelVisible(value) {
      pill.visible = value;
    },
    update(delta, time, uiScale = 1) {
      lifecycle.age += delta;
      let scale = Math.min(lifecycle.age / 0.55, 1);
      scale = scale >= 1 ? 1 : Math.max(easeOutBack(scale), 0.001);
      if (lifecycle.leaving) {
        lifecycle.leaveAge += delta;
        const outProgress = Math.min(lifecycle.leaveAge / 0.35, 1);
        scale *= 1 - outProgress * outProgress;
        if (outProgress >= 1) lifecycle.gone = true;
      }
      root.scale.setScalar(Math.max(scale, 0.001));

      const route = motion.route;
      if (motion.wait > 0) {
        motion.wait -= delta;
        if (motion.hidden && motion.wait <= 0) {
          motion.hidden = false;
          root.visible = true;
        }
      }
      const standTarget = route.length || lifecycle.exitAfterWalk ? 1 : 0;
      motion.stand = standTarget > motion.stand
        ? Math.min(1, motion.stand + delta / STAND_SECONDS)
        : Math.max(0, motion.stand - delta / STAND_SECONDS);
      const turn = 1 - Math.exp(-delta * 18);
      if (route.length && motion.stand >= 1 && motion.wait <= 0) {
        let budget = WALK_SPEED * delta;
        while (budget > 0 && route.length) {
          const next = route[0];
          const dx = next.x - root.position.x;
          const dz = next.z - root.position.z;
          const distance = Math.hypot(dx, dz);
          if (distance > 1e-4) root.rotation.y = lerpAngle(root.rotation.y, Math.atan2(-dx, -dz), turn);
          const step = Math.min(distance, budget);
          if (distance > 1e-4) {
            root.position.x += (dx / distance) * step;
            root.position.z += (dz / distance) * step;
          }
          motion.phase += step * 2.2;
          budget -= step;
          if (step >= distance) route.shift();
        }
        if (!route.length && lifecycle.exitAfterWalk) {
          lifecycle.leaving = true;
          lifecycle.leaveAge = 0;
        }
      } else if (!route.length && !lifecycle.exitAfterWalk) {
        root.rotation.y = lerpAngle(root.rotation.y, motion.yaw, turn);
      }
      body.position.y = (STAND_HIP - HIP_Y) * look.height * motion.stand;
      const walking = motion.stand > 0.5;
      walkLegs.visible = walking;
      seatedLower.visible = !walking;
      const stride = route.length ? Math.sin(motion.phase) * 0.62 : 0;
      legPivots[0].rotation.x = stride;
      legPivots[1].rotation.x = -stride;
      if (status.celebrate > 0) status.celebrate -= delta;
      if (status.checkFor > 0) status.checkFor -= delta;
      chooseTargets(time);
      const k = 1 - Math.exp(-delta * 8);
      pose.lean = smooth(pose.lean, target.lean, k);
      pose.pitch = smooth(pose.pitch, target.pitch, k);
      pose.yaw = smooth(pose.yaw, target.yaw, k);
      pose.roll = smooth(pose.roll, target.roll, k);
      pose.bob = smooth(pose.bob, target.bob, k);
      pose.typing = smooth(pose.typing, target.typing, k);
      pose.left.lerp(target.left, k);
      pose.right.lerp(target.right, k);

      const breath = Math.sin(time * 2.1 + look.phase) * 0.012;
      upper.rotation.x = pose.lean;
      upper.position.y = HIP_Y + pose.bob;
      upper.scale.set(1 + breath * 0.4, 1 + breath, 1);
      headPivot.rotation.set(-pose.pitch, pose.yaw, pose.roll);

      const typingLeft = pose.typing * Math.max(0, Math.sin(time * 16.5 + look.phase)) * 0.05;
      const typingRight = pose.typing * Math.max(0, Math.sin(time * 13.1 + look.phase + 1)) * 0.05;
      scratch.a.copy(pose.left);
      scratch.a.y += typingLeft;
      scratch.a.x += pose.typing * Math.sin(time * 3.1) * 0.04;
      solveArm(arms[0], scratch.a);
      scratch.a.copy(pose.right);
      scratch.a.y += typingRight;
      scratch.a.x -= pose.typing * Math.sin(time * 2.6 + 1) * 0.04;
      solveArm(arms[1], scratch.a);

      const markerType = status.state === 'failed' ? 'alert'
        : status.state === 'waiting' ? 'question'
          : status.checkFor > 0 ? 'check' : null;
      marker.visible = markerType !== null;
      if (markerType) {
        marker.material = kit.markers[markerType];
        const bounce = Math.abs(Math.sin(time * 4)) * 0.18;
        marker.position.set(1.05 * uiScale, (3.15 + bounce) * look.height, 0);
        marker.scale.setScalar(0.8 * uiScale);
      }
      pill.scale.set(3.3 * uiScale, 0.875 * uiScale, 1);
      pill.position.y = 3.2 * look.height + 0.25;
      if (bubble) {
        if (bubble.remaining > 0) {
          bubble.remaining -= delta;
          bubble.sprite.material.opacity = Math.min(1, bubble.remaining / 0.6);
          bubble.sprite.position.set(0, pill.position.y + 0.55 * uiScale + 0.7 * uiScale, 0);
          bubble.sprite.scale.set(4.8 * uiScale, 1.05 * uiScale, 1);
          if (bubble.remaining <= 0) bubble.sprite.visible = false;
        }
      }
    },
    dispose() {
      root.traverse((object) => {
        if (object.isMesh && object.geometry !== kit.geometries.limb && object.geometry !== kit.geometries.hand) object.geometry.dispose();
      });
      badgeMaterial?.dispose();
      pillTexture.dispose();
      pill.material.dispose();
      if (bubble) {
        bubble.texture.dispose();
        bubble.sprite.material.dispose();
      }
    },
  };
}
