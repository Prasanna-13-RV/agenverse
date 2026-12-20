import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assignLoungeSeats, cabinDoor, createOfficeLayout, layoutPlots, visibleLabelIds, walkRoute, walkwayX, MAX_AGENT_DESKS } from '../src/office-layout.js';

test('walking routes go through the open aisle from the door and between seats', () => {
  const layout = createOfficeLayout(3, true);
  const aisle = walkwayX(layout);
  assert.ok(aisle > layout.workspaceX + 6.2 && aisle < layout.width / 2 - 7.25);
  const door = cabinDoor(layout);
  assert.ok(door.z < -layout.depth / 2);

  const desk = { x: -2.4, z: -2.6, approach: { x: -2.4, z: -1.5 } };
  const sofa = { x: 5.85, z: 3.2, approach: { x: 5.85, z: 2.1 } };
  const arrival = walkRoute(layout, door, null, desk);
  assert.deepEqual(arrival.at(-1), { x: desk.x, z: desk.z });
  assert.deepEqual(arrival.at(-2), desk.approach);
  assert.ok(arrival.every((point, i) => i >= arrival.length - 2 || point.x === aisle));

  const toLounge = walkRoute(layout, desk, desk, sofa);
  assert.deepEqual(toLounge[0], desk.approach);
  assert.deepEqual(toLounge.slice(1, 3), [{ x: aisle, z: desk.approach.z }, { x: aisle, z: sofa.approach.z }]);
  assert.deepEqual(toLounge.at(-1), { x: sofa.x, z: sofa.z });

  const exit = walkRoute(layout, sofa, sofa, null);
  assert.deepEqual(exit.at(-1), door);
});

test('small teams retain the existing fixed desk layout', () => {
  const layout = createOfficeLayout(MAX_AGENT_DESKS + 1);
  assert.equal(layout.mode, 'desks');
  assert.equal(layout.width, 22);
  assert.equal(layout.depth, 11);
  assert.equal(createOfficeLayout(8, false).mode, 'desks');
  assert.equal(createOfficeLayout(9, false).mode, 'table');
  assert.deepEqual(layout.agentSlots.map(({ x, z }) => [x, z]), [
    [4.8, -3.6], [1.6, -3.6], [-1.6, -3.6], [-4.8, -3.6],
    [4.8, -0.5], [1.6, -0.5], [-1.6, -0.5], [-4.8, -0.5],
  ]);
});

test('crowded labels keep the first visible label and do not obscure one another', () => {
  const visible = visibleLabelIds([
    { id: 'chief', left: 0, right: 0.4, bottom: 0, top: 0.2 },
    { id: 'overlap', left: 0.2, right: 0.6, bottom: 0.1, top: 0.3 },
    { id: 'other', left: -0.8, right: -0.4, bottom: 0, top: 0.2 },
    { id: 'outside', left: 2, right: 3, bottom: 2, top: 3 },
  ]);
  assert.deepEqual([...visible], ['chief', 'other']);
});

test('large teams get one distinct, inward-facing seat per real agent around a round table', () => {
  for (const teamSize of [10, 11, 12, 24, 40]) {
    const layout = createOfficeLayout(teamSize);
    assert.equal(layout.mode, 'table');
    assert.equal(layout.seats.length, teamSize);
    assert.ok(layout.seatRadius > layout.tableRadius);
    assert.ok(layout.seats.every((seat) => Number.isFinite(seat.x) && Number.isFinite(seat.z)));
    assert.ok(layout.width / 2 + layout.workspaceX >= layout.seatRadius + 2.4);
    assert.ok(layout.depth / 2 >= layout.seatRadius + 2.4);
    assert.ok(layout.loungeSeats.every((seat) => seat.x > layout.workspaceX + layout.seatRadius + 2.4));
    assert.ok(layout.loungeSeats.every((seat) => Math.abs(seat.x) < layout.width / 2 && Math.abs(seat.z) < layout.depth / 2));

    const first = layout.seats[0];
    assert.ok(Math.abs(first.x) < 1e-10);
    assert.ok(first.z > 0);
    assert.equal(first.yaw, 0);
    for (let left = 0; left < teamSize; left += 1) {
      const seat = layout.seats[left];
      assert.ok(Math.abs(Math.hypot(seat.x, seat.z) - layout.seatRadius) < 1e-10);
      const directionDelta = Math.atan2(seat.x, seat.z) - seat.yaw;
      assert.ok(Math.abs(Math.atan2(Math.sin(directionDelta), Math.cos(directionDelta))) < 1e-10);
      for (let right = left + 1; right < teamSize; right += 1) {
        const other = layout.seats[right];
        const separation = Math.hypot(seat.x - other.x, seat.z - other.z);
        assert.ok(separation >= 2 - 1e-10);
      }
    }
  }
  assert.ok(createOfficeLayout(40).width > createOfficeLayout(12).width);
});

test('only idle, completed, and stopped agents occupy distinct lounge seats', () => {
  const layout = createOfficeLayout(12);
  const agents = [
    { id: 'active', state: 'working' },
    { id: 'waiting', state: 'waiting' },
    { id: 'failed', state: 'failed' },
    ...Array.from({ length: 6 }, (_, index) => ({ id: `free-${index}`, state: ['idle', 'done', 'stopped'][index % 3] })),
  ];
  const assignments = assignLoungeSeats(agents, layout.loungeSeats);
  assert.equal(assignments.size, 5);
  assert.equal(new Set(assignments.values()).size, 5);
  assert.equal(assignments.has('active'), false);
  assert.equal(assignments.has('waiting'), false);
  assert.equal(assignments.has('failed'), false);
  assert.equal(assignments.has('free-5'), false);
  const resumed = agents.map((agent) => agent.id === 'free-0' ? { ...agent, state: 'working' } : agent);
  const reassigned = assignLoungeSeats(resumed, layout.loungeSeats);
  assert.equal(reassigned.has('free-0'), false);
  assert.equal(reassigned.has('free-5'), true);
});

test('plot grid preserves small cabins and separates growing neighboring cabins', () => {
  const small = createOfficeLayout(2);
  const large = createOfficeLayout(40);
  const cabins = [
    { id: 'a', index: 0, ...small },
    { id: 'b', index: 1, ...large },
    { id: 'c', index: 5, ...large },
    { id: 'd', index: 1, ...small },
  ];
  const grid = layoutPlots(cabins);
  assert.equal(new Set(grid.cabins.map(({ slot }) => slot)).size, cabins.length);
  for (let i = 0; i < cabins.length; i += 1) {
    for (let j = i + 1; j < cabins.length; j += 1) {
      const a = grid.cabins.find(({ id }) => id === cabins[i].id);
      const b = grid.cabins.find(({ id }) => id === cabins[j].id);
      const xClearance = Math.abs(a.x - b.x) - (cabins[i].width + cabins[j].width) / 2;
      const zClearance = Math.abs(a.z - b.z) - (cabins[i].depth + cabins[j].depth) / 2;
      assert.ok(xClearance >= 5.5 - 1e-10 || zClearance >= 5.5 - 1e-10);
    }
  }
  const original = layoutPlots([{ id: 'a', index: 0, ...small }]);
  assert.equal(original.cabins[0].slot, 0);
  assert.deepEqual(layoutPlots([{ id: 'a', index: 0, ...small }]), original);
});

test('the Chief keeps its chair until the whole task is finished', () => {
  const layout = createOfficeLayout(4);
  const team = (chiefState, helperState) => [
    { id: 'chief', isChief: true, state: chiefState },
    { id: 'helper', isChief: false, state: helperState },
    { id: 'done', isChief: false, state: 'done' },
  ];
  for (const [chief, helper] of [['working', 'working'], ['done', 'working'], ['idle', 'waiting'], ['done', 'starting']]) {
    const seats = assignLoungeSeats(team(chief, helper), layout.loungeSeats);
    assert.equal(seats.has('chief'), false, `Chief stays at the desk (${chief}/${helper})`);
    assert.equal(seats.has('done'), true, 'finished agents still relax');
  }
  const finished = assignLoungeSeats(team('done', 'done'), layout.loungeSeats);
  assert.equal(finished.has('chief'), true, 'once everything is done the Chief may relax');
  assert.equal(assignLoungeSeats([{ id: 'chief', isChief: true, state: 'idle' }], layout.loungeSeats).has('chief'), true, 'an idle cabin is quiet');
});
