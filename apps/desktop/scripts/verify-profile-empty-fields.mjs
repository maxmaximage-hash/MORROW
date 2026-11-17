import assert from "node:assert/strict";
import {
  normalizeProfileForPreview,
  profileValueOrPlaceholder,
} from "../src/modules/shared/account-profile/profile.js";

assert.equal(normalizeProfileForPreview({ signature: "" }).signature, "");
assert.equal(normalizeProfileForPreview({ signature: "新的签名" }).signature, "新的签名");
assert.equal(normalizeProfileForPreview({}).signature, "认真生活，也认真表达。");
assert.equal(profileValueOrPlaceholder("", "个性签名"), "");
assert.equal(profileValueOrPlaceholder(undefined, "个性签名"), "个性签名");

console.log("MORROW 账号签名空值验证通过：空字符串可编辑、可预览、不会恢复默认文字。");
