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
 * @fileoverview Ambient and module declarations for three-live.
 * Enables zero-config, type-safe usage of <three-live> in React 19,
 * Next.js, Vue, Svelte, and modern TSX/JSX environments.
 */

import type {
  CapabilityDeniedDetail,
  ThreeLiveCapabilitiesInput,
} from './three-live/src/capabilities';
import type {
  AmbientOcclusionMode,
  AmbientOcclusionQuality,
  CameraState,
  EffectComposerInterface,
  ExternalRendererCamera,
  ExternalRendererFramingInfo,
  ExtraModelChangedDetail,
  InteractFinger,
  InteractPath,
  RendererInterface,
  ShadowMapsMode,
  ThreeLiveElement,
} from './three-live/src/three-live-element';
import type {ExtraModelElement} from './three-live/src/extra-model';
import type {WalkthroughArrowKeysMode} from './three-live/src/plugins/walkthrough';

export type {
  EffectComposerInterface,
  ExternalRendererCamera,
  ExternalRendererFramingInfo,
  ExtraModelChangedDetail,
  InteractFinger,
  InteractPath,
  RendererInterface,
};
export {ExtraModelElement, defineExtraModel} from './three-live/src/extra-model';
export {
  Image,
  Material,
  Model,
  PBRMetallicRoughness,
  Sampler,
  Texture,
  TextureInfo,
  type AlphaMode,
  type MagFilter,
  type MinFilter,
  type RGB,
  type RGBA,
  type TextureSlot,
  type Vector2D,
  type Vector2DInterface,
  type WrapMode,
} from './three-live/src/scene-graph';
import type {
  CameraDetail,
  GLBData,
  HitDetail,
} from './three-live/src/glb-utils';
import type {ARLaunchResult, ARMode} from './three-live/src/three-xr';
import type {
  Detection3D,
  DimensionUnit,
  ExplodeMode,
  RemotePeerState,
  SnapSurfaceMode,
  TranscriptEvent,
} from './three-live/src/xr-spatial';
import type {
  XRAnchorElement,
  XRDepthMode,
  XRHandsMode,
  XRMode,
  XRProfile,
  XRSimulatorRoom,
} from './three-live/src/xr';
import type {
  NormalizedSpatialPanelSpec,
  ProjectedScreenPoint,
  SpatialPanelAnchor,
  SpatialPanelBillboard,
  SpatialPanelHandle,
  SpatialPanelPose,
  SpatialPanelSpec,
} from './three-live/src/xr/xr-spatial-slot';
export {
  DEFAULT_SPATIAL_PANEL_DPI,
  DEFAULT_SPATIAL_PANEL_MAX_HEIGHT_METERS,
  DEFAULT_SPATIAL_PANEL_WIDTH_METERS,
  MAX_SPATIAL_PANEL_METERS,
  MIN_SPATIAL_PANEL_METERS,
  findSpatialAnchorMesh,
  fitPanelHeightMeters,
  normalizeSpatialPanelSpec,
  projectSceneNodeToScreen,
  resolveSpatialPanelAnchorPose,
  type NormalizedSpatialPanelSpec,
  type ProjectedScreenPoint,
  type SpatialPanelAnchor,
  type SpatialPanelBillboard,
  type SpatialPanelHandle,
  type SpatialPanelPose,
  type SpatialPanelSpec,
} from './three-live/src/xr/xr-spatial-slot';

export {
  type MoodCatalog,
  type MoodPreset,
  type MoodPresetInput,
  parseMoodCatalog,
  parseMoodPreset,
} from './three-live/src/daylight';
export * from './three-live/src/core';
export {
  architectureKitPlugin,
  installArchitectureKit,
  MAX_ARCH_OPENINGS,
  MAX_ARCH_PICKETS,
  MAX_ARCH_SEGMENTS,
  MAX_ARCH_STEPS,
  MAX_ARCH_WALLS,
  resolveDoorOrientation,
  checkPocketCavity,
  type ArchwayOptions,
  type CeilingCoveCutoutSpec,
  type CeilingCoveStyle,
  type CeilingCutout,
  type CeilingGroupOptions,
  type CeilingTrayProfile,
  type CeilingTraySpec,
  type ColumnOptions,
  type DoorGroupOptions,
  type DoorHandleStyle,
  type DoorLeafInfo,
  type DoorOperation,
  type DoorOptions,
  type DoorOrientationIntent,
  type DoorOrientationResult,
  type DoorStyle,
  type PocketCavityOptions,
  type PocketCavityOtherOpening,
  type PocketCavityResult,
  type DoorTrackPattern,
  type ElevatorGroupOptions,
  type RailingBalusterProfile,
  type RailingGlassMountStyle,
  type RailingOptions,
  type RailingPonyCapStyle,
  type RailingStyle,
  type RecessedCoveOptions,
  type RecessedLinearChannelOptions,
  type RoofOptions,
  type RoofStyle,
  type SlabOpeningSpec,
  type SlabOptions,
  type StaircaseOptions,
  type StairCodeSpec,
  type StairFlightSpec,
  type StairFrame,
  type StairSideRailingConfig,
  type StairSideRailingSpec,
  type StairSideRailingStyle,
  type StairUndersideStyle,
  type WallHandrailGroupOptions,
  type WallHandrailOptions,
  type WallNetworkOptions,
  type WallOpeningMeta,
  type WallOpeningSpec,
  type WallOptions,
  type WallSegmentSpec,
  type WindowGroupOptions,
  type WindowOptions,
  type WindowSashInfo,
  type WindowStyle,
  type WorldXZDirection,
  type WorldXZPointOrVec,
} from './three-live/src/kits/architecture';
export {
  framesPlugin,
  installFramesHelper,
  type AttachFrame,
  type AttachOptions,
  type MaterializeSnapSocketOptions,
} from './three-live/src/kits/frames';
export {
  clearSemanticDomainPacks,
  createCoreSemanticTypes,
  executeSemanticDocumentCall,
  getRegisteredSemanticDomainPacks,
  MAX_SEMANTIC_DOMAIN_PACK_NAME_LENGTH,
  MAX_SEMANTIC_DOMAIN_PACKS,
  MAX_SEMANTIC_NODES,
  MAX_SEMANTIC_UNDO_DEPTH,
  registerSemanticDomainPack,
  registerSemanticDomainPacks,
  resolveSemanticIdFromObject,
  safeJsonForScript,
  sanitizeComment,
  SemanticDocumentStore,
  unregisterSemanticDomainPack,
  type SemanticApplyRequest,
  type SemanticApplyResult,
  type SemanticBuildContext,
  type SemanticDocumentJson,
  type SemanticDocumentStoreOptions,
  type SemanticDomainPack,
  type SemanticFieldKind,
  type SemanticFieldSchema,
  type SemanticMaterialSpec,
  type SemanticNode,
  type SemanticNodeTypeDefinition,
  type SemanticOperation,
  type SemanticRelationship,
  type SemanticRelationshipKind,
  type SemanticTransform,
} from './three-live/src/semantic-document';
export {
  architectureSemanticPack,
  createArchitectureSemanticTypes,
  createDomainSemanticTypes,
  createFurnitureSemanticTypes,
  createIndustrialSemanticTypes,
  createInteriorSemanticTypes,
  createLandscapeSemanticTypes,
  createMechanicalSemanticTypes,
  createScienceSemanticTypes,
  furnitureSemanticPack,
  industrialSemanticPack,
  interiorSemanticPack,
  landscapeSemanticPack,
  mechanicalSemanticPack,
  registerStandardSemanticDomainPacks,
  scienceSemanticPack,
  STANDARD_SEMANTIC_DOMAIN_PACKS,
} from './three-live/src/kits/semantic-domain-types';
export {
  installInteriorKit,
  interiorKitPlugin,
  MAX_INT_CUTOUTS,
  MAX_INT_FRONTS,
  MAX_INT_MODULES,
  MAX_INT_SEGMENTS,
  type BathAccessoryGroupOptions,
  type BathAccessoryOptions,
  type BathAccessoryType,
  type CabinetFrontSpec,
  type CabinetGroupOptions,
  type CabinetInteractiveFrontInfo,
  type CabinetOptions,
  type CabinetRunOptions,
  type CountertopCutoutSpec,
  type CountertopOptions,
  type FaucetOptions,
  type FinishZoneCutoutSpec,
  type FinishZoneOptions,
  type InteriorClearanceSpec,
  type InteriorMaterialSlot,
  type LightFixtureGroupOptions,
  type LightFixtureOptions,
  type LightFixtureType,
  type MirrorGroupOptions,
  type MirrorOptions,
  type ShowerEnclosureOptions,
  type ShowerFixtureOptions,
  type ShowerGroupOptions,
  type ShowerheadType,
  type ShowerNicheSpec,
  type SinkOptions,
  type ToiletOptions,
  type TubOptions,
  type VanityGroupOptions,
  type VanityMirrorOptions,
  type VanityMirrorShape,
  type VanityOptions,
} from './three-live/src/kits/interior';
export {
  industrialKitPlugin,
  installIndustrialKit,
  MAX_IND_RUNGS,
  MAX_IND_SEGMENTS,
  MAX_IND_SPANS,
  MAX_IND_WAYPOINTS,
  type CatwalkPlatformOptions,
  type CentrifugalPumpOptions,
  type ConveyorOptions,
  type FlowArrowsOptions,
  type IndustrialLadderOptions,
  type NominalPipeSpec,
  type PalletRackOptions,
  type PipeFittingOptions,
  type PipeRunOptions,
  type SafetyBarrierOptions,
  type StorageTankOptions,
  type ValveGroupOptions,
  type ValveOptions,
} from './three-live/src/kits/industrial';
export {
  installMechanicalKit,
  MAX_PART_COILS,
  MAX_PART_HOLES,
  MAX_PART_RADIAL_SEGMENTS,
  MAX_PART_TEETH,
  mechanicalKitPlugin,
  type BearingOptions,
  type BevelGearOptions,
  type BoltOptions,
  type CrankSliderMotionOptions,
  type FlangePlateOptions,
  type GearMeshInfo,
  type GearTrainMotionOptions,
  type GearTrainNodeSpec,
  type HelicalSpringOptions,
  type HingeMotionOptions,
  type InternalRingGearOptions,
  type MetricFastenerSpec,
  type NutOptions,
  type PillowBlockOptions,
  type ProfileExtrusionOptions,
  type PulleyOptions,
  type PulleyProfileKind,
  type RackOptions,
  type RackPinionMotionOptions,
  type ShaftCouplerOptions,
  type ShaftCouplerStyle,
  type ShaftOptions,
  type ShaftSegmentSpec,
  type SliderMotionOptions,
  type SpurGearOptions,
  type StructuralProfileKind,
  type WasherOptions,
} from './three-live/src/kits/mechanical';
export {
  installScienceKit,
  MAX_SCI_ATOMS,
  MAX_SCI_BASE_PAIRS,
  MAX_SCI_GLYPHS,
  MAX_SCI_GRID,
  MAX_SCI_ISOSURFACE_RES,
  MAX_SCI_RIBBON_POINTS,
  MAX_SCI_STREAMLINE_STEPS,
  scienceKitPlugin,
  type AngleArcOptions,
  type ApplyVertexColormapOptions,
  type AtomicOrbitalKind,
  type AtomicOrbitalOptions,
  type Axes3DOptions,
  type ColormapTextureOptions,
  type CreateMoleculeGroupOptions,
  type CrystalBasisAtomSpec,
  type CrystalLatticeOptions,
  type CrystalMillerPlaneSpec,
  type DashedLineOptions,
  type DoubleHelixOptions,
  type ElementSpec,
  type IsoSurfaceOptions,
  type IsoSurfacePreset,
  type MoleculeAtomSpec,
  type MoleculeGroupMaterials,
  type MoleculeOptions,
  type OpticalElementKind,
  type OpticalElementOptions,
  type ParametricSurfaceOptions,
  type RibbonColorMapOptions,
  type RibbonOptions,
  type RibbonSecondaryKind,
  type RibbonSpanSpec,
  type ScalarGrid3DSpec,
  type ScienceColormapName,
  type StreamlineOptions,
  type StreamlinePreset,
  type SurfacePlotOptions,
  type VectorFieldOptions,
  type VectorGrid3DSpec,
} from './three-live/src/kits/science';
export {
  installLandscapeKit,
  landscapeKitPlugin,
  MAX_LAND_BOARDS,
  MAX_LAND_BRANCHES,
  MAX_LAND_INSTANCES,
  MAX_LAND_POINTS,
  MAX_LAND_SEGMENTS,
  MAX_LAND_TRIANGLES,
  type DeckOptions,
  type DeckPostsOptions,
  type FenceGradeMode,
  type FenceOptions,
  type FenceOrientation,
  type FencePostSide,
  type FenceStyle,
  type GateGroupOptions,
  type GateLatchStyle,
  type GateOptions,
  type LandscapeDetail,
  type PathOptions,
  type PlantKind,
  type PlantOptions,
  type PlantPatchMaterials,
  type PlantPatchOptions,
  type RetainingWallOptions,
  type TerrainGroupOptions,
  type TerrainOptions,
  type TerrainRadialSkirtOptions,
  type TreeCrownOptions,
  type TreeHabit,
  type TreeLimbSpec,
  type TreeMaterials,
  type TreeOptions,
  type TreePruneBounds,
} from './three-live/src/kits/landscape';
export {
  furnitureKitPlugin,
  installFurnitureKit,
  MAX_FURN_BAYS,
  MAX_FURN_CHAIRS,
  MAX_FURN_TRIANGLES,
  type BedFrameStyle,
  type BedHeadboardStyle,
  type BedLegStyle,
  type BedOptions,
  type BedSize,
  type CaseBaseStyle,
  type CaseFrontStyle,
  type CaseHardwareStyle,
  type ChairArmStyle,
  type ChairBackStyle,
  type ChairBaseStyle,
  type ChairOptions,
  type ChairSeatStyle,
  type CredenzaGroupOptions,
  type CredenzaLayout,
  type CredenzaOptions,
  type DeskBaseStyle,
  type DeskOptions,
  type DiningSetOptions,
  type FurnitureBaseOptions,
  type FurnitureClearance,
  type FurnitureDetail,
  type FurnitureFinishPreset,
  type FurnitureMaterialSlot,
  type FurnitureMaterialSlotMap,
  type LampBaseStyle,
  type LampGroupOptions,
  type LampMount,
  type LampOptions,
  type LampShadeStyle,
  type LoungeChairArmStyle,
  type LoungeChairLegStyle,
  type LoungeChairOptions,
  type LoungeChairType,
  type NightstandGroupOptions,
  type NightstandOptions,
  type NightstandStorageStyle,
  type PlanterGroupOptions,
  type PlanterGroupPlantSpec,
  type PlanterOptions,
  type PlanterShape,
  type PlanterStandStyle,
  type RugOptions,
  type RugShape,
  type SofaArmStyle,
  type SofaBackStyle,
  type SofaLegStyle,
  type SofaOptions,
  type SofaShape,
  type StoolBackStyle,
  type StoolBaseStyle,
  type StoolFootrestStyle,
  type StoolOptions,
  type StoolSeatShape,
  type TableBaseStyle,
  type TableOptions,
  type TableTopShape,
  type TopEdgeStyle,
} from './three-live/src/kits/furniture';
export {
  cadPlugin,
  installCadExtension,
  MAX_BSP_DEPTH,
  MAX_CSG_TRIANGLES,
  MAX_MERGED_PATTERN_VERTICES,
  MAX_SHAPE_POINTS,
  MAX_TEXT_GEOMETRY_CHARS,
  type CircularPatternOptions,
  type CurvePatternOptions,
  type ExtrudeGeometryOptions,
  type GridPatternOptions,
  type HelixGeometryOptions,
  type LinearPatternOptions,
  type LoftGeometryOptions,
  type LoftStationSpec,
  type PatternOptions,
  type SweepGeometryOptions,
  type TextGeometryOptions,
} from './three-live/src/plugins/cad';
export {
  computeCameraPoseFromEye,
  findInteractiveTarget,
  parseCameraStart,
  parseLengthMeters,
  parseSpeedMps,
  raycastWalkthroughScene,
  WalkthroughController,
  walkthroughPlugin,
  type WalkthroughAction,
  type WalkthroughArrowKeysMode,
  type WalkthroughCollisionMode,
  type WalkthroughHostElement,
  type WalkthroughInteractKind,
  type WalkthroughInteractTarget,
  type WalkthroughKeyBindings,
  type WalkthroughKeyBindingsInput,
  type WalkthroughNavigationMode,
  type WalkthroughPose,
  type WalkthroughRayHit,
} from './three-live/src/plugins/walkthrough';
export {
  BookmarksController,
  bookmarksPlugin,
  bookmarkToOrbitPose,
  extractBookmarks,
  MAX_BOOKMARK_NAME_LEN,
  MAX_BOOKMARKS,
  normalizeBookmark,
  type BookmarkMode,
  type BookmarksHostElement,
  type CameraBookmark,
  type CameraBookmarkInput,
  type OrbitBookmarkPose,
} from './three-live/src/plugins/bookmarks';
export {
  LayersController,
  layersPlugin,
  resolveMeshLayerName,
  type LayerInfo,
  type LayersHostElement,
} from './three-live/src/plugins/layers';
export {
  resolveSectionOffset,
  SectionController,
  sectionPlugin,
  type SectionAxis,
  type SectionHostElement,
  type SectionState,
} from './three-live/src/plugins/section';
export {
  ikPlugin,
  IKSolver,
  quatFromUnitVectors,
  solveFABRIK,
  solveTwoBoneIK,
  type FABRIKSolution,
  type IKQuat,
  type TwoBoneIKSolution,
} from './three-live/src/plugins/ik';
/** `three-live/animation`: KHR_animation_pointer runtime + animated / skinned USDZ writer installers. */
export {installAnimationPointer} from './three-live/src/khr-animation-pointer';
export {installUsdzAnimExt} from './three-live/src/usdz-anim-ext';
export {
  getInteractivityVM,
  interactivityPlugin,
  InteractivityVM,
  parseSafeGltfPointer,
  sendInteractivityEvent,
  type InteractivityDeclaration,
  type InteractivityEventDef,
  type InteractivityFlowTarget,
  type InteractivityGraph,
  type InteractivityNode,
  type InteractivityValue,
  type InteractivityValueSocket,
  type InteractivityVariableDef,
} from './three-live/src/plugins/interactivity';
export {
  decimateGeometry,
  getLodController,
  installLodExtension,
  LOD,
  LodController,
  lodPlugin,
  materializeLodGeometry,
  parseLod,
  selectLodLevelIndex,
  type LodGroupState,
  type LodLevel,
  type LodOptions,
} from './three-live/src/plugins/lod';
export {
  installProceduralExtension,
  proceduralPlugin,
} from './three-live/src/plugins/procedural';
export {
  defineModelViewer,
  ThreeLiveElement,
  type ARLaunchOptions,
  type ARLaunchResult,
  type ARMode,
  type ARProvider,
  type CameraState,
} from './three-live/src/three-live-element';
export {
  XRAnchorElement,
  xrEnginePlugin,
  XRHostController,
  getXRHostController,
  type XRDepthMode,
  type XRHandsMode,
  type XRMode,
  type XRProfile,
  type XRSimulatorRoom,
} from './three-live/src/xr';
/** Opt-in bring-your-own-LLM scene editing (`three-live/ai`, `three-live-ai.min.js`). */
export {
  aiPlugin,
  createAIChatProvider,
  editScene,
  extractScript,
  undoEdit,
} from './three-live/src/plugins/ai';
export type {
  AIChatContentPart,
  AIChatMessage,
  AIChatProviderOptions,
  EditSceneOptions,
  EditSceneResult,
  ThreeLiveAIProvider,
} from './three-live/src/plugins/ai';
export {
  buildImageMessages,
  buildImageUserText,
  buildVisualRefinementPrompt,
  buildVisualTurnMessages,
  compileFromImage,
  detectImageMime,
  formatSpatialPriors,
  IMAGE_SYSTEM_PROMPT,
  imageRepairMessage,
  isAllowedImageUrl,
  MAX_VISUAL_TURNS,
  normalizeImageInput,
  renderComparisonSheetDataUrl,
} from './three-live/src/plugins/ai-image';
export type {
  AIImageInput,
  AISpatialCamera,
  AISpatialObject,
  AISpatialPlane,
  AISpatialPriors,
  CompileFromImageOptions,
} from './three-live/src/plugins/ai-image';
/** AI PBR textures: texture packs and image providers (part of `three-live-ai.min.js`). */
export {
  browserImageCodec,
  createAIImageProvider,
  indexedDbTextureCache,
  parseTexturePack,
  prepareAlbedo,
  serializeTexturePack,
  TEXTURE_PROMPT_SUFFIX,
  textureRequests,
} from './three-live/src/plugins/ai-texture';
export type {
  AIImageProviderOptions,
  AITextureSpec,
  GenerateTexturesOptions,
  GenerateTexturesResult,
  TextureCache,
  TextureCacheRecord,
  TextureImageCodec,
  TextureMiss,
  TexturePackEntry,
  TexturePackJSON,
  ThreeLiveImageProvider,
} from './three-live/src/plugins/ai-texture';
/** "Tap & Speak" voice editing (part of `three-live-ai.min.js`). */
export {
  hideSelectionChips,
  showSelectionChips,
} from './three-live/src/plugins/ai-select-chips';
export type {AISelectChipsState} from './three-live/src/plugins/ai-select-chips';
export {
  AIVoiceSession,
  connectVoice,
  createWebSpeechRecognizer,
  describeEditResult,
  describeVoiceSelection,
  geminiLiveAdapter,
  realtimeAdapter,
  selectByVoice,
  selectNamesByVoice,
  setSelectOnTap,
  speakableName,
  startVoiceEdit,
} from './three-live/src/plugins/ai-voice';
/** Multi-select for Tap & Speak / Talk-to-Select (part of `three-live-ai.min.js`). */
export {
  describeSelection,
  getSelection,
  parseSelectReply,
  resolveSelection,
  resolveSelectionWithModel,
  sceneSelectEntries,
  selectCamera,
  selectMessages,
  setSelection,
} from './three-live/src/plugins/ai-select';
export type {
  AIModelSelection,
  AISelectProvider,
} from './three-live/src/plugins/ai-select';
/** Talk-to-Select tier-1 matcher and push-to-talk grammar (mirrors the Rust core). */
export type {
  AISelectionEventDetail,
  AISelectionMode,
  AISelectionSource,
} from './three-live/src/plugins/ai-select';
export {
  buildSelectIndex,
  matchSelection,
  parseVoiceCommand,
} from './three-live/src/plugins/ai-select-match';
export type {
  SelectCamera,
  SelectConfidence,
  SelectIndexEntry,
  SelectMatch,
  SelectRawEntry,
  VoiceCommand,
} from './three-live/src/plugins/ai-select-match';
export type {
  AIAudioSink,
  AIMicrophoneSource,
  AISpeechRecognizer,
  AIVoiceAdapter,
  AIVoiceEditOptions,
  AIVoiceEditResult,
  AIVoiceEventDetail,
  AIVoiceProviderName,
  AIVoiceSelection,
  AIVoiceSessionOptions,
  AIVoiceState,
  AIVoiceTransport,
} from './three-live/src/plugins/ai-voice';
/** Optional spatial plugins (`three-live/spatial`, `three-live-spatial.min.js`). */
export * from './three-live/src/xr-spatial';
/** Optional simulation plugins (`three-live/sim`, `three-live-sim.min.js`). */
export * from './three-live/src/xr-sim';
/** Optional WebGPU Gaussian Splatting compute & render accelerator (`three-live/splat-webgpu`, `three-live-splat-webgpu.min.js`). */
export * from './three-live/src/xr-webgpu';
/** Optional Loop-Free `THREE.TSL` & `MeshStandardNodeMaterial` compiler (`three-live/tsl`, `three-live-tsl.min.js`). */
export * from './three-live/src/tsl';
/** Optional targeted glTF sub-node scene editing & constraint add-on (`three-live/edits`, `three-live-edits.min.js`). */
export * from './three-live/src/edits';
/** Optional studio lighting add-on (`three-live/lighting`, `three-live-lighting.min.js`): cross-platform BVH vertex AO baker (real-time GTAO is built into `three-live`, `three-live-full`, and `three-live-webgpu`). */
export * from './three-live/src/lighting';

/**
 * Declarative JSX / HTML attributes supported by the <three-live> custom element.
 */
export interface ThreeLiveAttributes {
  /** URL to glTF 2.0 binary (.glb) model. */
  'src'?: string;
  /** URL to Apple Universal Scene Description (.usdz) model for iOS Quick Look. */
  'ios-src'?: string;
  /** URL or inline script for procedural Three.js scene generation. */
  'script-src'?: string;
  /**
   * Responsive image preview shown until the 3D model (including embedded
   * textures) finishes loading. Same-origin relative paths need no extra
   * capability; cross-origin URLs require `remote_content`.
   */
  'poster'?: string;
  /**
   * Per-axis model scale "x y z" (default "1 1 1"), applied before
   * `orientation`, like `<model-viewer>`. Updates bounds and dimensions
   * (not the camera framing; call `updateFraming()`), `exportScene()` and AR.
   */
  'scale'?: string;
  /**
   * Model rotation "roll pitch yaw" (radians unless `deg`, default "0deg 0deg
   * 0deg"), a YXZ Euler applied after `scale`, like `<model-viewer>`.
   */
  'orientation'?: string;
  /** Initial camera orbit angles and distance: "theta phi [radius]" (e.g. "0deg 75deg 3m") or JSON string. */
  'camera-orbit'?: string | CameraState;
  /** Orbit center coordinate "x y z", or "auto" (default) for the model's bounding-box center. */
  'camera-target'?: string;
  /**
   * A-la-carte domain kits loaded inside the script sandbox before the scene
   * script runs (comma- or space-separated): "mechanical", "architecture",
   * "industrial", "science", "interior", "landscape", "furniture", or "all",
   * plus the optional add-ons "cad" (`three-live-cad.min.js`) and "lighting"
   * (`three-live-lighting.min.js`).
   */
  'kits'?: string;
  /** Lower bounds for camera orbit ("theta phi radius"). */
  'min-camera-orbit'?: string;
  /** Upper bounds for camera orbit ("theta phi radius"). */
  'max-camera-orbit'?: string;
  /**
   * Vertical field of view angle (default "30deg"), clamped to
   * `min-field-of-view` / `max-field-of-view` like `<model-viewer>`.
   */
  'field-of-view'?: string;
  /** Lowest field of view zoom can reach (default "12deg"). */
  'min-field-of-view'?: string;
  /** Highest field of view (default "auto", the framed 30deg). */
  'max-field-of-view'?: string;
  /** Wheel / pinch zoom speed multiplier (default 1). */
  'zoom-sensitivity'?: number | string;
  /** Pan speed multiplier (default 1). */
  'pan-sensitivity'?: number | string;
  /** Idle milliseconds before the interaction prompt appears (default 3000). */
  'interaction-prompt-threshold'?: number | string;
  /** JSON map of screen-reader strings (`front`, `upper-left`, ..., `interaction-prompt`). */
  'a11y'?: string;
  /** Send cookies / auth with model requests. */
  'with-credentials'?: boolean | string;
  /** Add Schema.org `3DModel` JSON-LD for `src` to `<head>`. */
  'generate-schema'?: boolean | string;
  /** Crossfade time in ms when `animation-name` changes (default 300). */
  'animation-crossfade-duration'?: number | string;
  /** Viewport-fill target (0.1..0.98, e.g. "0.72" or "72%", or "auto") for perspective AABB auto-framing when `camera-orbit` has no explicit radius. */
  'camera-fit-fill'?: number | string;
  /** Sub-mesh name or JSON array of mesh names to highlight with interactive selection color. */
  'selected-meshes'?: string;
  /** Exposure / lighting multiplier (`number` or `'auto'` for eye adaptation; default: 1.0). */
  'exposure'?: number | string;
  /** Minimum automatic exposure clamp (`0.05..10.0`, default: `0.35`). */
  'exposure-min'?: number | string;
  /** Maximum automatic exposure clamp (`0.05..10.0`, default: `2.5`). */
  'exposure-max'?: number | string;
  /** Adaptive exposure speed (`0.1..10.0`, default: `1.5`). */
  'exposure-speed'?: number | string;
  /** Physical time-of-day (`0..24`, `'dawn' | 'morning' | 'day' | 'noon' | 'golden-hour' | 'dusk' | 'night' | 'off'`). */
  'time-of-day'?: number | string;
  /** Declarative mood preset name (built-in or scene-authored `scene.userData.xr.moods`), numeric hour, inline JSON preset, or `'off'`. */
  'mood'?: string;
  /** Solar compass azimuth in degrees (`0..360`, default `145`). */
  'sun-azimuth'?: number | string;
  /** Daylight-dependent lamp switching mode (`'auto' | 'all-punctual' | 'on' | 'off'`, default `'auto'`). */
  'daylight-lamps'?: 'auto' | 'all-punctual' | 'on' | 'off';
  /** Maximum devicePixelRatio cap for the backing canvas (0.25 to 4.0, default: 2.0). */
  'max-dpr'?: number | string;
  /** Equirectangular HDR/LDR environment map URL. */
  'environment-image'?: string;
  /** Visible background equirectangular skybox image URL. */
  'skybox-image'?: string;
  /**
   * Projects `skybox-image` onto a ground plane this far below the camera
   * that took the photo (`"1.5m"`, unitless = meters; `0` / unset = off),
   * like `<model-viewer>`.
   */
  'skybox-height'?: string;
  /** Ground contact shadow opacity (0.0 to 1.0). */
  'shadow-intensity'?: number | string;
  /** Radial Gaussian blur falloff of contact shadow (0.0 to 1.0). */
  'shadow-softness'?: number | string;
  /** Tone mapping mode ("neutral", "aces", "agx", "reinhard", "none"). */
  'tone-mapping'?: string;
  /** Dual-Kawase bloom intensity (0.0 to 5.0). */
  'bloom'?: number | string;
  /** Luminance threshold for bloom extraction (default: 0.8). */
  'bloom-threshold'?: number | string;
  /** Blur radius multiplier for bloom passes (default: 0.5). */
  'bloom-radius'?: number | string;
  /** Declarative silhouette outline toggle or config. */
  'outline'?: boolean | string;
  /** Highlight the currently `selected-meshes` with a silhouette outline. */
  'outline-selected'?: boolean | string;
  /** Silhouette outline CSS hex color (default: "#38bdf8"). */
  'outline-color'?: string;
  /** Enable or disable interactive camera orbit/pan/zoom controls (default: true). */
  'camera-controls'?: boolean | string;
  /** Automatically start keyframe animation playback. */
  'autoplay'?: boolean | string;
  /** Name of specific glTF animation clip to play. */
  'animation-name'?: string;
  /** Name of the active KHR_materials_variants material variant. */
  'variant-name'?: string;
  /** Automatically rotate scene around the Y-axis when user is idle. */
  'auto-rotate'?: boolean | string;
  /** Delay in milliseconds before auto-rotation resumes after user interaction (default: 3000). */
  'auto-rotate-delay'?: number | string;
  /** Rate of turntable auto-rotation (e.g. "30deg", "0.5rad", "100%", default: "auto" = PI/32 rad/s, matching <model-viewer>). */
  'rotation-per-second'?: string;
  /** Enable one-tap Augmented Reality button overlay. */
  'ar'?: boolean | string;
  /** Ordered list of AR launch targets ('webxr', 'quick-look', 'scene-viewer'). */
  'ar-modes'?: string;
  /** Controls whether the model can be scaled in AR ("auto" or "fixed"). */
  'ar-scale'?: 'auto' | 'fixed';
  /** Controls whether the model is placed on horizontal surfaces ("floor") or vertical surfaces ("wall"). */
  'ar-placement'?: 'floor' | 'wall';
  /** Maximum embedded texture width/height in pixels for generated USDZ exports (`prepareUSDZ()` / Quick Look). */
  'ar-usdz-max-texture-size'?: number | string;
  /** `three-live-xr`: enables WebXR real-world light estimation (`light-estimation`) during AR sessions. */
  'xr-environment'?: boolean | string;
  /**
   * Mandatory isolation level for procedural scripts. Defaults to `'worker'`,
   * which runs the script in a dedicated Web Worker with network, storage and
   * thread-spawning capabilities revoked across the prototype chain. `'iframe'`
   * runs the Worker inside an opaque-origin `<iframe sandbox="allow-scripts">`
   * (`three-live-sandbox.html`) with a strict `connect-src 'none'` Content
   * Security Policy.
   */
  sandbox?: 'worker' | 'iframe';
  /** `'defer'` zero-rasterizes `THREE.ProceduralTexture` presets and emits deferred recipes (bit-identical hydration). */
  'procedural-textures'?: 'embed' | 'defer';
  /** `'off'` disables the element-scoped procedural preset pixel cache (default on). */
  'procedural-cache'?: 'off';
  /**
   * Capability policy granting opt-in permissions (`scripts`, `network`,
   * `remote_content`, `camera`, `microphone`, `sensors`, `storage`, `ai`,
   * `external_handoff`, or presets `none`, `viewer`, `all`).
   */
  capabilities?: ThreeLiveCapabilitiesInput;
  /**
   * Opt-in attribute allowing client-modified Three.js script strings
   * (`executeScript(code)` and inline `<script type="text/three">`).
   * Alias for the `scripts` capability.
   */
  'allow-client-scripts'?: boolean | string;
  /** `three-live-ai`: Chat Completions-compatible endpoint (your proxy or a local model) for `editScene()`. */
  'ai-endpoint'?: string;
  /** `three-live-ai`: model name sent to `ai-endpoint`. */
  'ai-model'?: string;
  /** `three-live-ai`: provider protocol for `ai-endpoint` (`'ai-chat'`, the default). */
  'ai-provider'?: 'ai-chat';
  /** `three-live-ai`: OpenAI-compatible Images endpoint (`/v1/images/generations`) for AI textures (`userData.xr.material.prompt`). */
  'ai-image-endpoint'?: string;
  /** `three-live-ai`: model name sent to `ai-image-endpoint`. */
  'ai-image-model'?: string;
  /** `three-live-ai`: `'auto'` (default) generates missing AI textures when an image endpoint is configured; `'manual'` waits for `el.generateTextures()`. */
  'ai-textures'?: 'auto' | 'manual';
  /** `three-live-ai`: URL of a texture pack (`scene.textures.json`) for AI textures. */
  'texture-pack'?: string;
  /** `three-live-webgpu`: scene rendering backend (`'auto'`, `'webgpu'`, or `'webgl2'`). */
  renderer?: 'auto' | 'webgpu' | 'webgl2' | string;
  /** `three-live-studio` / `shadowMapsPlugin`: multi-light depth shadow maps (`'auto'`, `'pcf'`, `'pcss'`, or `'off'`). */
  'shadow-maps'?: ShadowMapsMode | string;
  /** Directional shadow-map resolution (`512`–`4096`, or `'auto'`: 1024, or 2048 for scenes larger than 8 m radius). */
  'shadow-map-size'?: number | 'auto' | string;
  'max-local-shadow-lights'?: number | 'auto' | string;
  'max-active-local-lights'?: number | 'auto' | 'unlimited' | string;
  quality?: 'auto' | 'low' | 'medium' | 'high' | 'ultra' | string;
  /** Real-time screen-space AO (`three-live`, `three-live-full`, `three-live-webgpu`): `'gtao'`, `'auto'` (desktop only), `'bake'` (baked vertex AO for export), or `'off'` (default). */
  'ambient-occlusion'?: AmbientOcclusionMode | string;
  /** Screen-space AO strength (`0.0` to `2.0`, default `1.0`). */
  'ambient-occlusion-intensity'?: number | string;
  /** World-space AO sampling radius in meters or `'auto'` (default: `clamp(0.08 * sceneRadius, 0.05, 1.5)`). */
  'ambient-occlusion-radius'?: number | 'auto' | string;
  /** GTAO quality: `'low'` (half-res, 8 samples), `'medium'` (default, full-res, 12), `'high'` (full-res, 16). */
  'ambient-occlusion-quality'?: AmbientOcclusionQuality | string;
  /** `three-live-walkthrough`: triangle count threshold above which untagged meshes auto-degrade to OBB collision (`10000` default; `0` disables). */
  'collision-max-mesh-tris'?: number | string;
  /** `three-live-walkthrough`: Arrow-key preset (`'turn'` default: `ArrowLeft`/`ArrowRight` turn yaw, `Alt+Arrow*` strafe/pitch; `'look'`: twin-stick arrows look; `'strafe'`: legacy duplicate of WASD). */
  'arrow-keys'?: WalkthroughArrowKeysMode | string;
  /** `three-live-walkthrough`: Keyboard turn rate in deg/s (`85` default, clamped `[15, 360]`; pitch scales by `0.75`). */
  'turn-speed'?: number | string;
  /** `three-live-walkthrough`: Optional JSON partial map of `WalkthroughAction` to `KeyboardEvent.code[]` overrides (e.g. `'{"jump":[]}'`). */
  'key-bindings'?: string;
  /** `three-live/splat-webgpu`: Gaussian splatting backend (`'auto'`, `'webgpu'`, `'hybrid'`, or `'webgl2'`). */
  'splat-renderer'?: 'auto' | 'webgpu' | 'hybrid' | 'webgl2' | string;
  /** `three-live/spatial` / `three-live/splat-webgpu`: Spherical Harmonics view-dependent color quality (`'normal'` or `'high'`). */
  'splat-quality'?: 'normal' | 'high' | string;
  /** Allow cross-origin `.splat` / `.spz` URLs on `userData.xr.splatUrl`. */
  'allow-remote-splats'?: boolean | string;
  /** `three-live-ai`: tapping a mesh selects it (tap again to clear; Shift/Ctrl/Cmd-tap or long-press adds to `el.selectedMeshes`). */
  'ai-select-on-tap'?: boolean | string;
  /** `three-live-ai`: show a mic button (push-to-talk, or a realtime session when `ai-voice-url` is set). */
  'ai-voice-button'?: boolean | string;
  /** `three-live-ai`: `wss://` realtime voice endpoint (your proxy or an ephemeral-token URL) for the mic button. */
  'ai-voice-url'?: string;
  /** `three-live-ai`: realtime voice protocol for `ai-voice-url` (`'ai-realtime'`, the default, or `'gemini-live'`). */
  'ai-voice-provider'?: 'ai-realtime' | 'gemini-live';
  /** `three-live-ai`: model name sent in the realtime session setup. */
  'ai-voice-model'?: string;

  // React 19 / JSX Event Listeners
  onload?: (e: CustomEvent<{model: GLBData}>) => void;
  onerror?: (e: CustomEvent<{error: any}>) => void;
  'onthree-load'?: (
    e: CustomEvent<{model: GLBData; source?: 'src' | 'model'}>,
  ) => void;
  'onthree-error'?: (
    e: CustomEvent<{error: any; message: string; stage: string}>,
  ) => void;
  'onthree-context-lost'?: (e: CustomEvent<{originalEvent?: Event}>) => void;
  'onthree-context-restored'?: (
    e: CustomEvent<{originalEvent?: Event}>,
  ) => void;
  onmeshclick?: (e: CustomEvent<HitDetail>) => void;
  'oncamera-change'?: (e: CustomEvent<CameraDetail>) => void;
  'oninteract-stopped'?: (e: CustomEvent<{source: string}>) => void;
  'onvariant-applied'?: (e: CustomEvent<{variantName: string | null}>) => void;
  'onassets-resolved'?: (
    e: CustomEvent<{resolved: readonly unknown[]; diagnostics: readonly unknown[]}>,
  ) => void;
  'onar-status'?: (
    e: CustomEvent<{
      status: 'session-started' | 'not-presenting' | 'failed';
      error?: any;
    }>,
  ) => void;
  'onthree-capability-denied'?: (
    e: CustomEvent<CapabilityDeniedDetail>,
  ) => void;

  // Standard HTML / JSX attributes
  id?: string;
  className?: string;
  class?: string;
  style?: any;
  ref?: any;
  key?: any;
  slot?: string;
  tabIndex?: number;
  role?: string;
  'aria-label'?: string;
  children?: any;

  // --- Opt-in XR, Spatial & Simulation plugin attributes (`three-live-xr`, `three-live-spatial`, `three-live-sim`) ---
  /** WebXR session target mode ("ar", "vr", "inline", or "auto"). */
  'xr-mode'?: XRMode;
  /** Real-world hardware depth occlusion or physics mode ("occlusion", "occlusion-physics", "mesh", "none"). */
  'xr-depth'?: XRDepthMode;
  /** 25-joint hand tracking and gesture recognition mode ("gestures", "joints", "pinch", "none"). */
  'xr-hands'?: XRHandsMode;
  /** Desktop 3D room preview environment, unrelated to `three-live/sim` ("living-room", "office", "tabletop", "none"). */
  'xr-simulator'?: XRSimulatorRoom;
  /** Spatial UI profile ("quest3", "android-xr", "visionos", "auto"). */
  'xr-profile'?: XRProfile;
  /** Play procedural Web Audio earcons and haptics on spatial interactions. */
  'sound-feedback'?: boolean | string;
  /** Spatial plugin: enables plane/mesh detection; include "reticle" for a gaze reticle. */
  'world-understanding'?: boolean | string;
  /** Spatial plugin: pinch in empty space to paint 3D tubes (optional `#rrggbb` color). */
  'spatial-paint'?: boolean | string;
  /** Spatial plugin: 3D dimension callouts and AR tape measure ("bounds", "tape", "all", "none"). */
  'spatial-measure'?: boolean | 'bounds' | 'tape' | 'all' | 'none' | string;
  /** Default display unit for `spatial-measure` ("auto", "m", "cm", "mm", "in", "ft-in"). */
  'measure-unit'?: DimensionUnit;
  /** Spatial plugin: socket, grid, surface, and angle snapping ("grid", "surface", "sockets", "all", "none"). */
  'magnetic-snap'?:
    | boolean
    | 'grid'
    | 'surface'
    | 'sockets'
    | 'all'
    | 'none'
    | string;
  /** Cartesian snap grid step in meters ("0.05" or "0.05 0.05 0.05"). */
  'snap-grid'?: number | string;
  /** Rotational yaw snap increment in degrees (0 to 180). */
  'snap-angle'?: number | string;
  /** Spatial plugin: hands-free eye/head gaze reticle and dwell selection ("auto", "none", or boolean). */
  'gaze-dwell'?: boolean | 'auto' | 'none' | string;
  /** Default dwell duration in milliseconds for `gaze-dwell` (250 to 10000, default: 1200). */
  'dwell-time'?: number | string;
  /** Spatial plugin: normalized [0..1] multi-part exploded-view factor. */
  'explode'?: number | string;
  /** Multi-part explosion vector strategy ("radial", "axial-x", "axial-y", "axial-z", "hierarchical"). */
  'explode-mode'?: ExplodeMode;
  /** Multiplier applied to per-part explosion distances (default: 1.0). */
  'explode-scale'?: number | string;
  /** Real-time cross-section clipping plane ("none", "x:0", "y:0.2", "-z:0", "interactive"). */
  'section-plane'?: string;
  /** Visibility mode for `__xr_section_gizmo__` ("auto", "always", or "none"; default: "auto"). */
  'section-gizmo'?: 'auto' | 'always' | 'none';
  /** `"solid"` fills cut closed meshes with flat poché caps under `section-plane` (default `"none"`). */
  'section-cap'?: 'none' | 'solid';
  /** Optional matte poché hex color (`#rrggbb` / `#rgb`) for exposed back-faces and `section-cap="solid"` caps under `section-plane`. */
  'section-cap-color'?: string;
  /**
   * Dollhouse cutaway for meshes with a `userData.xr.cutaway` trait: they hide
   * while the camera is on their outward side ("auto", default) or always
   * render ("off"). Toggling needs no recompile.
   */
  'cutaway'?: 'auto' | 'off';
  /** Spatial plugin: persist manipulated anchor transforms under an optional storage namespace. */
  'persistent-anchors'?: boolean | string;
  /** Sync persisted anchor transforms into `#xr-state=<base64url>` for zero-backend link sharing. */
  'persist-url-hash'?: boolean | string;
  /** Spatial plugin: XR locomotion mode ("teleport", "snap-turn", "smooth", "teleport snap-turn", "none"). */
  'locomotion'?: boolean | string;
  /** Thumbstick snap-turn increment in degrees (default: 30). */
  'snap-turn-deg'?: number | string;
  /** Show a 120ms peripheral FOV comfort vignette on teleport/turn (default: true). */
  'comfort-vignette'?: boolean | string;
  /** Spatial plugin: join a multi-user room via BroadcastChannel ID or `wss://` relay URL. */
  'shared-room'?: string;
  /** Local display name broadcast to peers in `shared-room` (max 32 chars). */
  'peer-name'?: string;
  /** Local avatar visor & laser color (`#rrggbb`) in `shared-room`. */
  'peer-color'?: string;
  /** Opt-in WebRTC voice signaling relay (offer/answer/ICE) and `voiceGain` helpers in `shared-room`. Apps own `RTCPeerConnection` and audio. */
  'shared-room-voice'?: boolean | string;
  /** three-live/sim: character camera mode, or `none` to disable the character. */
  'character-controller'?:
    | 'third-person'
    | 'first-person'
    | 'top-down'
    | 'fixed-camera'
    | 'none';
  /**
   * three-live/sim: when the follow camera engages. `on-input` keeps the initial
   * orbit framing until the first movement or jump input (overrides the
   * `character.cameraEngage` trait); `immediate` is the default.
   */
  'character-camera'?: 'immediate' | 'on-input';
  /** three-live/sim: character speed override (m/s). */
  'character-speed'?: number | string;
  /** three-live/sim: character jump velocity override (m/s). */
  'character-jump'?: number | string;
  /** three-live/sim: on-screen joystick (`auto` shows it on touch screens). */
  'touch-joystick'?: 'auto' | 'always' | 'none';
  /** three-live/sim: `false` or `none` pauses steering agents. */
  'steering-agents'?: boolean | string;
  /** three-live/sim: firing mode (empty means `projectile`). */
  'hit-zones'?: '' | 'projectile' | 'hitscan' | 'contact' | 'off';
  /** three-live/sim: shots per second (default: 4). */
  'fire-rate'?: number | string;
  /** three-live/sim: projectile speed in m/s (default: 14). */
  'projectile-speed'?: number | string;
  /** three-live/sim: projectile gravity in m/s² (default: 0). */
  'projectile-gravity'?: number | string;
  /** three-live/sim: integrity removed per hit (default: 25). */
  'hit-amount'?: number | string;
  /** three-live/sim: enables objectives and scoring (`none` disables). */
  'objectives'?: boolean | string;
  /** three-live/sim: scenario countdown in seconds. */
  'scenario-timer'?: number | string;
  /** three-live/sim: score that passes the scenario. */
  'target-score'?: number | string;
  /** three-live/sim: attempts before the scenario fails. */
  'attempts'?: number | string;
  /** three-live/sim: score HUD style. */
  'sim-hud'?: 'auto' | 'minimal' | 'none';
  /** three-live/sim: plays procedural audio cues (`muted` disables). */
  'synth-audio'?: boolean | string;
  /** three-live/sim: cue volume from 0 to 1 (default: 0.7). */
  'synth-volume'?: number | string;
  /** Register WebMCP browser AI tools on `navigator.modelContext`. */
  'webmcp'?: boolean | string;
  /** Opt-in gate allowing WebMCP `capture_xr_view` to include the 8x8 depth grid. */
  'webmcp-allow-depth'?: boolean | string;
  /** Omit `headPosition` from WebMCP `inspect_xr_scene` responses. */
  'webmcp-omit-pose'?: boolean | string;

  'onxr-object-detected'?: (e: CustomEvent<Detection3D>) => void;
  'onappend-animation'?: (e: CustomEvent<{name: string}>) => void;
  'ondetach-animation'?: (e: CustomEvent<{name: string}>) => void;
  'onxr-transcription'?: (e: CustomEvent<TranscriptEvent>) => void;
  'onxr-hold-to-ask'?: (
    e: CustomEvent<{mesh: string; transcript: string; prompt: string}>,
  ) => void;
  'onxr-handles-change'?: (
    e: CustomEvent<{mesh: any; scale: number; yawDeg: number}>,
  ) => void;
  'onxr-paint-stroke'?: (
    e: CustomEvent<{index: number; points: number; lengthMeters: number}>,
  ) => void;
  onmeasurecomplete?: (
    e: CustomEvent<{
      start: [number, number, number];
      end: [number, number, number];
      distanceMeters: number;
      formatted: string;
    }>,
  ) => void;
  onxrsnap?: (
    e: CustomEvent<{
      node: any;
      socket: any;
      position: [number, number, number];
      quaternion: [number, number, number, number];
      mode: 'socket' | 'grid' | 'surface' | 'angle';
    }>,
  ) => void;
  onxrunsnap?: (e: CustomEvent<{node: any; socket: any}>) => void;
  ongazeenter?: (
    e: CustomEvent<{node: any; point: [number, number, number]}>,
  ) => void;
  ongazeleave?: (e: CustomEvent<{node: any}>) => void;
  ongazedwell?: (
    e: CustomEvent<{
      node: any;
      point: [number, number, number];
      action: 'select' | 'ask';
    }>,
  ) => void;
  onexplodechange?: (
    e: CustomEvent<{
      factor: number;
      source: 'attribute' | 'gesture' | 'api' | 'peer';
    }>,
  ) => void;
  onanchorsrestored?: (
    e: CustomEvent<{
      count: number;
      source: 'xr-anchor' | 'storage' | 'url-hash';
    }>,
  ) => void;
  onxrteleport?: (
    e: CustomEvent<{
      from: [number, number, number];
      to: [number, number, number];
      yawDeg: number;
    }>,
  ) => void;
  onpeerjoin?: (
    e: CustomEvent<Pick<RemotePeerState, 'peerId' | 'name' | 'color'>>,
  ) => void;
  onpeerleave?: (
    e: CustomEvent<Pick<RemotePeerState, 'peerId' | 'name' | 'color'>>,
  ) => void;
  onpeersync?: (e: CustomEvent<{peerId: string; nodeId: string}>) => void;
  onpeergrabconflict?: (
    e: CustomEvent<{peerId: string; nodeId: string}>,
  ) => void;
  onpeerrtcsignal?: (
    e: CustomEvent<{
      peerId: string;
      targetPeerId: string;
      signalType: 'offer' | 'answer' | 'ice';
      sdp: string | null;
      candidate: string | null;
      sdpMid: string | null;
      sdpMLineIndex: number | null;
    }>,
  ) => void;
  onxraudioplay?: (
    e: CustomEvent<{
      node: string;
      meshIndex: number;
      preset: string | null;
      src: string | null;
      gain: number;
      pan: number;
      triggerCount: number;
    }>,
  ) => void;
  /** three-live/sim events. */
  onxrcollision?: (
    e: CustomEvent<{
      nodeId: string;
      otherId: string;
      normal: [number, number, number];
      impactSpeed: number;
    }>,
  ) => void;
  onxrsleep?: (e: CustomEvent<{nodeId: string}>) => void;
  oncharacterjump?: (
    e: CustomEvent<{nodeId: string; position: [number, number, number]}>,
  ) => void;
  oncharacterland?: (
    e: CustomEvent<{nodeId: string; fallSpeed: number}>,
  ) => void;
  onagentstatechange?: (
    e: CustomEvent<{nodeId: string; state: string; targetId: string | null}>,
  ) => void;
  onagentreach?: (
    e: CustomEvent<{
      agentId: string;
      targetId: string;
      position: [number, number, number];
    }>,
  ) => void;
  onxrhit?: (
    e: CustomEvent<{
      targetId: string;
      /** Shooter node name, or `'user'`. */
      sourceId: string;
      amount: number;
      remaining: number;
      point: [number, number, number];
    }>,
  ) => void;
  onxrdepleted?: (
    e: CustomEvent<{targetId: string; group: string; scoreValue: number}>,
  ) => void;
  onxrzoneenter?: (
    e: CustomEvent<{zoneId: string; nodeId: string; group: string}>,
  ) => void;
  onxrzoneexit?: (
    e: CustomEvent<{zoneId: string; nodeId: string; group: string}>,
  ) => void;
  onxrspawn?: (
    e: CustomEvent<{spawnerId: string; instanceId: string; index: number}>,
  ) => void;
  onxrobjective?: (
    e: CustomEvent<{
      nodeId: string;
      tag: string;
      type: string;
      amount: number;
      totalScore: number;
      remainingRequired: number;
      outOfOrder: boolean;
    }>,
  ) => void;
  onxrscorechange?: (
    e: CustomEvent<{
      score: number;
      delta: number;
      attemptsLeft: number | null;
      timeRemaining: number | null;
    }>,
  ) => void;
  onxrscenarioend?: (
    e: CustomEvent<{
      outcome: 'pass' | 'fail' | 'timeout';
      finalScore: number;
      elapsedSec: number;
    }>,
  ) => void;
}

/** Host contract v1 exposed to `three-live-compiler-bundle` before sandbox hardening. */
export interface ThreeLiveHostContractV1 {
  readonly version: 1;
  now?(): number;
  log?(level: 'info' | 'warn' | 'error', message: string): void;
  charge?(units: number): void;
  texturePackLookup?(
    key: string,
    spec: {prompt: string; size: number; seed: number},
  ): Uint8Array | null | undefined;
  texturePackToken?(): number;
  evalScript?(wrappedSource: string): void;
  decodeImage?(
    bytes: Uint8Array,
  ): {width: number; height: number; rgba: Uint8Array} | null | undefined;
}

/** Options controlling animation baking during GLB / USDZ serialization. */
export interface ConvertAnimOptions {
  animateFn?: (time: number) => void;
  animateCallback?: (time: number) => void;
  duration?: number;
  fps?: number;
  bakeAnimations?: boolean;
}

/** Options for `installSandboxHardening()`. */
export interface SandboxHardeningOptions {
  disableSyncCompile?: boolean;
}

/** Supported `globalThis.__three_live_host__` contract version (`1`). */
export declare const HOST_CONTRACT_VERSION = 1;
/** Pure-JS UTF-8 string -> `Uint8Array` encoder. */
export declare function pureJsUtf8Encode(str: string): Uint8Array;
/** Pure-JS UTF-8 `Uint8Array` -> string decoder. */
export declare function pureJsUtf8Decode(
  input: ArrayBuffer | ArrayBufferView,
): string;
/** Installs `TextEncoder`, `TextDecoder`, `performance.now`, and `console` shims if absent. */
export declare function installCompilerPolyfills(): void;
/** Compiles a Three-Live JS script into a binary glTF 2.0 (`.glb`) `Uint8Array`. */
export declare function compileToGLB(
  script: string,
  options?: ConvertAnimOptions,
): Uint8Array;
/** Options for USDZ compilation and GLB-to-USDZ transcoding. */
export interface USDZOptions extends ConvertAnimOptions {
  /** Optional ambient occlusion mode (`'off' | 'auto' | 'bake' | 'gtao'`). */
  ambientOcclusion?: 'off' | 'auto' | 'bake' | 'gtao';
  /** Strength multiplier applied to baked AO (`0..2`, default `1.0`). */
  ambientOcclusionIntensity?: number;
  /** World-space AO radius in meters (`0.05..10`), or `'auto'` for `0.08 * sceneRadius`. */
  ambientOcclusionRadius?: number | 'auto';
  /** When `true` (floor placement), emits horizontal plane anchoring attributes; when `false` (wall), omits them. */
  includeAnchoringProperties?: boolean;
  /** Maximum texture width/height in pixels (`ar-usdz-max-texture-size`). */
  maxTextureSize?: number;
}
/** Compiles a Three-Live JS script into an Apple 64-byte aligned `.usdz` `Uint8Array`. */
export declare function compileToUSDZ(
  script: string,
  options?: USDZOptions,
): Uint8Array;
/** Transcodes a binary `.glb` buffer into an Apple 64-byte aligned `.usdz` `Uint8Array`. */
export declare function glbToUSDZ(
  glbBytes: Uint8Array | ArrayBuffer,
  options?: USDZOptions,
): Uint8Array;
/** Executes one synchronous JSON AI scene-editing / selection / texture / voice op. */
export declare function aiCall(requestJson: string): string;
/** Resets `globalThis.scene`, `camera`, `animate`, and non-baseline globals. */
export declare function resetScene(): void;
/** Validates byte length + standalone syntax and wraps `script` in an isolated IIFE scope. */
export declare function wrapIsolatedScript(script: string): string;
/** Serializes the currently populated `globalThis.scene` to a binary GLB `Uint8Array`. */
export declare function serializeCurrentSceneToGLB(
  options?: ConvertAnimOptions,
): Uint8Array;
/** Serializes the currently populated `globalThis.scene` to a 64-byte aligned USDZ `Uint8Array`. */
export declare function serializeCurrentSceneToUSDZ(
  options?: USDZOptions,
): Uint8Array;
/** Installer function that registers a pluggable domain kit or extension onto `THREE`. */
export type CompilerExtensionInstaller = (threeNs: any, reg: any) => void;
/** Registers and installs a pluggable domain kit or authoring extension before `installSandboxHardening()`. */
export declare function registerExtension(
  installer: CompilerExtensionInstaller,
  name?: string,
): void;
/** Alias for `registerExtension` exported by `three-live/author` and `three-live/compiler-bundle`. */
export declare function registerCompilerExtension(
  installer: CompilerExtensionInstaller,
  name?: string,
): void;
/** Replays any queued worker/compiler extension installers prior to `installSandboxHardening()`. */
export declare function applyPendingCompilerExtensions(): void;
/** Returns deduplicated plugin and extension names registered on the hosted compiler realm (pre-hardening). */
export declare function getRegisteredExtensions(): string[];
/** Locks down dynamic code evaluation, freezes prototypes/registry, and hides `__three_live_host__`. */
export declare function installSandboxHardening(
  options?: SandboxHardeningOptions,
): void;

/** JSX/HTML attributes for `<extra-model>` child elements inside `<three-live>` or `<model-viewer>`. */
export interface ExtraModelAttributes {
  src?: string;
  offset?: string;
  orientation?: string;
  scale?: string;
  'animation-name'?: string;
  background?: boolean | string;
}

/**
 * Drop-in `<model-viewer>` compatibility alias for `ThreeLiveElement`
 * (registered automatically by `three-live/viewer` or via `defineModelViewer()`).
 */
export type {
  AdaptiveAoMode,
  AdaptiveEffectHints,
  AdaptiveMirrorMode,
  AdaptiveQualityState,
  AdaptiveQualityTier,
  CaptureOptions,
  PerfStats,
  QualityChangeDetail,
  QualityPreset,
  QualityPresetAoQuality,
  QualityPresetConfig,
} from './three-live/src/three-js-view';
export type ModelViewerElement = ThreeLiveElement;

/** Drop-in `<model-viewer>` JSX/HTML attribute alias for `ThreeLiveAttributes`. */
export type ModelViewerAttributes = ThreeLiveAttributes;

declare global {
  namespace JSX {
    interface IntrinsicElements {
      'three-live': ThreeLiveAttributes;
      'model-viewer': ModelViewerAttributes;
      'extra-model': ExtraModelAttributes;
    }
  }

  interface HTMLElementTagNameMap {
    'three-live': ThreeLiveElement;
    'model-viewer': ModelViewerElement;
    'extra-model': ExtraModelElement;
    'xr-anchor': XRAnchorElement;
  }
}

declare module './three-live/src/three-live-element' {
  interface ThreeLiveElement {
    /** Drops this element's procedural preset pixel cache (installed with script support). */
    clearProceduralCache?(): void;
    /** Programmatically mounts a DOM element as an interactive 3D spatial panel (`three-live/xr-engine`). */
    mountSpatialPanel?(
      spec: SpatialPanelSpec,
      element: HTMLElement,
      customViewer?: unknown,
    ): SpatialPanelHandle;
    /** Updates an existing spatial panel's spec in place (`three-live/xr-engine`). */
    updateSpatialPanel?(
      id: string,
      patch: Partial<Omit<SpatialPanelSpec, 'id'>>,
      customViewer?: unknown,
    ): boolean;
    /** Unmounts a programmatically mounted spatial panel (`three-live/xr-engine`). */
    unmountSpatialPanel?(id: string, customViewer?: unknown): boolean;
    /** Returns normalized copies of all programmatically mounted spatial panels (`three-live/xr-engine`). */
    getSpatialPanels?(): NormalizedSpatialPanelSpec[];
    /** Returns the current model-local position and quaternion of a mounted spatial panel (`three-live/xr-engine`). */
    getSpatialPanelPose?(id: string): SpatialPanelPose | null;
    /** Projects a named glTF scene node onto 2D viewport coordinates (`three-live/xr-engine`). */
    projectNodeToScreen?(
      nodeName: string,
      offset?: [number, number, number],
      customViewer?: unknown,
    ): ProjectedScreenPoint | null;
  }
}
