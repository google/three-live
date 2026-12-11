/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Headless Three.js authoring surface (zero DOM / zero WebGL;
 * compatible with both OSS `r171` and Google3 `r161`).
 *
 * Re-exports all pure-JavaScript scene graph, math, core, geometry, material,
 * object, light, camera, texture, animation, curve/shape, helper, and constant
 * modules directly from `three/src/*` so bundlers tree-shake out `renderers/`
 * (42.4% of Three.js), `audio/`, `loaders/`, and browser-global side effects.
 */

// Scenes
export {Fog} from 'three/src/scenes/Fog.js';
export {FogExp2} from 'three/src/scenes/FogExp2.js';
export {Scene} from 'three/src/scenes/Scene.js';

// Objects
export {BatchedMesh} from 'three/src/objects/BatchedMesh.js';
export {Bone} from 'three/src/objects/Bone.js';
export {Group} from 'three/src/objects/Group.js';
export {InstancedMesh} from 'three/src/objects/InstancedMesh.js';
export {Line} from 'three/src/objects/Line.js';
export {LineLoop} from 'three/src/objects/LineLoop.js';
export {LineSegments} from 'three/src/objects/LineSegments.js';
export {LOD} from 'three/src/objects/LOD.js';
export {Mesh} from 'three/src/objects/Mesh.js';
export {Points} from 'three/src/objects/Points.js';
export {Skeleton} from 'three/src/objects/Skeleton.js';
export {SkinnedMesh} from 'three/src/objects/SkinnedMesh.js';
export {Sprite} from 'three/src/objects/Sprite.js';

// Textures (pure-data & canvas descriptors; excludes VideoTexture which requires DOM video)
export {CanvasTexture} from 'three/src/textures/CanvasTexture.js';
export {CompressedArrayTexture} from 'three/src/textures/CompressedArrayTexture.js';
export {CompressedCubeTexture} from 'three/src/textures/CompressedCubeTexture.js';
export {CompressedTexture} from 'three/src/textures/CompressedTexture.js';
export {CubeTexture} from 'three/src/textures/CubeTexture.js';
export {Data3DTexture} from 'three/src/textures/Data3DTexture.js';
export {DataArrayTexture} from 'three/src/textures/DataArrayTexture.js';
export {DataTexture} from 'three/src/textures/DataTexture.js';
export {DepthTexture} from 'three/src/textures/DepthTexture.js';
export {FramebufferTexture} from 'three/src/textures/FramebufferTexture.js';
export {Source} from 'three/src/textures/Source.js';
export {Texture} from 'three/src/textures/Texture.js';

// Geometries & Materials
export * from 'three/src/geometries/Geometries.js';
export * from 'three/src/materials/Materials.js';

// Lights
export {AmbientLight} from 'three/src/lights/AmbientLight.js';
export {DirectionalLight} from 'three/src/lights/DirectionalLight.js';
export {DirectionalLightShadow} from 'three/src/lights/DirectionalLightShadow.js';
export {HemisphereLight} from 'three/src/lights/HemisphereLight.js';
export {Light} from 'three/src/lights/Light.js';
export {LightProbe} from 'three/src/lights/LightProbe.js';
export {LightShadow} from 'three/src/lights/LightShadow.js';
export {PointLight} from 'three/src/lights/PointLight.js';
export {PointLightShadow} from 'three/src/lights/PointLightShadow.js';
export {RectAreaLight} from 'three/src/lights/RectAreaLight.js';
export {SpotLight} from 'three/src/lights/SpotLight.js';
export {SpotLightShadow} from 'three/src/lights/SpotLightShadow.js';

// Cameras
export {ArrayCamera} from 'three/src/cameras/ArrayCamera.js';
export {Camera} from 'three/src/cameras/Camera.js';
export {CubeCamera} from 'three/src/cameras/CubeCamera.js';
export {OrthographicCamera} from 'three/src/cameras/OrthographicCamera.js';
export {PerspectiveCamera} from 'three/src/cameras/PerspectiveCamera.js';
export {StereoCamera} from 'three/src/cameras/StereoCamera.js';

// Animation
export {AnimationAction} from 'three/src/animation/AnimationAction.js';
export {AnimationClip} from 'three/src/animation/AnimationClip.js';
export {AnimationMixer} from 'three/src/animation/AnimationMixer.js';
export {AnimationObjectGroup} from 'three/src/animation/AnimationObjectGroup.js';
export * as AnimationUtils from 'three/src/animation/AnimationUtils.js';
export {KeyframeTrack} from 'three/src/animation/KeyframeTrack.js';
export {PropertyBinding} from 'three/src/animation/PropertyBinding.js';
export {PropertyMixer} from 'three/src/animation/PropertyMixer.js';
export {BooleanKeyframeTrack} from 'three/src/animation/tracks/BooleanKeyframeTrack.js';
export {ColorKeyframeTrack} from 'three/src/animation/tracks/ColorKeyframeTrack.js';
export {NumberKeyframeTrack} from 'three/src/animation/tracks/NumberKeyframeTrack.js';
export {QuaternionKeyframeTrack} from 'three/src/animation/tracks/QuaternionKeyframeTrack.js';
export {StringKeyframeTrack} from 'three/src/animation/tracks/StringKeyframeTrack.js';
export {VectorKeyframeTrack} from 'three/src/animation/tracks/VectorKeyframeTrack.js';

// Core
export * from 'three/src/core/BufferAttribute.js';
export {BufferGeometry} from 'three/src/core/BufferGeometry.js';
export {Clock} from 'three/src/core/Clock.js';
export {EventDispatcher} from 'three/src/core/EventDispatcher.js';
export {GLBufferAttribute} from 'three/src/core/GLBufferAttribute.js';
export {InstancedBufferAttribute} from 'three/src/core/InstancedBufferAttribute.js';
export {InstancedBufferGeometry} from 'three/src/core/InstancedBufferGeometry.js';
export {InstancedInterleavedBuffer} from 'three/src/core/InstancedInterleavedBuffer.js';
export {InterleavedBuffer} from 'three/src/core/InterleavedBuffer.js';
export {InterleavedBufferAttribute} from 'three/src/core/InterleavedBufferAttribute.js';
export {Layers} from 'three/src/core/Layers.js';
export {Object3D} from 'three/src/core/Object3D.js';
export {Raycaster} from 'three/src/core/Raycaster.js';
export {RenderTarget} from 'three/src/core/RenderTarget.js';
export {Uniform} from 'three/src/core/Uniform.js';
export {UniformsGroup} from 'three/src/core/UniformsGroup.js';

// Math & Interpolants
export {Box2} from 'three/src/math/Box2.js';
export {Box3} from 'three/src/math/Box3.js';
export {Color, type ColorRepresentation} from 'three/src/math/Color.js';
export {ColorManagement} from 'three/src/math/ColorManagement.js';
export {Cylindrical} from 'three/src/math/Cylindrical.js';
export {Euler} from 'three/src/math/Euler.js';
export {Frustum} from 'three/src/math/Frustum.js';
export {Interpolant} from 'three/src/math/Interpolant.js';
export {CubicInterpolant} from 'three/src/math/interpolants/CubicInterpolant.js';
export {DiscreteInterpolant} from 'three/src/math/interpolants/DiscreteInterpolant.js';
export {LinearInterpolant} from 'three/src/math/interpolants/LinearInterpolant.js';
export {QuaternionLinearInterpolant} from 'three/src/math/interpolants/QuaternionLinearInterpolant.js';
export {Line3} from 'three/src/math/Line3.js';
export {MathUtils} from 'three/src/math/MathUtils.js';
export {Matrix3} from 'three/src/math/Matrix3.js';
export {Matrix4} from 'three/src/math/Matrix4.js';
export {Plane} from 'three/src/math/Plane.js';
export {Quaternion} from 'three/src/math/Quaternion.js';
export {Ray} from 'three/src/math/Ray.js';
export {Sphere} from 'three/src/math/Sphere.js';
export {Spherical} from 'three/src/math/Spherical.js';
export {SphericalHarmonics3} from 'three/src/math/SphericalHarmonics3.js';
export {Triangle} from 'three/src/math/Triangle.js';
export {Vector2} from 'three/src/math/Vector2.js';
export {Vector3} from 'three/src/math/Vector3.js';
export {Vector4} from 'three/src/math/Vector4.js';

// Helpers
export {ArrowHelper} from 'three/src/helpers/ArrowHelper.js';
export {AxesHelper} from 'three/src/helpers/AxesHelper.js';
export {Box3Helper} from 'three/src/helpers/Box3Helper.js';
export {BoxHelper} from 'three/src/helpers/BoxHelper.js';
export {CameraHelper} from 'three/src/helpers/CameraHelper.js';
export {DirectionalLightHelper} from 'three/src/helpers/DirectionalLightHelper.js';
export {GridHelper} from 'three/src/helpers/GridHelper.js';
export {HemisphereLightHelper} from 'three/src/helpers/HemisphereLightHelper.js';
export {PlaneHelper} from 'three/src/helpers/PlaneHelper.js';
export {PointLightHelper} from 'three/src/helpers/PointLightHelper.js';
export {PolarGridHelper} from 'three/src/helpers/PolarGridHelper.js';
export {SkeletonHelper} from 'three/src/helpers/SkeletonHelper.js';
export {SpotLightHelper} from 'three/src/helpers/SpotLightHelper.js';

// Extras (Curves, Shapes, Earcut/ShapeUtils, DataUtils)
export {Curve} from 'three/src/extras/core/Curve.js';
export {CurvePath} from 'three/src/extras/core/CurvePath.js';
export {Path} from 'three/src/extras/core/Path.js';
export {Shape} from 'three/src/extras/core/Shape.js';
export {ShapePath} from 'three/src/extras/core/ShapePath.js';
export * from 'three/src/extras/curves/Curves.js';
export * as DataUtils from 'three/src/extras/DataUtils.js';
export {ImageUtils} from 'three/src/extras/ImageUtils.js';
export {ShapeUtils} from 'three/src/extras/ShapeUtils.js';

// Constants & Legacy aliases
export * from 'three/src/constants.js';
export * from 'three/src/Three.Legacy.js';
