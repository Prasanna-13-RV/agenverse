import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missionsForCabin, officeForCabin } from '../src/office-filter.js';

test('cabin selection isolates missions, inbox items and activity', () => {
  const missions = [{ id: 'm1', cabinId: 'c1' }, { id: 'm2', cabinId: 'c2' }];
  const state = {
    cabins: [{ id: 'c1' }, { id: 'c2' }],
    sessionTasks: [{ cabinId: 'ext-s1' }],
    questions: [{ cabinId: 'c1' }, { cabinId: 'c2' }],
    approvals: [{ cabinId: 'c1' }, { cabinId: 'c2' }],
    activity: [{ cabinId: 'c1' }, { cabinId: 'c2' }],
  };
  const sessions = [{ id: 's1' }, { id: 's2' }];
  const selected = officeForCabin(state, sessions, 'c1');
  assert.deepEqual(missionsForCabin(missions, 'c1'), [missions[0]]);
  for (const key of ['cabins', 'questions', 'approvals', 'activity']) assert.equal(selected.state[key].length, 1);
  assert.deepEqual(selected.state.sessionTasks, []);
  assert.deepEqual(selected.sessions, []);
  const external = officeForCabin(state, sessions, 'ext-s1');
  assert.deepEqual(external.sessions, [sessions[0]]);
  assert.deepEqual(external.state.sessionTasks, [state.sessionTasks[0]]);
  assert.deepEqual(officeForCabin(state, sessions, null), { state, sessions });
  assert.equal(missionsForCabin(missions, null), missions);
});
