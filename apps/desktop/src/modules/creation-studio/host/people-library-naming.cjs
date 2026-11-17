"use strict";

const path = require("node:path");

const SOURCE_PREFIX_PATTERN = /^(?:小红书(?:用户|头像|图片)?|red\s*book|xhs)\s*[-_—–:：]\s*/i;
const SOURCE_SUFFIX_PATTERN = /\s*[-_—–]\s*(?:小红书(?:用户|头像|图片)?|red\s*book|xhs)(?:\s*[-_—–]\s*[a-z0-9]{6,64})?\s*$/i;
const DUPLICATE_SUFFIX_PATTERN = /(?:\s*\(\d+\)|\s+(?:copy|副本))\s*$/i;

function cleanPersonDisplayName(value) {
  const original = String(value || "").trim();
  let cleaned = original;
  for (let pass = 0; pass < 2; pass += 1) {
    cleaned = cleaned
      .replace(DUPLICATE_SUFFIX_PATTERN, "")
      .replace(SOURCE_SUFFIX_PATTERN, "")
      .replace(SOURCE_PREFIX_PATTERN, "")
      .trim();
  }
  return cleaned || original;
}

function personNameFromAvatarFile(filePath) {
  const baseName = path.basename(String(filePath || ""), path.extname(String(filePath || "")));
  return cleanPersonDisplayName(baseName) || baseName.trim() || "未命名";
}

module.exports = Object.freeze({
  cleanPersonDisplayName,
  personNameFromAvatarFile,
});
