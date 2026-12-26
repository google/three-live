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
 * @fileoverview Native `three/tsl` `NodeMaterial` implementations for
 * `StudioContactShadow`, `ThreePostProcessingController` (silhouette outline +
 * transparent-safe Dual-Kawase bloom), and `PlanarMirrorControllerCore`
 * (off-axis Kooima/oblique planar reflection mirrors) on `WebGPURenderer`.
 *
 * Strictly imported ONLY by `webgpu-viewer.ts` (`three-live-webgpu.min.js`) and
 * `three_webgpu_*_test.ts` so `three-live-viewer.min.js` and Google3 `r161`
 * builds pay zero bytes for `three/tsl`.
 */

// @ts-ignore Provided via `three-webgpu.ts` in `three-live-webgpu` builds.
import {
  AddEquation,
  BackSide,
  BasicLightMapNode,
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  DataTexture,
  DoubleSide,
  FrontSide,
  IrradianceNode,
  LessEqualDepth,
  Matrix4,
  Mesh,
  MeshBasicNodeMaterial,
  NoBlending,
  NoToneMapping,
  NodeMaterial,
  NodeMaterialObserver,
  OneFactor,
  OneMinusSrcAlphaFactor,
  OrthographicCamera,
  RenderObjectRefreshType,
  RenderTarget,
  RGBAFormat,
  Scene,
  SRGBColorSpace,
  Texture,
  Vector2,
  Vector3,
  Vector4,
} from 'three';
// @ts-ignore Provided via `three/tsl` alias in `three-live-webgpu` builds.
import * as TSL from 'three/tsl';
import {getElectricLightMapState} from './lightmap-shadows';
import {
  getSharedRegistry,
  type WebGPUBloomMaterials,
  WebGPUContactShadowMaterials,
  WebGPUNodeShaderProvider,
  WebGPUOutlineMaterialHandle,
  WebGPUPlanarMirrorFallbackHandle,
  WebGPUPlanarMirrorMaterialHandle,
} from './plugin';

// ---------------------------------------------------------------------------
// 1. Baked Studio Contact Shadows (TSL NodeMaterials)
// ---------------------------------------------------------------------------

function makeBlurMaterial(sourceTex: Texture): {
  // tslint:disable-next-line:no-any NodeMaterial from three/webgpu
  mat: any;
  // tslint:disable-next-line:no-any TSL uniform node
  dirUniform: any;
} {
  const dirUniform = TSL.uniform(new Vector2(1 / 256, 0));
  const vUv = TSL.uv();
  const s0 = TSL.texture(sourceTex, vUv).mul(0.227027027);
  const o1 = dirUniform.mul(1.3846153846);
  const o2 = dirUniform.mul(3.2307692308);
  const sum = s0
    .add(TSL.texture(sourceTex, vUv.add(o1)).mul(0.3162162162))
    .add(TSL.texture(sourceTex, vUv.sub(o1)).mul(0.3162162162))
    .add(TSL.texture(sourceTex, vUv.add(o2)).mul(0.0702702703))
    .add(TSL.texture(sourceTex, vUv.sub(o2)).mul(0.0702702703));

  const mat = new MeshBasicNodeMaterial();
  mat.fragmentNode = sum;
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.blending = NoBlending;
  mat.toneMapped = false;
  return {mat, dirUniform};
}

function createContactShadowMaterials(
  rtATexture: unknown,
  rtBTexture: unknown,
  initialOpacity: number,
): WebGPUContactShadowMaterials {
  // Orthographic height-attenuated depth override material.
  // `viewZToOrthographicDepth` maps `-near -> 0.0` (floor) and `-far -> 1.0`
  // consistently across both WebGPU ([0, 1] NDC) and WebGLBackend ([-1, 1] NDC).
  const orthoDepth = TSL.viewZToOrthographicDepth(
    TSL.positionView.z,
    TSL.cameraNear,
    TSL.cameraFar,
  );
  const contact = TSL.clamp(TSL.float(1.0).sub(orthoDepth), 0.0, 1.0);
  const depthAlpha = TSL.pow(contact, 1.35);
  const depthMat = new MeshBasicNodeMaterial();
  depthMat.fragmentNode = TSL.vec4(0.0, 0.0, 0.0, depthAlpha);
  depthMat.side = DoubleSide;
  depthMat.depthTest = true;
  depthMat.depthWrite = true;
  depthMat.toneMapped = false;

  // Dedicated per-pass blur materials (2 passes x H/V) so each render pass owns
  // its own uniform buffer and fixed TextureNode binding without aliasing.
  const blurH0 = makeBlurMaterial(rtATexture as Texture);
  const blurV0 = makeBlurMaterial(rtBTexture as Texture);
  const blurH1 = makeBlurMaterial(rtATexture as Texture);
  const blurV1 = makeBlurMaterial(rtBTexture as Texture);

  // Shadow catcher plane with smooth radial edge fade.
  const opacityUniform = TSL.uniform(initialOpacity);
  const vUv = TSL.uv();
  const sampleUv = TSL.vec2(vUv.x, TSL.float(1.0).sub(vUv.y));
  const shadowAlpha = TSL.texture(rtATexture as Texture, sampleUv).a;
  const edge = TSL.abs(vUv.sub(0.5));
  const fade = TSL.float(1.0).sub(
    TSL.smoothstep(0.36, 0.495, TSL.max(edge.x, edge.y)),
  );
  const outAlpha = TSL.clamp(
    shadowAlpha.mul(fade).mul(opacityUniform),
    0.0,
    0.92,
  );
  const catcherMat = new MeshBasicNodeMaterial();
  catcherMat.colorNode = TSL.vec3(0.0, 0.0, 0.0);
  catcherMat.opacityNode = outAlpha;
  catcherMat.transparent = true;
  catcherMat.alphaTest = 0.002;
  catcherMat.depthTest = true;
  catcherMat.depthWrite = false;
  catcherMat.side = FrontSide;
  catcherMat.toneMapped = false;

  return {
    depthMat,
    blurMatsH: [blurH0.mat, blurH1.mat],
    blurMatsV: [blurV0.mat, blurV1.mat],
    catcherMat,
    setBlurStep(passIndex: number, step: number) {
      const h = passIndex === 0 ? blurH0 : blurH1;
      const v = passIndex === 0 ? blurV0 : blurV1;
      (h.dirUniform.value as Vector2).set(step, 0);
      (v.dirUniform.value as Vector2).set(0, step);
    },
    setCatcherOpacity(opacity: number) {
      opacityUniform.value = opacity;
    },
    dispose() {
      depthMat.dispose();
      blurH0.mat.dispose();
      blurV0.mat.dispose();
      blurH1.mat.dispose();
      blurV1.mat.dispose();
      catcherMat.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// 2. Inverted-Hull Silhouette Selection & Trait Outlines (TSL NodeMaterial)
// ---------------------------------------------------------------------------

function createOutlineMaterial(
  vpW: number,
  vpH: number,
  thickness: number,
): WebGPUOutlineMaterialHandle {
  const viewportUniform = TSL.uniform(new Vector2(vpW, vpH));
  const thicknessUniform = TSL.uniform(thickness);
  const colorUniform = TSL.uniform(new Vector4(0.22, 0.74, 0.97, 1.0));

  // Blend geometric normal with radial position vector so sharp-cornered meshes
  // stay watertight when extruded along screen-space normals.
  const vertexNode = TSL.Fn(() => {
    const nLen = TSL.length(TSL.normalLocal);
    const nPart = TSL.select(
      nLen.greaterThan(1e-5),
      TSL.normalLocal.div(TSL.max(nLen, 1e-5)),
      TSL.vec3(0.0, 0.0, 0.0),
    );
    const pLen = TSL.length(TSL.positionLocal);
    const pPart = TSL.select(
      pLen.greaterThan(1e-5),
      TSL.positionLocal.div(TSL.max(pLen, 1e-5)).mul(0.65),
      TSL.vec3(0.0, 0.0, 0.0),
    );
    const rawN = nPart.add(pPart);
    const rLen = TSL.length(rawN);
    const localN = TSL.select(
      rLen.greaterThan(1e-5),
      rawN.div(TSL.max(rLen, 1e-5)),
      TSL.vec3(0.0, 1.0, 0.0),
    );

    const viewPos = TSL.modelViewMatrix.mul(TSL.vec4(TSL.positionLocal, 1.0));
    const clipPos = TSL.cameraProjectionMatrix.mul(viewPos);
    const viewN = TSL.modelViewMatrix.mul(TSL.vec4(localN, 0.0)).xyz;
    const vnLen = TSL.length(viewN);
    const unitViewN = TSL.select(
      vnLen.greaterThan(1e-5),
      viewN.div(TSL.max(vnLen, 1e-5)),
      TSL.vec3(0.0, 1.0, 0.0),
    );
    const clipN = TSL.cameraProjectionMatrix.mul(TSL.vec4(unitViewN, 0.0)).xy;
    const cnLen = TSL.length(clipN);
    const dir = TSL.select(
      cnLen.greaterThan(1e-5),
      clipN.div(TSL.max(cnLen, 1e-5)),
      TSL.vec2(0.0, 0.0),
    );
    const pxOffset = dir
      .mul(thicknessUniform.mul(2.0).div(TSL.max(viewportUniform, TSL.vec2(1.0, 1.0))))
      .mul(clipPos.w);
    return TSL.vec4(
      clipPos.xy.add(pxOffset),
      clipPos.z.add(clipPos.w.mul(1e-4)),
      clipPos.w,
    );
  })();

  const mat = new MeshBasicNodeMaterial();
  mat.vertexNode = vertexNode;
  mat.fragmentNode = colorUniform;
  mat.side = BackSide;
  mat.depthTest = true;
  mat.depthWrite = false;
  mat.depthFunc = LessEqualDepth;
  mat.transparent = false;
  mat.toneMapped = false;

  return {
    material: mat,
    setParams(w, h, thick, r, g, b) {
      (viewportUniform.value as Vector2).set(w, h);
      thicknessUniform.value = thick;
      (colorUniform.value as Vector4).set(r, g, b, 1.0);
    },
  };
}

// ---------------------------------------------------------------------------
// 3. Transparent-Safe Dual-Kawase 3-Mip Bloom (TSL NodeMaterials)
// ---------------------------------------------------------------------------

function makeKawaseDownMaterial(
  sourceTex: Texture,
  initTx: number,
  initTy: number,
  initThreshold: number,
): {
  // tslint:disable-next-line:no-any
  mat: any;
  // tslint:disable-next-line:no-any
  texelUniform: any;
  // tslint:disable-next-line:no-any
  thresholdUniform: any;
} {
  const texelUniform = TSL.uniform(new Vector2(initTx, initTy));
  const thresholdUniform = TSL.uniform(initThreshold);

  // tslint:disable-next-line:no-any
  const prefilter = (c: any) => {
    const br = TSL.max(c.r, TSL.max(c.g, c.b));
    const knee = TSL.max(thresholdUniform.mul(0.5), 1e-4);
    const soft0 = TSL.clamp(br.sub(thresholdUniform).add(knee), 0.0, knee.mul(2.0));
    const soft = soft0.mul(soft0).div(knee.mul(4.0).add(1e-4));
    const contrib = TSL.max(soft, br.sub(thresholdUniform)).div(TSL.max(br, 1e-4));
    return c.mul(TSL.clamp(contrib, 0.0, 1.0));
  };

  const vUv = TSL.uv();
  const h = texelUniform.mul(0.5);
  const c = prefilter(TSL.texture(sourceTex, vUv).rgb)
    .mul(0.5)
    .add(
      prefilter(TSL.texture(sourceTex, vUv.add(TSL.vec2(h.x.negate(), h.y.negate()))).rgb).mul(
        0.125,
      ),
    )
    .add(
      prefilter(TSL.texture(sourceTex, vUv.add(TSL.vec2(h.x, h.y.negate()))).rgb).mul(0.125),
    )
    .add(
      prefilter(TSL.texture(sourceTex, vUv.add(TSL.vec2(h.x.negate(), h.y))).rgb).mul(0.125),
    )
    .add(prefilter(TSL.texture(sourceTex, vUv.add(TSL.vec2(h.x, h.y))).rgb).mul(0.125));

  const mat = new MeshBasicNodeMaterial();
  mat.fragmentNode = TSL.vec4(c, 1.0);
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.blending = NoBlending;
  mat.toneMapped = false;
  return {mat, texelUniform, thresholdUniform};
}

function makeKawaseUpMaterial(
  bloomTex: Texture,
  initTx: number,
  initTy: number,
): {
  // tslint:disable-next-line:no-any
  mat: any;
  // tslint:disable-next-line:no-any
  texelUniform: any;
  // tslint:disable-next-line:no-any
  radiusUniform: any;
  // tslint:disable-next-line:no-any
  strengthUniform: any;
} {
  const texelUniform = TSL.uniform(new Vector2(initTx, initTy));
  const radiusUniform = TSL.uniform(0.5);
  const strengthUniform = TSL.uniform(0.35);

  const vUv = TSL.uv();
  const d = texelUniform.mul(TSL.max(0.25, radiusUniform.mul(2.5)));
  const sum = TSL.texture(bloomTex, vUv.add(TSL.vec2(d.x.mul(-2.0), 0.0))).rgb
    .add(TSL.texture(bloomTex, vUv.add(TSL.vec2(d.x.negate(), d.y))).rgb.mul(2.0))
    .add(TSL.texture(bloomTex, vUv.add(TSL.vec2(0.0, d.y.mul(2.0)))).rgb)
    .add(TSL.texture(bloomTex, vUv.add(TSL.vec2(d.x, d.y))).rgb.mul(2.0))
    .add(TSL.texture(bloomTex, vUv.add(TSL.vec2(d.x.mul(2.0), 0.0))).rgb)
    .add(TSL.texture(bloomTex, vUv.add(TSL.vec2(d.x, d.y.negate()))).rgb.mul(2.0))
    .add(TSL.texture(bloomTex, vUv.add(TSL.vec2(0.0, d.y.mul(-2.0)))).rgb)
    .add(TSL.texture(bloomTex, vUv.add(TSL.vec2(d.x.negate(), d.y.negate()))).rgb.mul(2.0));

  const bloom = sum.div(12.0).mul(strengthUniform);
  const alpha = TSL.clamp(TSL.min(bloom.r, TSL.min(bloom.g, bloom.b)), 0.0, 1.0);

  const mat = new MeshBasicNodeMaterial();
  mat.fragmentNode = TSL.vec4(bloom, alpha);
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.transparent = true;
  mat.blending = CustomBlending;
  mat.blendEquation = AddEquation;
  mat.blendSrc = OneFactor;
  mat.blendDst = OneFactor;
  mat.blendEquationAlpha = AddEquation;
  mat.blendSrcAlpha = OneFactor;
  mat.blendDstAlpha = OneMinusSrcAlphaFactor;
  mat.toneMapped = false;
  return {mat, texelUniform, radiusUniform, strengthUniform};
}

function createBloomMaterials(
  sceneTex: unknown,
  mipTextures: readonly unknown[],
  width: number,
  height: number,
): WebGPUBloomMaterials {
  const downSources = [sceneTex as Texture, mipTextures[0] as Texture, mipTextures[1] as Texture];
  const downs = downSources.map((tex, i) =>
    makeKawaseDownMaterial(tex, 1 / Math.max(1, width >> i), 1 / Math.max(1, height >> i), i === 0 ? 0.8 : 0.0),
  );
  // Up passes: pass 0 = mip2 -> mip1, pass 1 = mip1 -> mip0, pass 2 = mip0 -> screen
  const upSources = [
    mipTextures[2] as Texture,
    mipTextures[1] as Texture,
    mipTextures[0] as Texture,
  ];
  const ups = upSources.map((tex) => makeKawaseUpMaterial(tex, 1 / width, 1 / height));

  return {
    downMats: downs.map((d) => d.mat),
    upMats: ups.map((u) => u.mat),
    setDownParams(mipIndex, tx, ty, threshold) {
      const d = downs[mipIndex];
      if (!d) return;
      (d.texelUniform.value as Vector2).set(tx, ty);
      d.thresholdUniform.value = threshold;
    },
    setUpParams(passIndex, tx, ty, radius, strength) {
      const u = ups[passIndex];
      if (!u) return;
      (u.texelUniform.value as Vector2).set(tx, ty);
      u.radiusUniform.value = radius;
      u.strengthUniform.value = strength;
    },
    dispose() {
      for (const d of downs) d.mat.dispose();
      for (const u of ups) u.mat.dispose();
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Off-Axis Planar Reflection Mirrors (Kooima / Oblique Projective TSL)
// ---------------------------------------------------------------------------

function createPlanarMirrorMaterial(
  initialTexture: unknown,
  side: number,
): WebGPUPlanarMirrorMaterialHandle {
  const baseTex = TSL.texture(initialTexture as Texture).setUpdateMatrix(false);
  const uTexMat = TSL.uniform(new Matrix4());
  const uTint = TSL.uniform(new Color(1, 1, 1));
  const uFallback = TSL.uniform(new Color(0.75, 0.78, 0.82));
  const uWorldNormal = TSL.uniform(new Vector3(0, 0, 1));
  const uRoughness = TSL.uniform(0.04);
  const uDistFade = TSL.uniform(1.0);
  const uTexel = TSL.uniform(new Vector2(1 / 512, 1 / 512));

  // Project world position into reflection texture coordinates using uTextureMatrix
  // (BIAS_MATRIX puts NDC y=+1 at rawUv.y=1; TSL TextureNode uses top-left origin
  // for render targets on WebGPUBackend and auto-flips on WebGLBackend via setupUV).
  const proj = uTexMat.mul(TSL.vec4(TSL.positionWorld, 1.0));
  const validMask = TSL.step(1e-5, proj.w);
  const safeW = TSL.max(proj.w, 1e-5);
  const rawUv = proj.xy.div(safeW);
  const uv = TSL.vec2(rawUv.x, TSL.float(1.0).sub(rawUv.y));

  // Primary sample + uniform-branched 5-tap isotropic roughness blur (skips 4 taps when crisp).
  // Call setUpdateMatrix(false) on each sample() clone (r187 clone() resets updateMatrix=true).
  // tslint:disable-next-line:no-any TSL dynamic node type.
  const tap = (c: any) => baseTex.sample(TSL.clamp(c, 0.001, 0.999)).setUpdateMatrix(false).rgb;
  const refl = tap(uv).toVar();
  const r = uTexel.mul(uRoughness.mul(6.0));
  const blur = refl
    .mul(0.4)
    .add(
      tap(uv.add(TSL.vec2(r.x, r.y)))
        .add(tap(uv.add(TSL.vec2(r.x.negate(), r.y))))
        .add(tap(uv.add(TSL.vec2(r.x, r.y.negate()))))
        .add(tap(uv.add(TSL.vec2(r.x.negate(), r.y.negate()))))
        .mul(0.15),
    );
  const filtered = TSL.select(
    uRoughness.greaterThan(0.02),
    TSL.mix(refl, blur, TSL.clamp(uRoughness.mul(1.4), 0.0, 1.0)),
    refl,
  );

  // Safe-normalized Schlick Fresnel + roughness attenuation + tint + distance fade (WebGL2 parity).
  // tslint:disable-next-line:no-any TSL dynamic node type.
  const safeNorm = (v: any) => v.div(TSL.max(TSL.length(v), 1e-6));
  const viewDir = safeNorm(TSL.cameraPosition.sub(TSL.positionWorld));
  const ndotv = TSL.clamp(TSL.dot(safeNorm(uWorldNormal), viewDir), 0.0, 1.0);
  const fresnel = TSL.mix(0.88, 1.0, TSL.pow(TSL.max(TSL.float(1.0).sub(ndotv), 0.0), 5.0));
  const specAtten = TSL.mix(1.0, 0.85, uRoughness);
  const litRefl = filtered.mul(uTint).mul(fresnel).mul(specAtten);
  const faded = TSL.mix(uFallback, litRefl, TSL.clamp(uDistFade, 0.0, 1.0));

  const mat = new MeshBasicNodeMaterial();
  mat.colorNode = TSL.mix(uFallback, faded, validMask);
  mat.side = side as typeof FrontSide;
  mat.toneMapped = true;
  mat.fog = false;

  return {
    material: mat,
    setParams(tex, tmEls, tint, fb, wn, roughness, distFade, tx, ty, nextSide) {
      if (tex && baseTex.value !== tex) baseTex.value = tex as Texture;
      (uTexMat.value as Matrix4).fromArray(tmEls as number[]);
      (uTint.value as Color).setRGB(tint.r, tint.g, tint.b);
      (uFallback.value as Color).setRGB(fb.r, fb.g, fb.b);
      (uWorldNormal.value as Vector3).set(wn.x, wn.y, wn.z);
      uRoughness.value = roughness;
      uDistFade.value = distFade;
      (uTexel.value as Vector2).set(tx, ty);
      mat.side = nextSide as typeof FrontSide;
    },
    dispose() {
      mat.dispose();
    },
  };
}

function createPlanarMirrorFallbackMaterial(
  initialColor: {readonly r: number; readonly g: number; readonly b: number},
  side: number,
): WebGPUPlanarMirrorFallbackHandle {
  const uColor = TSL.uniform(new Color().setRGB(initialColor.r, initialColor.g, initialColor.b));
  const mat = new MeshBasicNodeMaterial();
  mat.colorNode = uColor;
  mat.side = side as typeof FrontSide;
  mat.toneMapped = true;
  mat.fog = false;
  return {
    material: mat,
    setColor(color, nextSide) {
      (uColor.value as Color).setRGB(color.r, color.g, color.b);
      mat.side = nextSide as typeof FrontSide;
    },
    dispose() {
      mat.dispose();
    },
  };
}

function rasterizeTexture(
  renderer: unknown,
  tex: unknown,
  w: number,
  h: number,
  toCanvas: (
    src: ArrayLike<number>,
    sw: number,
    sh: number,
    w: number,
    h: number,
    flipY: boolean,
    encSrgb: boolean,
  ) => HTMLCanvasElement | null,
): Promise<HTMLCanvasElement | null> | null {
  // tslint:disable-next-line:no-any
  const r = renderer as any;
  const t = tex as Texture;
  if (!r || typeof r.readRenderTargetPixelsAsync !== 'function') return null;
  const rt = new RenderTarget(w, h);
  const c = TSL.texture(t, TSL.uv());
  const rgb =
    t.colorSpace === SRGBColorSpace
      ? TSL.mix(
          TSL.pow(TSL.max(c.rgb, 0.0), TSL.vec3(1 / 2.4)).mul(1.055).sub(0.055),
          c.rgb.mul(12.92),
          TSL.step(c.rgb, TSL.vec3(0.0031308)),
        )
      : c.rgb;
  const mat = new MeshBasicNodeMaterial();
  mat.fragmentNode = TSL.vec4(rgb, c.a);
  mat.depthTest = false;
  mat.depthWrite = false;
  mat.blending = NoBlending;
  mat.toneMapped = false;
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  geo.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  const scene = new Scene();
  scene.add(new Mesh(geo, mat));
  const cam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prevRt = r.getRenderTarget?.() ?? null;
  const prevTm = r.toneMapping;
  const prevEx = r.toneMappingExposure;
  const cleanup = () => {
    rt.dispose();
    mat.dispose();
    geo.dispose();
  };
  try {
    r.toneMapping = NoToneMapping;
    r.toneMappingExposure = 1;
    r.setRenderTarget(rt);
    r.render(scene, cam);
    const flipRows = r.backend?.isWebGLBackend ? Boolean(t.flipY) : !t.flipY;
    return Promise.resolve(r.readRenderTargetPixelsAsync(rt, 0, 0, w, h))
      .then((raw: ArrayBufferView | null) => {
        if (!raw) return null;
        const src: ArrayLike<number> =
          raw instanceof Uint8Array || raw instanceof Uint8ClampedArray || raw instanceof Float32Array
            ? raw
            : new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
        return toCanvas(src, w, h, w, h, flipRows, false);
      })
      .catch(() => null)
      .finally(cleanup);
  } finally {
    r.setRenderTarget(prevRt);
    r.toneMapping = prevTm;
    r.toneMappingExposure = prevEx;
  }
}

const DUAL_LM_PATCH_KEY = Symbol.for('three-live.webgpuDualLightMapPatched');
const DUAL_LM_OBS_KEY = Symbol.for('three-live.webgpuDualLightMapObsPatched');
const ENV_OBS_PATCH_KEY = Symbol.for('three-live.webgpuEnvObsPatched');

const sceneEnvEpochs = /*#__PURE__*/ new WeakMap<object, number>();
const roEnvEpochs = /*#__PURE__*/ new WeakMap<object, number>();

function bumpSceneEnvEpoch(scene: object): void {
  sceneEnvEpochs.set(scene, (sceneEnvEpochs.get(scene) ?? 0) + 1);
}

/**
 * Ensures `NodeMaterialObserver.needsRefresh` returns `FULL` once per
 * `RenderObject` (including static meshes and render bundles) after an owned
 * persistent `scene.environmentNode` swaps its backing PMREM texture. Without
 * this, `NodeMaterialObserver.equals` only compares `scene.environment._version`
 * (and skips static meshes), leaving `GPUBindGroup`s bound to stale or disposed
 * `GPUTexture`s.
 */
function installSceneEnvObserverHook(): void {
  // tslint:disable-next-line:no-any
  const proto = (NodeMaterialObserver as any)?.prototype;
  if (!proto || typeof proto.needsRefresh !== 'function' || Object.prototype.hasOwnProperty.call(proto, ENV_OBS_PATCH_KEY)) {
    return;
  }
  const orig = proto.needsRefresh;
  // tslint:disable-next-line:no-any
  proto.needsRefresh = function (renderObject: any, nodeFrame: any) {
    const scene = renderObject?.scene;
    const epoch = scene ? sceneEnvEpochs.get(scene) : undefined;
    let staleEnv = false;
    if (epoch !== undefined && renderObject && roEnvEpochs.get(renderObject) !== epoch) {
      roEnvEpochs.set(renderObject, epoch);
      const mat = renderObject.material;
      if (!mat || mat.envMap == null || mat.userData?.__tlOwnedEnvMap) {
        staleEnv = true;
      }
    }
    const res = orig.call(this, renderObject, nodeFrame);
    return staleEnv && res !== RenderObjectRefreshType.FULL ? RenderObjectRefreshType.FULL : res;
  };
  proto[ENV_OBS_PATCH_KEY] = true;
}

// tslint:disable-next-line:no-any
function resolveDualLightMapState(mat: any) {
  const getter = getSharedRegistry().lightmapShadows?.getElectric ?? getElectricLightMapState;
  return getter(mat);
}

// Shared per-material TSL reference nodes so every dual-lightmap mesh shares
// cached NodeBuilderStates & WGSL pipelines instead of forcing objectSpecific=true.
const EMPTY_ELEC_STATE = Object.freeze({intensity: 0});
let fallbackElecBinding: {readonly map: DataTexture} | null = null;
function getFallbackElecBinding(): {readonly map: DataTexture} {
  if (!fallbackElecBinding) {
    const tex = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, RGBAFormat);
    tex.needsUpdate = true;
    fallbackElecBinding = Object.freeze({map: tex});
  }
  return fallbackElecBinding;
}
// tslint:disable-next-line:no-any
let sharedElecIntRef: any = null;
// tslint:disable-next-line:no-any
const sharedElecTexRefs: Array<any> = [];

// tslint:disable-next-line:no-any
function getSharedElecIntRef(): any {
  if (!sharedElecIntRef) {
    const ref = TSL.materialReference('intensity', 'float');
    // tslint:disable-next-line:no-any
    ref.updateReference = (state: any) => {
      const st = resolveDualLightMapState(state?.material);
      return (ref.reference = st && !st.direct ? st : EMPTY_ELEC_STATE);
    };
    sharedElecIntRef = ref;
  }
  return sharedElecIntRef;
}

// tslint:disable-next-line:no-any
function getSharedElecTexRef(tc: number): any {
  let ref = sharedElecTexRefs[tc];
  if (!ref) {
    ref = TSL.materialReference('map', 'texture');
    // tslint:disable-next-line:no-any
    ref.updateReference = (state: any) => {
      const st = resolveDualLightMapState(state?.material);
      return (ref.reference = st && !st.direct && st.binding?.map ? st.binding : getFallbackElecBinding());
    };
    const origSetup = ref.setup.bind(ref);
    // tslint:disable-next-line:no-any
    ref.setup = (builder: any) => {
      const node = origSetup(builder);
      if (node) {
        // Prevent TextureNode.getUniformHash() from merging this slot with lightMap
        // when the first compiled material happens to share the same Texture uuid.
        node.mergeable = false;
        if (!node.uvNode) {
          node.uvNode = TSL.uv(tc);
          // Explicit uvNode defaults updateMatrix to false in Three.js r187; opt in for KHR_texture_transform.
          node.setUpdateMatrix?.(true);
        }
      }
      return node;
    };
    sharedElecTexRefs[tc] = ref;
  }
  return ref;
}

/**
 * Wraps `NodeMaterial.prototype.setupLightMap`, `MeshBasicNodeMaterial.prototype.setupLightMap`,
 * and `NodeMaterial.prototype.setupObserver` once so dual additive `extras.xr.lightMapElectric`
 * maps sum into WebGPU `IrradianceNode` / `BasicLightMapNode` using shared `MaterialReferenceNode`s
 * (keeping `nodeBuilderCache` sharing enabled across all dual-lightmap meshes), respect
 * `KHR_texture_transform`, and refresh `objectGroup` uniforms on static meshes.
 */
export function installWebGPUDualLightMap(): void {
  const hasOwn = Object.prototype.hasOwnProperty;
  // tslint:disable-next-line:no-any
  const patchProto = (proto: any, isBasic: boolean) => {
    if (!proto || typeof proto.setupLightMap !== 'function' || hasOwn.call(proto, DUAL_LM_PATCH_KEY)) return;
    const orig = proto.setupLightMap;
    // tslint:disable-next-line:no-any
    proto.setupLightMap = function (builder: any) {
      const baseNode = orig.call(this, builder);
      const st = resolveDualLightMapState(builder?.material) ?? resolveDualLightMapState(this);
      if (!st || st.direct || !st.binding?.map) return baseNode;
      const rawTc = st.binding.texCoord;
      const tc = typeof rawTc === 'number' && Number.isSafeInteger(rawTc) && rawTc >= 0 ? Math.min(rawTc, 7) : 0;
      const elecNode = getSharedElecTexRef(tc).rgb.mul(getSharedElecIntRef());
      if (isBasic) {
        return baseNode && 'lightMapNode' in baseNode && baseNode.lightMapNode
          ? new BasicLightMapNode(baseNode.lightMapNode.add(elecNode))
          : new BasicLightMapNode(elecNode);
      }
      return baseNode && 'node' in baseNode && baseNode.node
        ? new IrradianceNode(baseNode.node.add(elecNode))
        : new IrradianceNode(elecNode);
    };
    proto[DUAL_LM_PATCH_KEY] = true;
  };
  const baseProto = NodeMaterial?.prototype;
  patchProto(baseProto, false);
  patchProto(MeshBasicNodeMaterial?.prototype, true);
  if (baseProto && typeof baseProto.setupObserver === 'function' && !hasOwn.call(baseProto, DUAL_LM_OBS_KEY)) {
    const origObs = baseProto.setupObserver;
    // tslint:disable-next-line:no-any
    baseProto.setupObserver = function (builder: any) {
      const obs = origObs.call(this, builder);
      const st = resolveDualLightMapState(builder?.material) ?? resolveDualLightMapState(this);
      if (obs && st && !st.direct && st.binding?.map) {
        obs.hasNode = true;
      }
      return obs;
    };
    // tslint:disable-next-line:no-any
    (baseProto as any)[DUAL_LM_OBS_KEY] = true;
  }
}

interface OwnedEnvEntry {
  // tslint:disable-next-line:no-any
  node: any;
  // tslint:disable-next-line:no-any
  tex: any;
  onDispose: () => void;
}

const ownedEnvNodes = /*#__PURE__*/ new WeakMap<object, OwnedEnvEntry>();

// tslint:disable-next-line:no-any
function hasPmremMipmaps(tex: any): boolean {
  if (!tex || !tex.isTexture || tex.isPMREMTexture !== true) return false;
  const mips = tex.isCompressedCubeTexture ? tex.image?.[0]?.mipmaps : tex.mipmaps;
  return Array.isArray(mips) && mips.length > 0;
}

// tslint:disable-next-line:no-any
function clearOwnedEnvEntry(scene: any, entry: OwnedEnvEntry): void {
  ownedEnvNodes.delete(scene);
  entry.tex?.removeEventListener?.('dispose', entry.onDispose);
  if (scene.environmentNode === entry.node) scene.environmentNode = null;
  entry.node.dispose?.();
  bumpSceneEnvEpoch(scene);
}

/**
 * Keeps a single persistent `scene.environmentNode` (`TextureNode` / `CubeTextureNode`)
 * per scene across compatible pre-filtered PMREM `scene.environment` swaps (such as
 * switching between cached PMREM reflection probes and the global sky PMREM). Without
 * this, `NodeManager.updateEnvironment` allocates a fresh node per texture whose `id`
 * is hashed by `TextureNode.customCacheKey()`, invalidating every `RenderObject` in
 * the scene on every probe toggle. Non-PMREM textures (or PMREMs without mipmaps) are
 * left to Three.js's built-in `NodeManager.updateEnvironment` so internal
 * `PMREMGenerator` instances are not leaked. Never overwrites a caller-supplied
 * `environmentNode`.
 */
// tslint:disable-next-line:no-any
export function syncSceneEnvironmentNode(scene: any, envTex: any): void {
  if (!scene || typeof scene !== 'object') return;
  installSceneEnvObserverHook();
  const owned = ownedEnvNodes.get(scene);
  if (scene.environmentNode && scene.environmentNode !== owned?.node) return;
  if (!hasPmremMipmaps(envTex)) {
    if (owned) clearOwnedEnvEntry(scene, owned);
    return;
  }
  const cur = owned?.node?.value;
  const isCube = Boolean(envTex.isCubeTexture);
  if (
    owned &&
    cur &&
    Boolean(owned.node.isCubeTextureNode) === isCube &&
    cur.mapping === envTex.mapping &&
    cur.type === envTex.type &&
    cur.format === envTex.format &&
    cur.colorSpace === envTex.colorSpace &&
    cur.minFilter === envTex.minFilter &&
    cur.magFilter === envTex.magFilter &&
    Boolean(cur.normalized) === Boolean(envTex.normalized) &&
    cur.internalFormat === envTex.internalFormat &&
    Boolean(cur.isCompressedCubeTexture) === Boolean(envTex.isCompressedCubeTexture) &&
    Boolean(cur.isArrayTexture) === Boolean(envTex.isArrayTexture) &&
    Boolean(cur.isDepthTexture) === Boolean(envTex.isDepthTexture) &&
    Boolean(cur.isVideoTexture) === Boolean(envTex.isVideoTexture) &&
    Boolean(cur.isExternalTexture) === Boolean(envTex.isExternalTexture)
  ) {
    if (cur !== envTex) {
      owned.tex?.removeEventListener?.('dispose', owned.onDispose);
      owned.tex = envTex;
      owned.node.value = envTex;
      envTex.addEventListener?.('dispose', owned.onDispose);
      bumpSceneEnvEpoch(scene);
    }
    if (scene.environmentNode !== owned.node) scene.environmentNode = owned.node;
    return;
  }
  if (owned) {
    owned.tex?.removeEventListener?.('dispose', owned.onDispose);
  }
  const next = isCube ? TSL.cubeTexture(envTex) : TSL.texture(envTex);
  const entry: OwnedEnvEntry = {
    node: next,
    tex: envTex,
    onDispose: () => {
      const active = ownedEnvNodes.get(scene);
      if (active === entry) clearOwnedEnvEntry(scene, entry);
    },
  };
  ownedEnvNodes.set(scene, entry);
  envTex.addEventListener?.('dispose', entry.onDispose);
  scene.environmentNode = next;
  if (owned) owned.node.dispose?.();
  bumpSceneEnvEpoch(scene);
}

export function createWebGPUNodeShaderProvider(): WebGPUNodeShaderProvider {
  installWebGPUDualLightMap();
  installSceneEnvObserverHook();
  return {
    createContactShadowMaterials,
    createOutlineMaterial,
    createBloomMaterials,
    createPlanarMirrorMaterial,
    createPlanarMirrorFallbackMaterial,
    rasterizeTexture,
    syncSceneEnvironmentNode,
  };
}
