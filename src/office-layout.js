export const MAX_AGENT_DESKS = 8;
export const CABIN_WIDTH = 14;
export const CABIN_DEPTH = 11;
export const PLOT_COLUMNS = 4;
export const PLOT_COUNT = 12;
const PLOT_GAP = 5.5;
const LOUNGE_WIDTH = 8;

export function isLoungeState(state) {
  return state === 'idle' || state === 'done' || state === 'stopped';
}

const ACTIVE_STATES = new Set(['starting', 'working', 'waiting']);

// The Chief coordinates the whole task, so it keeps its chair while anyone in the cabin is still at work,
// even when its own turn is idle (for example while the owner is working with one of its agents).
export function assignLoungeSeats(agents, seats) {
  const assignments = new Map();
  const taskActive = agents.some((agent) => ACTIVE_STATES.has(agent.state));
  for (const agent of agents) {
    if (assignments.size >= seats.length) break;
    if (agent.isChief && taskActive) continue;
    if (isLoungeState(agent.state)) assignments.set(agent.id, seats[assignments.size]);
  }
  return assignments;
}

/** X of the open aisle between the workspace and the lounge, in cabin space. */
export function walkwayX(layout) {
  const workspaceRight = layout.workspaceX + (layout.mode === 'table' ? layout.seatRadius + 1 : 6.2);
  const loungeLeft = layout.width / 2 - 7.25;
  return (workspaceRight + loungeLeft) / 2;
}

/** Point just outside the cabin's open front where characters enter and leave. */
export function cabinDoor(layout) {
  return { x: walkwayX(layout), z: -layout.depth / 2 - 1.2 };
}

/**
 * Waypoints (cabin space) from `current` to `to`, walking via the aisle so characters avoid desks.
 * `from`/`to` are seats `{ x, z, approach: { x, z } }`; a null `to` means "leave through the door".
 * Pass `from` only when the character is actually sitting there, so it first steps out of the seat.
 */
export function walkRoute(layout, current, from, to) {
  const aisle = walkwayX(layout);
  const target = to ? to.approach : cabinDoor(layout);
  const points = [];
  if (from) points.push(from.approach);
  const startZ = (points.at(-1) ?? current).z;
  points.push({ x: aisle, z: startZ }, { x: aisle, z: target.z }, target);
  if (to) points.push({ x: to.x, z: to.z });
  const route = [];
  let last = current;
  for (const point of points) {
    if (Math.hypot(point.x - last.x, point.z - last.z) > 0.05) route.push({ x: point.x, z: point.z });
    last = point;
  }
  return route;
}

const DESK_SLOTS = [];
for (const [row, z] of [[0, -3.6], [1, -0.5]]) {
  [4.8, 1.6, -1.6, -4.8].forEach((x, column) => DESK_SLOTS.push({ x, z, row, column }));
}

export function createOfficeLayout(teamSize = 0, hasChief = true) {
  const count = Math.max(0, Math.floor(Number(teamSize) || 0));
  const workspaceX = -LOUNGE_WIDTH / 2;
  const loungeSeats = (width) => {
    const x = width / 2 - LOUNGE_WIDTH / 2;
    return [
      { x: x - 1.15, z: 3.2, yaw: 0 },
      { x, z: 3.2, yaw: 0 },
      { x: x + 1.15, z: 3.2, yaw: 0 },
      { x, z: -3.1, yaw: Math.PI },
      { x, z: 0.6, yaw: 0 },
    ];
  };
  if (count <= MAX_AGENT_DESKS + (hasChief ? 1 : 0)) {
    const width = CABIN_WIDTH + LOUNGE_WIDTH;
    return { mode: 'desks', teamSize: count, hasChief, width, depth: CABIN_DEPTH, workspaceX, loungeSeats: loungeSeats(width), agentSlots: DESK_SLOTS.map((slot) => ({ ...slot })) };
  }

  // Use chord length, not arc length, so neighboring full-size chairs have clearance.
  const seatRadius = Math.max(3.35, 2 / (2 * Math.sin(Math.PI / count)));
  const tableRadius = seatRadius - 1.25;
  const width = Math.max(CABIN_WIDTH, 2 * (seatRadius + 2.4)) + LOUNGE_WIDTH;
  const depth = Math.max(CABIN_DEPTH, 2 * (seatRadius + 2.4));
  const seats = Array.from({ length: count }, (_, index) => {
    const yaw = (index / count) * Math.PI * 2;
    return {
      x: Math.sin(yaw) * seatRadius,
      z: Math.cos(yaw) * seatRadius,
      yaw,
      chairZ: 0,
      keyboardZ: -1.1,
    };
  });
  return { mode: 'table', teamSize: count, hasChief, width, depth, workspaceX, loungeSeats: loungeSeats(width), tableRadius, seatRadius, seats };
}

// Each column/row reserves space for its largest cabin, including vacant plots.
export function layoutPlots(cabins) {
  const entries = [...cabins].sort((a, b) => a.index - b.index || String(a.id).localeCompare(String(b.id)));
  const used = new Set();
  const allocated = entries.map((entry) => {
    let slot = Number.isInteger(entry.index) && entry.index >= 0 ? entry.index : 0;
    while (used.has(slot)) slot += 1;
    used.add(slot);
    return { ...entry, slot };
  });
  const rows = Math.max(PLOT_COUNT / PLOT_COLUMNS, Math.ceil((Math.max(PLOT_COUNT - 1, ...used) + 1) / PLOT_COLUMNS));
  const widths = Array(PLOT_COLUMNS).fill(CABIN_WIDTH);
  const depths = Array(rows).fill(CABIN_DEPTH);
  for (const entry of allocated) {
    widths[entry.slot % PLOT_COLUMNS] = Math.max(widths[entry.slot % PLOT_COLUMNS], entry.width);
    depths[Math.floor(entry.slot / PLOT_COLUMNS)] = Math.max(depths[Math.floor(entry.slot / PLOT_COLUMNS)], entry.depth);
  }
  const centers = (sizes) => {
    const positions = [0];
    for (let i = 1; i < sizes.length; i += 1) {
      positions.push(positions[i - 1] + sizes[i - 1] / 2 + PLOT_GAP + sizes[i] / 2);
    }
    const middle = (positions[0] + positions[positions.length - 1]) / 2;
    return positions.map((position) => position - middle);
  };
  const xs = centers(widths);
  const zs = centers(depths);
  const plots = Array.from({ length: Math.max(PLOT_COUNT, rows * PLOT_COLUMNS) }, (_, slot) => ({
    x: xs[slot % PLOT_COLUMNS], z: zs[Math.floor(slot / PLOT_COLUMNS)], slot,
  }));
  return { plots, cabins: allocated.map((entry) => ({ id: entry.id, ...plots[entry.slot] })) };
}

export function visibleLabelIds(labels) {
  const visible = new Set();
  const occupied = [];
  for (const label of labels) {
    if (label.right < -1 || label.left > 1 || label.bottom < -1 || label.top > 1) continue;
    if (occupied.some((other) => label.left < other.right && label.right > other.left
      && label.bottom < other.top && label.top > other.bottom)) continue;
    visible.add(label.id);
    occupied.push(label);
  }
  return visible;
}
