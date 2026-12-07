import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const FOCUS = {
  overview: { target: [0, 0, 0], position: [42, 54, -38], zoom: 1 },
  chief: { target: [-23, 1.1, 8], position: [15, 25, -31], zoom: 2 },
  departments: { target: [0, 0, -0.4], position: [31, 31, -42], zoom: 1.22 },
  infrastructure: { target: [26.5, 1, -0.2], position: [56, 27, -16], zoom: 2.2 },
  warroom: { target: [12, 1.1, 12], position: [39, 26, -21], zoom: 2 },
  lounge: { target: [14, 0.8, -14], position: [42, 24, -45], zoom: 1.8 },
  reception: { target: [-23, 0.8, -17], position: [5, 24, -50], zoom: 1.9 },
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function createOfficeCamera(camera, renderer, controls) {
  camera.position.set(...FOCUS.overview.position);
  camera.zoom = 1;
  camera.updateProjectionMatrix();
  controls.target.set(...FOCUS.overview.target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.075;
  controls.enablePan = true;
  controls.screenSpacePanning = true;
  controls.minDistance = 48;
  controls.maxDistance = 112;
  controls.minPolarAngle = 0.2;
  controls.maxPolarAngle = 1.42;
  controls.zoomSpeed = 0.8;
  controls.panSpeed = 0.7;
  controls.rotateSpeed = 0.6;
  controls.target0.copy(controls.target);
  controls.update();

  let transition = null;
  const focus = (keyOrTarget, position, zoom = 1.2) => {
    const preset = typeof keyOrTarget === 'string' ? FOCUS[keyOrTarget] : null;
    const target = preset ? new THREE.Vector3(...preset.target) : keyOrTarget.clone();
    const destination = preset
      ? new THREE.Vector3(...preset.position)
      : position?.clone() ?? camera.position.clone();
    const startTarget = controls.target.clone();
    const startPosition = camera.position.clone();
    const startZoom = camera.zoom;
    transition = {
      elapsed: 0,
      duration: 850,
      startPosition,
      destination,
      startTarget,
      target,
      startZoom,
      zoom: preset?.zoom ?? zoom,
    };
  };

  const update = (delta) => {
    if (transition) {
      transition.elapsed += delta * 1000;
      const progress = clamp(transition.elapsed / transition.duration, 0, 1);
      const eased = 1 - (1 - progress) ** 3;
      camera.position.lerpVectors(transition.startPosition, transition.destination, eased);
      controls.target.lerpVectors(transition.startTarget, transition.target, eased);
      camera.zoom = THREE.MathUtils.lerp(transition.startZoom, transition.zoom, eased);
      camera.updateProjectionMatrix();
      if (progress === 1) transition = null;
    }

    controls.update();
    controls.target.x = clamp(controls.target.x, -29, 29);
    controls.target.y = clamp(controls.target.y, 0, 10);
    controls.target.z = clamp(controls.target.z, -19, 19);
    camera.position.x = clamp(camera.position.x, -28.5, 42);
    camera.position.y = Math.max(4, camera.position.y);
    camera.position.z = clamp(camera.position.z, -38, -1.8);
    if (camera.position.x > 27 && camera.position.z > -8.5 && camera.position.z < 7.5) {
      camera.position.x = 27;
    }
    if (camera.position.y < controls.target.y + 2.5) camera.position.y = controls.target.y + 2.5;
  };

  const focusDesk = (desk) => {
    if (!desk) throw new Error('Cannot focus an unknown desk.');
    const target = desk.position.clone();
    target.y = 1.15;
    const offset = new THREE.Vector3(14, 15, -20);
    focus(target, target.clone().add(offset), 1.8);
  };

  return { focus, focusDesk, update, presets: Object.keys(FOCUS) };
}

export function createControls(camera, renderer) {
  return new OrbitControls(camera, renderer.domElement);
}

export const CABIN_VIEW_DIRECTION = new THREE.Vector3(40, 54, -40).normalize();
const VIEW_DISTANCE = 130;
const BASE_VIEW_HEIGHT = 50;
const ZOOM_RANGE = [0.3, 16];
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - ((-2 * t + 2) ** 3) / 2);

/**
 * Free-roam camera rig for the cabin office: unlimited azimuth orbit, ground-plane pan
 * (right/middle drag, WASD/arrows), wide wheel zoom and smooth animated framing.
 */
export function createCabinCamera(camera, renderer, controls, { onFit } = {}) {
  const reducedMotion = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  const panBounds = new THREE.Box3(new THREE.Vector3(-60, 0, -40), new THREE.Vector3(60, 6, 40));
  const keys = new Set();
  let tween = null;
  let viewDistance = VIEW_DISTANCE;
  let worldSpan = 0;

  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.enableRotate = true;
  controls.enablePan = true;
  controls.enableZoom = true;
  controls.screenSpacePanning = false;
  controls.zoomToCursor = true;
  controls.zoomSpeed = 1.1;
  controls.panSpeed = 1;
  controls.rotateSpeed = 0.8;
  controls.minPolarAngle = 0.08;
  controls.maxPolarAngle = 1.42;
  controls.minAzimuthAngle = -Infinity;
  controls.maxAzimuthAngle = Infinity;
  controls.minZoom = ZOOM_RANGE[0];
  controls.maxZoom = ZOOM_RANGE[1];
  controls.minDistance = 20;
  controls.maxDistance = 400;
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
  camera.near = 0.1;
  camera.far = 600;
  const cancelTween = () => { tween = null; };
  controls.addEventListener('start', cancelTween);

  const offsetOf = () => new THREE.Vector3().subVectors(camera.position, controls.target);

  function updateMinZoom() {
    const viewSize = Math.min(camera.right - camera.left, camera.top - camera.bottom);
    controls.minZoom = worldSpan <= 160 ? ZOOM_RANGE[0] : Math.min(ZOOM_RANGE[0], viewSize / (4 * worldSpan));
  }

  function setFrustum(width, height) {
    const aspect = Math.max(width, 1) / Math.max(height, 1);
    camera.left = -(BASE_VIEW_HEIGHT * aspect) / 2;
    camera.right = (BASE_VIEW_HEIGHT * aspect) / 2;
    camera.top = BASE_VIEW_HEIGHT / 2;
    camera.bottom = -BASE_VIEW_HEIGHT / 2;
    updateMinZoom();
    camera.updateProjectionMatrix();
  }

  function frameBox(box, { direction = null, padding = 1.1 } = {}) {
    const dir = (direction ?? offsetOf().normalize()).clone().normalize();
    const forward = dir.clone().negate();
    const right = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, forward).normalize();
    const center = box.getCenter(new THREE.Vector3());
    let extentX = 0;
    let extentY = 0;
    const corner = new THREE.Vector3();
    for (let i = 0; i < 8; i += 1) {
      corner.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
      extentX = Math.max(extentX, Math.abs(corner.dot(right)));
      extentY = Math.max(extentY, Math.abs(corner.dot(up)));
    }
    const width = camera.right - camera.left;
    const height = camera.top - camera.bottom;
    const zoom = THREE.MathUtils.clamp(Math.min(width / (2 * extentX * padding), height / (2 * extentY * padding)), controls.minZoom, ZOOM_RANGE[1]);
    return { target: center, direction: dir, zoom };
  }

  function flyTo({ target, direction = null, zoom = camera.zoom }, { instant = false } = {}) {
    const dir = (direction ?? offsetOf().normalize()).clone().normalize();
    // Never end up looking from below the floor or exactly top-down (degenerate orbit).
    const spherical = new THREE.Spherical().setFromVector3(dir);
    spherical.phi = THREE.MathUtils.clamp(spherical.phi, 0.1, 1.38);
    const end = {
      target: target.clone(),
      azimuth: spherical.theta,
      polar: spherical.phi,
      zoom: THREE.MathUtils.clamp(zoom, controls.minZoom, ZOOM_RANGE[1]),
    };
    const startSpherical = new THREE.Spherical().setFromVector3(offsetOf());
    const start = {
      target: controls.target.clone(),
      azimuth: startSpherical.theta,
      polar: startSpherical.phi,
      zoom: camera.zoom,
    };
    // Rotate the short way round.
    let delta = end.azimuth - start.azimuth;
    delta = ((delta + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    end.azimuth = start.azimuth + delta;
    if (instant || reducedMotion.matches) {
      tween = { elapsed: 1, duration: 1, start, end };
      applyTween(1);
      tween = null;
      return;
    }
    const travel = start.target.distanceTo(end.target);
    const duration = THREE.MathUtils.clamp(0.55 + travel / 90 + Math.abs(Math.log(end.zoom / start.zoom)) * 0.16, 0.6, 1.4);
    tween = { elapsed: 0, duration, start, end };
  }

  function applyTween(progress) {
    const { start, end } = tween;
    const eased = easeInOut(progress);
    controls.target.lerpVectors(start.target, end.target, eased);
    const azimuth = THREE.MathUtils.lerp(start.azimuth, end.azimuth, eased);
    const polar = THREE.MathUtils.lerp(start.polar, end.polar, eased);
    camera.position.setFromSpherical(new THREE.Spherical(viewDistance, polar, azimuth)).add(controls.target);
    camera.zoom = start.zoom * (end.zoom / start.zoom) ** eased;
    camera.updateProjectionMatrix();
    controls.update();
  }

  function goDefault(box = null, options = {}) {
    if (box) flyTo(frameBox(box, { direction: CABIN_VIEW_DIRECTION, ...options }), options);
    else flyTo({ target: new THREE.Vector3(0, 0, 0), direction: CABIN_VIEW_DIRECTION, zoom: 1 }, options);
  }

  const tagIsTyping = (target) => target instanceof HTMLElement
    && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);
  const MOVE_KEYS = new Set(['w', 'a', 's', 'd', 'q', 'e', '+', '=', '-', '_', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright']);

  function handleKey(event, down) {
    if (event.altKey || event.ctrlKey || event.metaKey || tagIsTyping(event.target)) return false;
    const key = event.key.toLowerCase();
    if (down && (key === 'home' || key === 'f')) {
      onFit?.();
      event.preventDefault();
      return true;
    }
    if (key === 'shift') {
      if (down) keys.add('shift'); else keys.delete('shift');
      return false;
    }
    if (!MOVE_KEYS.has(key)) return false;
    if (down) {
      keys.add(key);
      cancelTween();
    } else keys.delete(key);
    event.preventDefault();
    return true;
  }

  const onKeyDown = (event) => handleKey(event, true);
  const onKeyUp = (event) => handleKey(event, false);
  const onBlur = () => keys.clear();
  const attached = new Set();
  function attachKeys(target) {
    target.addEventListener('keydown', onKeyDown);
    target.addEventListener('keyup', onKeyUp);
    target.addEventListener('blur', onBlur);
    attached.add(target);
    return () => {
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('blur', onBlur);
      attached.delete(target);
    };
  }

  const forward = new THREE.Vector3();
  const sideways = new THREE.Vector3();
  function applyKeys(delta) {
    if (!keys.size) return;
    const boost = keys.has('shift') ? 2.5 : 1;
    const speed = (BASE_VIEW_HEIGHT * 0.65 / camera.zoom) * boost * delta;
    camera.getWorldDirection(forward);
    forward.y = 0;
    if (forward.lengthSq() < 1e-6) forward.set(0, 0, 1);
    forward.normalize();
    sideways.crossVectors(forward, new THREE.Vector3(0, 1, 0)).normalize();
    const move = new THREE.Vector3();
    if (keys.has('w') || keys.has('arrowup')) move.addScaledVector(forward, speed);
    if (keys.has('s') || keys.has('arrowdown')) move.addScaledVector(forward, -speed);
    if (keys.has('d') || keys.has('arrowright')) move.addScaledVector(sideways, speed);
    if (keys.has('a') || keys.has('arrowleft')) move.addScaledVector(sideways, -speed);
    controls.target.add(move);
    camera.position.add(move);
    const spin = (keys.has('q') ? 1 : 0) - (keys.has('e') ? 1 : 0);
    if (spin) {
      const offset = offsetOf().applyAxisAngle(new THREE.Vector3(0, 1, 0), spin * delta * 1.3);
      camera.position.copy(controls.target).add(offset);
    }
    const zoomIn = (keys.has('+') || keys.has('=')) ? 1 : 0;
    const zoomOut = (keys.has('-') || keys.has('_')) ? 1 : 0;
    if (zoomIn || zoomOut) {
      camera.zoom = THREE.MathUtils.clamp(camera.zoom * Math.exp((zoomIn - zoomOut) * delta * 1.6), controls.minZoom, ZOOM_RANGE[1]);
      camera.updateProjectionMatrix();
    }
  }

  function update(delta) {
    if (tween) {
      tween.elapsed += delta;
      const progress = Math.min(tween.elapsed / tween.duration, 1);
      applyTween(progress);
      if (progress >= 1) tween = null;
    } else {
      applyKeys(delta);
      controls.update();
    }
    // Soft limit only so the scene cannot be lost; every cabin stays reachable.
    const clamped = controls.target.clone().clamp(panBounds.min, panBounds.max);
    if (!clamped.equals(controls.target)) {
      camera.position.add(clamped.clone().sub(controls.target));
      controls.target.copy(clamped);
    }
  }

  function setPanBounds(box) {
    panBounds.copy(box).expandByVector(new THREE.Vector3(14, 0, 14));
    panBounds.min.y = 0;
    panBounds.max.y = 6;
    const span = Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
    worldSpan = span;
    updateMinZoom();
    viewDistance = Math.max(VIEW_DISTANCE, span * 1.2);
    controls.maxDistance = Math.max(400, viewDistance * 2);
    camera.far = Math.max(600, viewDistance + span * 2);
    camera.updateProjectionMatrix();
  }

  function translate(delta) {
    controls.target.add(delta);
    camera.position.add(delta);
    if (tween) {
      tween.start.target.add(delta);
      tween.end.target.add(delta);
    }
  }

  function dispose() {
    controls.removeEventListener('start', cancelTween);
    attached.forEach((target) => {
      target.removeEventListener('keydown', onKeyDown);
      target.removeEventListener('keyup', onKeyUp);
      target.removeEventListener('blur', onBlur);
    });
    attached.clear();
  }

  return {
    setFrustum, frameBox, flyTo, goDefault, update, setPanBounds, translate, attachKeys, handleKey, dispose,
    get isMoving() { return tween !== null; },
  };
}
