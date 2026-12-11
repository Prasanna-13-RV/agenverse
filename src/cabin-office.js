import * as THREE from 'three';
import {
  StaticBatch, addSeatChair, addWorkDesk, addBookshelf, addPottedPlant, disposeFurnitureCache, disposeGroupGeometry,
} from './furniture.js';
import { createCharacterKit, createSeatedCharacter } from './character.js';
import { createCabinCamera, CABIN_VIEW_DIRECTION } from './camera.js';
import { assignLoungeSeats, cabinDoor, createOfficeLayout, layoutPlots, visibleLabelIds, walkRoute, MAX_AGENT_DESKS, CABIN_WIDTH, CABIN_DEPTH, PLOT_COUNT } from './office-layout.js';

export { CABIN_WIDTH, CABIN_DEPTH };
const PITCH_X = 19.5;
const PITCH_Z = 16.5;
const WALL_HEIGHT = 4.4;
const SLAB_WIDTH = 4 * CABIN_WIDTH + 3 * (PITCH_X - CABIN_WIDTH) + 12;
const SLAB_DEPTH = 3 * CABIN_DEPTH + 2 * (PITCH_Z - CABIN_DEPTH) + 12;
const PLOTS = PLOT_COUNT;
const BACKGROUND = 0x11151b;

// Desks face "bearing" b measured from -Z towards +X. Seat frame: sitter faces local -Z.
const DESK_BEARING = THREE.MathUtils.degToRad(-14);
const DESK_YAW = -DESK_BEARING;
const MONITOR_YAW = THREE.MathUtils.degToRad(38);

const CHIEF_SLOT = { x: 0, z: 2.95 };

const TONES = { idle: '#8c9894', working: '#79bf83', attention: '#e8b85a' };

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function canvasTexture(width, height, draw) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas 2D context is unavailable for cabin displays.');
  draw(context, width, height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

function redraw(texture, draw) {
  const { canvas } = { canvas: texture.image };
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, canvas.width, canvas.height);
  draw(context, canvas.width, canvas.height);
  texture.needsUpdate = true;
}

function plotPosition(index) {
  const slot = ((Math.floor(index) % PLOTS) + PLOTS) % PLOTS;
  const column = slot % 4;
  const row = Math.floor(slot / 4);
  return new THREE.Vector3((column - 1.5) * PITCH_X, 0.1, (row - 1) * PITCH_Z);
}

function parseColor(value) {
  const color = new THREE.Color();
  try { color.set(value || '#5b91c9'); } catch { color.set('#5b91c9'); }
  return color;
}

function fitText(context, text, maxWidth, size, weight = 700, family = 'Segoe UI, Arial, sans-serif') {
  let current = size;
  context.font = `${weight} ${current}px ${family}`;
  while (context.measureText(text).width > maxWidth && current > 18) {
    current -= 2;
    context.font = `${weight} ${current}px ${family}`;
  }
}

function roundedRect(context, x, y, w, h, r) {
  context.beginPath();
  context.roundRect(x, y, w, h, r);
}

/* -------------------------- screens (shared) -------------------------- */

function createScreenAssets() {
  const w = 256;
  const h = 160;
  const make = (draw, height = h) => canvasTexture(w, height, draw);
  const textures = {
    off: make((c) => {
      c.fillStyle = '#0d1215';
      c.fillRect(0, 0, w, h);
      c.fillStyle = '#26323a';
      c.fillRect(0, 0, w, 4);
      c.fillStyle = '#3f6f55';
      c.beginPath();
      c.arc(w - 18, h - 14, 4, 0, Math.PI * 2);
      c.fill();
    }),
    idle: make((c) => {
      const gradient = c.createLinearGradient(0, 0, w, h);
      gradient.addColorStop(0, '#24394a');
      gradient.addColorStop(1, '#3f5b68');
      c.fillStyle = gradient;
      c.fillRect(0, 0, w, h);
      c.fillStyle = 'rgba(255,255,255,.16)';
      roundedRect(c, 20, 20, 120, 70, 6);
      c.fill();
      roundedRect(c, 150, 20, 86, 34, 6);
      c.fill();
      roundedRect(c, 150, 62, 86, 28, 6);
      c.fill();
      c.fillStyle = '#e8d8b6';
      c.font = '700 30px Arial, sans-serif';
      c.fillText('09:41', 28, 128);
      c.fillStyle = 'rgba(255,255,255,.55)';
      c.fillRect(0, h - 14, w, 14);
    }),
    working: make((c, cw, ch) => {
      c.fillStyle = '#10181d';
      c.fillRect(0, 0, cw, ch);
      const colors = ['#79bf83', '#e1b45f', '#79aee2', '#d58973', '#c9d3d0', '#8b83bd'];
      let seed = 7;
      for (let line = 0; line < 22; line += 1) {
        let x = 14 + ((line * 7) % 4) * 14;
        const y = 12 + line * 22;
        const segments = 2 + (line % 3);
        for (let s = 0; s < segments; s += 1) {
          seed = (seed * 1103515245 + 12345) & 0x7fffffff;
          const length = 24 + (seed % 70);
          c.fillStyle = colors[(seed >> 5) % colors.length];
          c.fillRect(x, y, length, 7);
          x += length + 8;
        }
      }
    }, 512),
    waiting: make((c) => {
      c.fillStyle = '#2f2616';
      c.fillRect(0, 0, w, h);
      c.fillStyle = '#e8b85a';
      roundedRect(c, 36, 30, 184, 100, 14);
      c.fill();
      c.fillStyle = '#2f2616';
      c.font = '700 74px Arial, sans-serif';
      c.textAlign = 'center';
      c.fillText('?', w / 2, 104);
    }),
    failed: make((c) => {
      c.fillStyle = '#331a19';
      c.fillRect(0, 0, w, h);
      c.fillStyle = '#d2564a';
      c.beginPath();
      c.moveTo(w / 2, 22);
      c.lineTo(w / 2 + 62, 128);
      c.lineTo(w / 2 - 62, 128);
      c.closePath();
      c.fill();
      c.fillStyle = '#331a19';
      c.font = '700 70px Arial, sans-serif';
      c.textAlign = 'center';
      c.fillText('!', w / 2, 112);
    }),
  };
  textures.working.wrapT = THREE.RepeatWrapping;
  textures.working.repeat.set(1, 0.31);
  const materials = Object.fromEntries(Object.entries(textures).map(([key, map]) => [
    key, new THREE.MeshBasicMaterial({ map, toneMapped: false }),
  ]));
  return {
    textures,
    materials,
    geometry: new THREE.PlaneGeometry(1, 1),
    dispose() {
      Object.values(textures).forEach((texture) => texture.dispose());
      Object.values(materials).forEach((material) => material.dispose());
      this.geometry.dispose();
    },
  };
}

/* ----------------------------- cabin build ----------------------------- */

function slotYaw() { return DESK_YAW; }

function buildStatic(cabin, layout) {
  const accent = cabin.accent;
  const accentHex = accent.getHex();
  const dark = accent.clone().multiplyScalar(0.55).getHex();
  const light = accent.clone().lerp(new THREE.Color(0xffffff), 0.55).getHex();
  const batch = new StaticBatch();
  const { width, depth } = layout;
  const hw = width / 2;
  const hd = depth / 2;

  batch.rbox(width, 0.1, depth, 0xe9dfca, 0.03, [0, -0.05, 0]);
  batch.rbox(width - 1.2, 0.04, depth - 1.4, accentHex, 0.05, [0, 0.02, 0.0], { finish: 'satin' });
  batch.rbox(width - 1.8, 0.05, depth - 2.0, light, 0.05, [0, 0.025, 0], { finish: 'satin' });
  batch.rbox(width - 2.4, 0.055, depth - 2.6, accentHex, 0.05, [0, 0.03, 0], { finish: 'satin' });

  const post = 0x4a4036;
  for (const x of [-hw, hw]) for (const z of [-hd, hd]) batch.box(0.22, WALL_HEIGHT, 0.22, post, [x, WALL_HEIGHT / 2, z], { finish: 'metal' });
  for (const z of [hd]) {
    batch.box(width, 0.18, 0.2, accentHex, [0, WALL_HEIGHT, z], { finish: 'satin' });
    batch.box(width, 0.55, 0.14, dark, [0, 0.275, z - 0.04]);
    for (const x of [-hw / 2, 0, hw / 2]) batch.box(0.1, WALL_HEIGHT, 0.1, post, [x, WALL_HEIGHT / 2, z], { finish: 'metal' });
  }
  for (const x of [-hw, hw]) {
    batch.box(0.2, 0.18, depth, accentHex, [x, WALL_HEIGHT, 0], { finish: 'satin' });
    batch.box(0.14, 0.55, depth, dark, [x + (x < 0 ? 0.04 : -0.04), 0.275, 0]);
    for (const z of [-hd / 2, hd / 2]) batch.box(0.1, WALL_HEIGHT, 0.1, post, [x, WALL_HEIGHT / 2, z], { finish: 'metal' });
  }
  batch.box(width, 0.12, 0.26, accentHex, [0, 0.06, -hd], { finish: 'satin' });

  const info = {};
  const chairColor = accent.clone().multiplyScalar(0.42).lerp(new THREE.Color(0x4c5558), 0.35).getHex();
  batch.at(layout.workspaceX, 0, 0, 0, () => {
    if (layout.mode === 'table') {
      batch.cyl(layout.tableRadius, layout.tableRadius, 0.16, 0x765238, [0, 1.2, 0], { finish: 'satin' });
      batch.cyl(layout.tableRadius - 0.08, layout.tableRadius - 0.08, 0.035, 0xc69b58, [0, 1.105, 0], { finish: 'metal' });
      batch.cyl(layout.tableRadius * 0.42, layout.tableRadius * 0.5, 1.08, dark, [0, 0.56, 0], { finish: 'satin' });
      batch.cyl(layout.tableRadius * 0.7, layout.tableRadius * 0.7, 0.07, accentHex, [0, 0.08, 0], { finish: 'metal' });
      layout.seats.forEach((seat, index) => {
        info[index] = { chairZ: seat.chairZ, keyboardZ: seat.keyboardZ, screens: [{ x: 0, y: 1.65, z: -2.05, yaw: 0, width: 0.72, height: 0.43 }] };
        batch.at(seat.x, 0, seat.z, seat.yaw, () => {
          addSeatChair(batch, { color: chairColor });
          batch.rbox(0.9, 0.07, 0.58, 0x303b48, 0.025, [0, 1.325, -1.72], { finish: 'satin' });
          batch.rbox(0.8, 0.5, 0.06, 0x303b48, 0.025, [0, 1.65, -2.05], { finish: 'satin' });
          batch.rbox(0.56, 0.015, 0.24, 0xa2b4bc, 0.01, [0, 1.368, -1.7]);
        });
      });
    } else {
      layout.agentSlots.forEach((slot, index) => {
        batch.at(slot.x, 0, slot.z, slotYaw(), () => {
          info[index] = addWorkDesk(batch, { accent: accentHex, variant: index, monitorYaw: MONITOR_YAW });
          batch.at(0, 0, info[index].chairZ, 0, () => addSeatChair(batch, { color: chairColor }));
        });
      });
      batch.at(CHIEF_SLOT.x, 0, CHIEF_SLOT.z, slotYaw(), () => {
        info.chief = addWorkDesk(batch, { chief: true, accent: 0xc69b58, monitorYaw: MONITOR_YAW });
        batch.at(0, 0, info.chief.chairZ, 0, () => addSeatChair(batch, { color: 0x3a4650, executive: true }));
      });
      batch.rbox(6.4, 0.045, 3.4, 0x2f3a44, 0.08, [CHIEF_SLOT.x, 0.05, CHIEF_SLOT.z + 0.45], { finish: 'satin' });
    }
  });

  const loungeX = layout.width / 2 - 4;
  batch.at(loungeX, 0, 0, 0, () => {
    batch.rbox(6.5, 0.04, 8.5, 0xf0c7a6, 0.06, [0, 0.06, 0], { finish: 'satin' });
    batch.rbox(4.1, 0.35, 1.4, 0x8c79b6, 0.16, [0, 0.64, 3.25], { finish: 'satin' });
    batch.rbox(4.2, 1.15, 0.3, 0x8c79b6, 0.12, [0, 1.1, 3.95], { finish: 'satin' });
    for (const x of [-2, 2]) batch.rbox(0.3, 0.75, 1.5, 0x76639e, 0.1, [x, 0.82, 3.25], { finish: 'satin' });
    batch.rbox(2.2, 0.16, 2.2, 0xb77c55, 0.06, [0, 1.16, -1.25], { finish: 'satin' });
    batch.rbox(1.85, 0.025, 1.85, 0xf4dcae, 0.03, [0, 1.255, -1.25]);
    for (const x of [-0.75, 0.75]) for (const z of [-2, -0.5]) {
      batch.cyl(0.12, 0.12, 0.015, 0x543b36, [x, 1.28, z]);
    }
    for (const [x, z, color] of [[-0.18, -1.2, 0xf1eee4], [0.05, -1.28, 0x343b44], [0.23, -1.1, 0xef755f]]) {
      batch.cyl(0.12, 0.12, 0.035, color, [x, 1.3, z], { finish: 'satin' });
    }
    for (const x of [-0.8, 0.8]) for (const z of [-2.05, -0.45]) batch.box(0.12, 1.06, 0.12, 0x5c4c48, [x, 0.53, z]);
    for (const seat of layout.loungeSeats.slice(3)) {
      batch.at(seat.x - loungeX, 0, seat.z, seat.yaw, () => addSeatChair(batch, { color: 0x719f99 }));
    }
  });

  batch.at(layout.workspaceX + 4.4, 0, hd - 0.45, Math.PI, () => addBookshelf(batch, 3.2, 2.5, cabin.seed));
  batch.at(-hw + 0.8, 0, hd - 0.9, 0, () => addPottedPlant(batch, 1.15));
  batch.at(hw - 0.8, 0, -hd + 0.9, 0, () => addPottedPlant(batch, 0.9, 0xb98a5b));
  batch.at(-hw + 0.7, 0, -hd + 0.9, 0, () => addPottedPlant(batch, 0.62, 0xd9c29c));
  const group = batch.build();
  group.traverse((object) => { object.userData.cabinId = cabin.id; });
  return { group, info };
}

function createCabin(office, data) {
  const cabin = {
    id: data.id,
    name: data.name || data.id,
    color: data.color,
    index: data.index,
    accent: parseColor(data.color),
    seed: [...String(data.id)].reduce((sum, ch) => sum + ch.charCodeAt(0), 0),
    group: new THREE.Group(),
    staticGroup: null,
    layout: createOfficeLayout(0),
    slots: [],
    chiefSlot: null,
    agents: new Map(),
    leaving: [],
    desired: [],
    overflow: 0,
    glass: [],
    boardKey: '',
    badgeKey: '',
    signKey: '',
  };
  cabin.group.name = `Cabin ${cabin.name}`;
  cabin.group.userData.cabinId = cabin.id;
  cabin.group.position.copy(plotPosition(cabin.index));
  rebuildStatic(office, cabin);

  const glassHeight = WALL_HEIGHT - 0.15;
  const hw = cabin.layout.width / 2;
  const hd = cabin.layout.depth / 2;
  const walls = [
    { normal: new THREE.Vector3(0, 0, 1), position: [0, glassHeight / 2 + 0.55, hd], rotation: 0, width: cabin.layout.width - 0.3 },
    { normal: new THREE.Vector3(-1, 0, 0), position: [-hw, glassHeight / 2 + 0.55, 0], rotation: Math.PI / 2, width: cabin.layout.depth - 0.3 },
    { normal: new THREE.Vector3(1, 0, 0), position: [hw, glassHeight / 2 + 0.55, 0], rotation: Math.PI / 2, width: cabin.layout.depth - 0.3 },
  ];
  for (const wall of walls) {
    const pane = new THREE.Mesh(office.assets.glassGeometry, office.assets.glassMaterial);
    pane.scale.set(wall.width, glassHeight - 0.55, 1);
    pane.position.set(...wall.position);
    pane.rotation.y = wall.rotation;
    pane.raycast = () => {};
    pane.renderOrder = 5;
    cabin.group.add(pane);
    cabin.glass.push({ pane, normal: wall.normal });
  }

  // Name sign and display board, both mounted on the back wall facing the open front (-Z).
  cabin.signTexture = canvasTexture(1024, 256, () => {});
  cabin.signMaterial = new THREE.MeshBasicMaterial({ map: cabin.signTexture, toneMapped: false });
  cabin.sign = new THREE.Mesh(office.assets.planeGeometry, cabin.signMaterial);
  cabin.sign.scale.set(5.4, 1.35, 1);
  cabin.sign.position.set(3.0, 3.5, hd - 0.12);
  cabin.sign.rotation.y = Math.PI;
  cabin.sign.userData.cabinId = cabin.id;
  cabin.group.add(cabin.sign);

  cabin.boardTexture = canvasTexture(1024, 560, () => {});
  cabin.boardMaterial = new THREE.MeshBasicMaterial({ map: cabin.boardTexture, toneMapped: false });
  cabin.board = new THREE.Mesh(office.assets.planeGeometry, cabin.boardMaterial);
  cabin.board.scale.set(4.5, 2.46, 1);
  cabin.board.position.set(-3.6, 2.85, hd - 0.14);
  cabin.board.rotation.y = Math.PI;
  cabin.board.userData.cabinId = cabin.id;
  cabin.group.add(cabin.board);
  drawBoard(cabin, { title: cabin.name, lines: [], tone: 'idle' });

  cabin.badgeCanvasTexture = canvasTexture(640, 150, () => {});
  cabin.badge = new THREE.Sprite(new THREE.SpriteMaterial({ map: cabin.badgeCanvasTexture, transparent: true, depthTest: false }));
  cabin.badge.scale.set(5.2, 1.22, 1);
  cabin.badge.position.set(0, 6.6, 0.5);
  cabin.badge.renderOrder = 30;
  cabin.badge.visible = false;
  cabin.badge.userData.cabinId = cabin.id;
  cabin.group.add(cabin.badge);

  drawSign(cabin);
  return cabin;
}

function rebuildStatic(office, cabin, teamSize = cabin.layout.teamSize, hasChief = cabin.layout.hasChief) {
  const layout = createOfficeLayout(teamSize, hasChief);
  if (cabin.staticGroup) {
    cabin.group.remove(cabin.staticGroup);
    disposeGroupGeometry(cabin.staticGroup);
  }
  const { group, info } = buildStatic(cabin, layout);
  cabin.staticGroup = group;
  cabin.group.add(group);

  const newSlots = [];
  const makeSlot = (x, z, slotInfo, isChief, yaw = slotYaw()) => {
    const anchor = new THREE.Group();
    anchor.position.set(x + layout.workspaceX, 0, z);
    anchor.rotation.y = yaw;
    anchor.userData.cabinId = cabin.id;
    const screens = slotInfo.screens.map((definition) => {
      const mesh = new THREE.Mesh(office.screens.geometry, office.screens.materials.off);
      mesh.scale.set(definition.width, definition.height, 1);
      mesh.position.set(definition.x, definition.y, definition.z);
      mesh.rotation.y = definition.yaw;
      mesh.translateZ(0.048);
      mesh.userData.cabinId = cabin.id;
      anchor.add(mesh);
      return mesh;
    });
    cabin.group.add(anchor);
    return { anchor, screens, info: slotInfo, isChief, x, z, agentId: null };
  };
  if (layout.mode === 'table') {
    layout.seats.forEach((seat, index) => newSlots.push(makeSlot(seat.x, seat.z, info[index], false, seat.yaw)));
  } else {
    layout.agentSlots.forEach((slot, index) => newSlots.push(makeSlot(slot.x, slot.z, info[index], false)));
  }
  const chiefSlot = layout.mode === 'table' ? null : makeSlot(CHIEF_SLOT.x, CHIEF_SLOT.z, info.chief, true);

  // Stage occupants before replacing anchors; applyAgents seats them in the new layout.
  if (cabin.slots.length) {
    for (const entry of cabin.agents.values()) {
      cabin.group.attach(entry.character.root);
      entry.layoutSlot = entry.slot;
      entry.slot = null;
      entry.home = null;
      entry.homeKey = null;
    }
    for (const entry of cabin.leaving) {
      entry.character.root.parent?.remove(entry.character.root);
      entry.character.dispose();
    }
    cabin.leaving.length = 0;
    for (const slot of [...cabin.slots, cabin.chiefSlot].filter(Boolean)) cabin.group.remove(slot.anchor);
  }
  cabin.slots = newSlots;
  cabin.chiefSlot = chiefSlot;
  cabin.layout = layout;
  if (cabin.glass.length) {
    const hw = layout.width / 2;
    const hd = layout.depth / 2;
    cabin.glass[0].pane.scale.x = layout.width - 0.3;
    cabin.glass[0].pane.position.z = hd;
    cabin.glass[1].pane.scale.x = layout.depth - 0.3;
    cabin.glass[1].pane.position.x = -hw;
    cabin.glass[2].pane.scale.x = layout.depth - 0.3;
    cabin.glass[2].pane.position.x = hw;
    cabin.sign.position.z = hd - 0.12;
    cabin.board.position.z = hd - 0.14;
  }
  updateScreens(office, cabin);
}

function drawSign(cabin) {
  const extra = cabin.overflow;
  const count = [...cabin.agents.values()].length;
  const key = `${cabin.name}|${cabin.color}|${extra}|${count}`;
  if (key === cabin.signKey) return;
  cabin.signKey = key;
  const accent = `#${cabin.accent.getHexString()}`;
  redraw(cabin.signTexture, (c, w, h) => {
    c.fillStyle = '#f3eadc';
    roundedRect(c, 6, 6, w - 12, h - 12, 34);
    c.fill();
    c.fillStyle = accent;
    roundedRect(c, 6, 6, 40, h - 12, 20);
    c.fill();
    c.fillStyle = '#26302f';
    c.textBaseline = 'alphabetic';
    fitText(c, cabin.name.toUpperCase(), extra ? w - 330 : w - 130, 104, 800);
    c.fillText(cabin.name.toUpperCase(), 78, 138);
    c.fillStyle = '#6a7571';
    c.font = '600 44px Segoe UI, Arial, sans-serif';
    c.fillText(`${count} AGENT${count === 1 ? '' : 'S'}`, 80, 212);
    if (extra) {
      c.fillStyle = accent;
      roundedRect(c, w - 270, 78, 220, 104, 52);
      c.fill();
      c.fillStyle = '#ffffff';
      c.font = '800 54px Segoe UI, Arial, sans-serif';
      c.textAlign = 'center';
      c.fillText(`+${extra} more`, w - 160, 150, 200);
      c.textAlign = 'left';
    }
  });
}

function drawBoard(cabin, board) {
  const lines = (board.lines || []).slice(0, 6).map((line) => String(line).slice(0, 64));
  const tone = TONES[board.tone] ? board.tone : 'idle';
  const key = JSON.stringify([board.title, lines, tone]);
  if (key === cabin.boardKey) return;
  cabin.boardKey = key;
  redraw(cabin.boardTexture, (c, w, h) => {
    c.fillStyle = '#161d22';
    roundedRect(c, 0, 0, w, h, 30);
    c.fill();
    c.strokeStyle = '#3b4a52';
    c.lineWidth = 8;
    c.stroke();
    c.fillStyle = TONES[tone];
    c.beginPath();
    c.arc(62, 78, 20, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#f2e7d2';
    c.textBaseline = 'middle';
    fitText(c, String(board.title || cabin.name), w - 170, 60, 800);
    c.fillText(String(board.title || cabin.name), 100, 78);
    c.fillStyle = '#34444c';
    c.fillRect(36, 126, w - 72, 4);
    c.fillStyle = '#c9d3cf';
    lines.forEach((line, index) => {
      fitText(c, line, w - 100, 40, 500);
      c.fillText(line, 52, 176 + index * 62);
    });
    if (!lines.length) {
      c.fillStyle = '#6d7b80';
      c.font = '500 40px Segoe UI, Arial, sans-serif';
      c.fillText('No recorded activity', 52, 200);
    }
  });
}

function drawBadges(cabin, badges) {
  const counts = {
    questions: Math.max(0, Math.floor(badges?.questions || 0)),
    approvals: Math.max(0, Math.floor(badges?.approvals || 0)),
    changes: Math.max(0, Math.floor(badges?.changes || 0)),
  };
  const key = JSON.stringify(counts);
  if (key === cabin.badgeKey) return;
  cabin.badgeKey = key;
  const entries = [['questions', '#e8b85a'], ['approvals', '#79aee2'], ['changes', '#8fd09a']].filter(([name]) => counts[name] > 0);
  cabin.badge.visible = entries.length > 0;
  if (!entries.length) return;
  redraw(cabin.badgeCanvasTexture, (c, w, h) => {
    const chipWidth = 190;
    const total = entries.length * chipWidth + (entries.length - 1) * 14 + 36;
    const startX = (w - total) / 2;
    c.fillStyle = 'rgba(22, 28, 32, .94)';
    roundedRect(c, startX, 14, total, h - 40, 52);
    c.fill();
    c.strokeStyle = 'rgba(255,247,230,.4)';
    c.lineWidth = 4;
    c.stroke();
    entries.forEach(([name, color], index) => {
      const x = startX + 18 + index * (chipWidth + 14);
      const cy = 14 + (h - 40) / 2;
      c.fillStyle = color;
      c.strokeStyle = color;
      c.lineWidth = 7;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      const ix = x + 34;
      c.beginPath();
      if (name === 'questions') {
        c.arc(ix, cy - 6, 20, Math.PI, 0);
        c.lineTo(ix + 26, cy + 18);
        c.lineTo(ix - 26, cy + 18);
        c.closePath();
        c.fill();
        c.beginPath();
        c.arc(ix, cy + 28, 7, 0, Math.PI * 2);
        c.fill();
      } else if (name === 'approvals') {
        c.moveTo(ix, cy - 28);
        c.lineTo(ix + 24, cy - 18);
        c.lineTo(ix + 22, cy + 8);
        c.quadraticCurveTo(ix + 18, cy + 24, ix, cy + 32);
        c.quadraticCurveTo(ix - 18, cy + 24, ix - 22, cy + 8);
        c.lineTo(ix - 24, cy - 18);
        c.closePath();
        c.fill();
      } else {
        c.moveTo(ix - 20, cy - 28);
        c.lineTo(ix + 8, cy - 28);
        c.lineTo(ix + 22, cy - 12);
        c.lineTo(ix + 22, cy + 28);
        c.lineTo(ix - 20, cy + 28);
        c.closePath();
        c.fill();
        c.strokeStyle = '#161c20';
        c.lineWidth = 5;
        c.beginPath();
        c.moveTo(ix - 10, cy);
        c.lineTo(ix + 12, cy);
        c.moveTo(ix - 10, cy + 13);
        c.lineTo(ix + 12, cy + 13);
        c.stroke();
      }
      c.fillStyle = '#f7ecd9';
      c.font = '800 66px Segoe UI, Arial, sans-serif';
      c.textBaseline = 'middle';
      c.fillText(counts[name] > 99 ? '99+' : String(counts[name]), x + 74, cy + 4, 108);
    });
  });
}

function screenStateFor(entry) {
  if (!entry) return 'off';
  const { state } = entry.data;
  if (state === 'working') return 'working';
  if (state === 'waiting') return 'waiting';
  if (state === 'failed') return 'failed';
  return 'idle';
}

function updateScreens(office, cabin) {
  const apply = (slot, entry) => {
    const material = office.screens.materials[screenStateFor(entry)];
    for (const mesh of slot.screens) mesh.material = material;
  };
  const byId = (slot) => [...cabin.agents.values()].find((entry) => entry.slot === slot);
  cabin.slots.forEach((slot, index) => apply(slot, byId(index)));
  if (cabin.chiefSlot) apply(cabin.chiefSlot, byId('chief'));
}

function disposeCabin(office, cabin) {
  for (const entry of cabin.agents.values()) entry.character.dispose();
  for (const entry of cabin.leaving) entry.character.dispose();
  disposeGroupGeometry(cabin.staticGroup);
  cabin.signTexture.dispose();
  cabin.signMaterial.dispose();
  cabin.boardTexture.dispose();
  cabin.boardMaterial.dispose();
  cabin.badgeCanvasTexture.dispose();
  cabin.badge.material.dispose();
}

/* ------------------------------ the office ------------------------------ */

export async function createCabinOffice({ scene, renderer, camera, controls, container, onSelect }) {
  const kit = createCharacterKit();
  const screens = createScreenAssets();
  const assets = {
    glassMaterial: new THREE.MeshStandardMaterial({
      color: 0xcfe8e4, transparent: true, opacity: 0.14, roughness: 0.1, metalness: 0, depthWrite: false, side: THREE.DoubleSide,
    }),
    glassGeometry: new THREE.PlaneGeometry(1, 1),
    planeGeometry: new THREE.PlaneGeometry(1, 1),
  };
  const office = { assets, screens, kit };
  const cabins = new Map();
  const pendingAgents = new Map();
  const pendingBoards = new Map();
  const pendingBadges = new Map();
  const worldObjects = [];
  const track = (object) => { scene.add(object); worldObjects.push(object); return object; };

  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  const previousBackground = scene.background;
  scene.background = new THREE.Color(BACKGROUND);

  /* floor slab */
  const slabMaterials = [];
  const slabMaterial = (color, roughness = 0.85) => {
    const created = new THREE.MeshStandardMaterial({ color, roughness });
    slabMaterials.push(created);
    return created;
  };
  const floor = new THREE.Group();
  const slab = new THREE.Mesh(new THREE.BoxGeometry(SLAB_WIDTH, 0.8, SLAB_DEPTH), slabMaterial(0x604633));
  slab.position.y = -0.4;
  slab.castShadow = true;
  slab.receiveShadow = true;
  floor.add(slab);
  const fascia = new THREE.Mesh(new THREE.BoxGeometry(SLAB_WIDTH + 0.05, 0.16, SLAB_DEPTH + 0.05), slabMaterial(0xead8bd));
  fascia.position.y = -0.26;
  floor.add(fascia);
  const plankCount = Math.floor(SLAB_WIDTH / 0.8);
  const plankGeometry = new THREE.BoxGeometry(0.77, 0.035, SLAB_DEPTH - 0.1);
  const planks = new THREE.InstancedMesh(plankGeometry, slabMaterial(0xffffff), plankCount);
  const matrix = new THREE.Matrix4();
  const tint = new THREE.Color();
  const plankColors = [0xb9895c, 0xc39668, 0xb4875d, 0xc9a176, 0xad7e54];
  for (let i = 0; i < plankCount; i += 1) {
    matrix.makeTranslation(-SLAB_WIDTH / 2 + 0.4 + i * 0.8, 0.012, 0);
    planks.setMatrixAt(i, matrix);
    planks.setColorAt(i, tint.setHex(plankColors[(i * 7) % plankColors.length]));
  }
  planks.receiveShadow = true;
  floor.add(planks);
  const edge = new THREE.Mesh(new THREE.BoxGeometry(SLAB_WIDTH + 0.4, 0.12, SLAB_DEPTH + 0.4), slabMaterial(0x4d3a2b));
  edge.position.y = -0.78;
  floor.add(edge);
  track(floor);

  /* plot outlines + empty-state sign */
  const plotTexture = canvasTexture(256, 208, (c, w, h) => {
    c.strokeStyle = 'rgba(255, 247, 230, .5)';
    c.lineWidth = 6;
    c.setLineDash([22, 16]);
    roundedRect(c, 8, 8, w - 16, h - 16, 26);
    c.stroke();
    c.setLineDash([]);
    c.lineWidth = 8;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(w / 2 - 20, h / 2);
    c.lineTo(w / 2 + 20, h / 2);
    c.moveTo(w / 2, h / 2 - 20);
    c.lineTo(w / 2, h / 2 + 20);
    c.stroke();
  });
  const plotMaterial = new THREE.MeshBasicMaterial({ map: plotTexture, transparent: true, opacity: 0.45, depthWrite: false, toneMapped: false });
  const plotMeshes = [];
  for (let i = 0; i < PLOTS; i += 1) {
    const mesh = new THREE.Mesh(assets.planeGeometry, plotMaterial);
    const position = plotPosition(i);
    mesh.scale.set(CABIN_WIDTH, CABIN_DEPTH, 1);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(position.x, 0.06, position.z);
    mesh.raycast = () => {};
    plotMeshes.push(mesh);
    track(mesh);
  }
  const emptyTexture = canvasTexture(1024, 320, (c, w, h) => {
    c.fillStyle = '#f3eadc';
    roundedRect(c, 6, 6, w - 12, h - 12, 44);
    c.fill();
    c.fillStyle = '#c69b58';
    roundedRect(c, 6, 6, 44, h - 12, 22);
    c.fill();
    c.fillStyle = '#26302f';
    c.font = '800 88px Segoe UI, Arial, sans-serif';
    c.textBaseline = 'alphabetic';
    c.fillText('Create your first cabin', 90, 156, w - 130);
    c.fillStyle = '#6a7571';
    c.font = '600 46px Segoe UI, Arial, sans-serif';
    c.fillText('Each cabin is a team workspace for your agents.', 92, 236, w - 130);
  });
  const emptySign = new THREE.Group();
  const emptyBoard = new THREE.Mesh(assets.planeGeometry, new THREE.MeshBasicMaterial({ map: emptyTexture, toneMapped: false }));
  emptyBoard.scale.set(12, 3.75, 1);
  emptyBoard.position.set(0, 3.6, 0);
  emptyBoard.rotation.y = Math.PI;
  emptySign.add(emptyBoard);
  for (const x of [-4.6, 4.6]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.0, 0.18), slabMaterial(0x4a4036));
    leg.position.set(x, 1.0, 0.1);
    leg.castShadow = true;
    emptySign.add(leg);
  }
  emptySign.position.set(0, 0, -1);
  track(emptySign);

  /* lights */
  track(new THREE.HemisphereLight(0xffe9cf, 0x4a423b, 1.9));
  const key = new THREE.DirectionalLight(0xffe2bf, 3.1);
  key.position.set(-26, 58, -34);
  key.castShadow = true;
  key.shadow.mapSize.set(Math.min(4096, renderer.capabilities?.maxTextureSize ?? 2048), Math.min(4096, renderer.capabilities?.maxTextureSize ?? 2048));
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.03;
  key.shadow.radius = 3;
  key.target.position.set(0, 0, 0);
  track(key);
  track(key.target);
  const fill = track(new THREE.DirectionalLight(0xbcd4ff, 0.55));
  fill.position.set(40, 30, -30);
  function fitShadowCamera(box) {
    const shadowCamera = key.shadow.camera;
    key.updateMatrixWorld();
    shadowCamera.position.copy(key.position);
    shadowCamera.lookAt(key.target.position);
    shadowCamera.updateMatrixWorld(true);
    const inverse = shadowCamera.matrixWorldInverse.copy(shadowCamera.matrixWorld).invert();
    const bounds = new THREE.Box3();
    const corner = new THREE.Vector3();
    for (let i = 0; i < 8; i += 1) {
      corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(inverse);
      bounds.expandByPoint(corner);
    }
    shadowCamera.left = bounds.min.x - 2;
    shadowCamera.right = bounds.max.x + 2;
    shadowCamera.bottom = bounds.min.y - 2;
    shadowCamera.top = bounds.max.y + 2;
    shadowCamera.near = Math.max(1, -bounds.max.z - 10);
    shadowCamera.far = -bounds.min.z + 10;
    shadowCamera.updateProjectionMatrix();
  }

  /* camera rig */
  const slabBox = new THREE.Box3(new THREE.Vector3(-SLAB_WIDTH / 2, 0, -SLAB_DEPTH / 2), new THREE.Vector3(SLAB_WIDTH / 2, 7, SLAB_DEPTH / 2));
  fitShadowCamera(new THREE.Box3(new THREE.Vector3(-SLAB_WIDTH / 2, -1, -SLAB_DEPTH / 2), new THREE.Vector3(SLAB_WIDTH / 2, 7, SLAB_DEPTH / 2)));

  const rig = createCabinCamera(camera, renderer, controls, { onFit: () => fitAll() });
  rig.setPanBounds(slabBox);
  const canvasElement = renderer.domElement;
  canvasElement.tabIndex = 0;
  canvasElement.style.outline = 'none';
  canvasElement.style.touchAction = 'none';
  const detachKeys = rig.attachKeys(canvasElement);
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };

  function occupiedBox() {
    const box = new THREE.Box3();
    for (const cabin of cabins.values()) {
      box.expandByPoint(new THREE.Vector3(cabin.group.position.x - cabin.layout.width / 2 - 1, 0, cabin.group.position.z - cabin.layout.depth / 2 - 1));
      box.expandByPoint(new THREE.Vector3(cabin.group.position.x + cabin.layout.width / 2 + 1, 5.2, cabin.group.position.z + cabin.layout.depth / 2 + 1));
    }
    if (box.isEmpty()) {
      box.set(new THREE.Vector3(-26, 0, -12), new THREE.Vector3(26, 5, 12));
    }
    return box;
  }

  function resize() {
    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height) return;
    rig.setFrustum(width, height);
    const size = renderer.getSize(new THREE.Vector2());
    if (size.x !== width || size.y !== height) renderer.setSize(width, height);
  }

  function fitAll(options = {}) {
    rig.goDefault(occupiedBox(), { padding: 1.06, ...options });
  }

  function cabinBox(cabin) {
    const p = cabin.group.position;
    return new THREE.Box3(
      new THREE.Vector3(p.x - cabin.layout.width / 2 - 0.3, 0, p.z - cabin.layout.depth / 2 - 0.3),
      new THREE.Vector3(p.x + cabin.layout.width / 2 + 0.3, 4.6, p.z + cabin.layout.depth / 2 + 0.3),
    );
  }

  function relayoutOffice() {
    const grid = layoutPlots([...cabins.values()].map((cabin) => ({
      id: cabin.id, index: cabin.index, width: cabin.layout.width, depth: cabin.layout.depth,
    })));
    const focused = [...cabins.values()].find((cabin) => cabinBox(cabin).containsPoint(controls.target));
    const previousPosition = focused?.group.position.clone();
    const taken = new Set();
    for (const position of grid.cabins) {
      const cabin = cabins.get(position.id);
      cabin.group.position.set(position.x, 0.1, position.z);
      taken.add(position.slot);
    }
    if (focused && previousPosition) rig.translate(focused.group.position.clone().sub(previousPosition));
    plotMeshes.forEach((mesh, index) => {
      const position = grid.plots[index];
      mesh.position.set(position.x, 0.06, position.z);
      mesh.visible = !taken.has(index);
    });

    const bounds = new THREE.Box3();
    for (const plot of grid.plots) {
      bounds.expandByPoint(new THREE.Vector3(plot.x - CABIN_WIDTH / 2, 0, plot.z - CABIN_DEPTH / 2));
      bounds.expandByPoint(new THREE.Vector3(plot.x + CABIN_WIDTH / 2, 7, plot.z + CABIN_DEPTH / 2));
    }
    bounds.union(occupiedBox());
    bounds.expandByVector(new THREE.Vector3(6, 0, 6));
    const width = Math.max(SLAB_WIDTH, bounds.max.x - bounds.min.x);
    const depth = Math.max(SLAB_DEPTH, bounds.max.z - bounds.min.z);
    floor.scale.set(width / SLAB_WIDTH, 1, depth / SLAB_DEPTH);
    floor.position.set((bounds.min.x + bounds.max.x) / 2, 0, (bounds.min.z + bounds.max.z) / 2);
    const floorBounds = new THREE.Box3(
      new THREE.Vector3(floor.position.x - width / 2, 0, floor.position.z - depth / 2),
      new THREE.Vector3(floor.position.x + width / 2, 7, floor.position.z + depth / 2),
    );
    rig.setPanBounds(floorBounds);
    const expanded = [...cabins.values()].some((cabin) => cabin.layout.width > CABIN_WIDTH || cabin.layout.depth > CABIN_DEPTH);
    const center = expanded ? occupiedBox().getCenter(new THREE.Vector3()) : new THREE.Vector3();
    const lightScale = expanded ? Math.max(1, Math.max(width, depth) / 100) : 1;
    key.target.position.set(center.x, 0, center.z);
    key.position.set(center.x - 26 * lightScale, 58 * lightScale, center.z - 34 * lightScale);
    const shadowBounds = expanded ? bounds : occupiedBox().expandByVector(new THREE.Vector3(2, 0, 2));
    fitShadowCamera(new THREE.Box3(new THREE.Vector3(shadowBounds.min.x, -1, shadowBounds.min.z), new THREE.Vector3(shadowBounds.max.x, 7, shadowBounds.max.z)));
  }

  /* ----------------------------- agents ----------------------------- */

  function deskSeat(slot, isChief) {
    const yaw = slot.anchor.rotation.y;
    const at = (side, depth) => ({
      x: slot.anchor.position.x + side * Math.cos(yaw) + depth * Math.sin(yaw),
      z: slot.anchor.position.z - side * Math.sin(yaw) + depth * Math.cos(yaw),
    });
    // The chief's chair backs onto the bookshelf wall, so step out beside the wide desk instead.
    const approach = isChief ? at(2.6, slot.info.chairZ) : at(0, slot.info.chairZ + 0.8);
    return { ...at(0, slot.info.chairZ), yaw, approach };
  }

  function loungeSeat(layout, seat) {
    const index = layout.loungeSeats.indexOf(seat);
    // Sofa seats are entered from the front; the armchairs from the aisle side.
    const approach = index < 3 ? { x: seat.x, z: seat.z - 1.1 } : { x: seat.x - 1.6, z: seat.z };
    return { x: seat.x, z: seat.z, yaw: seat.yaw, approach };
  }

  function sendAway(cabin, entry) {
    const { position } = entry.character.root;
    const from = entry.character.isWalking ? null : entry.home;
    const exiting = cabin.leaving.filter((other) => other.character.isWalking).length;
    entry.character.leave(cabin.settled ? walkRoute(cabin.layout, position, from, null) : null, exiting * 0.3);
    cabin.leaving.push(entry);
  }

  function applyAgents(cabin, list) {
    cabin.desired = list;
    const wanted = new Map(list.map((agent) => [agent.id, agent]));
    for (const [id, entry] of [...cabin.agents]) {
      if (wanted.has(id)) continue;
      sendAway(cabin, entry);
      cabin.agents.delete(id);
      const oldSlot = entry.slot === 'chief' ? cabin.chiefSlot : cabin.slots[entry.slot];
      if (oldSlot) oldSlot.agentId = null;
    }
    const hasChief = list.some((agent) => agent.isChief);
    const nextLayout = createOfficeLayout(list.length, hasChief);
    if (nextLayout.mode !== cabin.layout.mode || (nextLayout.mode === 'table' && cabin.layout.teamSize !== list.length)) {
      rebuildStatic(office, cabin, list.length, hasChief);
    } else {
      cabin.layout.teamSize = list.length;
      cabin.layout.hasChief = hasChief;
    }

    const assignments = new Map();
    const used = new Set();
    const collaborative = cabin.layout.mode === 'table';
    const chief = list.find((agent) => agent.isChief);
    if (chief) {
      const chiefSlot = collaborative ? 0 : 'chief';
      assignments.set(chief.id, chiefSlot);
      if (collaborative) used.add(chiefSlot);
    }
    const regular = list.filter((agent) => !agent.isChief);
    for (const agent of regular) {
      const existing = cabin.agents.get(agent.id);
      const preferredSlot = Number.isInteger(existing?.slot) ? existing.slot : existing?.layoutSlot;
      const validSlot = Number.isInteger(preferredSlot)
        && preferredSlot >= (collaborative && chief ? 1 : 0)
        && preferredSlot < cabin.slots.length;
      if (validSlot && !used.has(preferredSlot)) {
        assignments.set(agent.id, preferredSlot);
        used.add(preferredSlot);
      }
    }
    let overflow = 0;
    for (const agent of regular) {
      if (assignments.has(agent.id)) continue;
      let free = -1;
      const firstSeat = collaborative && chief ? 1 : 0;
      const seatCount = collaborative ? cabin.slots.length : MAX_AGENT_DESKS;
      for (let i = firstSeat; i < seatCount; i += 1) {
        if (!used.has(i)) { free = i; break; }
      }
      if (free < 0) { overflow += 1; continue; }
      assignments.set(agent.id, free);
      used.add(free);
    }
    cabin.overflow = overflow;

    // Detach anyone who lost their seat (e.g. chief replaced) before reseating.
    for (const [id, entry] of [...cabin.agents]) {
      const slot = assignments.get(id);
      if (slot === undefined) {
        sendAway(cabin, entry);
        cabin.agents.delete(id);
      }
    }
    let arrivals = 0;
    for (const agent of list) {
      const slotKey = assignments.get(agent.id);
      if (slotKey === undefined) continue;
      const slot = slotKey === 'chief' ? cabin.chiefSlot : cabin.slots[slotKey];
      if (!slot) continue;
      let entry = cabin.agents.get(agent.id);
      if (!entry) {
        if (slot.agentId && cabin.agents.get(slot.agentId)) {
          const displaced = cabin.agents.get(slot.agentId);
          sendAway(cabin, displaced);
          cabin.agents.delete(slot.agentId);
        }
        const character = createSeatedCharacter(kit, {
          id: agent.id,
          name: agent.name,
          role: agent.role,
          isChief: Boolean(agent.isChief),
          accent: cabin.accent.getHex(),
          reachZ: slot.info.chairZ - slot.info.keyboardZ,
        });
        cabin.group.add(character.root);
        if (cabin.settled) {
          // New arrivals walk in through the open front, one after another, instead of appearing in their chair.
          const door = cabinDoor(cabin.layout);
          character.place(door.x, door.z, 0, true, arrivals * 0.3);
          arrivals += 1;
        }
        entry = { character, slot: slotKey, data: agent, activity: null, home: null, homeKey: null };
        cabin.agents.set(agent.id, entry);
      } else if (entry.slot !== slotKey) {
        const oldSlot = entry.slot === 'chief' ? cabin.chiefSlot : cabin.slots[entry.slot];
        if (oldSlot) oldSlot.agentId = null;
        entry.slot = slotKey;
      }
      slot.agentId = agent.id;
      delete entry.layoutSlot;
      entry.data = agent;
      entry.character.setIdentity({ name: agent.name, role: agent.subtitle ?? (agent.model ? String(agent.model).replace(/^claude-/, '').replace(/^gpt-/, 'GPT ') : '') });
      entry.character.setState(agent.state);
      const activity = typeof agent.activity === 'string' ? agent.activity : null;
      if (activity !== entry.activity) {
        entry.activity = activity;
        entry.character.setActivity(activity);
      }
    }
    const lounge = assignLoungeSeats([...cabin.agents.values()].map((entry) => entry.data), cabin.layout.loungeSeats);
    for (const entry of cabin.agents.values()) {
      const seat = lounge.get(entry.data.id);
      const slot = entry.slot === 'chief' ? cabin.chiefSlot : cabin.slots[entry.slot];
      const home = seat ? loungeSeat(cabin.layout, seat) : deskSeat(slot, entry.slot === 'chief');
      const homeKey = seat ? `lounge:${cabin.layout.loungeSeats.indexOf(seat)}` : `desk:${entry.slot}`;
      if (entry.homeKey !== homeKey) {
        const { character } = entry;
        if (cabin.settled) {
          const from = character.isWalking ? null : entry.home;
          character.walk(walkRoute(cabin.layout, character.root.position, from, home), home.yaw);
        } else {
          character.place(home.x, home.z, home.yaw);
        }
        entry.home = home;
        entry.homeKey = homeKey;
      }
      entry.character.setRelaxation(seat ? (cabin.layout.loungeSeats.indexOf(seat) < 3 ? 'sofa' : 'game') : null);
    }
    cabin.settled = true;
    updateScreens(office, cabin);
    drawSign(cabin);
  }

  /* ----------------------------- picking ----------------------------- */

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();
  function collectPickables(object, output) {
    if (!object.visible || object.userData.noPick) return;
    if ((object.isMesh || object.isSprite) && object.raycast !== undefined) output.push(object);
    for (const child of object.children) collectPickables(child, output);
  }

  function pick(event) {
    const rect = canvasElement.getBoundingClientRect();
    pointerNdc.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointerNdc, camera);
    const pickables = [];
    for (const cabin of cabins.values()) collectPickables(cabin.group, pickables);
    const hits = raycaster.intersectObjects(pickables, false);
    for (const hit of hits) {
      let object = hit.object;
      while (object) {
        if (object.userData.agentId) return { type: 'agent', id: object.userData.agentId };
        if (object.userData.cabinId) {
          const cabin = cabins.get(object.userData.cabinId);
          if (!cabin) return null;
          const slot = [...cabin.slots, cabin.chiefSlot].filter(Boolean).find((candidate) => candidate.screens.includes(hit.object));
          if (slot?.agentId) return { type: 'agent', id: slot.agentId };
          return { type: 'cabin', id: cabin.id };
        }
        object = object.parent;
      }
    }
    return null;
  }

  const gesture = { id: null, x: 0, y: 0, time: 0, cancelled: false, pointers: new Set() };
  let lastTap = { time: 0, x: 0, y: 0 };

  function onPointerDown(event) {
    gesture.pointers.add(event.pointerId);
    canvasElement.focus({ preventScroll: true });
    if (gesture.pointers.size > 1) {
      gesture.cancelled = true;
      return;
    }
    gesture.id = event.pointerId;
    gesture.x = event.clientX;
    gesture.y = event.clientY;
    gesture.time = performance.now();
    gesture.cancelled = event.button !== 0 && event.pointerType === 'mouse';
  }

  function onPointerUp(event) {
    gesture.pointers.delete(event.pointerId);
    if (event.pointerId !== gesture.id) return;
    const moved = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
    const elapsed = performance.now() - gesture.time;
    if (gesture.cancelled || moved > 6 || elapsed > 600) {
      if (!gesture.pointers.size) gesture.cancelled = false;
      return;
    }
    const target = pick(event);
    const now = performance.now();
    const isDouble = now - lastTap.time < 420 && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 22;
    lastTap = isDouble ? { time: 0, x: 0, y: 0 } : { time: now, x: event.clientX, y: event.clientY };
    if (target) {
      onSelect?.(target);
      if (isDouble) {
        if (target.type === 'agent') focusAgent(target.id);
        else focusCabin(target.id);
      }
    } else if (isDouble) {
      fitAll();
    }
  }

  function onPointerCancel(event) {
    gesture.pointers.delete(event.pointerId);
    gesture.cancelled = true;
  }

  canvasElement.addEventListener('pointerdown', onPointerDown);
  canvasElement.addEventListener('pointerup', onPointerUp);
  canvasElement.addEventListener('pointercancel', onPointerCancel);
  const onContextMenu = (event) => event.preventDefault();
  canvasElement.addEventListener('contextmenu', onContextMenu);

  /* ------------------------------ camera API ------------------------------ */

  function focusCabin(id) {
    const cabin = cabins.get(id);
    if (!cabin) return;
    rig.flyTo(rig.frameBox(cabinBox(cabin), { padding: 1.04 }));
  }

  function findAgent(id) {
    for (const cabin of cabins.values()) {
      const entry = cabin.agents.get(id);
      if (entry) return { cabin, entry };
    }
    return null;
  }

  function focusAgent(id) {
    const found = findAgent(id);
    if (!found) return;
    const { entry } = found;
    entry.character.root.updateWorldMatrix(true, false);
    const head = entry.character.getHeadWorld(new THREE.Vector3());
    const facing = new THREE.Vector3(0, 0, -1).transformDirection(entry.character.root.matrixWorld);
    // View from the side the monitor is toed towards so face and screen are both visible.
    const side = Math.sign(MONITOR_YAW) || 1;
    const bearing = new THREE.Vector3(
      facing.x * Math.cos(side * 1.1) + facing.z * Math.sin(side * 1.1),
      0,
      -facing.x * Math.sin(side * 1.1) + facing.z * Math.cos(side * 1.1),
    ).normalize();
    const elevation = THREE.MathUtils.degToRad(30);
    const direction = new THREE.Vector3(bearing.x * Math.cos(elevation), Math.sin(elevation), bearing.z * Math.cos(elevation));
    rig.flyTo({ target: new THREE.Vector3(head.x, 1.75, head.z), direction, zoom: 5.2 });
  }

  const projected = new THREE.Vector3();
  function getAgentScreenPosition(id) {
    const found = findAgent(id);
    if (!found) return null;
    found.entry.character.root.updateWorldMatrix(true, false);
    found.entry.character.getHeadWorld(projected);
    projected.y += 0.5;
    projected.project(camera);
    const canvasRect = canvasElement.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    const x = (projected.x * 0.5 + 0.5) * canvasRect.width + (canvasRect.left - containerRect.left);
    const y = (-projected.y * 0.5 + 0.5) * canvasRect.height + (canvasRect.top - containerRect.top);
    const visible = projected.x >= -1 && projected.x <= 1 && projected.y >= -1 && projected.y <= 1 && projected.z <= 1;
    return { x, y, visible };
  }

  /* ------------------------------ public API ------------------------------ */

  function refreshEmptyState() {
    emptySign.visible = cabins.size === 0;
  }

  function setCabins(list) {
    const wasEmpty = cabins.size === 0;
    const wanted = new Map((list || []).map((item) => [item.id, item]));
    for (const [id, cabin] of [...cabins]) {
      if (wanted.has(id)) continue;
      scene.remove(cabin.group);
      disposeCabin(office, cabin);
      cabins.delete(id);
    }
    for (const data of wanted.values()) {
      let cabin = cabins.get(data.id);
      if (!cabin) {
        cabin = createCabin(office, data);
        cabins.set(data.id, cabin);
        scene.add(cabin.group);
        if (pendingAgents.has(data.id)) applyAgents(cabin, pendingAgents.get(data.id));
        if (pendingBoards.has(data.id)) drawBoard(cabin, pendingBoards.get(data.id));
        if (pendingBadges.has(data.id)) drawBadges(cabin, pendingBadges.get(data.id));
        continue;
      }
      const changedColor = data.color !== cabin.color;
      if (data.index !== cabin.index) {
        cabin.index = data.index;
      }
      if (changedColor) {
        cabin.color = data.color;
        cabin.accent = parseColor(data.color);
        rebuildStatic(office, cabin);
        if (cabin.desired.length) applyAgents(cabin, cabin.desired);
      }
      if (data.name !== cabin.name || changedColor) {
        cabin.name = data.name || data.id;
        cabin.signKey = '';
        drawSign(cabin);
      }
    }
    refreshEmptyState();
    relayoutOffice();
    if (wasEmpty && cabins.size > 0) fitAll({ instant: true });
  }

  function setAgents(cabinId, agents) {
    const list = Array.isArray(agents) ? agents.filter((agent) => agent && agent.id) : [];
    pendingAgents.set(cabinId, list);
    const cabin = cabins.get(cabinId);
    if (cabin) {
      const { width, depth } = cabin.layout;
      applyAgents(cabin, list);
      if (width !== cabin.layout.width || depth !== cabin.layout.depth) relayoutOffice();
    }
  }

  function setCabinBoard(cabinId, board) {
    pendingBoards.set(cabinId, board || {});
    const cabin = cabins.get(cabinId);
    if (cabin) drawBoard(cabin, board || {});
  }

  function setCabinBadges(cabinId, badges) {
    pendingBadges.set(cabinId, badges || {});
    const cabin = cabins.get(cabinId);
    if (cabin) drawBadges(cabin, badges || {});
  }

  const cameraDirection = new THREE.Vector3();
  const labelPosition = new THREE.Vector3();
  function update(delta, time) {
    const dt = Math.min(Math.max(delta || 0, 0), 0.1);
    rig.update(dt);

    screens.textures.working.offset.y = (screens.textures.working.offset.y + dt * 0.1) % 1;
    const uiScale = clamp(1.15 / camera.zoom ** 0.75, 0.5, 1.5);
    cameraDirection.subVectors(camera.position, controls.target);
    cameraDirection.y = 0;
    cameraDirection.normalize();

    for (const cabin of cabins.values()) {
      for (const { pane, normal } of cabin.glass) pane.visible = normal.dot(cameraDirection) < 0.2;
      for (const entry of cabin.agents.values()) entry.character.update(dt, time, uiScale);
      if (cabin.layout.mode === 'table') {
        camera.updateMatrixWorld();
        const halfWidth = 3.3 * uiScale * camera.zoom / (camera.right - camera.left);
        const halfHeight = 0.875 * uiScale * camera.zoom / (camera.top - camera.bottom);
        const entries = [...cabin.agents.values()].sort((a, b) => Number(Boolean(b.data.isChief)) - Number(Boolean(a.data.isChief)));
        const labels = entries.map((entry) => {
          entry.character.getLabelWorld(labelPosition).project(camera);
          return {
            id: entry.character.id,
            left: labelPosition.x - halfWidth, right: labelPosition.x + halfWidth,
            bottom: labelPosition.y - halfHeight, top: labelPosition.y + halfHeight,
          };
        });
        const visible = visibleLabelIds(labels);
        for (const entry of entries) entry.character.setLabelVisible(visible.has(entry.character.id));
      } else {
        for (const entry of cabin.agents.values()) entry.character.setLabelVisible(true);
      }
      for (let i = cabin.leaving.length - 1; i >= 0; i -= 1) {
        const entry = cabin.leaving[i];
        entry.character.update(dt, time, uiScale);
        if (entry.character.isGone) {
          entry.character.root.parent?.remove(entry.character.root);
          entry.character.dispose();
          cabin.leaving.splice(i, 1);
        }
      }
      if (cabin.badge.visible) {
        cabin.badge.position.y = 6.6 + Math.sin(time * 2 + cabin.seed) * 0.12;
        cabin.badge.scale.set(5.2 * uiScale, 1.22 * uiScale, 1);
      }
    }
  }

  function dispose() {
    canvasElement.removeEventListener('pointerdown', onPointerDown);
    canvasElement.removeEventListener('pointerup', onPointerUp);
    canvasElement.removeEventListener('pointercancel', onPointerCancel);
    canvasElement.removeEventListener('contextmenu', onContextMenu);
    detachKeys();
    rig.dispose();
    for (const cabin of cabins.values()) {
      scene.remove(cabin.group);
      disposeCabin(office, cabin);
    }
    cabins.clear();
    for (const object of worldObjects) {
      scene.remove(object);
      object.traverse?.((child) => {
        if (child.isMesh && child !== planks) child.geometry?.dispose();
      });
    }
    plotTexture.dispose();
    plotMaterial.dispose();
    emptyTexture.dispose();
    emptyBoard.material.dispose();
    slabMaterials.forEach((material) => material.dispose());
    plankGeometry.dispose();
    planks.dispose();
    assets.glassMaterial.dispose();
    assets.glassGeometry.dispose();
    assets.planeGeometry.dispose();
    screens.dispose();
    kit.dispose();
    disposeFurnitureCache();
    scene.background = previousBackground;
  }

  resize();
  refreshEmptyState();
  rig.goDefault(occupiedBox(), { instant: true, padding: 1.06 });

  return {
    setCabins,
    setAgents,
    setCabinBoard,
    setCabinBadges,
    focusCabin,
    focusAgent,
    fitAll: () => fitAll(),
    getAgentScreenPosition,
    update,
    resize,
    dispose,
    attachKeyboard: (target) => rig.attachKeys(target),
  };
}

export { CABIN_VIEW_DIRECTION };
