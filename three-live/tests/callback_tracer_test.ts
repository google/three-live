/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {resetCompilerState} from '../src/compiler-state';
import {parseGLB} from '../src/glb-utils';
import {InteractivityVM} from '../src/plugins/interactivity';
import THREE, {
  clearAuthorDiagnostics,
  sceneToGLB,
} from '../src/three-author';
import {type LoweringDiagnostic} from '../src/three-convert';

let passed = 0;
let failed = 0;

function assert(cond: boolean, name: string): void {
  if (cond) {
    passed++;
  } else {
    failed++;
    console.error(`FAIL: ${name}`);
  }
}

function decodeGlb(glb: Uint8Array): any {
  return parseGLB(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength)).gltf;
}

function makeVmFromGltf(gltf: any) {
  const meshes: any[] = [];
  const nodes = gltf.nodes || [];
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (typeof n.mesh === 'number' && gltf.meshes?.[n.mesh]) {
      const matIdx = gltf.meshes[n.mesh]?.primitives?.[0]?.material ?? 0;
      const matDef = gltf.materials?.[matIdx];
      meshes.push({
        name: n.name || `Node_${i}`,
        nodeIndex: i,
        visible: n.extensions?.KHR_node_visibility?.visible !== false,
        transform: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
        normalMatrix: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
        primitives: [
          {
            materialIndex: matIdx,
            baseColor: [...(matDef?.pbrMetallicRoughness?.baseColorFactor || [1, 1, 1, 1])],
            emissive: [...(matDef?.emissiveFactor || [0, 0, 0])],
            metallic: matDef?.pbrMetallicRoughness?.metallicFactor ?? 0,
            roughness: matDef?.pbrMetallicRoughness?.roughnessFactor ?? 0.5,
          },
        ],
      });
    }
  }
  const viewer: any = {
    gltf,
    meshes,
    render() {},
    updateNodeWorldTransform() {},
  };
  const graph = gltf.extensions.KHR_interactivity.graphs[0];
  const vm = new InteractivityVM(viewer, gltf, graph);
  return {
    vm: {
      dispatchSelect: (nodeIndex: number) => vm.fireOnSelect({nodeIndex}),
      dispatchHover: (nodeIndex: number, hovered: boolean) =>
        vm.fireOnHover(nodeIndex, hovered),
      step: (dt: number) => {
        let rem = dt;
        while (rem > 1e-6) {
          const s = Math.min(0.05, rem);
          vm.tick(s);
          rem -= s;
        }
      },
    },
    gltf,
    meshes,
  };
}

// 1. Toggle door rotation callback -> toggleTransform + Web VM replay
{
  resetCompilerState();
  clearAuthorDiagnostics();
  const scene = new THREE.Scene();
  const door = new THREE.Mesh(
    new THREE.BoxGeometry(1, 2, 0.1),
    new THREE.MeshStandardMaterial({color: 0x8b5a2b}),
  );
  door.name = 'Door';
  let open = false;
  door.userData.interactivity = {
    onSelect: () => {
      open = !open;
      door.rotation.y = open ? Math.PI / 2 : 0;
    },
  };
  scene.add(door);

  const diags: LoweringDiagnostic[] = [];
  const gltf = decodeGlb(sceneToGLB(scene as any, {diagnosticsOut: diags}));
  assert(diags.length === 0, `Door toggle produces 0 TL116 diagnostics (got ${diags.length})`);
  assert(
    Array.isArray(gltf.extensionsUsed) && gltf.extensionsUsed.includes('KHR_interactivity'),
    'Door toggle emits KHR_interactivity in extensionsUsed',
  );
  assert(
    !(gltf.extensionsRequired || []).includes('KHR_interactivity'),
    'KHR_interactivity stays out of extensionsRequired for external viewer portability',
  );
  // Rest pose restored
  assert(Math.abs(door.rotation.y) < 1e-6, 'Tracing restores door rest pose rotation.y === 0');

  const {vm} = makeVmFromGltf(gltf);
  vm.dispatchSelect(0);
  vm.step(0.5);
  assert(
    Math.abs((gltf.nodes[0].rotation?.[1] ?? 0) - Math.SQRT1_2) < 1e-2,
    `Click 1 rotates Door to 90deg (got qy=${gltf.nodes[0].rotation?.[1]})`,
  );
  vm.dispatchSelect(0);
  vm.step(0.5);
  assert(
    Math.abs(gltf.nodes[0].rotation?.[1] ?? 1) < 1e-2,
    `Click 2 closes Door back to 0deg (got qy=${gltf.nodes[0].rotation?.[1]})`,
  );
}

// 2. 3-color cycler & cross-node color cycler (fixes interactivity-compiler.ts matOf(targetOf))
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const colors = [0xff0000, 0x00ff00, 0x0000ff];
  let idx = 0;
  const lampMat = new THREE.MeshStandardMaterial({color: colors[0]});
  const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.4, 8, 8), lampMat);
  lamp.name = 'Lamp';
  scene.add(lamp);

  const btnMat = new THREE.MeshStandardMaterial({color: 0x333333});
  const button = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.1), btnMat);
  button.name = 'ColorButton';
  button.position.x = 1.5;
  button.userData.interactivity = {
    onClick: () => {
      idx = (idx + 1) % colors.length;
      lampMat.color.setHex(colors[idx]!);
    },
  };
  scene.add(button);

  const diags: LoweringDiagnostic[] = [];
  const gltf = decodeGlb(sceneToGLB(scene as any, {diagnosticsOut: diags}));
  assert(diags.length === 0, 'Cross-node 3-color cycler produces 0 diagnostics');
  const khr = gltf.extensions?.KHR_interactivity;
  assert(Boolean(khr), 'Cross-node 3-color cycler compiles KHR_interactivity');
  assert(
    JSON.stringify(khr).includes('flow/switch') &&
      JSON.stringify(khr).includes('/materials/0/pbrMetallicRoughness/baseColorFactor'),
    'Cross-node cycleMaterialColor targets Lamp material 0 (not Button material 1) via flow/switch',
  );

  const {vm} = makeVmFromGltf(gltf);
  vm.dispatchSelect(1); // click Button
  vm.step(0.5);
  assert(
    gltf.materials[0].pbrMetallicRoughness.baseColorFactor[1] > 0.9 &&
      gltf.materials[0].pbrMetallicRoughness.baseColorFactor[0] < 0.05,
    'Click 1 cycles Lamp material to green',
  );
  vm.dispatchSelect(1);
  vm.step(0.5);
  assert(
    gltf.materials[0].pbrMetallicRoughness.baseColorFactor[2] > 0.9,
    'Click 2 cycles Lamp material to blue',
  );
  vm.dispatchSelect(1);
  vm.step(0.5);
  assert(
    gltf.materials[0].pbrMetallicRoughness.baseColorFactor[0] > 0.9,
    'Click 3 wraps Lamp material back to red',
  );
}

// 3. Cross-node visibility toggle -> toggleVisibility + KHR_node_visibility
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const bulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.25, 8, 8),
    new THREE.MeshStandardMaterial({color: 0xffff88}),
  );
  bulb.name = 'Bulb';
  scene.add(bulb);

  const sw = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 0.2, 0.2),
    new THREE.MeshStandardMaterial({color: 0x444444}),
  );
  sw.name = 'Switch';
  sw.userData.interactivity = {
    toggle: () => {
      bulb.visible = !bulb.visible;
    },
  };
  scene.add(sw);

  const gltf = decodeGlb(sceneToGLB(scene as any));
  assert(
    (gltf.extensionsUsed || []).includes('KHR_node_visibility'),
    'Cross-node toggleVisibility adds KHR_node_visibility to extensionsUsed',
  );
  const {vm} = makeVmFromGltf(gltf);
  vm.dispatchSelect(1);
  assert(
    gltf.nodes[0].extensions?.KHR_node_visibility?.visible === false,
    'Click 1 hides Bulb via KHR_node_visibility',
  );
  vm.dispatchSelect(1);
  assert(
    gltf.nodes[0].extensions?.KHR_node_visibility?.visible === true,
    'Click 2 restores Bulb visibility',
  );
}

// 4. Hover highlight pair (onHoverIn / onHoverOut)
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const cardMat = new THREE.MeshStandardMaterial({
    color: 0x2266cc,
    emissive: 0x000000,
  });
  const card = new THREE.Mesh(new THREE.BoxGeometry(1, 0.6, 0.05), cardMat);
  card.name = 'Card';
  card.userData.interactivity = {
    onHoverIn: () => {
      card.scale.set(1.15, 1.15, 1.15);
      cardMat.emissive.setHex(0x224488);
    },
    onHoverOut: () => {
      card.scale.set(1, 1, 1);
      cardMat.emissive.setHex(0x000000);
    },
  };
  scene.add(card);

  const gltf = decodeGlb(sceneToGLB(scene as any));
  const khrStr = JSON.stringify(gltf.extensions?.KHR_interactivity || {});
  assert(
    khrStr.includes('pointer/onHoverIn') && khrStr.includes('pointer/onHoverOut'),
    'Hover pair synthesizes pointer/onHoverIn and pointer/onHoverOut',
  );
  const {vm, meshes} = makeVmFromGltf(gltf);
  vm.dispatchHover(0, true);
  vm.step(0.5);
  assert(
    Math.abs((gltf.nodes[0].scale?.[0] ?? 1) - 1.15) < 1e-2,
    `HoverIn scales Card to 1.15 (got ${gltf.nodes[0].scale?.[0]})`,
  );
  assert(
    (meshes[0]?.primitives?.[0]?.emissive?.[2] ?? 0) > 0.1,
    `HoverIn updates rendered primitive emissive on Web (got ${JSON.stringify(meshes[0]?.primitives?.[0]?.emissive)})`,
  );
  vm.dispatchHover(0, false);
  vm.step(0.5);
  assert(
    Math.abs((gltf.nodes[0].scale?.[0] ?? 0) - 1.0) < 1e-2,
    `HoverOut restores Card scale to 1.0 (got ${gltf.nodes[0].scale?.[0]})`,
  );
  assert(
    (meshes[0]?.primitives?.[0]?.emissive?.[2] ?? 1) < 1e-3,
    'HoverOut clears rendered primitive emissive back to 0 on Web',
  );
}

// 5. Lerped toggle with inter.update(dt) settling + 3-state multi-property cycleStates
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const lift = new THREE.Mesh(
    new THREE.BoxGeometry(1, 0.2, 1),
    new THREE.MeshStandardMaterial({color: 0x999999}),
  );
  lift.name = 'Lift';
  lift.userData.interactivity = {
    targetY: 0,
    onSelect() {
      this.targetY = this.targetY === 0 ? 2 : 0;
    },
    update(dt: number) {
      lift.position.y += (this.targetY - lift.position.y) * Math.min(1, dt * 8);
    },
  };
  scene.add(lift);

  const leverMat = new THREE.MeshStandardMaterial({color: 0xff0000});
  const lever = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1, 0.2), leverMat);
  lever.name = 'Lever';
  let stage = 0;
  const stageColors = [0xff0000, 0xffff00, 0x00ff00];
  lever.userData.interactivity = {
    onActivate: () => {
      stage = (stage + 1) % 3;
      lever.rotation.z = stage * 0.5;
      leverMat.color.setHex(stageColors[stage]!);
    },
  };
  scene.add(lever);

  const diags: LoweringDiagnostic[] = [];
  const gltf = decodeGlb(sceneToGLB(scene as any, {diagnosticsOut: diags}));
  assert(diags.length === 0, 'Lerped toggle and 3-state multi-property lever emit 0 diagnostics');
  assert(Math.abs(lift.position.y) < 1e-5, 'Lerped toggle restores rest position y=0');
  assert(Math.abs(lever.rotation.z) < 1e-5, '3-state lever restores rest rotation z=0');

  const {vm} = makeVmFromGltf(gltf);
  vm.dispatchSelect(0);
  vm.step(2.0);
  assert(
    Math.abs((gltf.nodes[0].translation?.[1] ?? 0) - 2.0) < 0.05,
    `Lerped toggle moves Lift to y=2 (got ${gltf.nodes[0].translation?.[1]})`,
  );
  vm.dispatchSelect(1);
  vm.step(0.5);
  assert(
    Math.abs(gltf.nodes[1].rotation?.[2] ?? 0) > 0.2 &&
      gltf.materials[1].pbrMetallicRoughness.baseColorFactor[1] > 0.9,
    '3-state cycleStates click 1 updates both Lever rotation and yellow color',
  );
}

// 6. AnimationMixer action.play()/stop() callback tracing
{
  resetCompilerState();
  const scene = new THREE.Scene();
  const rotor = new THREE.Mesh(
    new THREE.BoxGeometry(1, 0.2, 0.2),
    new THREE.MeshStandardMaterial({color: 0x38bdf8}),
  );
  rotor.name = 'Rotor';
  scene.add(rotor);
  const clip = new THREE.AnimationClip('Spin', 1, [
    new THREE.QuaternionKeyframeTrack(
      'Rotor.quaternion',
      [0, 1],
      [0, 0, 0, 1, 0, 1, 0, 0],
    ),
  ]);
  const mixer = new THREE.AnimationMixer(scene);
  const action = mixer.clipAction(clip);
  let playing = false;
  rotor.userData.interactivity = {
    onSelect: () => {
      playing = !playing;
      if (playing) action.play();
      else action.stop();
    },
  };
  const diags: LoweringDiagnostic[] = [];
  // Do NOT pass `{animations: [clip]}` manually: stopped mixer clip must auto-export for traced callback!
  const gltf = decodeGlb(sceneToGLB(scene as any, {diagnosticsOut: diags}));
  assert(diags.length === 0, 'Mixer play/stop toggle callback emits 0 diagnostics');
  assert(
    Array.isArray(gltf.animations) && gltf.animations.length === 1 && gltf.animations[0].name === 'Spin',
    'Stopped AnimationMixer clip referenced by callback is auto-exported into gltf.animations',
  );
  const khrStr = JSON.stringify(gltf.extensions?.KHR_interactivity || {});
  assert(
    khrStr.includes('animation/start') && khrStr.includes('animation/stop'),
    'Mixer play/stop toggle lowers to animation/start + animation/stop (not reverse)',
  );
  assert(!action.isRunning(), 'Tracing restores AnimationAction stopped state');
}

// 7. Rejected untraceable cases emit TL116 with ZERO partial graph & restore scene cleanly
{
  // 7a. Topology mutation (scene.add)
  resetCompilerState();
  const sTopo = new THREE.Scene();
  const spawner = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  spawner.name = 'Spawner';
  spawner.userData.interactivity = {
    onSelect: () => {
      sTopo.add(new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshStandardMaterial()));
    },
  };
  sTopo.add(spawner);
  const dTopo: LoweringDiagnostic[] = [];
  const gTopo = decodeGlb(sceneToGLB(sTopo as any, {diagnosticsOut: dTopo}));
  assert(dTopo.some((d) => d.code === 'TL116'), 'scene.add() callback rejected with TL116');
  assert(!gTopo.extensions?.KHR_interactivity, 'scene.add() rejection emits zero partial graph');
  assert(sTopo.children.length === 1, 'scene.add() rejection detaches spawned child cleanly');

  // 7b. Non-deterministic Math.random()
  resetCompilerState();
  const sRand = new THREE.Scene();
  const dice = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  dice.name = 'Dice';
  dice.userData.interactivity = {
    onSelect: () => {
      dice.rotation.y = Math.random() * Math.PI * 2;
    },
  };
  sRand.add(dice);
  const dRand: LoweringDiagnostic[] = [];
  const gRand = decodeGlb(sceneToGLB(sRand as any, {diagnosticsOut: dRand}));
  assert(dRand.some((d) => d.code === 'TL116'), 'Math.random() callback rejected with TL116');
  assert(!gRand.extensions?.KHR_interactivity, 'Math.random() rejection emits zero partial graph');
  assert(Math.abs(dice.rotation.y) < 1e-6, 'Math.random() rejection restores rest pose');

  // 7c. Non-cyclic unbounded counter
  resetCompilerState();
  const sCount = new THREE.Scene();
  const walker = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  walker.name = 'Walker';
  walker.userData.interactivity = {
    onSelect: () => {
      walker.position.x += 1;
    },
  };
  sCount.add(walker);
  const dCount: LoweringDiagnostic[] = [];
  const gCount = decodeGlb(sceneToGLB(sCount as any, {diagnosticsOut: dCount}));
  assert(dCount.some((d) => d.code === 'TL116'), 'Non-cyclic counter rejected with TL116');
  assert(!gCount.extensions?.KHR_interactivity, 'Non-cyclic rejection emits zero partial graph');
  assert(Math.abs(walker.position.x) < 1e-6, 'Non-cyclic rejection restores rest position');

  // 7d. traceCallbacks: false opt-out skips tracing cleanly
  resetCompilerState();
  const sOff = new THREE.Scene();
  const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  let f = false;
  box.userData.interactivity = {
    onSelect: () => {
      f = !f;
      box.position.y = f ? 1 : 0;
    },
  };
  sOff.add(box);
  const gOff = decodeGlb(sceneToGLB(sOff as any, {traceCallbacks: false}));
  assert(!gOff.extensions?.KHR_interactivity, 'traceCallbacks: false disables callback tracing');
  // 7e. Non-idempotent hover counter rejected cleanly with TL116
  resetCompilerState();
  const sHovBad = new THREE.Scene();
  const hBox = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  hBox.name = 'BadHover';
  hBox.userData.interactivity = {
    onHoverIn: () => {
      hBox.position.x += 1;
    },
  };
  sHovBad.add(hBox);
  const dHovBad: LoweringDiagnostic[] = [];
  const gHovBad = decodeGlb(sceneToGLB(sHovBad as any, {diagnosticsOut: dHovBad}));
  assert(
    dHovBad.some((d) => d.code === 'TL116'),
    'Non-idempotent onHoverIn counter rejected with TL116',
  );
  assert(!gHovBad.extensions?.KHR_interactivity, 'Rejected onHoverIn emits zero partial graph');
  assert(Math.abs(hBox.position.x) < 1e-6, 'Rejected onHoverIn restores rest position');
}

// 8. Audit-2 (INTERACT-4/5/6): exact period confirmation, no leaked tracing
//    state, instant mutations stay instant, opaque opacity is not faded.
{
  // 8a. Hidden closure state: x sequence 0,1,0,2 (first return to s0 is coincidental)
  resetCompilerState();
  const s8a = new THREE.Scene();
  const door = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  door.name = 'Door4';
  let n = 0;
  door.userData.interactivity = {
    onSelect: () => {
      n = (n + 1) % 4;
      door.position.x = [0, 1, 0, 2][n]!;
    },
  };
  s8a.add(door);
  const d8a: LoweringDiagnostic[] = [];
  const g8a = decodeGlb(sceneToGLB(s8a as any, {diagnosticsOut: d8a}));
  assert(
    d8a.some((d) => d.code === 'TL116' && d.message.includes('not periodic')),
    '8a: coincidental period (0,1,0,2) rejected with TL116',
  );
  assert(!g8a.extensions?.KHR_interactivity, '8a: rejected handler emits no graph');
  assert(Math.abs(door.position.x) < 1e-9, '8a: rest pose restored');

  // 8b. Confirmed period-2 toggle leaves closure state at phase 0 and stays instant.
  resetCompilerState();
  const s8b = new THREE.Scene();
  const lamp = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  lamp.name = 'Lamp8';
  let on = false;
  lamp.userData.interactivity = {
    onSelect: () => {
      on = !on;
      lamp.position.y = on ? 1 : 0;
      lamp.userData.clicks = (Number(lamp.userData.clicks) || 0) + 1;
    },
  };
  s8b.add(lamp);
  const d8b: LoweringDiagnostic[] = [];
  const g8b = decodeGlb(sceneToGLB(s8b as any, {diagnosticsOut: d8b}));
  assert(d8b.length === 0, `8b: instant toggle traced without diagnostics (got ${d8b.length})`);
  assert(on === false, '8b: closure state back at phase 0 after tracing (2 full cycles)');
  assert(lamp.userData.clicks === undefined, '8b: userData counter restored after tracing');
  const k8b = JSON.stringify(g8b.extensions?.KHR_interactivity ?? {});
  assert(!k8b.includes('pointer/interpolate'), '8b: instant handler emits no pointer/interpolate tween');
  const {vm: vm8b} = makeVmFromGltf(g8b);
  vm8b.dispatchSelect(0);
  assert(
    Math.abs((g8b.nodes[0].translation?.[1] ?? 0) - 1) < 1e-6,
    `8b: click applies y=1 immediately (got ${g8b.nodes[0].translation?.[1]})`,
  );

  // 8c. Hover handlers are instant too.
  resetCompilerState();
  const s8c = new THREE.Scene();
  const card = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  card.name = 'Card8';
  card.userData.interactivity = {
    onHoverIn: () => card.scale.set(2, 2, 2),
    onHoverOut: () => card.scale.set(1, 1, 1),
  };
  s8c.add(card);
  const g8c = decodeGlb(sceneToGLB(s8c as any));
  const {vm: vm8c} = makeVmFromGltf(g8c);
  vm8c.dispatchHover(0, true);
  assert(
    Math.abs((g8c.nodes[0].scale?.[0] ?? 1) - 2) < 1e-6,
    `8c: hover-in applies scale instantly (got ${g8c.nodes[0].scale?.[0]})`,
  );

  // 8d. Opacity click on an opaque material neither fades nor forces BLEND.
  resetCompilerState();
  const s8d = new THREE.Scene();
  const mat8d = new THREE.MeshStandardMaterial({color: 0xff0000, transparent: false});
  const ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat8d);
  ghost.name = 'Ghost';
  let faded = false;
  ghost.userData.interactivity = {
    onSelect: () => {
      faded = !faded;
      mat8d.opacity = faded ? 0.3 : 1;
      mat8d.color.setHex(faded ? 0x00ff00 : 0xff0000);
    },
  };
  s8d.add(ghost);
  const g8d = decodeGlb(sceneToGLB(s8d as any));
  assert(g8d.materials[0].alphaMode !== 'BLEND', '8d: opaque material stays opaque');
  const k8d = JSON.stringify(g8d.extensions?.KHR_interactivity ?? {});
  assert(k8d.includes('baseColorFactor') && !k8d.includes('0.3'), '8d: colour toggles, alpha does not');
}

console.log(`callback_tracer_test: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
