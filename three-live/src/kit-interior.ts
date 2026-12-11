/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * @fileoverview Parametric Interior, Millwork & Wet-Room Fixtures domain kit
 * bundle for `<three-live>` and `<xr-live>`
 * (`three-live-kit-interior.min.js` / `three-live/kits/interior`).
 */

import {registerPlugin} from './plugin';
import {
  type CabinetBaseStyle,
  type CabinetConstruction,
  type CabinetDoorStyle,
  type CabinetFrontSpec,
  type CabinetGroupOptions,
  type CabinetHardwareStyle,
  type CabinetInteractiveFrontInfo,
  type CabinetOptions,
  type CabinetOverlay,
  type CabinetRunLegSpec,
  type CabinetRunModuleSpec,
  type CabinetRunOptions,
  type CabinetType,
  type CountertopCutoutSpec,
  type CountertopEdgeProfile,
  type CountertopGeometryOptions,
  type CountertopOptions,
  type FaucetOptions,
  type FinishZoneCutoutSpec,
  type FinishZoneOptions,
  installInteriorKit,
  type InteriorClearanceSpec,
  type InteriorClearanceStandard,
  type InteriorFinishPreset,
  interiorKitPlugin,
  type InteriorMaterialSlot,
  type InteriorMaterialSlotMap,
  MAX_INT_CUTOUTS,
  MAX_INT_FRONTS,
  MAX_INT_MODULES,
  MAX_INT_SEGMENTS,
  type ShowerEnclosureOptions,
  type ShowerNicheSpec,
  type SinkOptions,
  type ToiletOptions,
  type TubOptions,
  type VanityOptions,
} from './kits/interior';

registerPlugin(interiorKitPlugin);

export {
  installInteriorKit,
  interiorKitPlugin,
  MAX_INT_CUTOUTS,
  MAX_INT_FRONTS,
  MAX_INT_MODULES,
  MAX_INT_SEGMENTS,
  type CabinetBaseStyle,
  type CabinetConstruction,
  type CabinetDoorStyle,
  type CabinetFrontSpec,
  type CabinetGroupOptions,
  type CabinetHardwareStyle,
  type CabinetInteractiveFrontInfo,
  type CabinetOptions,
  type CabinetOverlay,
  type CabinetRunLegSpec,
  type CabinetRunModuleSpec,
  type CabinetRunOptions,
  type CabinetType,
  type CountertopCutoutSpec,
  type CountertopEdgeProfile,
  type CountertopGeometryOptions,
  type CountertopOptions,
  type FaucetOptions,
  type FinishZoneCutoutSpec,
  type FinishZoneOptions,
  type InteriorClearanceSpec,
  type InteriorClearanceStandard,
  type InteriorFinishPreset,
  type InteriorMaterialSlot,
  type InteriorMaterialSlotMap,
  type ShowerEnclosureOptions,
  type ShowerNicheSpec,
  type SinkOptions,
  type ToiletOptions,
  type TubOptions,
  type VanityOptions,
};
