import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CabinEngine } from '../server/cabin-engine.mjs';
import { handleCabinApi } from '../server/cabin-routes.mjs';

test('mission list API retains cabin IDs for historical and dismissed missions', async () => {
  const engine = new CabinEngine({ persist: false });
  engine.missions = [
    { id: 'old', cabinId: 'cabin-a', cabinName: 'A', agents: [], dismissed: true },
    { id: 'new', cabinId: 'cabin-b', cabinName: 'B', agents: [] },
  ];
  let result;
  const handled = await handleCabinApi({
    request: { method: 'GET' }, response: {}, pathname: '/api/missions', engine,
    sendJson: (_response, status, body) => { result = { status, body }; },
  });
  assert.equal(handled, true);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.map(({ id, cabinId }) => [id, cabinId]), [['new', 'cabin-b'], ['old', 'cabin-a']]);
});
