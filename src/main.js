import * as THREE from 'three';
import { createControls } from './camera.js';
import { createCabinOffice } from './cabin-office.js';
import { MISSION_LABEL } from './api.js';
import { externalCabins, externalCabinView } from './office-sessions.js';
import { reportOutcome } from './report-text.js';

// React owns the UI; this adapter owns only the Three.js canvas and scene.
export async function mountOffice(container, onSelect, onFrame) {
  const scene = new THREE.Scene();
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  let office;
  let observer;
  let controls;
  try {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(renderer.domElement);
    const camera = new THREE.OrthographicCamera(-44, 44, 25, -25, 0.1, 600);
    controls = createControls(camera, renderer);
    office = await createCabinOffice({ scene, renderer, camera, controls, container, onSelect });
    office.attachKeyboard(window);
    observer = new ResizeObserver(() => office.resize());
    observer.observe(container);
    let previous = performance.now();
    renderer.setAnimationLoop((now) => {
      const delta = Math.min((now - previous) / 1000, 0.1);
      previous = now;
      office.update(delta, now / 1000);
      renderer.render(scene, camera);
      onFrame(office);
    });
    let cabinKey = '';
    const sent = new Map();
    return {
      office,
      update(state, sessions) {
        const cabins = state.cabins;
        const external = externalCabins(sessions, state.sessionTasks).map(externalCabinView);
        const realKey = JSON.stringify(cabins.map(({ id, name, color, index }) => [id, name, color, index]));
        const nextKey = JSON.stringify([realKey, external.map(({ id, name, color, index }) => [id, name, color, index])]);
        if (nextKey !== cabinKey) {
          const realChanged = !cabinKey || JSON.parse(cabinKey)[0] !== realKey;
          cabinKey = nextKey;
          office.setCabins([...cabins, ...external].map(({ id, name, color, index }) => ({ id, name, color, index })));
          if (realChanged) office.fitAll();
          sent.clear();
        }
        for (const cabin of [...cabins, ...external]) {
          const isExternal = cabin.id.startsWith('ext-');
          const agents = isExternal ? cabin.agents : cabin.agents.map((agent) => ({
            id: agent.id, name: agent.role, role: agent.role, isChief: agent.isChief, state: agent.state,
            activity: agent.activity, model: agent.model, parentId: agent.parentId, depth: agent.depth,
          }));
          const working = agents.filter((agent) => agent.state === 'working').length;
          const outcome = ['completed', 'review', 'failed'].includes(cabin.status) ? reportOutcome(cabin.summary || cabin.report?.summary) : '';
          const board = isExternal ? cabin.board : {
            title: `${cabin.name} · ${MISSION_LABEL[cabin.status] || cabin.status}`,
            lines: [
              cabin.request ? cabin.request.slice(0, 70) : 'Ready for work',
              outcome ? `Result: ${outcome.slice(0, 62)}` : null,
              `${agents.length} agent${agents.length === 1 ? '' : 's'}${working ? ` · ${working} working` : ''}`,
              cabin.questions ? `${cabin.questions} question${cabin.questions === 1 ? '' : 's'} for you` : null,
              cabin.approvals ? `${cabin.approvals} approval${cabin.approvals === 1 ? '' : 's'} waiting` : null,
              cabin.changes ? `${cabin.changes} change${cabin.changes === 1 ? '' : 's'} to review` : null,
            ].filter(Boolean),
            tone: cabin.questions || cabin.approvals || cabin.changes ? 'attention' : ['starting', 'running'].includes(cabin.status) ? 'working' : 'idle',
          };
          const badges = isExternal ? cabin.badges : { questions: cabin.questions, approvals: cabin.approvals, changes: cabin.changes };
          const parts = { agents: JSON.stringify(agents), board: JSON.stringify(board), badges: JSON.stringify(badges) };
          const before = sent.get(cabin.id) || {};
          if (parts.agents !== before.agents) office.setAgents(cabin.id, agents);
          if (parts.board !== before.board) office.setCabinBoard(cabin.id, board);
          if (parts.badges !== before.badges) office.setCabinBadges(cabin.id, badges);
          sent.set(cabin.id, parts);
        }
      },
      dispose() {
        observer.disconnect();
        renderer.setAnimationLoop(null);
        office.dispose();
        renderer.dispose();
        renderer.domElement.remove();
      },
    };
  } catch (error) {
    observer?.disconnect();
    office?.dispose();
    if (!office) controls?.dispose();
    renderer.dispose();
    renderer.domElement.remove();
    throw error;
  }
}
