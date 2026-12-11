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
 * @fileoverview Page-wide LRU WebGL context budget manager for `<three-live>`.
 *
 * Browsers typically enforce a hard cap of ~16 simultaneous WebGL contexts per
 * tab before silently evicting the oldest ones. Rather than forcing every
 * single-viewer page through a shared 2D canvas blit (which breaks WebXR,
 * Gaussian Splatting, and `three-gpu-pathtracer`), `<three-live>` keeps direct
 * WebGL2 rendering for 1..N viewers and transparently snapshots + releases
 * offscreen LRU contexts once active contexts exceed `maxActiveWebGLContexts`
 * (default 8), automatically rehydrating them when scrolled back into view.
 */

import {getSharedRegistry} from './plugin';

export interface WebGLContextClient {
  isInViewport(): boolean;
  isProtectedFromEviction(): boolean;
  evictWebGLContext(): void;
}

export const DEFAULT_MAX_ACTIVE_WEBGL_CONTEXTS = 8;

export class WebGLContextBudgetManager {
  private maxActive = DEFAULT_MAX_ACTIVE_WEBGL_CONTEXTS;
  private active = new Map<WebGLContextClient, number>();
  private seq = 0;

  public get activeCount(): number {
    return this.active.size;
  }

  public getMaxActive(): number {
    return this.maxActive;
  }

  public setMaxActive(limit: number): void {
    const normalized =
      typeof limit === 'number' && Number.isFinite(limit)
        ? Math.max(1, Math.floor(limit))
        : DEFAULT_MAX_ACTIVE_WEBGL_CONTEXTS;
    this.maxActive = normalized;
    this.trimToBudget();
  }

  public has(client: WebGLContextClient): boolean {
    return this.active.has(client);
  }

  public touch(client: WebGLContextClient): void {
    if (this.active.has(client)) {
      this.active.set(client, ++this.seq);
    }
  }

  /**
   * Reserves an active WebGL context slot for `client`, evicting the
   * least-recently-used offscreen (or, if all are visible, oldest unprotected)
   * client whenever `activeCount >= maxActive`.
   */
  public acquire(client: WebGLContextClient): {evicted: number} {
    if (this.active.has(client)) {
      this.active.set(client, ++this.seq);
      return {evicted: 0};
    }
    let evicted = 0;
    while (this.active.size >= this.maxActive) {
      const victim = this.pickEvictionVictim(client);
      if (!victim) break;
      this.active.delete(victim);
      evicted++;
      try {
        victim.evictWebGLContext();
      } catch {
        // Never allow a misbehaving victim teardown to block a new viewer.
      }
    }
    this.active.set(client, ++this.seq);
    return {evicted};
  }

  public release(client: WebGLContextClient): void {
    this.active.delete(client);
  }

  public reset(): void {
    this.active.clear();
    this.seq = 0;
    this.maxActive = DEFAULT_MAX_ACTIVE_WEBGL_CONTEXTS;
  }

  private trimToBudget(): void {
    while (this.active.size > this.maxActive) {
      const victim = this.pickEvictionVictim(null);
      if (!victim) break;
      this.active.delete(victim);
      try {
        victim.evictWebGLContext();
      } catch {
        // Ignore teardown errors during budget trim.
      }
    }
  }

  private pickEvictionVictim(
    exclude: WebGLContextClient | null,
  ): WebGLContextClient | null {
    let bestOffscreen: WebGLContextClient | null = null;
    let bestOffscreenSeq = Infinity;
    let bestAny: WebGLContextClient | null = null;
    let bestAnySeq = Infinity;

    for (const [client, lastUsed] of this.active.entries()) {
      if (client === exclude) continue;
      if (client.isProtectedFromEviction()) continue;
      if (!client.isInViewport()) {
        if (lastUsed < bestOffscreenSeq) {
          bestOffscreenSeq = lastUsed;
          bestOffscreen = client;
        }
      }
      if (lastUsed < bestAnySeq) {
        bestAnySeq = lastUsed;
        bestAny = client;
      }
    }
    return bestOffscreen ?? bestAny;
  }
}

export function getWebGLContextBudgetManager(): WebGLContextBudgetManager {
  const reg = getSharedRegistry();
  if (!reg.webglContextBudget) {
    reg.webglContextBudget = new WebGLContextBudgetManager();
  }
  return reg.webglContextBudget as WebGLContextBudgetManager;
}
