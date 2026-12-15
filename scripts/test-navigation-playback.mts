import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCumulativeDistances } from '../src/lib/geoUtils.ts';
import {
  createFollowCameraPlanner,
  followCameraBearing,
  isUserCameraGesture,
  shortestHeadingDelta,
} from '../src/lib/navigationCamera.ts';
import {
  createSimulationFrameBuffer,
  createSimulationStateFromDistance,
  getSimulationAlongRouteM,
  getSimulationPosition,
  stepSimulation,
} from '../src/lib/routeSimulation.ts';
import { getRotationTargetHeadingAtDist, TURN_ROTATION_COMMIT_M } from '../src/lib/turnDetection.ts';
import type { SavedRoute } from '../src/types/index.ts';

const points = [
  ...Array.from({ length: 31 }, (_, i) => ({ lat: i * 0.00005, lon: 0 })),
  ...Array.from({ length: 30 }, (_, i) => ({ lat: 0.0015, lon: (i + 1) * 0.00005 })),
];
const route: SavedRoute = {
  id: 'L-turn',
  name: 'L-turn',
  points,
  cumulativeDistances: buildCumulativeDistances(points),
  hasTimestamps: false,
  createdAt: 0,
};

test('native heading and north-up both work with bounded combined camera writes', () => {
  const plan = createFollowCameraPlanner(true);
  let actualCenter = { lat: 0, lng: 0 };
  let actualBearing = 0;
  const map = {
    getCenter: () => actualCenter,
    getBearing: () => actualBearing,
    project: ([x, y]: [number, number]) => ({ x, y }),
  };

  assert.equal(plan(map, 0, { lat: 0, lon: 0.25 }, 0.2), null);
  assert.deepEqual(plan(map, 0, { lat: 1, lon: 2 }, followCameraBearing('heading', 90)), {
    center: [2, 1],
    bearing: 90,
  });
  actualCenter = { lat: 1, lng: 2 };
  actualBearing = 90;

  assert.equal(plan(map, 16, { lat: 2, lon: 3 }, 100), null);
  assert.deepEqual(plan(map, 32, { lat: 2, lon: 3 }, 100), { center: [3, 2] });
  assert.equal(plan(map, 48, { lat: 3, lon: 4 }, 100), null);
  assert.deepEqual(plan(map, 64, { lat: 3, lon: 4 }, followCameraBearing('north', 100)), {
    center: [4, 3],
    bearing: 0,
  });
  assert.equal(followCameraBearing('heading', null), undefined);
  assert.equal(shortestHeadingDelta(359, 1), 2);
});

test('programmatic rotate events do not release follow; real gestures still do', () => {
  assert.equal(isUserCameraGesture({ type: 'rotatestart' }), false);
  assert.equal(isUserCameraGesture({ type: 'rotatestart', originalEvent: undefined }), false);
  assert.equal(isUserCameraGesture({ type: 'rotatestart', originalEvent: { type: 'pointermove' } }), true);
  assert.equal(isUserCameraGesture({ type: 'dragstart', originalEvent: { type: 'touchmove' } }), true);
});

test('visual frames advance independently of UI and retain the turn commit delay', () => {
  const buffer = createSimulationFrameBuffer(40);
  const turnIndex = 30;
  const turnDist = route.cumulativeDistances[turnIndex];
  const commitDist = turnDist + TURN_ROTATION_COMMIT_M;
  let state = createSimulationStateFromDistance(route, commitDist - 1);
  const initial = {
    position: getSimulationPosition(state, route),
    alongRouteM: getSimulationAlongRouteM(state, route),
  };
  buffer.setFrame(initial);
  assert.equal(buffer.takeForUi(0), initial);
  const cameraHeading = () => {
    const frame = buffer.getFrame()!;
    return getRotationTargetHeadingAtDist(
      points,
      route.cumulativeDistances,
      [{ index: turnIndex, direction: 'right', angle: 90 }],
      frame.alongRouteM,
      frame.position.heading ?? null,
      { followRoute: true },
    )!;
  };
  const step = () => {
    const result = stepSimulation(state, route, 16, { skipBackupDemo: true });
    state = result.state;
    buffer.setFrame({
      position: result.position!,
      alongRouteM: getSimulationAlongRouteM(state, route),
    });
  };

  assert.ok(Math.abs(shortestHeadingDelta(0, cameraHeading())) < 1);
  step();
  assert.ok(buffer.getFrame()!.position.lon > initial.position.lon);
  assert.ok(buffer.getFrame()!.alongRouteM < commitDist);
  assert.equal(buffer.takeForUi(16), null);
  assert.ok(Math.abs(shortestHeadingDelta(0, cameraHeading())) < 1);
  step();
  assert.ok(buffer.getFrame()!.alongRouteM >= commitDist);
  assert.equal(buffer.takeForUi(32), null);
  assert.ok(Math.abs(shortestHeadingDelta(90, cameraHeading())) < 1);
  assert.equal(buffer.takeForUi(32, true), buffer.getFrame());
  assert.equal(buffer.takeForUi(40, true), null);
  buffer.clear();
  assert.equal(buffer.getFrame(), null);
  assert.equal(buffer.takeForUi(80, true), null);
});

test('manual reverse can move off the completed route endpoint', () => {
  const end = route.cumulativeDistances.at(-1)!;
  const finished = createSimulationStateFromDistance(route, end);
  assert.equal(finished.finished, true);
  const result = stepSimulation(finished, route, 16, { editorReverse: true });
  assert.equal(result.isBackingUp, true);
  assert.ok(getSimulationAlongRouteM(result.state, route) < end);
  assert.ok(result.position!.lon < points.at(-1)!.lon);
});
