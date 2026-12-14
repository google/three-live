/**
 * Copyright 2026 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert/strict';
import * as THREE from 'three';
import {compileInteractivityGraph} from '../src/interactivity-compiler.js';
import {
  parseLightingFromXR,
  normalizeLightingRole,
  validateXRTraits,
} from '../src/xr-trait-schema.js';
import {
  parseTimeOfDay,
  evaluateDaylightState,
  parseRawLightingFromXR,
  evaluateLampFactor,
} from '../src/daylight.js';
import {ThreeInteractivityRuntime} from '../src/three-interactivity.js';
import {sceneToGLB} from '../src/three-convert.js';

function testToggleAnimationCompilation(): void {
  const ext = compileInteractivityGraph(
    [
      {
        name: 'GarageDoor',
        mesh: 0,
        extras: {
          interactivity: {
            onSelect: [
              {
                action: 'toggleAnimation',
                clipName: 'DoorOpen',
                duration: 1.5,
                easing: 'easeInOut',
              },
            ],
          },
        },
      },
    ],
    [{name: 'GarageDoor'}],
  );
  assert.ok(ext, 'Expected compiled KHR_interactivity extension');
  const graph = ext.graphs[ext.graph ?? 0];
  assert.ok(graph, 'Expected graph[0]');

  const declOps = (graph.declarations as Array<{op: string}>).map((d) => d.op);
  const nodeOps = (graph.nodes as Array<{declaration: number}>).map(
    (n) => declOps[n.declaration],
  );
  assert.ok(nodeOps.includes('pointer/onSelect'), 'Missing pointer/onSelect');
  assert.ok(nodeOps.includes('variable/get'), 'Missing variable/get');
  assert.ok(nodeOps.includes('math/not'), 'Missing math/not');
  assert.ok(nodeOps.includes('variable/set'), 'Missing variable/set');
  assert.ok(nodeOps.includes('flow/branch'), 'Missing flow/branch');

  const animStarts = (
    graph.nodes as Array<{
      declaration: number;
      configuration?: Record<string, unknown>;
      values?: Record<string, {value?: unknown}>;
    }>
  ).filter((n) => declOps[n.declaration] === 'animation/start');
  assert.equal(animStarts.length, 2, 'Expected forward + reverse animation/start nodes');
  const speeds = animStarts.map((n) => Number(n.values?.speed?.value));
  assert.ok(speeds.some((s) => s > 0), 'Expected positive forward speed');
  assert.ok(speeds.some((s) => s < 0), 'Expected negative reverse speed');
  for (const n of animStarts) {
    assert.equal(n.configuration?.animation, 'DoorOpen', 'Expected animation ref DoorOpen');
    assert.equal(n.configuration?.clamp, true, 'Expected clamp: true');
    assert.equal(n.configuration?.duration, 1.5, 'Expected duration override');
    assert.equal(n.configuration?.easing, 'easeInOut', 'Expected easing');
  }
}

function testToggleAnimationRuntimeForwardReverseClamp(): void {
  const scene = new THREE.Scene();
  const door = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 0.1),
    new THREE.MeshStandardMaterial({color: 0xdddddd}),
  );
  door.name = 'GarageDoor';
  door.position.set(0, 0, 0);
  door.userData.gltfNodeIndex = 0;
  scene.add(door);

  const track = new THREE.VectorKeyframeTrack('GarageDoor.position', [0, 2], [
    0, 0, 0,
    0, 2, 0,
  ]);
  const clip = new THREE.AnimationClip('DoorOpen', 2, [track]);

  const gltfNodes = [
    {
      name: 'GarageDoor',
      mesh: 0,
      translation: [0, 0, 0],
      rotation: [0, 0, 0, 1],
      scale: [1, 1, 1],
      extras: {
        interactivity: {
          onSelect: [
            {
              action: 'toggleAnimation',
              clipName: 'DoorOpen',
              duration: 1.0,
              easing: 'linear',
            },
          ],
        },
      },
    },
  ];
  const ext = compileInteractivityGraph(gltfNodes, [{name: 'GarageDoor'}]);
  assert.ok(ext);

  const rt = new ThreeInteractivityRuntime(
    {
      THREE,
      root: scene,
      gltf: {nodes: gltfNodes, meshes: [{name: 'GarageDoor'}], materials: [{}]},
      nodes: [door],
      materials: [door.material],
      animations: [clip],
    },
    ext.graphs[0],
  );
  rt.start();

  // First click: forward 0 -> 1 over 1.0s
  rt.select(door);
  rt.tick(0.25);
  rt.tick(0.25);
  assert.ok(
    Math.abs(door.position.y - 1.0) < 0.05,
    `Expected midpoint y~=1.0 after 0.5s forward, got ${door.position.y}`,
  );

  // Mid-flight reverse click: reverses smoothly from 0.5 -> 0 without jumping to 1.0!
  rt.select(door);
  rt.tick(0.25);
  assert.ok(
    Math.abs(door.position.y - 0.5) < 0.05,
    `Expected smooth mid-flight reverse y~=0.5, got ${door.position.y}`,
  );
  rt.tick(0.25);
  rt.tick(0.25);
  assert.ok(
    Math.abs(door.position.y - 0.0) < 1e-3,
    `Expected clamped closed y=0.0, got ${door.position.y}`,
  );

  // Click again and let it run past completion: must clamp at end (y=2.0), never loop back!
  rt.select(door);
  for (let i = 0; i < 8; i++) rt.tick(0.25);
  assert.ok(
    Math.abs(door.position.y - 2.0) < 1e-3,
    `Expected clamped open y=2.0 (no loop), got ${door.position.y}`,
  );
}

function testConcurrentIndependentClampedClips(): void {
  const scene = new THREE.Scene();
  const doorA = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 0.1),
    new THREE.MeshStandardMaterial(),
  );
  doorA.name = 'DoorA';
  doorA.userData.gltfNodeIndex = 0;
  const doorB = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 0.1),
    new THREE.MeshStandardMaterial(),
  );
  doorB.name = 'DoorB';
  doorB.userData.gltfNodeIndex = 1;
  scene.add(doorA, doorB);

  const clipA = new THREE.AnimationClip('OpenA', 1, [
    new THREE.VectorKeyframeTrack('DoorA.position', [0, 1], [0, 0, 0, 0, 1, 0]),
  ]);
  const clipB = new THREE.AnimationClip('OpenB', 1, [
    new THREE.VectorKeyframeTrack('DoorB.position', [0, 1], [0, 0, 0, 0, 3, 0]),
  ]);

  const gltfNodes = [
    {
      name: 'DoorA',
      mesh: 0,
      extras: {
        interactivity: {
          onSelect: [{action: 'toggleAnimation', clipName: 'OpenA', duration: 0.5}],
        },
      },
    },
    {
      name: 'DoorB',
      mesh: 1,
      extras: {
        interactivity: {
          onSelect: [{action: 'toggleAnimation', clipName: 'OpenB', duration: 0.5}],
        },
      },
    },
  ];
  const ext = compileInteractivityGraph(gltfNodes, [{name: 'DoorA'}, {name: 'DoorB'}]);
  assert.ok(ext);

  const rt = new ThreeInteractivityRuntime(
    {
      THREE,
      root: scene,
      gltf: {nodes: gltfNodes, meshes: [{name: 'DoorA'}, {name: 'DoorB'}], materials: [{}]},
      nodes: [doorA, doorB],
      materials: [doorA.material, doorB.material],
      animations: [clipA, clipB],
    },
    ext.graphs[0],
  );
  rt.start();

  rt.select(doorA);
  rt.tick(0.25);
  rt.select(doorB);
  rt.tick(0.25);
  rt.tick(0.25);

  assert.ok(Math.abs(doorA.position.y - 1.0) < 1e-3, `DoorA expected 1.0, got ${doorA.position.y}`);
  assert.ok(Math.abs(doorB.position.y - 3.0) < 1e-3, `DoorB expected 3.0, got ${doorB.position.y}`);
}

function testDeclarativeLightAndEmissiveRoles(): void {
  // Normalization aliases
  assert.equal(normalizeLightingRole('interior'), 'interior-lamp');
  assert.equal(normalizeLightingRole('exterior-night'), 'exterior-lamp');
  assert.equal(normalizeLightingRole('exterior'), 'exterior-lamp');
  assert.equal(normalizeLightingRole('task'), 'task');
  assert.equal(normalizeLightingRole('accent'), 'accent');
  assert.equal(normalizeLightingRole('sun'), 'sun');

  // Shorthand XR trait parsing
  const parsedLight = parseLightingFromXR({lightRole: 'interior', duskThreshold: 12});
  assert.ok(parsedLight);
  assert.equal(parsedLight.role, 'interior-lamp');
  assert.equal(parsedLight.duskThreshold, 12);

  const parsedEmissive = parseLightingFromXR({emissiveRole: 'exterior-night', emissivePeak: 2.5});
  assert.ok(parsedEmissive);
  assert.equal(parsedEmissive.role, 'exterior-lamp');
  assert.equal(parsedEmissive.emissivePeak, 2.5);

  // Zero TL201 warnings for new declarative keys
  const issues = validateXRTraits(
    {
      lightRole: 'exterior-night',
      emissiveRole: 'interior',
      duskThreshold: 10,
      fadeWidth: 8,
      emissivePeak: 2.2,
      targetMesh: 'SconceBulb',
    },
    'Sconce',
  );
  assert.equal(issues.length, 0, `Unexpected XR trait issues: ${JSON.stringify(issues)}`);

  // Invalid lightRole / emissiveRole emit TL202
  const badRoleIssues = validateXRTraits({lightRole: 'bogus', emissiveRole: 'nope'}, 'BadLight');
  assert.equal(badRoleIssues.length, 2, `Expected 2 TL202 issues, got ${JSON.stringify(badRoleIssues)}`);
  assert.ok(badRoleIssues.every((d) => d.code === 'TL202'));

  // Daylight evaluation for task / interior / exterior roles
  const rawTask = parseRawLightingFromXR({lightRole: 'task'});
  assert.ok(rawTask);
  assert.equal(rawTask.role, 'task');
  assert.ok(evaluateLampFactor(75, 'auto', rawTask) < 0.01, 'Task lamp off at noon');
  assert.ok(evaluateLampFactor(-10, 'auto', rawTask) > 0.99, 'Task lamp full at night');

  const noonHour = parseTimeOfDay('noon');
  const duskHour = parseTimeOfDay('dusk');
  assert.ok(noonHour !== null && duskHour !== null);
  const noon = evaluateDaylightState(noonHour, 145);
  const dusk = evaluateDaylightState(duskHour, 145);
  assert.ok(dusk.sunIntensity < noon.sunIntensity);

  // GLB export emits nodeIndex on punctual lights + preserves userData.xr.lightRole/emissiveRole
  const scene = new THREE.Scene();
  const lamp = new THREE.PointLight(0xffddaa, 3.0, 10);
  lamp.name = 'KitchenPendant';
  lamp.position.set(0, 2.4, 0);
  lamp.userData.xr = {lightRole: 'interior'};
  scene.add(lamp);

  const bulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.1, 8, 6),
    new THREE.MeshStandardMaterial({color: 0xffffff, emissive: 0xffd2a0, emissiveIntensity: 0.5}),
  );
  bulb.name = 'SconceBulb';
  bulb.userData.xr = {emissiveRole: 'exterior-night', emissivePeak: 2.0};
  scene.add(bulb);

  const glb = sceneToGLB(scene);
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const jsonLen = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLen)));
  const extrasLights = json.asset?.extras?.lights ?? [];
  assert.equal(extrasLights.length, 1, 'Expected 1 punctual light in asset.extras.lights');
  assert.equal(typeof extrasLights[0].nodeIndex, 'number', 'Expected nodeIndex on exported light');
  const lightNode = json.nodes[extrasLights[0].nodeIndex];
  assert.equal(lightNode?.extras?.xr?.lightRole, 'interior');
  const bulbNode = json.nodes.find((n: {name?: string}) => n.name === 'SconceBulb');
  assert.equal(bulbNode?.extras?.xr?.emissiveRole, 'exterior-night');
}

testToggleAnimationCompilation();
testToggleAnimationRuntimeForwardReverseClamp();
testConcurrentIndependentClampedClips();
testDeclarativeLightAndEmissiveRoles();
console.log('phase3_motion_moods_test: ALL PASSED');
