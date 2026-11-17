import { defineModule } from "../../../platform/modules";

export {
  PRIVACY_EDITOR_VERSION,
  PRIVACY_EFFECT_TYPES,
  PrivacyCanvas,
  PrivacyControlPanel,
  PrivacyEditor,
  clampPrivacyRect,
  createPrivacyId,
  createPrivacyLayer,
  drawBlurredRegion,
  drawPixelatedRegion,
  drawPrivacyEffect,
  intersectPrivacyRects,
  logicalRectForElement,
  normalizePrivacyItem,
  normalizePrivacyLayer,
  normalizeSmartMasks,
  patchPrivacyLayer,
  privacyLayerHasActiveMasks,
  privacyLayerHasMasks,
} from "../vendor/gravity-privacy-editor/1.2.0-rc.1/index.js";

export const PRIVACY_EDITOR_SHARED_VERSION = "1.2.0-rc.1";

export const privacyEditorModule = defineModule({
  id: "shared.privacy-editor",
  name: "隐私打码编辑器",
  scope: "shared",
  description: "可版本化的隐私图层、模糊/马赛克渲染、框选编辑器、控制面板与宿主适配契约。",
});
