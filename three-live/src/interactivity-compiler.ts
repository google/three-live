// Copyright 2026 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

/**
 * @fileoverview Dependency-free `userData.interactivity` -> `KHR_interactivity`
 * compiler. Shared by `three-convert.ts` (web GLB export) and the embedded
 * Rust compiler engine (`ENABLE_SERVER_EXTRACT`) so web and native `.glb`
 * outputs carry byte-identical behavior graphs.
 */

/**
 * Compiles high-level `userData.interactivity` authoring traits on Three.js
 * nodes (or a raw `scene.userData.interactivity` graph) into a standard
 * Khronos `KHR_interactivity` extension payload.
 */
export function compileInteractivityGraph(
  // tslint:disable-next-line:no-any
  gltfNodes: readonly any[],
  // tslint:disable-next-line:no-any
  gltfMeshes: readonly any[],
  // tslint:disable-next-line:no-any
  sceneUserData?: Record<string, any>,
  // tslint:disable-next-line:no-any
): Record<string, any> | null {
  const declarations: Array<{op: string}> = [];
  const declMap = new Map<string, number>();
  // tslint:disable-next-line:no-any
  const graphNodes: any[] = [];
  // tslint:disable-next-line:no-any
  const variables: any[] = [];
  // tslint:disable-next-line:no-any
  const events: any[] = [];
  const eventMap = new Map<string, number>();

  const ensureDecl = (op: string): number => {
    let idx = declMap.get(op);
    if (idx === undefined) {
      idx = declarations.length;
      declarations.push({op});
      declMap.set(op, idx);
    }
    return idx;
  };

  const ensureEvent = (id: string): number => {
    let idx = eventMap.get(id);
    if (idx === undefined) {
      idx = events.length;
      events.push({id});
      eventMap.set(id, idx);
    }
    return idx;
  };

  // tslint:disable-next-line:no-any
  const addNode = (op: string, spec: Record<string, any> = {}): number =>
    graphNodes.push({declaration: ensureDecl(op), ...spec}) - 1;
  // tslint:disable-next-line:no-any
  const addVar = (id: string, type: string, value: any): number =>
    variables.push({id, type, value}) - 1;
  const link = (node: number) => ({node, socket: 'value'});

  const rawExt =
    sceneUserData?.interactivity ??
    sceneUserData?.gltfExtensions?.KHR_interactivity;
  if (rawExt && typeof rawExt === 'object') {
    const rawGraph = Array.isArray(rawExt.graphs)
      ? rawExt.graphs[rawExt.graph ?? 0]
      : rawExt;
    if (rawGraph && Array.isArray(rawGraph.nodes)) {
      const rawDecls = Array.isArray(rawGraph.declarations)
        ? rawGraph.declarations
        : [];
      for (const d of rawDecls) {
        if (d?.op) ensureDecl(d.op);
      }
      if (Array.isArray(rawGraph.variables)) variables.push(...rawGraph.variables);
      for (const ev of rawGraph.events || []) {
        if (ev?.id) ensureEvent(ev.id);
      }
      for (const rn of rawGraph.nodes) {
        if (!rn || typeof rn !== 'object') continue;
        const opStr =
          rn.op ||
          (typeof rn.declaration === 'number'
            ? rawDecls[rn.declaration]?.op
            : '');
        graphNodes.push(
          opStr ? {...rn, declaration: ensureDecl(opStr)} : {...rn},
        );
      }
    }
  }

  const resolvePtr = (nIdx: number, mIdx: number, prop = 'translation'): string =>
    prop === 'baseColorFactor' ||
    prop === 'metallicFactor' ||
    prop === 'roughnessFactor'
      ? `/materials/${Math.max(0, mIdx)}/pbrMetallicRoughness/${prop}`
      : prop === 'emissiveFactor' || prop === 'alphaCutoff'
        ? `/materials/${Math.max(0, mIdx)}/${prop}`
        : prop === 'visible'
          ? `/nodes/${nIdx}/extensions/KHR_node_visibility/visible`
          : `/nodes/${nIdx}/${prop}`;

  // `target: '<node name>'` is portable across exporters; numeric
  // `targetNode` / raw pointers use this exporter's node numbering.
  const nodeByName = new Map<string, number>();
  const parentOf = new Int32Array(gltfNodes.length).fill(-1);
  gltfNodes.forEach((n, i) => {
    if (typeof n?.name === 'string' && !nodeByName.has(n.name)) {
      nodeByName.set(n.name, i);
    }
    if (Array.isArray(n?.children)) {
      for (const c of n.children) {
        if (Number.isInteger(c) && c >= 0 && c < gltfNodes.length) {
          parentOf[c] = i;
        }
      }
    }
  });
  const findInSubtree = (root: number, name: string): number | null => {
    const queue: number[] = [...(gltfNodes[root]?.children ?? [])];
    for (let q = 0; q < queue.length && q < gltfNodes.length; q++) {
      const c = queue[q];
      if (gltfNodes[c]?.name === name) return c;
      queue.push(...(gltfNodes[c]?.children ?? []));
    }
    return null;
  };
  /**
   * `toggleTransform` target: a named descendant of the owner first, then a
   * named node in the owner's parent subtree (so cloned or same-named rigs stay
   * wired to their own followers and sibling leaves), then any node by name,
   * then a valid numeric `targetNode`, else the owner. Returns `null` for a
   * string `target` that matches no node, so the action is skipped instead of
   * moving the owner.
   */
  // tslint:disable-next-line:no-any
  const toggleTargetOf = (act: any, self: number): number | null => {
    if (typeof act.target === 'string') {
      const desc = findInSubtree(self, act.target);
      if (desc !== null) return desc;
      const p = parentOf[self];
      if (p >= 0) {
        const sib = findInSubtree(p, act.target);
        if (sib !== null) return sib;
      }
      return nodeByName.get(act.target) ?? null;
    }
    const t = act.targetNode;
    return Number.isInteger(t) && t >= 0 && t < gltfNodes.length ? t : self;
  };
  // Shared toggle state per `(targetNode, property)` so multiple triggers
  // targeting the same node (e.g. linked double-door leaves) toggle in sync.
  const toggleVarMap = new Map<string, number>();
  // tslint:disable-next-line:no-any
  const targetOf = (act: any, self: number): number =>
    typeof act.target === 'string' && nodeByName.has(act.target)
      ? nodeByName.get(act.target)!
      : typeof act.targetNode === 'number'
        ? act.targetNode
        : self;
  // tslint:disable-next-line:no-any
  const matOf = (n: number): number => {
    const g = gltfNodes[n];
    return (typeof g?.mesh === 'number' ? gltfMeshes[g.mesh]?.primitives?.[0]?.material : 0) ?? 0;
  };

  function isCloserToToVal(
    prop: 'translation' | 'rotation' | 'scale',
    initVal: unknown,
    fromVal: unknown,
    toVal: unknown,
  ): boolean {
    if (!Array.isArray(initVal) || !Array.isArray(fromVal) || !Array.isArray(toVal)) {
      return false;
    }
    if (prop === 'rotation') {
      if (initVal.length < 4 || fromVal.length < 4 || toVal.length < 4) return false;
      const normQ = (q: unknown[]): [number, number, number, number] | null => {
        const [x, y, z, w] = q;
        if (
          typeof x !== 'number' ||
          typeof y !== 'number' ||
          typeof z !== 'number' ||
          typeof w !== 'number' ||
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          !Number.isFinite(z) ||
          !Number.isFinite(w)
        ) {
          return null;
        }
        const len = Math.hypot(x, y, z, w);
        if (!Number.isFinite(len) || len < 1e-8) return null;
        return [x / len, y / len, z / len, w / len];
      };
      const qi = normQ(initVal);
      const qf = normQ(fromVal);
      const qt = normQ(toVal);
      if (!qi || !qf || !qt) return false;
      // Geodesic half-angle distance in radians (handles q vs -q double-cover & tiny angles).
      const dotF = Math.min(
        1,
        Math.abs(qi[0] * qf[0] + qi[1] * qf[1] + qi[2] * qf[2] + qi[3] * qf[3]),
      );
      const dotT = Math.min(
        1,
        Math.abs(qi[0] * qt[0] + qi[1] * qt[1] + qi[2] * qt[2] + qi[3] * qt[3]),
      );
      return Math.acos(dotT) < Math.acos(dotF) - 1e-4;
    }
    if (initVal.length < 3 || fromVal.length < 3 || toVal.length < 3) return false;
    const isVec3 = (v: unknown[]): v is number[] =>
      typeof v[0] === 'number' &&
      typeof v[1] === 'number' &&
      typeof v[2] === 'number' &&
      Number.isFinite(v[0]) &&
      Number.isFinite(v[1]) &&
      Number.isFinite(v[2]);
    if (!isVec3(initVal) || !isVec3(fromVal) || !isVec3(toVal)) return false;
    const distFrom = Math.hypot(
      initVal[0] - fromVal[0],
      initVal[1] - fromVal[1],
      initVal[2] - fromVal[2],
    );
    const distTo = Math.hypot(
      initVal[0] - toVal[0],
      initVal[1] - toVal[1],
      initVal[2] - toVal[2],
    );
    if (!Number.isFinite(distFrom) || !Number.isFinite(distTo)) return false;
    return distTo < distFrom - 1e-5 * Math.max(1e-3, distFrom);
  }

  for (let nodeIdx = 0; nodeIdx < gltfNodes.length; nodeIdx++) {
    const gNode = gltfNodes[nodeIdx];
    const inter = gNode?.extras?.interactivity;
    if (!inter || typeof inter !== 'object') continue;

    const matIdx =
      (typeof gNode.mesh === 'number'
        ? gltfMeshes[gNode.mesh]?.primitives?.[0]?.material
        : 0) ?? 0;

    // tslint:disable-next-line:no-any
    const compileChain = (input: any): number | null => {
      const list = Array.isArray(input) ? input : [input];
      const entries: number[] = [];

      for (let aIdx = 0; aIdx < list.length; aIdx++) {
        const act = list[aIdx];
        if (!act || typeof act !== 'object') continue;
        const kind = act.action || 'interpolate';
        const dur = typeof act.duration === 'number' ? act.duration : 0.35;

        if (kind === 'toggleTransform') {
          const prop =
            act.property === 'rotation' || act.property === 'scale'
              ? act.property
              : 'translation';
          // `target` toggles another node (e.g. a bifold follower panel).
          const tIdx = toggleTargetOf(act, nodeIdx);
          if (tIdx === null) continue;
          const tNode = gltfNodes[tIdx];
          const def =
            prop === 'rotation'
              ? tNode.rotation || [0, 0, 0, 1]
              : prop === 'scale'
                ? tNode.scale || [1, 1, 1]
                : tNode.translation || [0, 0, 0];
          const ptr = `/nodes/${tIdx}/${prop}`;
          const toVal = Array.isArray(act.to) ? act.to : def;
          const fromVal = Array.isArray(act.from) ? act.from : def;
          const toggleKey = `${tIdx}:${prop}:${JSON.stringify(fromVal)}:${JSON.stringify(toVal)}`;
          let varIdx = toggleVarMap.get(toggleKey);
          if (varIdx === undefined) {
            const initActive = isCloserToToVal(prop, def, fromVal, toVal);
            varIdx = addVar(`__toggle_${nodeIdx}_${aIdx}`, 'bool', initActive);
            toggleVarMap.set(toggleKey, varIdx);
          }
          const getIdx = addNode('variable/get', {
            configuration: {variable: varIdx},
          });
          const notIdx = addNode('math/not', {values: {a: link(getIdx)}});
          const setIdx = addNode('variable/set', {
            configuration: {variable: varIdx},
            values: {value: link(notIdx)},
          });
          // Zero-duration toggles are instant `pointer/set`s (exactly what an
          // instant Three.js mutation does), never a degenerate tween.
          const toIdx =
            dur > 0
              ? addNode('pointer/interpolate', {
                  configuration: {pointer: ptr},
                  values: {
                    value: {value: toVal},
                    duration: {value: dur},
                  },
                })
              : addNode('pointer/set', {
                  configuration: {pointer: ptr},
                  values: {value: {value: toVal}},
                });
          const fromIdx =
            dur > 0
              ? addNode('pointer/interpolate', {
                  configuration: {pointer: ptr},
                  values: {
                    value: {value: fromVal},
                    duration: {value: dur},
                  },
                })
              : addNode('pointer/set', {
                  configuration: {pointer: ptr},
                  values: {value: {value: fromVal}},
                });
          graphNodes[setIdx].flows = {
            out: {
              node: addNode('flow/branch', {
                values: {condition: link(getIdx)},
                flows: {true: {node: toIdx}, false: {node: fromIdx}},
              }),
            },
          };
          entries.push(setIdx);
        } else if (kind === 'interpolate') {
          const toVal = act.to ?? act.value;
          if (toVal === undefined) continue;
          // tslint:disable-next-line:no-any
          const values: Record<string, any> = {
            value: {value: toVal},
            duration: {value: dur},
          };
          if (act.from !== undefined) values.from = {value: act.from};
          if (!(dur > 0)) {
            entries.push(
              addNode('pointer/set', {
                configuration: {
                  pointer:
                    typeof act.pointer === 'string'
                      ? act.pointer
                      : resolvePtr(targetOf(act, nodeIdx), matOf(targetOf(act, nodeIdx)), act.property),
                },
                values: {value: {value: toVal}},
              }),
            );
            continue;
          }
          entries.push(
            addNode('pointer/interpolate', {
              configuration: {
                pointer:
                  typeof act.pointer === 'string'
                    ? act.pointer
                    : resolvePtr(targetOf(act, nodeIdx), matOf(targetOf(act, nodeIdx)), act.property),
              },
              values,
            }),
          );
        } else if (kind === 'setProperty') {
          if (act.value === undefined) continue;
          entries.push(
            addNode('pointer/set', {
              configuration: {
                pointer:
                  typeof act.pointer === 'string'
                    ? act.pointer
                    : resolvePtr(targetOf(act, nodeIdx), matOf(targetOf(act, nodeIdx)), act.property),
              },
              values: {value: {value: act.value}},
            }),
          );
        } else if (kind === 'toggleVisibility') {
          const tNode =
            targetOf(act, nodeIdx);
          const initVis =
            gltfNodes[tNode]?.extensions?.KHR_node_visibility?.visible !== false;
          const varIdx = addVar(`__vis_${tNode}_${aIdx}`, 'bool', initVis);
          const getIdx = addNode('variable/get', {configuration: {variable: varIdx}});
          const notIdx = addNode('math/not', {values: {a: link(getIdx)}});
          const setVarIdx = addNode('variable/set', {
            configuration: {variable: varIdx},
            values: {value: link(notIdx)},
          });
          graphNodes[setVarIdx].flows = {
            out: {
              node: addNode('pointer/set', {
                configuration: {
                  pointer: `/nodes/${tNode}/extensions/KHR_node_visibility/visible`,
                },
                values: {value: link(getIdx)},
              }),
            },
          };
          entries.push(setVarIdx);
        } else if (
          kind === 'cycleMaterialColor' &&
          Array.isArray(act.colors) &&
          act.colors.length > 0
        ) {
          const cDur = typeof act.duration === 'number' ? act.duration : 0.25;
          const tMatIdx =
            typeof act.materialIndex === 'number' &&
            Number.isInteger(act.materialIndex) &&
            act.materialIndex >= 0
              ? act.materialIndex
              : matOf(targetOf(act, nodeIdx));
          const ptr = `/materials/${Math.max(0, tMatIdx)}/pbrMetallicRoughness/baseColorFactor`;
          const varIdx = addVar(`__color_idx_${nodeIdx}_${aIdx}`, 'int', 0);
          const getIdx = addNode('variable/get', {configuration: {variable: varIdx}});
          const addIdx = addNode('math/add', {
            values: {a: link(getIdx), b: {value: 1}},
          });
          const remIdx = addNode('math/rem', {
            values: {a: link(addIdx), b: {value: act.colors.length}},
          });
          const setIdx = addNode('variable/set', {
            configuration: {variable: varIdx},
            values: {value: link(remIdx)},
          });
          const flows: Record<string, {node: number}> = {};
          for (let cIdx = 0; cIdx < act.colors.length; cIdx++) {
            const c = act.colors[cIdx];
            const rgba =
              Array.isArray(c) && c.length >= 3
                ? [c[0], c[1], c[2], c[3] ?? 1]
                : [1, 1, 1, 1];
            flows[String(cIdx)] = {
              node:
                cDur > 0
                  ? addNode('pointer/interpolate', {
                      configuration: {pointer: ptr},
                      values: {value: {value: rgba}, duration: {value: cDur}},
                    })
                  : addNode('pointer/set', {
                      configuration: {pointer: ptr},
                      values: {value: {value: rgba}},
                    }),
            };
          }
          graphNodes[setIdx].flows = {
            out: {
              node: addNode('flow/switch', {
                values: {selection: link(getIdx)},
                flows,
              }),
            },
          };
          entries.push(setIdx);
        } else if (
          kind === 'cycleStates' &&
          Array.isArray(act.states) &&
          act.states.length >= 2
        ) {
          const sDur = typeof act.duration === 'number' ? act.duration : 0.35;
          const varIdx = addVar(`__state_idx_${nodeIdx}_${aIdx}`, 'int', 0);
          const getIdx = addNode('variable/get', {configuration: {variable: varIdx}});
          const addIdx = addNode('math/add', {
            values: {a: link(getIdx), b: {value: 1}},
          });
          const remIdx = addNode('math/rem', {
            values: {a: link(addIdx), b: {value: act.states.length}},
          });
          const setIdx = addNode('variable/set', {
            configuration: {variable: varIdx},
            values: {value: link(remIdx)},
          });
          const flows: Record<string, {node: number}> = {};
          for (let sIdx = 0; sIdx < act.states.length; sIdx++) {
            const ops = Array.isArray(act.states[sIdx]) ? act.states[sIdx] : [];
            const opNodes: number[] = [];
            for (const op of ops) {
              if (!op || typeof op !== 'object') continue;
              const ptr =
                typeof op.pointer === 'string' && op.pointer
                  ? op.pointer
                  : resolvePtr(
                      targetOf(op, nodeIdx),
                      matOf(targetOf(op, nodeIdx)),
                      op.property,
                    );
              if (op.value === undefined) continue;
              const opDur =
                typeof op.duration === 'number' ? op.duration : sDur;
              const useInterp =
                op.interpolate !== false &&
                typeof op.value !== 'boolean' &&
                opDur > 0;
              opNodes.push(
                useInterp
                  ? addNode('pointer/interpolate', {
                      configuration: {pointer: ptr},
                      values: {value: {value: op.value}, duration: {value: opDur}},
                    })
                  : addNode('pointer/set', {
                      configuration: {pointer: ptr},
                      values: {value: {value: op.value}},
                    }),
              );
            }
            if (opNodes.length === 1) {
              flows[String(sIdx)] = {node: opNodes[0]!};
            } else if (opNodes.length > 1) {
              const seqFlows: Record<string, {node: number}> = {};
              opNodes.forEach((n, i) => {
                seqFlows[String(i)] = {node: n};
              });
              flows[String(sIdx)] = {node: addNode('flow/sequence', {flows: seqFlows})};
            }
          }
          if (Object.keys(flows).length > 0) {
            graphNodes[setIdx].flows = {
              out: {
                node: addNode('flow/switch', {
                  values: {selection: link(getIdx)},
                  flows,
                }),
              },
            };
            entries.push(setIdx);
          }
        } else if (kind === 'playAnimation') {
          const playCfg: Record<string, unknown> = {
            animation: act.animation ?? act.clip ?? act.clipName ?? 0,
          };
          if (act.clamp === true) playCfg.clamp = true;
          if (
            typeof act.duration === 'number' &&
            Number.isFinite(act.duration) &&
            act.duration > 0
          ) {
            playCfg.duration = act.duration;
          }
          if (typeof act.easing === 'string' && act.easing) {
            playCfg.easing = act.easing;
          }
          const speedVal =
            typeof act.speed === 'number' && Number.isFinite(act.speed)
              ? act.speed
              : undefined;
          entries.push(
            addNode('animation/start', {
              configuration: playCfg,
              ...(speedVal !== undefined
                ? {values: {speed: {value: speedVal}}}
                : {}),
            }),
          );
        } else if (kind === 'toggleAnimation') {
          const animRef = act.animation ?? act.clip ?? act.clipName ?? 0;
          const speedMag =
            typeof act.speed === 'number' &&
            Number.isFinite(act.speed) &&
            Math.abs(act.speed) > 1e-6
              ? Math.abs(act.speed)
              : 1;
          const durOpt =
            typeof act.duration === 'number' &&
            Number.isFinite(act.duration) &&
            act.duration > 0
              ? act.duration
              : undefined;
          const easeOpt =
            typeof act.easing === 'string' && act.easing
              ? act.easing
              : undefined;
          const baseCfg: Record<string, unknown> = {
            animation: animRef,
            clamp: true,
            ...(durOpt !== undefined ? {duration: durOpt} : {}),
            ...(easeOpt !== undefined ? {easing: easeOpt} : {}),
          };
          const animToggleKey = `anim:${String(animRef)}`;
          let varIdx = toggleVarMap.get(animToggleKey);
          if (varIdx === undefined) {
            varIdx = addVar(`__anim_tog_${nodeIdx}_${aIdx}`, 'bool', false);
            toggleVarMap.set(animToggleKey, varIdx);
          }
          const getIdx = addNode('variable/get', {
            configuration: {variable: varIdx},
          });
          const notIdx = addNode('math/not', {values: {a: link(getIdx)}});
          const fwdIdx = addNode('animation/start', {
            configuration: act.stopOnToggle ? {animation: animRef} : {...baseCfg},
            values: {speed: {value: speedMag}},
          });
          const revIdx = act.stopOnToggle
            ? addNode('animation/stop')
            : addNode('animation/start', {
                configuration: {...baseCfg},
                values: {speed: {value: -speedMag}},
              });
          const setIdx = addNode('variable/set', {
            configuration: {variable: varIdx},
            values: {value: link(notIdx)},
          });
          graphNodes[setIdx].flows = {
            out: {
              node: addNode('flow/branch', {
                values: {condition: link(getIdx)},
                flows: {true: {node: fwdIdx}, false: {node: revIdx}},
              }),
            },
          };
          entries.push(setIdx);
        } else if (kind === 'stopAnimation') {
          entries.push(addNode('animation/stop'));
        } else if (kind === 'sendEvent') {
          // tslint:disable-next-line:no-any
          const values: Record<string, any> = {};
          for (const [k, v] of Object.entries(act.values || {})) {
            values[k] = {value: v};
          }
          entries.push(
            addNode('event/send', {
              configuration: {
                event: ensureEvent(String(act.event ?? act.id ?? 'custom')),
              },
              values,
            }),
          );
        }
      }

      if (!entries.length) return null;
      if (entries.length === 1) return entries[0];
      const flows: Record<string, {node: number}> = {};
      entries.forEach((n, i) => {
        flows[String(i)] = {node: n};
      });
      return addNode('flow/sequence', {flows});
    };

    const bindTrigger = (op: string, actions: unknown, cfg?: Record<string, unknown>) => {
      const target = compileChain(actions);
      if (target !== null) {
        addNode(op, {
          ...(cfg ? {configuration: cfg} : {}),
          flows: {out: {node: target}},
        });
      }
    };

    if (inter.onSelect) bindTrigger('pointer/onSelect', inter.onSelect, {nodeIndex: nodeIdx});
    if (inter.onHoverIn) bindTrigger('pointer/onHoverIn', inter.onHoverIn, {nodeIndex: nodeIdx});
    if (inter.onHoverOut) bindTrigger('pointer/onHoverOut', inter.onHoverOut, {nodeIndex: nodeIdx});
    if (inter.onStart) bindTrigger('event/onStart', inter.onStart);
    if (inter.onReceive && typeof inter.onReceive === 'object') {
      for (const [evName, actions] of Object.entries(inter.onReceive)) {
        bindTrigger('event/receive', actions, {event: ensureEvent(evName)});
      }
    }
  }

  return graphNodes.length
    ? {graphs: [{declarations, nodes: graphNodes, variables, events}], graph: 0}
    : null;
}
