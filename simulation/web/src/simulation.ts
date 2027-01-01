/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * The simulation core (`simulation/core`) on the web, as WebAssembly. **Experimental.**
 *
 * It has no DOM dependencies, so it also runs in a worker and in Node.
 */

/** Version of the functions and buffer layout this file is written for. */
const API_VERSION = 1;
const HEADER = 32;
const ENTITY = 12;
const EVENT = 8;
const MAX_EVENTS = 256;
const POSE = 12;
const MAX_COMMANDS = 256;
const COMMAND = 8;

interface Exports {
  memory: WebAssembly.Memory;
  three_live_sim_version(): number;
  three_live_sim_alloc(bytes: number): number;
  three_live_sim_free(at: number, bytes: number): void;
  three_live_sim_create(json: number, length: number, message: number, room: number): bigint;
  three_live_sim_buffer_len(handle: bigint): number;
  three_live_sim_advance(handle: bigint, seconds: number, most: number): number;
  three_live_sim_tick(handle: bigint, data: number, length: number): number;
  three_live_sim_pose(handle: bigint, out: number, length: number): number;
  three_live_sim_reset(handle: bigint, data: number, length: number): number;
  three_live_sim_save(handle: bigint): number;
  three_live_sim_restore(handle: bigint, data: number, length: number): number;
  three_live_sim_random(handle: bigint): number;
  three_live_sim_math(f: number, a: number, b: number): number;
  three_live_sim_inspect(handle: bigint, request: number, length: number, out: number, room: number): number;
  three_live_sim_dispose(handle: bigint): number;
}

/** What {@link Simulation.control} does. */
export const enum SimulationAction {
  Reset = 0,
  Save = 1,
  Restore = 2,
  Dispose = 3,
}

interface Session {
  handle: bigint;
  /** Address and number of doubles of the shared buffer. */
  data: number;
  length: number;
  capacity: number;
  poses: number;
}

/**
 * Runs scenes. The methods match the functions that scripts get on Android and iOS
 * (`simulation/core/src/kernels.rs`), so the same script can use either.
 */
export class Simulation {
  private readonly sessions = new Map<number, Session>();

  private constructor(private readonly core: Exports) {}

  /** Starts the core from `three_live_sim.wasm`, or its bytes. */
  static async load(source: BufferSource | WebAssembly.Module | Response | Promise<Response>): Promise<Simulation> {
    let instance: WebAssembly.Instance;
    if (source instanceof WebAssembly.Module) {
      instance = await WebAssembly.instantiate(source, {});
    } else {
      const given = await source;
      const bytes = given instanceof ArrayBuffer || ArrayBuffer.isView(given) ? given : await given.arrayBuffer();
      instance = (await WebAssembly.instantiate(bytes as BufferSource, {})).instance;
    }
    const core = instance.exports as unknown as Exports;
    const version = core.three_live_sim_version();
    if (version !== API_VERSION) {
      throw new Error(`three_live_sim.wasm is version ${version}, but this code needs ${API_VERSION}`);
    }
    return new Simulation(core);
  }

  /** Creates a scene from JSON (`simulation/core/src/scene.rs`). */
  create(json: string): {handle: number} | {error: string} {
    const room = 1024;
    const message = this.core.three_live_sim_alloc(room);
    try {
      const handle = this.withText(json, (at, length) => this.core.three_live_sim_create(at, length, message, room));
      if (handle <= 0n) {
        const text = this.bytes(message, room);
        const end = text.indexOf(0);
        return {error: new TextDecoder().decode(text.slice(0, end < 0 ? room : end)) || `error ${handle}`};
      }
      const length = this.core.three_live_sim_buffer_len(handle);
      const capacity = (length - HEADER - MAX_EVENTS * EVENT - MAX_COMMANDS * COMMAND) / ENTITY;
      const data = this.core.three_live_sim_alloc(length * 8);
      this.doubles(data, length).fill(0);
      const poses = this.core.three_live_sim_alloc(capacity * POSE * 4);
      // Handles stay far below 2^53 in practice: a slot would have to be reused two million times.
      const key = Number(handle);
      this.sessions.set(key, {handle, data, length, capacity, poses});
      return {handle: key};
    } finally {
      this.core.three_live_sim_free(message, room);
    }
  }

  /** Adds real time in seconds and returns how many ticks to run now, at most `most`. */
  advance(handle: number, seconds: number, most: number): number {
    return this.check(this.core.three_live_sim_advance(this.session(handle).handle, seconds, most));
  }

  /**
   * Runs one tick. `request` is the input (move x, move z, jump), the number of commands, and the
   * commands. Returns the header, one record per slot in use, and the events, without gaps.
   */
  tick(handle: number, request: Float64Array): Float64Array {
    const s = this.session(handle);
    const commands = request.subarray(4);
    if (commands.length > MAX_COMMANDS * COMMAND) throw new Error('simulation: too many commands');
    const before = this.doubles(s.data, s.length);
    before.set(request.subarray(0, 4));
    before.set(commands, s.length - MAX_COMMANDS * COMMAND);
    this.check(this.core.three_live_sim_tick(s.handle, s.data, s.length));
    // Looked up again, because memory may have grown and moved.
    const data = this.doubles(s.data, s.length);
    const entities = HEADER + data[17] * ENTITY;
    const events = HEADER + s.capacity * ENTITY;
    const out = new Float64Array(entities + data[18] * EVENT);
    out.set(data.subarray(0, entities));
    out.set(data.subarray(events, events + data[18] * EVENT), entities);
    return out;
  }

  /** Where to draw each slot now: 12 floats each (`three_live_sim_pose`). */
  pose(handle: number): Float32Array {
    const s = this.session(handle);
    const slots = this.check(this.core.three_live_sim_pose(s.handle, s.poses, s.capacity * POSE));
    return new Float32Array(this.core.memory.buffer, s.poses, slots * POSE).slice();
  }

  /**
   * Packs what is needed to draw one frame into one block: the version, the bytes of text and the
   * number of pose floats as `u32`, then the camera and the poses as `f32`, then the text.
   */
  frame(handle: number, camera: Float64Array, text: string): Uint8Array {
    const poses = this.pose(handle);
    const extra = new TextEncoder().encode(text);
    const out = new ArrayBuffer(12 + (camera.length + poses.length) * 4 + extra.length);
    new Uint32Array(out, 0, 3).set([API_VERSION, extra.length, poses.length]);
    const numbers = new Float32Array(out, 12, camera.length + poses.length);
    numbers.set(camera);
    numbers.set(poses, camera.length);
    const block = new Uint8Array(out);
    block.set(extra, out.byteLength - extra.length);
    return block;
  }

  control(handle: number, action: SimulationAction): number {
    const s = this.session(handle);
    switch (action) {
      case SimulationAction.Reset:
        return this.check(this.core.three_live_sim_reset(s.handle, s.data, s.length));
      case SimulationAction.Save:
        return this.check(this.core.three_live_sim_save(s.handle));
      case SimulationAction.Restore:
        return this.check(this.core.three_live_sim_restore(s.handle, s.data, s.length));
      case SimulationAction.Dispose:
        this.sessions.delete(handle);
        this.core.three_live_sim_free(s.data, s.length * 8);
        this.core.three_live_sim_free(s.poses, s.capacity * POSE * 4);
        return this.check(this.core.three_live_sim_dispose(s.handle));
      default:
        throw new Error('simulation: unknown action');
    }
  }

  /** The scene's next random numbers. */
  random(handle: number, count: number): Float64Array {
    const s = this.session(handle);
    return Float64Array.from({length: count}, () => this.core.three_live_sim_random(s.handle));
  }

  /** Math functions with the same results on every platform. */
  math(f: number, a: number, b: number): number {
    return this.core.three_live_sim_math(f, a, b);
  }

  /** Answers a question about the scene (`three_live_sim_inspect`). */
  inspect(handle: number, request: {get: string; target?: string}): any {
    const s = this.session(handle);
    return this.withText(JSON.stringify(request), (at, length) => {
      for (let room = 4096; ; ) {
        const allocated = room;
        const out = this.core.three_live_sim_alloc(allocated);
        try {
          const needed = this.check(this.core.three_live_sim_inspect(s.handle, at, length, out, allocated));
          if (needed <= allocated) return JSON.parse(new TextDecoder().decode(this.bytes(out, needed).slice()));
          room = needed;
        } finally {
          this.core.three_live_sim_free(out, allocated);
        }
      }
    });
  }

  private session(handle: number): Session {
    const session = this.sessions.get(handle);
    if (!session) throw new Error('simulation: this scene has been disposed');
    return session;
  }

  private check(status: number): number {
    if (status < 0) throw new Error(`simulation: failed with code ${status}`);
    return status;
  }

  private bytes(at: number, length: number): Uint8Array {
    return new Uint8Array(this.core.memory.buffer, at, length);
  }

  private doubles(at: number, length: number): Float64Array {
    return new Float64Array(this.core.memory.buffer, at, length);
  }

  private withText<T>(text: string, use: (at: number, length: number) => T): T {
    const bytes = new TextEncoder().encode(text);
    const at = this.core.three_live_sim_alloc(bytes.length);
    try {
      this.bytes(at, bytes.length).set(bytes);
      return use(at, bytes.length);
    } finally {
      this.core.three_live_sim_free(at, bytes.length);
    }
  }
}
