import { MomentsContentEditor, useMomentsMediaSensors } from "../modules/shared/moments-workspace/editor.jsx";
import { useMomentsImageViewer } from "../modules/shared/moments-workspace/viewer.jsx";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { privateDomainAppManifest, privateDomainWorkspaceLayout } from "../apps/private-domain/manifest";
import { assetTrashPurgeAt, daysUntilAssetPurge, purgeExpiredAssetRecords } from "../modules/private-domain/asset-trash";
import { normalizeProfileForPreview, ProfileAssetUploaders } from "../modules/shared/account-profile/index.jsx";
import { createPublishStagingDescriptor } from "../modules/shared/asset-folder";
import { mediaFileIndex } from "../modules/shared/media/media-file-index.mjs";
import { publishWatermarkPreset, WatermarkPreviewImage } from "../modules/private-domain/watermark/index.jsx";
import { isMomentsImageFile, isMomentsMediaFile, isMomentsVideoFile, MomentsDateField, MomentsSelectField, readMomentsMediaFiles, reorderMomentsImages, replaceMomentsImage, validateMomentsContent } from "../modules/shared/moments-editor/index.jsx";
import { momentsDragItemIds } from "../modules/shared/moments-editor/drag-identity.mjs";
import { FittedPhonePreview, MomentsDetailPreview, MomentsPublishPreview, MomentsTimelinePreview, PhoneDeviceFrame } from "../modules/shared/moments-preview/index.jsx";
import { SortableWorkspace } from "../modules/shared/workspace-layout/index.jsx";
import { morrowThumbnailUrl } from "../modules/shared/media/thumbnail.js";
import { mediaAnnotationFor, normalizeMediaAnnotationMap, pruneMediaAnnotationMap, stableMediaIdentity } from "../modules/shared/media-annotation/index.mjs";
import { PrivacyPreviewImage } from "../modules/shared/media-annotation/preview.jsx";
import { copyTextToClipboardBestEffort, startPublishCollectionRequest } from "./publish-collection-request.mjs";
import {
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  CalendarBlank,
  CalendarX,
  Check,
  CellSignalHigh,
  ClockCounterClockwise,
  FolderOpen,
  DeviceMobile,
  ImageSquare,
  MapPin,
  MagnifyingGlass,
  PencilSimple,
  Plus,
  Tag,
  Trash,
  X,
} from "@phosphor-icons/react";

const SLOT_DEFS = [
  { id: "afternoon", name: "下午" },
  { id: "evening", name: "晚上" },
  { id: "late", name: "深夜" },
];

const CONTENT_TYPES = [
  { id: "ad", name: "广告", tone: "amber" },
  { id: "work", name: "作品", tone: "blue" },
  { id: "case", name: "案例", tone: "green" },
  { id: "share", name: "分享", tone: "purple" },
];

const LIBRARY_RENDER_BATCH = 90;
const PREVIEW_HOME_LIMIT = 60;
const AD_STATUS_ACTIVE = "active";
const AD_STATUS_PAUSED = "paused";
const ROOT_ASSET_FIELDS = new Set(["contentType", "text", "images", "location", "visibility", "tags", "mediaAnnotations", "assetModel", "imageSetId", "adStatus", "copyVariants"]);

const DEMO_IMAGES = [
  "/demo/detail-post-01.jpg",
  "/demo/detail-post-02.png",
  "/demo/detail-post-03.png",
  "/demo/person-01.png",
  "/demo/person-02.png",
  "/demo/person-03.png",
];

const INITIAL_POSTS = [
  { id: "plan-01", date: "2026-07-05", slot: "afternoon", contentType: "case", order: 0, text: "一个人的展示面，决定了别人愿不愿意继续了解你。今天分享一组学员改造前后的对比。", location: "杭州", status: "pending", images: DEMO_IMAGES.slice(0, 3) },
  { id: "plan-02", date: "2026-07-05", slot: "evening", contentType: "ad", order: 0, text: "朋友圈不是堆照片，而是在持续表达：你是谁、你在做什么、你相信什么。", location: "", status: "published", images: DEMO_IMAGES.slice(3, 6), publishedAt: "2026-07-05T20:16:00+08:00" },
  { id: "plan-03", date: "2026-07-05", slot: "late", contentType: "share", order: 0, text: "真正有效的长期主义，是每次都比上一次更接近答案。", location: "上海", status: "pending", images: DEMO_IMAGES.slice(1, 5) },
  { id: "plan-04", date: "2026-07-06", slot: "afternoon", contentType: "work", order: 0, text: "今天整理一组新的客户展示面。先把视觉秩序做好，再让内容慢慢建立信任。", location: "北京", status: "pending", images: DEMO_IMAGES.slice(0, 2) },
  { id: "plan-05", date: "2026-07-07", slot: "evening", contentType: "ad", order: 0, text: "把复杂的事情做简单，把简单的事情做稳定。", location: "", status: "published", images: DEMO_IMAGES.slice(2, 6) },
];

const pad = (value) => String(value).padStart(2, "0");

function toInputDate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function normalizeContentType(typeId) {
  return typeId === "state" ? "share" : typeId;
}

function normalizeSlotId(slotId) {
  if (slotId === "dawn") return "late";
  return SLOT_DEFS.some((slot) => slot.id === slotId) ? slotId : SLOT_DEFS[0].id;
}

function tagNameOf(tag) {
  return typeof tag === "string" ? tag.trim() : String(tag?.name || tag?.label || "").trim();
}

function tagTypeOf(tag, fallbackType = "share") {
  if (typeof tag === "string") return normalizeContentType(fallbackType);
  return normalizeContentType(tag?.type || tag?.contentType || fallbackType);
}

function typedTagKey(name, type) {
  return `${normalizeContentType(type)}:${String(name || "").trim().toLocaleLowerCase()}`;
}

function tagsForType(tags, type) {
  const normalizedType = normalizeContentType(type);
  return [...new Set((tags || [])
    .filter((tag) => tagNameOf(tag) && tagTypeOf(tag, normalizedType) === normalizedType)
    .map(tagNameOf))]
    .sort((a, b) => a.localeCompare(b, "zh-CN"));
}

function buildTypedTags(rawTags = [], sources = []) {
  const records = new Map();
  const add = (tagValue, typeValue) => {
    const name = tagNameOf(tagValue);
    if (!name) return;
    const type = normalizeContentType(typeValue || (typeof tagValue === "object" ? tagValue?.type || tagValue?.contentType : "") || "share");
    records.set(typedTagKey(name, type), { name, type });
  };
  rawTags.forEach((tag) => {
    if (typeof tag === "object" && tag) add(tag, tag.type || tag.contentType);
  });
  sources.forEach((source) => {
    const sourceType = normalizeContentType(source?.contentType || source?.type || source?.scheduleSnapshot?.contentType || "share");
    (source?.tags || []).forEach((tag) => add(tag, sourceType));
    (source?.scheduleSnapshot?.tags || []).forEach((tag) => add(tag, source.scheduleSnapshot.contentType || sourceType));
  });
  rawTags.forEach((tag) => {
    const name = tagNameOf(tag);
    if (!name) return;
    const hasTypedRecord = [...records.values()].some((record) => record.name === name);
    if (!hasTypedRecord) add(name, typeof tag === "object" ? tag.type || tag.contentType : "share");
  });
  return [...records.values()].sort((a, b) => CONTENT_TYPES.findIndex((type) => type.id === a.type) - CONTENT_TYPES.findIndex((type) => type.id === b.type)
    || a.name.localeCompare(b.name, "zh-CN"));
}

function removeTagFromList(tags = [], tagValue) {
  return (tags || []).filter((tag) => tag !== tagValue);
}

function renameTagInList(tags = [], oldTag, newTag) {
  return [...new Set((tags || []).map((tag) => tag === oldTag ? newTag : tag).filter(Boolean))];
}

function addDays(value, count) {
  const date = new Date(`${value}T12:00:00`);
  date.setDate(date.getDate() + Number(count || 0));
  return toInputDate(date);
}

// Timeline dates are generated at six/seven day cadence until the user
// explicitly edits a date.  Explicit dates are marked as anchors and are
// never moved by a later reorder or reflow.
function timelineGap(index = 0) {
  return index % 2 === 0 ? 7 : 6;
}

function withTimelineDate(record, date) {
  if (!record || !date) return record;
  return {
    ...record,
    date,
    ...(record.scheduleSnapshot ? { scheduleSnapshot: { ...record.scheduleSnapshot, date } } : {}),
  };
}

function reflowTimelineDates(records, anchorId) {
  const ordered = sortPosts(records);
  const anchorIndex = ordered.findIndex((post) => post.id === anchorId);
  if (anchorIndex < 0) return records;
  let cursor = ordered[anchorIndex].date;
  let gapIndex = 0;
  const nextById = new Map();
  ordered.forEach((post, index) => {
    if (index <= anchorIndex) return;
    if (post.manualDateLocked) {
      cursor = post.date;
      gapIndex = 0;
      return;
    }
    cursor = addDays(cursor, timelineGap(gapIndex));
    gapIndex += 1;
    nextById.set(post.id, cursor);
  });
  return records.map((post) => nextById.has(post.id) ? withTimelineDate(post, nextById.get(post.id)) : post);
}

function dateRange(start, end) {
  if (!start || !end || start > end) return [];
  const values = [];
  for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) values.push(cursor);
  return values;
}

function buildScheduleDays(posts, today, planningEndDate) {
  const history = [...new Set(posts.filter((post) => post.date < today).map((post) => post.date))];
  return [...new Set([...history, ...dateRange(today, planningEndDate)])].sort();
}

function formatDay(value) {
  const date = new Date(`${value}T12:00:00`);
  return { monthDay: `${date.getMonth() + 1}月${date.getDate()}日`, weekday: `星期${"日一二三四五六"[date.getDay()]}` };
}

function formatEventDate(value) {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value).slice(0, 10) : toInputDate(date);
}

function sortPosts(posts) {
  const slotIndex = new Map(SLOT_DEFS.map((slot, index) => [slot.id, index]));
  return [...posts].sort((a, b) => a.date.localeCompare(b.date) || slotIndex.get(normalizeSlotId(a.slot)) - slotIndex.get(normalizeSlotId(b.slot)) || a.order - b.order);
}

function sortLibraryPosts(posts) {
  const slotIndex = new Map(SLOT_DEFS.map((slot, index) => [slot.id, index]));
  return [...posts].sort((a, b) => b.date.localeCompare(a.date)
    || (slotIndex.get(normalizeSlotId(b.slot)) ?? 0) - (slotIndex.get(normalizeSlotId(a.slot)) ?? 0)
    || b.order - a.order);
}

function scheduleSnapshotFromPost(post, submittedAt = post.submittedAt || new Date().toISOString()) {
  return {
    date: post.date,
    slot: normalizeSlotId(post.slot),
    contentType: normalizeContentType(post.contentType),
    order: Number(post.order || 0),
    status: post.status || "pending",
    text: post.text || "",
    images: [...(post.images || [])],
    mediaAnnotations: normalizeMediaAnnotationMap(post.mediaAnnotations, post.images || [], post.assetId || post.id || "asset"),
    location: post.location || "",
    visibility: post.visibility || "公开",
    tags: [...(post.tags || [])],
    social: post.social || { likeIds: [], comments: [] },
    publishedAt: post.publishedAt || "",
    submittedAt,
    copyVariantId: post.copyVariantId || "",
    copyVariantLabel: post.copyVariantLabel || "",
  };
}

function scheduledContentFromAsset(asset, schedule = {}) {
  if (!asset) return null;
  const normalizedAsset = normalizeLibraryAsset(asset);
  const copyVariant = normalizeContentType(normalizedAsset.contentType) === "ad" && schedule.copyVariantId
    ? normalizeAdCopyVariants(normalizedAsset).find((variant) => variant.id === schedule.copyVariantId)
    : null;
  return {
    ...contentVersionFromEntity(normalizedAsset),
    text: copyVariant?.text ?? normalizedAsset.text ?? "",
    copyVariantId: copyVariant?.id || schedule.copyVariantId || "",
    copyVariantLabel: copyVariant?.label || schedule.copyVariantLabel || "",
  };
}

function scheduledPostFromRecord(post, asset = null) {
  if (!post?.scheduleSnapshot) return null;
  const schedule = post.scheduleSnapshot;
  const frozen = schedule.status === "published" || !asset;
  const content = frozen ? contentVersionFromEntity(schedule) : scheduledContentFromAsset(asset, schedule);
  return {
    ...schedule,
    ...content,
    id: post.id,
    assetId: post.assetId || "",
    copiedFromAssetId: post.copiedFromAssetId || "",
    date: post.date || schedule.date,
    slot: normalizeSlotId(post.slot || schedule.slot),
    order: Number(post.order ?? schedule.order ?? 0),
    status: schedule.status || post.status || "pending",
    publishedAt: schedule.publishedAt || post.publishedAt || "",
  };
}

function editablePostFromRecord(post, asset = null) {
  if (!post) return null;
  const resolved = post.scheduleSnapshot
    ? scheduledPostFromRecord(post, asset)
    : asset
      ? { ...post, ...scheduledContentFromAsset(asset, post) }
      : post;
  return { ...post, ...resolved, scheduleSnapshot: post.scheduleSnapshot };
}

function pendingScheduleFromPost(post, submittedAt = post.submittedAt || new Date().toISOString()) {
  return {
    date: post.date,
    slot: normalizeSlotId(post.slot),
    order: Number(post.order || 0),
    status: "pending",
    publishedAt: "",
    submittedAt,
    social: post.social || { likeIds: [], comments: [] },
    copyVariantId: post.copyVariantId || "",
    copyVariantLabel: post.copyVariantLabel || "",
  };
}

function compactPendingScheduleRecord(post) {
  if (!post?.assetId || !post.scheduleSnapshot || post.scheduleSnapshot.status === "published") return post;
  const compact = {
    ...post,
    scheduleSnapshot: pendingScheduleFromPost({ ...post.scheduleSnapshot, ...post }, post.submittedAt || post.scheduleSnapshot.submittedAt),
  };
  ROOT_ASSET_FIELDS.forEach((field) => delete compact[field]);
  return compact;
}

function isEmptyDraftPost(post) {
  if (!post || post.scheduleSnapshot) return false;
  if (post.assetId) return false;
  return !String(post.text || "").trim()
    && !(post.images || []).length
    && !String(post.location || "").trim()
    && !(post.tags || []).length
    && normalizeSlotId(post.slot) === "afternoon"
    && normalizeContentType(post.contentType || "share") === "share";
}

function timelineDraftFromRecord(post, asset = null) {
  if (!post || post.scheduleSnapshot) return null;
  if (post.scheduleClearedAt) return null;
  if (!post.draftVisible && isEmptyDraftPost(post)) return null;
  const content = asset ? contentVersionFromEntity(asset) : contentVersionFromEntity(post);
  return {
    ...post,
    ...content,
    status: "draft",
    isDraft: true,
  };
}

function normalizeAdStatus(value) {
  return value === AD_STATUS_PAUSED ? AD_STATUS_PAUSED : AD_STATUS_ACTIVE;
}

function adCopyLabel(index) {
  return `文案 ${String.fromCharCode(65 + (index % 26))}`;
}

function normalizeAdCopyVariants(entity = {}) {
  const source = Array.isArray(entity.copyVariants) ? entity.copyVariants : [];
  const normalized = source.map((variant, index) => ({
    id: variant?.id || `copy-${entity.id || "draft"}-${index + 1}`,
    label: String(variant?.label || adCopyLabel(index)),
    text: String(variant?.text || ""),
    createdAt: variant?.createdAt || entity.createdAt || new Date().toISOString(),
    updatedAt: variant?.updatedAt || entity.updatedAt || new Date().toISOString(),
  }));
  if (normalized.length) return normalized;
  return [{
    id: `copy-${entity.id || "draft"}-1`,
    label: adCopyLabel(0),
    text: String(entity.text || ""),
    createdAt: entity.createdAt || new Date().toISOString(),
    updatedAt: entity.updatedAt || new Date().toISOString(),
  }];
}

function schedulableAdCopyVariants(asset = {}) {
  return normalizeAdCopyVariants(asset).filter((variant) => String(variant.text || "").trim());
}

function normalizeLibraryAsset(asset = {}) {
  const normalized = {
    ...asset,
    contentType: normalizeContentType(asset.contentType),
    images: [...(asset.images || [])],
    mediaFiles: mediaFileIndex(asset.images),
    mediaAnnotations: normalizeMediaAnnotationMap(asset.mediaAnnotations, asset.images || [], asset.id),
    tags: [...(asset.tags || [])],
  };
  if (normalized.contentType !== "ad") return normalized;
  const copyVariants = normalizeAdCopyVariants(normalized);
  return {
    ...normalized,
    assetModel: "content-scheme-v2",
    imageSetId: normalized.imageSetId || `image-set-${normalized.id}`,
    adStatus: normalizeAdStatus(normalized.adStatus),
    copyVariants,
    text: copyVariants.find((variant) => variant.text.trim())?.text || normalized.text || "",
  };
}

function isReusableActiveAd(asset = {}) {
  return normalizeContentType(asset.contentType) === "ad"
    && normalizeAdStatus(asset.adStatus) === AD_STATUS_ACTIVE;
}

function createAssetFromPost(post, existing = {}) {
  const now = new Date().toISOString();
  const assetId = existing.id || post.assetId || `asset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const asset = {
    ...existing,
    id: assetId,
    contentType: normalizeContentType(post.contentType),
    text: post.text || "",
    images: [...(post.images || [])],
    mediaAnnotations: normalizeMediaAnnotationMap(post.mediaAnnotations || existing.mediaAnnotations, post.images || [], assetId),
    location: post.location || "",
    visibility: post.visibility || existing.visibility || "公开",
    tags: [...new Set(post.tags || existing.tags || [])],
    createdAt: existing.createdAt || now,
    updatedAt: now,
    lastPublishedAt: existing.lastPublishedAt || post.publishedAt || "",
    useCount: Number(existing.useCount || 0),
    sourcePostId: existing.sourcePostId || post.id,
  };
  if (asset.contentType === "ad") {
    const copyVariants = normalizeAdCopyVariants({ ...existing, ...post, id: assetId });
    asset.assetModel = "content-scheme-v2";
    asset.imageSetId = existing.imageSetId || post.imageSetId || `image-set-${assetId}`;
    asset.adStatus = normalizeAdStatus(post.adStatus || existing.adStatus);
    asset.copyVariants = copyVariants;
    asset.text = copyVariants.find((variant) => variant.text.trim())?.text || post.text || "";
  } else {
    delete asset.assetModel;
    delete asset.imageSetId;
    delete asset.adStatus;
    delete asset.copyVariants;
  }
  return asset;
}

function hasCanonicalDraftContent(post = {}) {
  return Boolean(
    String(post.text || "").trim()
    || (post.images || []).length
    || String(post.location || "").trim()
    || (post.tags || []).length
    || normalizeContentType(post.contentType || "share") !== "share"
    || String(post.visibility || "公开") !== "公开"
  );
}

function canonicalAssetIdForPost(postId, assets = []) {
  const preferred = `asset-${String(postId || "draft")}`;
  const collision = assets.find((asset) => asset.id === preferred && asset.sourcePostId !== postId);
  return collision ? `${preferred}-canonical` : preferred;
}

function canonicalScheduleRecord(post, assetId) {
  const linked = { ...post, assetId };
  ROOT_ASSET_FIELDS.forEach((field) => delete linked[field]);
  return linked;
}

function canonicalizeInlineDrafts(posts = [], assets = []) {
  const nextAssets = [...assets];
  let changed = false;
  const nextPosts = posts.map((post) => {
    if (!post || post.assetId || post.scheduleSnapshot || !hasCanonicalDraftContent(post)) return post;
    let asset = nextAssets.find((item) => item.sourcePostId === post.id && !item.deletedAt);
    if (!asset) {
      const assetId = canonicalAssetIdForPost(post.id, nextAssets);
      asset = normalizeLibraryAsset(createAssetFromPost({ ...post, assetId }, { id: assetId, sourcePostId: post.id }));
      nextAssets.push(asset);
    }
    changed = true;
    return canonicalScheduleRecord(post, asset.id);
  });
  return { posts: nextPosts, assets: nextAssets, changed };
}

function contentVersionFromEntity(entity = {}) {
  return {
    contentType: normalizeContentType(entity.contentType),
    text: String(entity.text || ""),
    images: [...(entity.images || [])],
    mediaAnnotations: normalizeMediaAnnotationMap(entity.mediaAnnotations, entity.images || [], entity.id || entity.assetId || "asset"),
    location: String(entity.location || ""),
    visibility: String(entity.visibility || "公开"),
    tags: [...new Set(entity.tags || [])],
    copyVariantId: String(entity.copyVariantId || ""),
    copyVariantLabel: String(entity.copyVariantLabel || ""),
  };
}

function publicationStatsForAsset(posts, assetId) {
  const published = posts
    .filter((post) => post.assetId === assetId && post.scheduleSnapshot?.status === "published")
    .map((post) => post.scheduleSnapshot.publishedAt || post.publishedAt || post.scheduleSnapshot.submittedAt || "")
    .filter(Boolean)
    .sort();
  return {
    useCount: published.length,
    lastPublishedAt: published.at(-1) || "",
  };
}

function withReconciledAssetUsage(assets, posts) {
  return assets.map((asset) => {
    const stats = publicationStatsForAsset(posts, asset.id);
    const nextAsset = { ...asset, ...stats };
    if (!stats.useCount) delete nextAsset.lockedAt;
    return nextAsset;
  });
}

function contentValidationErrors(content) {
  const normalizedContent = normalizeContentType(content?.contentType) === "ad"
    ? {
      ...content,
      text: schedulableAdCopyVariants(content)[0]?.text || content?.text || "",
    }
    : content;
  return validateMomentsContent(normalizedContent, privateDomainAppManifest.adapters.editor);
}

function assertValidContent(content, actionLabel = "继续") {
  const errors = contentValidationErrors(content);
  if (!errors.length) return;
  const message = `${errors[0]}，然后再${actionLabel}。`;
  window.alert?.(message);
  throw new Error(message);
}

function publishEventSnapshot(post = {}, asset = null) {
  const source = post.scheduleSnapshot ? scheduledPostFromRecord(post, asset) : asset ? editablePostFromRecord(post, asset) : post;
  return {
    ...contentVersionFromEntity(source),
    date: source?.date || "",
    slot: source?.slot || "",
    status: source?.status || "",
    publishedAt: source?.publishedAt || "",
    assetText: asset?.text || "",
  };
}

function collectMorrowMediaFiles(value, references = new Set()) {
  if (typeof value === "string") {
    const fileName = value.match(/^\/api\/morrow\/media\/([^/?#]+)$/)?.[1];
    if (fileName) references.add(fileName.split("/").pop());
    return references;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectMorrowMediaFiles(item, references));
    return references;
  }
  if (value && typeof value === "object") Object.values(value).forEach((item) => collectMorrowMediaFiles(item, references));
  return references;
}

function getSlotMeta(slotId) {
  return SLOT_DEFS.find((slot) => slot.id === normalizeSlotId(slotId)) || SLOT_DEFS[0];
}

function getTypeMeta(typeId) {
  return CONTENT_TYPES.find((type) => type.id === normalizeContentType(typeId)) || CONTENT_TYPES[0];
}

function summarizeText(text = "") {
  const compact = text.replace(/\s+/g, "").replace(/[，。,.！？!?：:；;]/g, "");
  return compact.slice(0, 10) || "未填写文案";
}

async function plannerBridgeRequest(path, payload) {
  const response = await fetch(`/api/morrow/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "本地文件夹服务不可用");
  return result;
}

async function importMomentsFiles(files, limit = 9) {
  const selected = Array.from(files || []).filter(isMomentsMediaFile).slice(0, Math.max(0, limit));
  const imported = [];
  for (const file of selected) {
    const [encoded] = await readMomentsMediaFiles([file], { acceptMedia: true });
    if (!encoded) continue;
    const result = await plannerBridgeRequest("moments-media-import", { media: [encoded] });
    if (result.media?.[0]) imported.push(result.media[0]);
  }
  return imported;
}

async function plannerBridgeProgressRequest(path, payload, onProgress) {
  const response = await fetch(`/api/morrow/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || "本地文件夹服务不可用");
  }
  if (!response.body) throw new Error("本地文件夹服务没有返回处理进度");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let result = null;
  const consumeLine = (line) => {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === "progress") onProgress?.(event);
    if (event.type === "result") result = event.result;
    if (event.type === "error") throw new Error(event.error || "发布归集失败");
  };
  while (true) {
    const { done, value } = await reader.read();
    pending += decoder.decode(value || new Uint8Array(), { stream: !done });
    const lines = pending.split("\n");
    pending = lines.pop() || "";
    lines.forEach(consumeLine);
    if (done) break;
  }
  consumeLine(pending);
  if (!result) throw new Error("发布素材准备未完成");
  return result;
}

function publishStagingPayload(post, destination, previewWatermark) {
  return {
    ...createPublishStagingDescriptor({
      postId: post.id,
      date: post.date,
      text: post.text || "",
      images: post.images || [],
      metadata: { slot: normalizeSlotId(post.slot), contentType: normalizeContentType(post.contentType), status: post.status, mediaAnnotations: normalizeMediaAnnotationMap(post.mediaAnnotations, post.images || [], post.assetId || post.id || "asset") },
    }),
    destination,
    watermark: previewWatermark,
    desktopShare: destination === "iphone" && Boolean(window.morrowDesktop?.shareIphone),
  };
}

function plannerImageObjects(images = [], annotationMap = null, assetId = "asset") {
  return images.map((src, index) => {
    const object = typeof src === "object" ? { id: `planner-media-${index}-${String(src.src || "").slice(-12)}`, ...src } : { id: `planner-image-${index}-${String(src).slice(-12)}`, src };
    const mediaId = stableMediaIdentity(src, index, assetId);
    return { ...object, mediaId, annotation: annotationMap?.byMediaId?.[mediaId] || mediaAnnotationFor(annotationMap, src, index, assetId) };
  });
}

function plannerMediaSrc(value) { return typeof value === "string" ? value : value?.src || value?.thumbSrc || ""; }

function plannerNativePost(post) {
  if (!post) return null;
  return {
    id: post.id,
    datetime: post.date,
    text: post.text,
    location: post.location,
    visibility: post.visibility || "公开",
    images: plannerImageObjects(post.images, normalizeMediaAnnotationMap(post.mediaAnnotations, post.images || [], post.assetId || post.id || "asset"), post.assetId || post.id || "asset"),
    social: post.social || { likeIds: [], comments: [] },
  };
}

function plannerNativeProfile(profile) {
  return normalizeProfileForPreview(profile);
}


function shiftMonth(monthValue, offset) {
  const [year, month] = String(monthValue).split("-").map(Number);
  const target = new Date(year, month - 1 + offset, 1);
  return `${target.getFullYear()}-${pad(target.getMonth() + 1)}`;
}

function MiniCalendar({ monthValue, posts, selectedDate, onDateSelect, onMonthChange }) {
  const monthDate = new Date(`${monthValue}-01T12:00:00`);
  const year = monthDate.getFullYear();
  const month = monthDate.getMonth();
  const firstWeekday = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells = [...Array(firstWeekday).fill(null), ...Array.from({ length: daysInMonth }, (_, index) => index + 1)];
  const statusByDate = new Map();
  posts.forEach((post) => {
    const existing = statusByDate.get(post.date);
    statusByDate.set(post.date, existing === "pending" || post.status === "pending" ? "pending" : "published");
  });
  const today = toInputDate(new Date());
  return (
    <div className="planner-calendar">
      <header><button aria-label="上个月" onClick={() => onMonthChange(shiftMonth(monthValue, -1))}><CaretLeft size={15} /></button><strong>{year}年{month + 1}月</strong><button aria-label="下个月" onClick={() => onMonthChange(shiftMonth(monthValue, 1))}><CaretRight size={15} /></button></header>
      <div className="calendar-weekdays">{"日一二三四五六".split("").map((day) => <span key={day}>{day}</span>)}</div>
      <div className="calendar-days">
        {cells.map((day, index) => {
          if (!day) return <span key={`empty-${index}`} />;
          const value = `${year}-${pad(month + 1)}-${pad(day)}`;
          const status = statusByDate.get(value) || "empty";
          return <button key={value} className={`${status} ${selectedDate === value ? "selected" : ""} ${today === value ? "today" : ""}`} onClick={() => onDateSelect(value)}>{day}</button>;
        })}
      </div>
      <footer><span><i className="pending" />待发布</span><span><i className="published" />已发布</span><span><i />无安排</span></footer>
    </div>
  );
}

function clampPercent(value) {
  return Math.max(0, Math.min(100, value));
}

function yearProgressMeta(selectedDate) {
  const dateValue = selectedDate || toInputDate(new Date());
  const year = Number(dateValue.slice(0, 4));
  const yearStart = new Date(`${year}-01-01T12:00:00`);
  const yearEnd = new Date(`${year}-12-31T12:00:00`);
  const cursor = new Date(`${dateValue}T12:00:00`);
  const totalDays = Math.round((yearEnd - yearStart) / 86400000) + 1;
  const dayIndex = Math.round((cursor - yearStart) / 86400000) + 1;
  const progress = clampPercent((dayIndex / totalDays) * 100);
  const marker = clampPercent(((dayIndex - 1) / Math.max(1, totalDays - 1)) * 100);
  return { year, totalDays, dayIndex: Math.max(1, Math.min(totalDays, dayIndex)), progress, marker, dateValue };
}

function YearProgress({ selectedDate }) {
  const meta = yearProgressMeta(selectedDate);
  return (
    <section className="year-progress-card">
      <header><span>全年进度</span><strong>{meta.year}</strong><b>{Math.round(meta.progress)}%</b></header>
      <div className="year-progress-track" aria-label={`${meta.year} 年进度 ${Math.round(meta.progress)}%`}>
        <i className="year-progress-fill" style={{ width: `${meta.progress}%` }} />
        <i className="year-progress-marker" style={{ left: `${meta.marker}%` }} />
      </div>
      <footer><span>第 {meta.dayIndex} / {meta.totalDays} 天</span><span>{meta.dateValue.replaceAll("-", ".")}</span></footer>
    </section>
  );
}

function ContentLibraryPanel({ assets, posts, tags, templates, incomingAssetRequest, onIncomingAssetRequestConsumed, onCanonicalAssetSelect, onDuplicate, onBatchSchedule, onUndoBatchSchedule, onOpenFolder, onMoveToTrash, onRestoreAsset, onDeleteAsset, onCreateAsset, onUpdateAsset, onFlush, syncStatus, syncError, onCloneAsset, onSetAdStatus, onCreateTag, onDeleteTag, onRenameTag, onSaveTemplate, onImageOpen, onLocatePublishRecord, onLocateScheduleRecord }) {
  const [scope, setScope] = useState({ kind: "unscheduled", value: "" });
  const [query, setQuery] = useState("");
  const [selectedAssetId, setSelectedAssetId] = useState(assets[0]?.id || "");
  const [duplicateAsset, setDuplicateAsset] = useState(null);
  const [duplicateDate, setDuplicateDate] = useState(toInputDate(new Date()));
  const [duplicateSlot, setDuplicateSlot] = useState(SLOT_DEFS[0].id);
  const [duplicateCopyIds, setDuplicateCopyIds] = useState([]);
  const [duplicateError, setDuplicateError] = useState("");
  const [duplicateBusy, setDuplicateBusy] = useState(false);
  const [assetAction, setAssetAction] = useState(null);
  const [editorDraft, setEditorDraft] = useState(null);
  const [editorAssetId, setEditorAssetId] = useState("");
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchType, setBatchType] = useState("work");
  const [batchSelectedIds, setBatchSelectedIds] = useState([]);
  const [batchStartDate, setBatchStartDate] = useState(toInputDate(new Date()));
  const [batchEndDate, setBatchEndDate] = useState(toInputDate(new Date()));
  const [batchDailyCount, setBatchDailyCount] = useState("1");
  const [batchSlot, setBatchSlot] = useState(SLOT_DEFS[0].id);
  const [batchPreview, setBatchPreview] = useState(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [lastBatch, setLastBatch] = useState(null);
  const [manageMode, setManageMode] = useState(false);
  const [managedAssetIds, setManagedAssetIds] = useState([]);
  const [bulkTrashConfirm, setBulkTrashConfirm] = useState(false);
  const [bulkDeleteConfirm, setBulkDeleteConfirm] = useState("");
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [tagDrafts, setTagDrafts] = useState({});
  const [tagRenameDrafts, setTagRenameDrafts] = useState({});
  const [visibleAssetLimit, setVisibleAssetLimit] = useState(LIBRARY_RENDER_BATCH);
  const consumedIncomingRequestRef = useRef("");
  const assetById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const lockedAssetIds = useMemo(() => new Set(posts
    .filter((post) => post.assetId && post.scheduleSnapshot?.status === "published")
    .map((post) => post.assetId)), [posts]);
  const activeAssets = assets.filter((asset) => !asset.deletedAt);
  const trashedAssets = assets.filter((asset) => asset.deletedAt);
  const tagsByType = useMemo(() => Object.fromEntries(CONTENT_TYPES.map((type) => [type.id, tagsForType(tags, type.id)])), [tags]);
  const tagUsageByType = useMemo(() => {
    const counts = Object.fromEntries(CONTENT_TYPES.map((type) => [type.id, new Map()]));
    activeAssets.forEach((asset) => {
      const type = normalizeContentType(asset.contentType);
      (asset.tags || []).forEach((tag) => counts[type]?.set(tag, (counts[type]?.get(tag) || 0) + 1));
    });
    return counts;
  }, [activeAssets]);
  const postIndexes = useMemo(() => {
    const byAsset = new Map();
    const datesByAsset = new Map();
    const latestPublishedByAsset = new Map();
    const scheduledCountByAsset = new Map();
    const scheduledAssetIds = new Set();
    const scheduledSourcePostIds = new Set();
    posts.forEach((post) => {
      if (post.assetId) {
        const assetPosts = byAsset.get(post.assetId);
        if (assetPosts) assetPosts.push(post);
        else byAsset.set(post.assetId, [post]);
      }
      if (!post.scheduleSnapshot) return;
      scheduledSourcePostIds.add(post.id);
      if (!post.assetId) return;
      scheduledAssetIds.add(post.assetId);
      scheduledCountByAsset.set(post.assetId, (scheduledCountByAsset.get(post.assetId) || 0) + 1);
      if (post.scheduleSnapshot.status === "published") {
        const publishedAt = post.scheduleSnapshot.publishedAt || post.publishedAt || post.scheduleSnapshot.submittedAt || "";
        if (publishedAt > (latestPublishedByAsset.get(post.assetId) || "")) latestPublishedByAsset.set(post.assetId, publishedAt);
      }
      const dates = datesByAsset.get(post.assetId);
      if (dates) dates.push(post.date);
      else datesByAsset.set(post.assetId, [post.date]);
    });
    return { byAsset, datesByAsset, latestPublishedByAsset, scheduledCountByAsset, scheduledAssetIds, scheduledSourcePostIds };
  }, [posts]);
  const unscheduledAssets = activeAssets.filter((asset) => {
    if (normalizeContentType(asset.contentType) === "ad") {
      // Active ad schemes are reusable long-term inventory: they stay in 待排期
      // even while one or more copies already appear in the timeline. Only a
      // paused scheme is removed from this queue.
      return isReusableActiveAd(asset);
    }
    return !postIndexes.scheduledAssetIds.has(asset.id)
      && !postIndexes.scheduledSourcePostIds.has(asset.sourcePostId);
  });
  const monthValues = [...new Set(posts.map((post) => post.date.slice(0, 7)))].sort().reverse();
  const visibleAssets = [...(scope.kind === "trash" ? trashedAssets : activeAssets)]
    .filter((asset) => {
      if (scope.kind === "type" && normalizeContentType(asset.contentType) !== scope.value) return false;
      if (scope.kind === "untagged" && asset.tags?.length) return false;
      if (scope.kind === "unscheduled" && !unscheduledAssets.some((item) => item.id === asset.id)) return false;
      if (scope.kind === "tag") {
        if (normalizeContentType(asset.contentType) !== scope.type) return false;
        if (!(asset.tags || []).includes(scope.value)) return false;
      }
      if (scope.kind === "month") {
        const assetPostDates = postIndexes.datesByAsset.get(asset.id) || [];
        if (!assetPostDates.some((date) => date.startsWith(scope.value))) return false;
      }
      const keyword = query.trim().toLowerCase();
      const copyText = normalizeContentType(asset.contentType) === "ad"
        ? normalizeAdCopyVariants(asset).map((variant) => variant.text).join(" ")
        : "";
      return !keyword || `${asset.text} ${copyText} ${(asset.tags || []).join(" ")}`.toLowerCase().includes(keyword);
    })
    .sort((a, b) => scope.kind === "trash"
      ? String(b.deletedAt).localeCompare(String(a.deletedAt))
      : String(postIndexes.latestPublishedByAsset.get(b.id) || b.updatedAt).localeCompare(String(postIndexes.latestPublishedByAsset.get(a.id) || a.updatedAt)));
  const selectedAsset = visibleAssets.find((asset) => asset.id === selectedAssetId) || visibleAssets[0] || null;
  const canonicalEditorAsset = editorAssetId ? assets.find((asset) => asset.id === editorAssetId) : null;
  const activeEditorDraft = canonicalEditorAsset ? normalizeLibraryAsset(canonicalEditorAsset) : editorDraft;
  const selectedPosts = selectedAsset ? sortLibraryPosts(postIndexes.byAsset.get(selectedAsset.id) || []) : [];
  const selectedScheduledPosts = selectedPosts.map((post) => scheduledPostFromRecord(post, assetById.get(post.assetId))).filter(Boolean);
  const selectedPublishRecords = selectedScheduledPosts
    .filter((post) => post.status === "published")
    .map((post) => ({ id: post.id, date: post.date }));
  const selectedScheduleRecords = selectedScheduledPosts.map((post) => ({
    id: post.id,
    date: post.date,
    slot: post.slot,
    status: post.status,
  }));
  const batchCandidates = visibleAssets.filter((asset) => normalizeContentType(asset.contentType) === batchType);
  const batchSelectedAssets = batchCandidates.filter((asset) => batchSelectedIds.includes(asset.id));
  const batchSelectedItemCount = batchSelectedAssets.reduce((count, asset) => {
    const variants = normalizeContentType(asset.contentType) === "ad" ? schedulableAdCopyVariants(asset) : [];
    return count + (variants.length || 1);
  }, 0);
  const batchRangeDays = dateRange(batchStartDate, batchEndDate).length || 1;
  // Quick scheduling repeats the selected items in stable order throughout
  // the requested date range.  The preview count therefore reflects the
  // actual number of rows that will be created, rather than only the number
  // of selected source assets.
  const batchSelectedScheduleCount = batchSelectedItemCount
    ? batchRangeDays * batchSelectedItemCount * Math.max(1, Math.min(3, Number(batchDailyCount) || 1))
    : 0;

  useEffect(() => {
    setVisibleAssetLimit(LIBRARY_RENDER_BATCH);
    setManageMode(false);
    setManagedAssetIds([]);
    setBulkTrashConfirm(false);
    setBulkDeleteConfirm("");
  }, [scope.kind, scope.value, query]);

  useEffect(() => {
    if (selectedAssetId) onCanonicalAssetSelect?.(selectedAssetId);
  }, [selectedAssetId, onCanonicalAssetSelect]);

  useEffect(() => {
    const requestId = incomingAssetRequest?.requestId;
    if (!requestId || consumedIncomingRequestRef.current === requestId) return;
    consumedIncomingRequestRef.current = requestId;
    setScope({ kind: "unscheduled", value: "" });
    openNewContentWithDefaults(incomingAssetRequest);
    onIncomingAssetRequestConsumed?.(requestId);
  }, [incomingAssetRequest?.requestId]);

  function batchTypeCandidates(typeId) {
    return visibleAssets.filter((asset) => normalizeContentType(asset.contentType) === typeId);
  }

  function startBatchSelection() {
    const initialType = CONTENT_TYPES.find((type) => batchTypeCandidates(type.id).length)?.id || batchType;
    const initialAssets = batchTypeCandidates(initialType);
    setBatchType(initialType);
    setBatchSelectedIds(initialAssets.map((asset) => asset.id));
    const today = toInputDate(new Date());
    setBatchStartDate(today);
    setBatchEndDate(today);
    setBatchPreview(null);
    setLastBatch(null);
    setBatchOpen(true);
  }

  function changeBatchType(typeId) {
    setBatchType(typeId);
    setBatchSelectedIds(batchTypeCandidates(typeId).map((asset) => asset.id));
    setBatchPreview(null);
  }

  function toggleBatchAsset(assetId) {
    setBatchSelectedIds((current) => current.includes(assetId)
      ? current.filter((id) => id !== assetId)
      : [...current, assetId]);
  }

  function toggleManagedAsset(assetId) {
    setManagedAssetIds((current) => current.includes(assetId)
      ? current.filter((id) => id !== assetId)
      : [...current, assetId]);
  }

  function exitManageMode() {
    setManageMode(false);
    setManagedAssetIds([]);
    setBulkTrashConfirm(false);
    setBulkDeleteConfirm("");
  }

  function confirmBulkMoveToTrash() {
    managedAssetIds.forEach((assetId) => onMoveToTrash(assetId));
    setSelectedAssetId("");
    exitManageMode();
  }

  function confirmBulkPermanentDelete() {
    const assetIds = bulkDeleteConfirm === "all"
      ? trashedAssets.map((asset) => asset.id)
      : managedAssetIds;
    onDeleteAsset(assetIds);
    setSelectedAssetId("");
    exitManageMode();
  }

  function buildBatchSchedulePreview() {
    const selectedAssets = batchCandidates.filter((asset) => batchSelectedIds.includes(asset.id));
    const rangeEndDate = batchEndDate && batchEndDate >= batchStartDate ? batchEndDate : batchStartDate;
    if (!selectedAssets.length || !batchStartDate || !rangeEndDate) return;
    const selectedItems = selectedAssets.flatMap((asset) => {
      if (normalizeContentType(asset.contentType) !== "ad") return [{ asset, copyVariant: null }];
      const copyVariants = schedulableAdCopyVariants(asset);
      return copyVariants.length
        ? copyVariants.map((copyVariant) => ({ asset, copyVariant }))
        : [{ asset, copyVariant: null }];
    });
    const dailyCount = Math.max(1, Math.min(3, Number(batchDailyCount) || 1));
    const activeAssetIds = new Set(activeAssets.map((asset) => asset.id));
    const occupiedSlots = new Set(posts
      .map((post) => scheduledPostFromRecord(post, assetById.get(post.assetId)))
      .filter((post) => post
        && normalizeContentType(post.contentType) === batchType
        && (!post.assetId || activeAssetIds.has(post.assetId)))
      .map((post) => `${post.date}:${normalizeSlotId(post.slot)}`));
    const rows = [];
    const shiftedRanges = [];
    let cursor = batchStartDate;
    let position = 0;
    // Iterate the complete requested range. Every selected content is
    // scheduled on every date; dailyCount is the per-content daily repeat
    // count. Two ads with “每天 1 条” therefore produce two rows per day.
    while (cursor <= rangeEndDate) {
      const occupied = [];
      while (occupiedSlots.has(`${cursor}:${normalizeSlotId(batchSlot)}`)) {
        occupied.push(cursor);
        cursor = addDays(cursor, 1);
      }
      if (occupied.length) {
        shiftedRanges.push({ from: occupied[0], to: cursor, occupied });
        // A collision may shift a row beyond the requested end date; retain
        // the existing conflict-avoidance behavior and let the actual last
        // row extend the timeline automatically.
        if (cursor > rangeEndDate && rows.length) break;
      }
      for (const { asset, copyVariant } of selectedItems) {
        for (let dailyIndex = 0; dailyIndex < dailyCount; dailyIndex += 1) {
          rows.push({
            assetId: asset.id,
            asset,
            copyVariant,
            rowId: `${asset.id}:${copyVariant?.id || "primary"}:${position}`,
            date: cursor,
            slot: batchSlot,
            contentType: batchType,
            position: position + 1,
          });
          position += 1;
        }
      }
      // Rows generated by this batch may share a date and slot; only
      // pre-existing occupancy is allowed to shift the requested date.
      cursor = addDays(cursor, 1);
    }
    setBatchPreview({
      rows,
      shiftedRanges,
      startDate: rows[0]?.date || batchStartDate,
      endDate: rows.at(-1)?.date || rangeEndDate,
      dailyCount,
      slot: batchSlot,
      contentType: batchType,
    });
  }

  async function confirmBatchSchedule() {
    if (!batchPreview?.rows.length || batchBusy) return;
    setBatchBusy(true);
    try {
      const result = await onBatchSchedule(batchPreview.rows, {
        contentType: batchPreview.contentType,
        startDate: batchPreview.startDate,
        endDate: batchPreview.endDate,
        dailyCount: batchPreview.dailyCount,
        slot: batchPreview.slot,
      });
      setLastBatch(result || null);
      setBatchPreview(null);
      setBatchSelectedIds([]);
      setBatchOpen(false);
      setSelectedAssetId("");
    } finally {
      setBatchBusy(false);
    }
  }

  async function undoLastBatch() {
    if (!lastBatch?.batchId) return;
    const result = await onUndoBatchSchedule(lastBatch.batchId);
    if (result?.undone) setLastBatch(null);
  }
  function openDuplicate(asset) {
    setDuplicateAsset(asset);
    setDuplicateError("");
    setDuplicateCopyIds(schedulableAdCopyVariants(asset).map((variant) => variant.id));
    if (scope.kind !== "unscheduled") {
      setDuplicateDate(toInputDate(new Date()));
      setDuplicateSlot(SLOT_DEFS[0].id);
    }
  }
  async function confirmDuplicate() {
    if (!duplicateAsset || !duplicateDate || duplicateBusy) return;
    setDuplicateBusy(true);
    setDuplicateError("");
    try {
      // Scheduling is an in-memory planner mutation and must not be blocked by
      // a slow NAS flush. The existing PlannerDemo layout effect immediately
      // sends the new timeline snapshot through the single auto-sync queue;
      // sync errors remain visible in the global Library status and retry path.
      const selectedCopies = schedulableAdCopyVariants(duplicateAsset).filter((variant) => duplicateCopyIds.includes(variant.id));
      if (normalizeContentType(duplicateAsset.contentType) === "ad" && selectedCopies.length) {
        // This dialog is a manual, fixed-time instruction.  It must never
        // borrow the batch scheduler's "next available day" behavior: more
        // than one selected copy (or an existing post) is valid at exactly
        // the chosen date and slot.
        const rows = selectedCopies.map((copyVariant, index) => ({
            assetId: duplicateAsset.id,
            asset: duplicateAsset,
            copyVariant,
            rowId: `${duplicateAsset.id}:${copyVariant.id}:${index}`,
            date: duplicateDate,
            slot: duplicateSlot,
            contentType: "ad",
            position: index + 1,
          }));
        await onBatchSchedule(rows, {
          contentType: "ad",
          startDate: duplicateDate,
          endDate: duplicateDate,
          dailyCount: rows.length,
          slot: duplicateSlot,
        });
      } else {
        // A confirmed single schedule always completes in the timeline.  The
        // old unscheduled-scope branch passed stayInLibrary=true, leaving the
        // user in the queue and making a successful schedule look like it had
        // done nothing.
        await onDuplicate(duplicateAsset.id, duplicateDate, duplicateSlot);
      }
      setDuplicateAsset(null);
      setSelectedAssetId("");
    } catch (error) {
      setDuplicateError(error?.message || "排期失败，请重试");
    } finally {
      setDuplicateBusy(false);
    }
  }
  function createManagedTag(typeId) {
    const tag = String(tagDrafts[typeId] || "").trim();
    if (!tag) return;
    onCreateTag(tag, typeId);
    setTagDrafts((current) => ({ ...current, [typeId]: "" }));
  }
  function deleteManagedTag(tag, typeId) {
    const confirmed = window.confirm?.(`删除「${tag}」标签？这个标签会从${getTypeMeta(typeId).name}内容和左侧分类中移除。`);
    if (confirmed === false) return;
    if (scope.kind === "tag" && scope.type === typeId && scope.value === tag) setScope({ kind: "type", value: typeId });
    onDeleteTag?.(tag, typeId);
  }
  function renameManagedTag(tag, typeId) {
    const key = typedTagKey(tag, typeId);
    const nextName = String(tagRenameDrafts[key] ?? tag).trim();
    if (!nextName || nextName === tag) return;
    if (scope.kind === "tag" && scope.type === typeId && scope.value === tag) setScope({ kind: "tag", type: typeId, value: nextName });
    onRenameTag?.(tag, nextName, typeId);
    setTagRenameDrafts((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }
  function confirmAssetAction() {
    if (!assetAction?.asset) return;
    if (assetAction.kind === "trash") onMoveToTrash(assetAction.asset.id);
    else onDeleteAsset(assetAction.asset.id);
    setSelectedAssetId("");
    setAssetAction(null);
  }
  function restoreAsset(assetId) {
    onRestoreAsset(assetId);
    setSelectedAssetId("");
  }
  function contentDefaultsForScope() {
    if (scope.kind === "type") return { contentType: scope.value, tags: [] };
    if (scope.kind === "tag") return { contentType: scope.type, tags: [scope.value] };
    return { contentType: "share", tags: [] };
  }
  function openNewContent() {
    const defaults = contentDefaultsForScope();
    openNewContentWithDefaults(defaults);
  }
  function openNewContentForType(contentType) {
    openNewContentWithDefaults({ contentType: normalizeContentType(contentType), tags: [] });
  }
  function openNewContentWithDefaults(defaults) {
    const draftId = `library-draft-${Date.now()}`;
    const contentType = normalizeContentType(defaults.contentType);
    const isAd = contentType === "ad";
    const draft = {
      id: draftId,
      contentType,
      text: defaults.text || "",
      images: Array.isArray(defaults.images) ? [...defaults.images].slice(0, 9) : [],
      location: defaults.location || "",
      tags: Array.isArray(defaults.tags) ? [...defaults.tags] : [],
      ...(isAd ? {
        assetModel: "content-scheme-v2",
        imageSetId: `image-set-${draftId}`,
        adStatus: AD_STATUS_ACTIVE,
        copyVariants: [{ id: `copy-${draftId}-1`, label: adCopyLabel(0), text: "" }],
      } : {}),
    };
    const meaningful = Boolean(String(draft.text || "").trim() || draft.images.length || String(draft.location || "").trim() || draft.tags.length);
    if (meaningful) {
      const created = onCreateAsset(draft, { images: draft.images, text: draft.text, tags: draft.tags });
      setEditorAssetId(created.id);
      setEditorDraft(null);
    } else {
      setEditorAssetId("");
      setEditorDraft(draft);
    }
  }
  function openEditContent(asset) {
    setEditorAssetId(asset.id);
    setEditorDraft(null);
  }
  function updateEditorDraft(patch) {
    if (editorAssetId) {
      return onUpdateAsset?.(editorAssetId, patch) || false;
    }
    if (!editorDraft) return false;
    const next = { ...editorDraft, ...patch };
    const meaningful = Boolean(
      String(next.text || "").trim()
      || (next.images || []).length
      || String(next.location || "").trim()
      || (next.tags || []).length
      || (patch.contentType && normalizeContentType(patch.contentType) !== normalizeContentType(editorDraft.contentType)),
    );
    if (!meaningful) {
      setEditorDraft(next);
      return false;
    }
    const created = onCreateAsset?.(next, patch);
    if (!created?.id) return false;
    setEditorAssetId(created.id);
    setEditorDraft(null);
    return created;
  }
  function applyEditorTemplate(templateId) {
    const template = templates.find((item) => item.id === templateId);
    if (!template) return;
    updateEditorDraft({
      contentType: normalizeContentType(template.contentType),
      text: template.text || "",
      images: [...(template.images || [])],
      location: template.location || "",
      tags: [...(template.tags || [])],
    });
  }
  async function closeEditor() {
    const synced = typeof onFlush === "function" && await onFlush();
    if (synced !== true) return;
    if (editorAssetId) setSelectedAssetId(editorAssetId);
    setEditorDraft(null);
    setEditorAssetId("");
  }
  async function scheduleEditorContent() {
    if (!canonicalEditorAsset) return;
    // Opening the scheduling dialog must not wait on the Library's background
    // sync queue. Confirmation also mutates the local timeline immediately;
    // the single auto-sync queue persists the resulting snapshot in order.
    setDuplicateAsset(canonicalEditorAsset);
    setDuplicateError("");
    setDuplicateDate(toInputDate(new Date()));
    setDuplicateSlot(SLOT_DEFS[0].id);
    setSelectedAssetId(canonicalEditorAsset.id);
    setEditorDraft(null);
    setEditorAssetId("");
  }
  function duplicateLockedEditorAsset() {
    if (!editorAssetId) return;
    const clone = onCloneAsset?.(editorAssetId);
    if (!clone) return;
    openEditContent(clone);
    setSelectedAssetId(clone.id);
  }
  function renderAssetCard(asset) {
    const type = getTypeMeta(asset.contentType);
    const assetPostCount = postIndexes.scheduledCountByAsset.get(asset.id) || 0;
    const assetScheduleRecords = postIndexes.byAsset.get(asset.id) || [];
    const hasPendingSchedule = assetScheduleRecords.some((post) => post.scheduleSnapshot && post.scheduleSnapshot.status !== "published");
    const hasPublishedSchedule = assetScheduleRecords.some((post) => post.scheduleSnapshot?.status === "published");
    const cardState = asset.deletedAt ? "trash" : hasPendingSchedule ? "scheduled" : hasPublishedSchedule ? "published" : "unscheduled";
    const adAsset = normalizeContentType(asset.contentType) === "ad";
    const adCopyCount = adAsset ? normalizeAdCopyVariants(asset).length : 0;
    const adActive = adAsset && normalizeAdStatus(asset.adStatus) === AD_STATUS_ACTIVE;
    const batchSelectionMode = scope.kind === "unscheduled" && batchOpen;
    const batchEligible = batchSelectionMode && normalizeContentType(asset.contentType) === batchType;
    const batchSelected = batchEligible && batchSelectedIds.includes(asset.id);
    const managedSelected = manageMode && managedAssetIds.includes(asset.id);
    const assetTags = asset.tags || [];
    return <article data-library-state={cardState} className={`library-item is-${cardState} ${selectedAsset?.id === asset.id && !manageMode ? "selected" : ""} ${batchSelectionMode ? "is-batch-mode" : ""} ${batchEligible ? "is-batch-eligible" : "is-batch-ineligible"} ${batchSelected ? "is-batch-selected" : ""} ${manageMode ? "is-manage-mode" : ""} ${managedSelected ? "is-managed-selected" : ""}`} key={asset.id} onClick={() => {
      setSelectedAssetId(asset.id);
      if (manageMode) toggleManagedAsset(asset.id);
    }}>
      {batchEligible && <button type="button" className="library-batch-select" aria-label={`${batchSelected ? "取消选择" : "选择"}批量排期：${summarizeText(asset.text)}`} onClick={(event) => { event.stopPropagation(); toggleBatchAsset(asset.id); }}>{batchSelected && <Check size={13} weight="bold" />}</button>}
      {manageMode && <button type="button" className="library-manage-select" aria-label={`${managedSelected ? "取消选择" : "选择"}管理内容：${summarizeText(asset.text)}`} onClick={(event) => { event.stopPropagation(); setSelectedAssetId(asset.id); toggleManagedAsset(asset.id); }}>{managedSelected && <Check size={13} weight="bold" />}</button>}
      <header className="library-item-head">
        <div className="library-item-labels">
          <span className={`content-type-pill tone-${type.tone}`}>{type.name}</span>
          {adAsset && !asset.deletedAt
            ? <span className={`library-status ${adActive ? "ad-active" : "ad-paused"}`}>{adActive ? "使用中" : "已暂停"}</span>
            : null}
        </div>
        {assetTags.length > 0 && <div className="library-item-tags" aria-label={`内容标签：${assetTags.join("、")}`}>
          {assetTags.slice(0, 3).map((tag) => <span className="library-tag" title={tag} key={tag}>{tag}</span>)}
          {assetTags.length > 3 && <span className="library-tag-overflow" title={assetTags.slice(3).join("、")}>+{assetTags.length - 3}</span>}
        </div>}
      </header>
      <div className="library-item-thumb">{asset.images[0] ? <img src={morrowThumbnailUrl(asset.images[0])} alt="" loading="lazy" decoding="async" /> : <ImageSquare size={22} />}</div>
      <div className="library-item-main">
        <p>{asset.text || "尚未填写配文"}</p>
        <small>
          <span>{asset.images.length} 张图</span>
          {adAsset && <><i /><span>{adCopyCount} 个文案版本</span></>}
          {(asset.deletedAt || assetPostCount > 0) && <><i /><span>{asset.deletedAt ? `剩余 ${daysUntilAssetPurge(asset)} 天` : `${assetPostCount} 条排期`}</span></>}
        </small>
      </div>
      {asset.deletedAt
        ? <footer className="is-trash">
          <button type="button" className="restore" onClick={(event) => { event.stopPropagation(); restoreAsset(asset.id); }}><ClockCounterClockwise size={12} />恢复</button>
          <button type="button" className="delete-forever" onClick={(event) => { event.stopPropagation(); setAssetAction({ kind: "delete", asset }); }}><Trash size={12} />永久删除</button>
        </footer>
        : <footer>
          <button type="button" onClick={(event) => { event.stopPropagation(); openEditContent(asset); }}><PencilSimple size={12} />编辑</button>
          <button type="button" onClick={(event) => { event.stopPropagation(); openDuplicate(asset); }}>排期</button>
          <button type="button" title="归集文案与素材并打开发布文件夹" onClick={(event) => { event.stopPropagation(); onOpenFolder(asset.id); }}>发布归集</button>
        </footer>}
    </article>;
  }
  const groupedLibraryView = !["type", "tag", "trash"].includes(scope.kind);
  const persistentTypeGroups = ["all", "unscheduled"].includes(scope.kind);
  const orderedVisibleAssets = groupedLibraryView
    ? CONTENT_TYPES.flatMap((type) => visibleAssets.filter((asset) => normalizeContentType(asset.contentType) === type.id))
    : visibleAssets;
  const renderedAssets = orderedVisibleAssets.slice(0, visibleAssetLimit);
  const duplicateAdCopies = duplicateAsset && normalizeContentType(duplicateAsset.contentType) === "ad"
    ? schedulableAdCopyVariants(duplicateAsset)
    : [];
  return (
    <section className="content-library-page">
      <div className="library-page-grid">
        <aside className="library-sidebar">
          <label className="library-sidebar-search"><MagnifyingGlass size={14} /><input className="library-search-input" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索内容" /></label>
          <div className="library-sidebar-nav">
            <button className={scope.kind === "all" ? "active" : ""} onClick={() => setScope({ kind: "all", value: "" })}>全部内容 <b>{activeAssets.length}</b></button>
            <button className={`library-unscheduled-nav ${scope.kind === "unscheduled" ? "active" : ""}`} onClick={() => setScope({ kind: "unscheduled", value: "" })}><span><CalendarBlank size={13} />待排期</span><b>{unscheduledAssets.length}</b></button>
            {CONTENT_TYPES.map((type) => <section key={type.id}>
              <button className={scope.kind === "type" && scope.value === type.id ? "active" : ""} onClick={() => setScope({ kind: "type", value: type.id })}>{type.name}<b>{activeAssets.filter((asset) => normalizeContentType(asset.contentType) === type.id).length}</b></button>
              {tagsByType[type.id].map((tag) => <button className={`library-tag-nav ${scope.kind === "tag" && scope.type === type.id && scope.value === tag ? "active" : ""}`} key={tag} onClick={() => setScope({ kind: "tag", type: type.id, value: tag })}><span>{tag}</span><b>{tagUsageByType[type.id]?.get(tag) || 0}</b></button>)}
            </section>)}
            <button className={scope.kind === "untagged" ? "active" : ""} onClick={() => setScope({ kind: "untagged", value: "" })}>未标签 <b>{activeAssets.filter((asset) => !asset.tags?.length).length}</b></button>
            <button className={`library-trash-nav ${scope.kind === "trash" ? "active" : ""}`} onClick={() => setScope({ kind: "trash", value: "" })}><span><Trash size={13} />回收站</span><b>{trashedAssets.length}</b></button>
            <div className="library-time-index"><strong>时间线</strong>{monthValues.map((month) => <button className={scope.kind === "month" && scope.value === month ? "active" : ""} key={month} onClick={() => setScope({ kind: "month", value: month })}>{month.replace("-", " 年 ")} 月</button>)}</div>
          </div>
          <div className={`library-sidebar-tools ${manageMode ? "is-managing" : ""}`}>
            {manageMode
              ? <>
                <button type="button" onClick={() => setManagedAssetIds(managedAssetIds.length === visibleAssets.length ? [] : visibleAssets.map((asset) => asset.id))}>{managedAssetIds.length === visibleAssets.length && visibleAssets.length ? "取消全选" : "全选"}</button>
                {scope.kind === "trash"
                  ? <button type="button" className="danger" onClick={() => setBulkDeleteConfirm("selected")} disabled={!managedAssetIds.length}>永久删除 {managedAssetIds.length || ""}</button>
                  : <button type="button" className="danger" onClick={() => setBulkTrashConfirm(true)} disabled={!managedAssetIds.length}>删除 {managedAssetIds.length || ""}</button>}
                <button type="button" className="primary" onClick={exitManageMode}><Check size={13} />完成</button>
              </>
              : <>
                <button type="button" title="管理内容" onClick={() => { setManageMode(true); setBatchOpen(false); setBatchSelectedIds([]); }}><PencilSimple size={13} />管理</button>
                <button type="button" title="管理标签" onClick={() => setTagManagerOpen(true)}><Tag size={13} />标签</button>
                {scope.kind === "trash" && <button type="button" className="danger wide" disabled={!trashedAssets.length} onClick={() => setBulkDeleteConfirm("all")}><Trash size={13} />清空回收站</button>}
              </>}
          </div>
        </aside>
        <div className="library-list">
          {scope.kind === "unscheduled" && <section className={`library-batch-scheduler ${batchOpen ? "is-open" : ""}`}>
            {lastBatch
              ? <div className="library-batch-success">
                <div><Check size={18} weight="bold" /><span><strong>已安排 {lastBatch.count} 条{getTypeMeta(lastBatch.contentType).name}</strong><small>{lastBatch.startDate} — {lastBatch.endDate} · {getSlotMeta(lastBatch.slot).name}</small></span></div>
                <div><button type="button" onClick={() => onLocatePublishRecord(lastBatch.firstPostId, lastBatch.startDate)}>查看时间轴</button><button type="button" className="undo" onClick={undoLastBatch}>撤销本次排期</button></div>
              </div>
              : <>
                <header>
                  <div><CalendarBlank size={20} /><span><strong>批量快速排期</strong><small>选择同类型内容，按日期连续安排</small></span></div>
                  {!batchOpen
                    ? <button type="button" onClick={startBatchSelection} disabled={!unscheduledAssets.length}>选择内容并开始排期</button>
                    : <button type="button" className="quiet" onClick={() => { setBatchOpen(false); setBatchSelectedIds([]); setBatchPreview(null); }}>退出批量模式</button>}
                </header>
                {batchOpen && <div className="library-batch-controls">
                  <label>内容类型<select value={batchType} onChange={(event) => changeBatchType(event.target.value)}>{CONTENT_TYPES.map((type) => <option key={type.id} value={type.id} disabled={!batchTypeCandidates(type.id).length}>{type.name} · {batchTypeCandidates(type.id).length} 条</option>)}</select></label>
                  <label>起始日期<input type="date" value={batchStartDate} onChange={(event) => { const next = event.target.value; setBatchStartDate(next); if (!batchEndDate || batchEndDate < next) setBatchEndDate(next); }} /></label>
                  <label>结束日期<input type="date" value={batchEndDate} min={batchStartDate} onChange={(event) => setBatchEndDate(event.target.value)} /></label>
                  <label>每天数量<select value={batchDailyCount} onChange={(event) => setBatchDailyCount(event.target.value)}><option value="1">每天 1 条</option><option value="2">每天 2 条</option><option value="3">每天 3 条</option></select></label>
                  <label>发布时段<select value={batchSlot} onChange={(event) => setBatchSlot(event.target.value)}>{SLOT_DEFS.map((slot) => <option key={slot.id} value={slot.id}>{slot.name}</option>)}</select></label>
                  <div className="library-batch-selection-summary">
                    <span>已选择 <b>{batchSelectedAssets.length}</b> 个方案 · 每个方案每天 {Math.max(1, Math.min(3, Number(batchDailyCount) || 1))} 条 · 将生成 {batchSelectedScheduleCount} 条排期</span>
                    <span className="library-batch-selection-actions"><button type="button" onClick={() => setBatchSelectedIds(batchCandidates.map((asset) => asset.id))}>全选</button><button type="button" onClick={() => setBatchSelectedIds([])}>清空</button></span>
                  </div>
                  <div className="library-batch-conflict-note"><span>排期规则</span><strong>目标日期的目标时段已占用时自动顺延</strong></div>
                  <button type="button" className="library-batch-preview-button" onClick={buildBatchSchedulePreview} disabled={!batchSelectedAssets.length || !batchStartDate || !batchEndDate || batchEndDate < batchStartDate}>预览 {batchSelectedScheduleCount} 条排期</button>
                </div>}
              </>}
          </section>}
          {(scope.kind === "type" || scope.kind === "tag") && <button className="library-create-card" type="button" onClick={openNewContent} aria-label={`新建${getTypeMeta(contentDefaultsForScope().contentType).name}朋友圈`}>
            <Plus size={28} />
          </button>}
          {groupedLibraryView
            ? CONTENT_TYPES.flatMap((type) => {
              const groupedAssets = renderedAssets.filter((asset) => normalizeContentType(asset.contentType) === type.id);
              if (!groupedAssets.length && !persistentTypeGroups) return [];
              const totalForType = visibleAssets.filter((asset) => normalizeContentType(asset.contentType) === type.id).length;
              return [
                <header className={`library-type-group-heading tone-${type.tone}`} key={`heading-${type.id}`}><strong>{type.name}</strong><span>{totalForType} 条{persistentTypeGroups && !manageMode && <button type="button" aria-label={`新建${type.name}朋友圈`} onClick={() => openNewContentForType(type.id)}><Plus size={13} weight="bold" /></button>}</span></header>,
                ...groupedAssets.map(renderAssetCard),
              ];
            })
            : renderedAssets.map(renderAssetCard)}
          {renderedAssets.length < orderedVisibleAssets.length && <button className="library-load-more" type="button" onClick={() => setVisibleAssetLimit((current) => current + LIBRARY_RENDER_BATCH)}>继续加载 · 已显示 {renderedAssets.length} / {orderedVisibleAssets.length}</button>}
          {!visibleAssets.length && !persistentTypeGroups && scope.kind !== "type" && scope.kind !== "tag" && <div className="library-empty-state"><ImageSquare size={28} /><strong>{scope.kind === "trash" ? "回收站是空的" : "这里还没有朋友圈内容"}</strong><span>{scope.kind === "trash" ? "删除的内容会在这里保留 30 天。" : "从左侧选择广告、作品、案例或分享，然后开始创作。"}</span></div>}
        </div>
        <aside className="library-detail-panel">
          {selectedAsset ? <>
            <header><span className={`content-type-pill tone-${getTypeMeta(selectedAsset.contentType).tone}`}>{getTypeMeta(selectedAsset.contentType).name}</span><strong>{selectedAsset.deletedAt ? "回收站" : "内容详情"}</strong></header>
            <div className="library-detail-images">{selectedAsset.images.slice(0, 9).map((src, index) => <img src={morrowThumbnailUrl(src)} alt="" loading="lazy" decoding="async" key={`${src}-${index}`} />)}</div>
            <p>{selectedAsset.text || "尚未填写配文"}</p>
            {normalizeContentType(selectedAsset.contentType) === "ad" && !selectedAsset.deletedAt && <section className="library-detail-ad-scheme">
              <header>
                <span>广告方案</span>
                <button
                  type="button"
                  className={normalizeAdStatus(selectedAsset.adStatus) === AD_STATUS_ACTIVE ? "active" : ""}
                  onClick={() => onSetAdStatus(selectedAsset.id, normalizeAdStatus(selectedAsset.adStatus) === AD_STATUS_ACTIVE ? AD_STATUS_PAUSED : AD_STATUS_ACTIVE)}
                >
                  {normalizeAdStatus(selectedAsset.adStatus) === AD_STATUS_ACTIVE ? "使用中" : "已暂停"}
                </button>
              </header>
              <div>{normalizeAdCopyVariants(selectedAsset).map((variant) => <span key={variant.id}><b>{variant.label}</b><small>{summarizeText(variant.text)}</small></span>)}</div>
            </section>}
            <div className="library-detail-tags">{selectedAsset.tags?.length ? selectedAsset.tags.map((tag) => <span key={tag}>{tag}</span>) : <span>未标签</span>}</div>
            {selectedAsset.deletedAt
              ? <>
                <dl><div><dt>删除日期</dt><dd>{formatEventDate(selectedAsset.deletedAt)}</dd></div><div><dt>自动清理</dt><dd>{daysUntilAssetPurge(selectedAsset)} 天后</dd></div><div><dt>排期记录</dt><dd>{selectedScheduleRecords.length} 条</dd></div></dl>
                <div className="library-detail-actions is-trash">
                  <button className="library-detail-primary" onClick={() => restoreAsset(selectedAsset.id)}><ClockCounterClockwise size={14} />恢复内容</button>
                  <button className="library-detail-danger" onClick={() => setAssetAction({ kind: "delete", asset: selectedAsset })}><Trash size={14} />永久删除</button>
                </div>
              </>
              : <>
                <dl>
                  <div><dt>累计发布</dt><dd>{selectedPublishRecords.length} 次</dd></div>
                  <div className="library-publish-record-row">
                    <dt>发布记录</dt>
                    <dd>{selectedPublishRecords.length
                      ? <span className="library-publish-record-list">{selectedPublishRecords.map((record, index) => <button type="button" key={`${record.id || record.date}-${index}`} onClick={() => onLocatePublishRecord(record.id, record.date)}><span>{record.date}</span><b>定位</b></button>)}</span>
                      : "暂无可定位记录"}</dd>
                  </div>
                  <div className="library-schedule-record-row">
                    <dt>排期记录</dt>
                    <dd>{selectedScheduleRecords.length
                      ? <span className="library-publish-record-list">{selectedScheduleRecords.map((record) => <button type="button" key={record.id} onClick={() => onLocateScheduleRecord(record.id)}><span className="library-schedule-record-meta"><strong>{record.date}</strong><small>{getSlotMeta(record.slot).name} · {record.status === "published" ? "已发布" : "待发布"}</small></span><b>定位</b></button>)}</span>
                      : "暂无排期记录"}</dd>
                  </div>
                </dl>
                <div className="library-detail-actions">
                  <button className="library-detail-edit" onClick={() => openEditContent(selectedAsset)}><PencilSimple size={14} />编辑朋友圈</button>
                  <button className="library-detail-primary" onClick={() => openDuplicate(selectedAsset)}>排期</button>
                  <button className="library-detail-prepare" title="归集文案与素材并打开发布文件夹" onClick={() => onOpenFolder(selectedAsset.id)}><FolderOpen size={14} />发布归集</button>
                  <button className="library-detail-delete" onClick={() => setAssetAction({ kind: "trash", asset: selectedAsset })}><Trash size={14} />移到回收站</button>
                </div>
              </>}
          </> : <div className="library-detail-empty">选择一条内容查看详情</div>}
        </aside>
      </div>
      {duplicateAsset && <div className="library-duplicate-backdrop" onClick={() => !duplicateBusy && setDuplicateAsset(null)}>
        <section className="library-duplicate-dialog" role="dialog" aria-modal="true" aria-label="复制朋友圈到新日期" onClick={(event) => event.stopPropagation()}>
          <header>
            <div><span>排期</span><strong>{summarizeText(duplicateAsset.text)}</strong></div>
            <button type="button" aria-label="关闭复制弹窗" onClick={() => setDuplicateAsset(null)} disabled={duplicateBusy}><X size={16} /></button>
          </header>
          <p>{duplicateAdCopies.length
            ? "选择要使用的文案版本。每个文案都会精确排到下方所选日期与时段；同一时段可保留多条内容，广告方案仍保留在待排期中。"
            : scope.kind === "unscheduled" ? "排期后会自动移出待排期列表，你可以继续处理下一条内容。" : "原内容保持不变，新内容会以“待发布”状态进入所选日期。"}</p>
          {duplicateAdCopies.length > 0 && <div className="library-ad-copy-schedule-list">
            {duplicateAdCopies.map((variant, index) => {
              const selected = duplicateCopyIds.includes(variant.id);
              return <button type="button" className={selected ? "selected" : ""} key={variant.id} onClick={() => setDuplicateCopyIds((current) => selected ? current.filter((id) => id !== variant.id) : [...current, variant.id])}>
                <span>{selected ? <Check size={12} weight="bold" /> : index + 1}</span>
                <b>{variant.label}</b>
                <small>{summarizeText(variant.text)}</small>
              </button>;
            })}
          </div>}
          <div className="library-duplicate-fields">
            <label>{duplicateAdCopies.length ? "发布日期" : "新发布日期"}<input type="date" value={duplicateDate} onChange={(event) => setDuplicateDate(event.target.value)} /></label>
            <label>发布时段<select value={duplicateSlot} onChange={(event) => setDuplicateSlot(event.target.value)}>{SLOT_DEFS.map((slot) => <option key={slot.id} value={slot.id}>{slot.name}</option>)}</select></label>
          </div>
          {duplicateError && <p className="library-duplicate-error" role="alert">{duplicateError}</p>}
          <footer>
            <button type="button" onClick={() => setDuplicateAsset(null)} disabled={duplicateBusy}>取消</button>
            <button type="button" className="primary" onClick={confirmDuplicate} disabled={duplicateBusy || !duplicateDate || (duplicateAdCopies.length > 0 && !duplicateCopyIds.length)}>{duplicateBusy ? "排期中…" : duplicateAdCopies.length ? `生成 ${duplicateCopyIds.length} 条排期` : scope.kind === "unscheduled" ? "排期并继续" : "确认复制"}</button>
          </footer>
        </section>
      </div>}
      {batchPreview && <div className="library-duplicate-backdrop" onClick={() => !batchBusy && setBatchPreview(null)}>
        <section className="library-batch-preview-dialog" role="dialog" aria-modal="true" aria-label="批量排期预览" onClick={(event) => event.stopPropagation()}>
          <header>
            <div><span>批量排期预览</span><strong>{batchPreview.rows.length} 条{getTypeMeta(batchPreview.contentType).name}</strong><small>{batchPreview.startDate} — {batchPreview.endDate} · 每天 {batchPreview.dailyCount} 条 · {getSlotMeta(batchPreview.slot).name}</small></div>
            <button type="button" aria-label="关闭批量排期预览" onClick={() => setBatchPreview(null)} disabled={batchBusy}><X size={16} /></button>
          </header>
          {(batchPreview.shiftedRanges || []).length > 0 && <p className="library-batch-skip-note">检测到 {batchPreview.shiftedRanges.length} 处同类型排期冲突：{batchPreview.shiftedRanges.map((range) => `${range.from} 已占用，已顺延至 ${range.to}`).join("；")}</p>}
          <div className="library-batch-preview-list">
            {batchPreview.rows.map((row) => <article key={row.rowId || `${row.assetId}-${row.position}`}>
              <span className="library-batch-preview-index">{String(row.position).padStart(2, "0")}</span>
              <div className="library-batch-preview-thumb">{row.asset.images?.[0] ? <img src={morrowThumbnailUrl(row.asset.images[0])} alt="" loading="lazy" decoding="async" /> : <ImageSquare size={16} />}</div>
              <div className="library-batch-preview-copy"><strong>{summarizeText(row.copyVariant?.text || row.asset.text)}</strong><small>{row.copyVariant ? `${row.copyVariant.label} · ` : ""}{row.asset.images?.length || 0} 张图 · {getTypeMeta(row.contentType).name}</small></div>
              <div className="library-batch-preview-date"><strong>{row.date.slice(5).replace("-", "月")}日</strong><small>{getSlotMeta(row.slot).name}</small></div>
            </article>)}
          </div>
          <footer><button type="button" onClick={() => setBatchPreview(null)} disabled={batchBusy}>返回调整</button><button type="button" className="primary" onClick={confirmBatchSchedule} disabled={batchBusy}>{batchBusy ? "正在批量排期…" : `确认安排 ${batchPreview.rows.length} 条`}</button></footer>
        </section>
      </div>}
      {bulkTrashConfirm && <div className="library-duplicate-backdrop" onClick={() => setBulkTrashConfirm(false)}>
        <section className="library-asset-action-dialog" role="dialog" aria-modal="true" aria-label="批量移到回收站" onClick={(event) => event.stopPropagation()}>
          <header><div><span>批量管理</span><strong>将 {managedAssetIds.length} 条内容移到回收站？</strong></div><button type="button" aria-label="关闭批量删除确认" onClick={() => setBulkTrashConfirm(false)}><X size={16} /></button></header>
          <p>内容会在回收站保留 30 天；关联排期会同步从时间轴隐藏，恢复内容后自动恢复。</p>
          <footer><button type="button" onClick={() => setBulkTrashConfirm(false)}>取消</button><button type="button" className="danger" onClick={confirmBulkMoveToTrash}>确认移到回收站</button></footer>
        </section>
      </div>}
      {tagManagerOpen && <div className="library-duplicate-backdrop" onClick={() => setTagManagerOpen(false)}>
        <section className="library-tag-manager-dialog" role="dialog" aria-modal="true" aria-label="标签管理" onClick={(event) => event.stopPropagation()}>
          <header>
            <div><span>标签管理</span><strong>按内容类型管理标签</strong></div>
            <button type="button" aria-label="关闭标签管理" onClick={() => setTagManagerOpen(false)}><X size={16} /></button>
          </header>
          <div className="library-tag-manager-grid">
            {CONTENT_TYPES.map((type) => (
              <section key={type.id}>
                <h3><span className={`content-type-pill tone-${type.tone}`}>{type.name}</span><b>{tagsByType[type.id].length}</b></h3>
                <div className="library-tag-manager-list">
                  {tagsByType[type.id].map((tag) => (
                    <span key={tag}>
                      <input
                        value={tagRenameDrafts[typedTagKey(tag, type.id)] ?? tag}
                        onChange={(event) => setTagRenameDrafts((current) => ({ ...current, [typedTagKey(tag, type.id)]: event.target.value }))}
                        onBlur={() => renameManagedTag(tag, type.id)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") event.currentTarget.blur();
                          if (event.key === "Escape") {
                            const input = event.currentTarget;
                            setTagRenameDrafts((current) => {
                              const next = { ...current };
                              delete next[typedTagKey(tag, type.id)];
                              return next;
                            });
                            requestAnimationFrame(() => input.blur());
                          }
                        }}
                        aria-label={`重命名${type.name}标签${tag}`}
                      />
                      <small>{tagUsageByType[type.id]?.get(tag) || 0}</small>
                      <button type="button" aria-label={`删除${type.name}标签${tag}`} onPointerDown={(event) => event.preventDefault()} onClick={() => deleteManagedTag(tag, type.id)}><X size={11} weight="bold" /></button>
                    </span>
                  ))}
                  {!tagsByType[type.id].length && <em>暂无标签</em>}
                </div>
                <label>
                  <input
                    value={tagDrafts[type.id] || ""}
                    onChange={(event) => setTagDrafts((current) => ({ ...current, [type.id]: event.target.value }))}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") createManagedTag(type.id);
                    }}
                    placeholder={`新建${type.name}标签`}
                  />
                  <button type="button" onClick={() => createManagedTag(type.id)} disabled={!String(tagDrafts[type.id] || "").trim()}><Plus size={13} weight="bold" /></button>
                </label>
              </section>
            ))}
          </div>
        </section>
      </div>}
      {bulkDeleteConfirm && <div className="library-duplicate-backdrop" onClick={() => setBulkDeleteConfirm("")}>
        <section className="library-asset-action-dialog" role="dialog" aria-modal="true" aria-label={bulkDeleteConfirm === "all" ? "清空回收站" : "批量永久删除"} onClick={(event) => event.stopPropagation()}>
          <header>
            <div>
              <span>永久删除</span>
              <strong>{bulkDeleteConfirm === "all" ? `清空回收站中的 ${trashedAssets.length} 条内容？` : `永久删除选中的 ${managedAssetIds.length} 条内容？`}</strong>
            </div>
            <button type="button" aria-label="关闭永久删除确认" onClick={() => setBulkDeleteConfirm("")}><X size={16} /></button>
          </header>
          <p>这些内容、关联排期、发布记录、事件快照和不再被引用的原图会立即清理，无法恢复。</p>
          <footer><button type="button" onClick={() => setBulkDeleteConfirm("")}>取消</button><button type="button" className="danger" onClick={confirmBulkPermanentDelete}>{bulkDeleteConfirm === "all" ? "确认清空回收站" : "确认永久删除"}</button></footer>
        </section>
      </div>}
      {assetAction && <div className="library-duplicate-backdrop" onClick={() => setAssetAction(null)}>
        <section className="library-asset-action-dialog" role="dialog" aria-modal="true" aria-label={assetAction.kind === "trash" ? "移到回收站" : "永久删除内容"} onClick={(event) => event.stopPropagation()}>
          <header><div><span>{assetAction.kind === "trash" ? "移到回收站" : "永久删除"}</span><strong>{summarizeText(assetAction.asset.text)}</strong></div><button type="button" aria-label="关闭" onClick={() => setAssetAction(null)}><X size={16} /></button></header>
          <p>{assetAction.kind === "trash" ? "内容会保留 30 天；关联排期会同步从时间轴隐藏，恢复内容后自动恢复。" : "内容、关联排期、发布记录和不再被引用的原图将立即清理，无法恢复。"}</p>
          <footer><button type="button" onClick={() => setAssetAction(null)}>取消</button><button type="button" className="danger" onClick={confirmAssetAction}>{assetAction.kind === "trash" ? "移到回收站" : "永久删除"}</button></footer>
        </section>
      </div>}
      {activeEditorDraft && <div className="library-content-editor-backdrop">
        <PostEditor
          mode="library"
          post={activeEditorDraft}
          posts={assets}
          tags={tags}
          templates={templates}
          variant={privateDomainAppManifest.adapters.editor}
          onUpdate={updateEditorDraft}
          onFlush={onFlush}
          onNew={openNewContent}
          onDelete={() => {}}
          onImageOpen={onImageOpen}
          onPreparePublish={() => {}}
          onToggleStatus={() => {}}
          onCreateTag={onCreateTag}
          onDeleteTag={onDeleteTag}
          onRenameTag={onRenameTag}
          onApplyTemplate={applyEditorTemplate}
          onSaveTemplate={onSaveTemplate}
          onSaveAndSchedule={scheduleEditorContent}
          onClose={closeEditor}
          syncStatus={syncStatus}
          syncError={syncError}
          locked={Boolean(editorAssetId && lockedAssetIds.has(editorAssetId))}
          onDuplicateLocked={duplicateLockedEditorAsset}
          editorTitle={`${editorAssetId ? "编辑" : "新建"}${getTypeMeta(activeEditorDraft.contentType).name}朋友圈`}
        />
      </div>}
    </section>
  );
}

function AccountSettingsPanel({ profile, onClose, onUpdateProfile, onUploadProfileImage, onRecropProfileImage }) {
  const nativeProfile = plannerNativeProfile(profile);
  return (
    <section className="account-settings-page">
      <header className="account-settings-head">
        <strong>账号资料</strong>
        <button type="button" onClick={onClose}><X size={15} />返回</button>
      </header>
      <div className="account-settings-body">
        <ProfileAssetUploaders profile={nativeProfile} onUpload={onUploadProfileImage} onRecrop={onRecropProfileImage} className="account-profile-uploaders" />
        <section className="account-settings-form">
          <label>昵称<input value={nativeProfile.nickname} onChange={(event) => onUpdateProfile?.("nickname", event.target.value)} placeholder="输入昵称" /></label>
          <label>签名<textarea rows="4" value={nativeProfile.signature} onChange={(event) => onUpdateProfile?.("signature", event.target.value)} placeholder="在这里写下个性签名" /></label>
        </section>
      </div>
    </section>
  );
}

function ManagerPost({ post, selected, onSelect, onDragStart, onDropBefore, onToggleStatus, onUnschedule }) {
  const slot = getSlotMeta(post.slot);
  const type = getTypeMeta(post.contentType);
  const managerImage = plannerImageObjects(
    post.images || [],
    normalizeMediaAnnotationMap(post.mediaAnnotations, post.images || [], post.assetId || post.id || "asset"),
    post.assetId || post.id || "asset",
  )[0];
  return (
    <article
      className={`manager-post ${post.status} ${selected ? "selected" : ""}`}
      draggable={!post.isDraft && post.status !== "published"}
      onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; onDragStart(post.id); }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => { event.stopPropagation(); onDropBefore(post.id); }}
      onClick={() => onSelect(post.id)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelect(post.id);
        }
      }}
      tabIndex={0}
      aria-current={selected ? "true" : undefined}
      aria-label={`${post.text || (post.isDraft ? "填写这条朋友圈" : "尚未填写配文")}，${post.status === "published" ? "已发布" : "待发布"}${selected ? "，当前选中" : ""}`}
      data-post-id={post.id}
    >
      <div className={`manager-slot slot-${slot.id}`}><strong>{slot.name}</strong></div>
      <div className="manager-thumb">{managerImage ? <PrivacyPreviewImage image={managerImage} src={morrowThumbnailUrl(plannerMediaSrc(managerImage))} alt="" fit="cover" /> : <ImageSquare size={18} />}</div>
      <div className="manager-copy">
        <span className={`content-type-pill tone-${type.tone}`}>{type.name}</span>
        <p>{post.text || (post.isDraft ? "填写这条朋友圈…" : "尚未填写配文")}</p>
        <span className="manager-post-meta"><b>{post.images.length} 张图片</b>{post.location && <><i /> <b>{post.location}</b></>}</span>
      </div>
      {post.isDraft
        ? <span className="manager-status manager-draft-status"><span>编辑中</span><i /></span>
        : <div className="manager-post-actions">
          {post.status === "pending" && <button
            className="manager-unschedule"
            type="button"
            title="清理排期"
            aria-label={`清理排期：${summarizeText(post.text)}`}
            onClick={(event) => { event.stopPropagation(); onUnschedule(post.id); }}
            onPointerDown={(event) => event.stopPropagation()}
            onDragStart={(event) => event.stopPropagation()}
          ><CalendarX size={13} /><span>清排</span></button>}
          <button
            className="manager-status"
            type="button"
            title={post.status === "published" ? "取消发布" : "标记为已发布"}
            onClick={(event) => { event.stopPropagation(); onToggleStatus(post.id); }}
            onPointerDown={(event) => event.stopPropagation()}
            onDragStart={(event) => event.stopPropagation()}
            aria-label={post.status === "published" ? "已发布，点击取消发布" : "点击改为已发布"}
          >
            <span>{post.status === "published" ? "已发布" : "待发布"}</span>{post.status === "published" ? <Check size={15} weight="bold" /> : <i />}
          </button>
        </div>}
    </article>
  );
}

function PublishManager({ days, posts, monthValue, selectedId, selectedDate, planningEndDate, onSelect, onNew, onDragStart, onDrop, onToggleStatus, onUnschedule, onGoToday, onDateSelect, onMonthChange, onExtendPlanning }) {
  const managerRef = useRef(null);
  const skipInitialSelectionScroll = useRef(true);
  const hasPositionedInitialTimeline = useRef(false);
  const [customDays, setCustomDays] = useState("14");
  const [calendarOpen, setCalendarOpen] = useState(false);
  const today = toInputDate(new Date());
  const scheduledRecords = posts.filter((post) => !post.isDraft);
  const todayPosts = scheduledRecords.filter((post) => post.date === today);
  const pending = scheduledRecords.filter((post) => post.status === "pending").length;
  const published = scheduledRecords.length - pending;
  const futurePending = scheduledRecords.filter((post) => post.status === "pending" && post.date >= today).length;
  const publishedHistory = scheduledRecords.filter((post) => post.status === "published" && post.date <= today).length;
  const todayMeta = formatDay(today);
  const endMeta = formatDay(planningEndDate);
  const postsByDate = useMemo(() => {
    const index = new Map();
    posts.forEach((post) => {
      const current = index.get(post.date);
      if (current) current.push(post);
      else index.set(post.date, [post]);
    });
    index.forEach((items, date) => index.set(date, sortPosts(items)));
    return index;
  }, [posts]);

  function scrollToDate(date, behavior = "smooth") {
    const scroller = managerRef.current;
    const dayNode = scroller?.querySelector(`[data-manager-date="${date}"]`);
    if (!scroller || !dayNode) return false;
    const top = dayNode.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 13;
    scroller.scrollTo({ top: Math.max(0, top), behavior });
    return true;
  }

  useEffect(() => {
    if (skipInitialSelectionScroll.current) {
      skipInitialSelectionScroll.current = false;
      return;
    }
    const selectedNode = managerRef.current?.querySelector(`[data-post-id="${selectedId}"]`);
    selectedNode?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [selectedId]);

  useEffect(() => {
    if (hasPositionedInitialTimeline.current) return undefined;
    const frame = requestAnimationFrame(() => {
      const target = days.includes(selectedDate)
        ? selectedDate
        : days.includes(today) ? today : days[0];
      if (target) scrollToDate(target, "auto");
      hasPositionedInitialTimeline.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [days.join("|")]);

  useEffect(() => {
    if (!hasPositionedInitialTimeline.current || !selectedDate || !days.includes(selectedDate)) return;
    scrollToDate(selectedDate);
  }, [selectedDate, days.join("|")]);

  function goToToday() {
    if (!scrollToDate(today)) onGoToday?.(today);
  }

  return (
    <section className="planner-manager">
      <header className="manager-heading">
        <div><strong>发布时间轴</strong></div>
        <div className="manager-heading-actions"><button type="button" onClick={goToToday}>回到今天</button><span><b>{futurePending}</b> 未来待发布<i /><b>{publishedHistory}</b> 累计已发布</span></div>
      </header>
      <section className="manager-overview-panel">
        <div className="manager-overview-main">
          <div className="manager-overview-date">
            <span>今天</span>
            <strong>{todayMeta.monthDay}<small>{todayMeta.weekday}</small></strong>
            <p>今日 {todayPosts.length} 条 · 排期至 {endMeta.monthDay}</p>
          </div>
          <div className="manager-overview-filters" aria-label="内容状态概览">
            <span className="manager-overview-stat active"><strong>{posts.length}</strong><small>全部</small></span>
            <span className="manager-overview-stat"><strong>{pending}</strong><small>待发布</small></span>
            <span className="manager-overview-stat"><strong>{published}</strong><small>已发布</small></span>
          </div>
        </div>
        <YearProgress selectedDate={today} />
        <button className="manager-calendar-toggle" type="button" onClick={() => setCalendarOpen((open) => !open)} aria-expanded={calendarOpen}>
          <span>{calendarOpen ? "收起日历" : "展开日历"}</span>
          {calendarOpen ? <CaretUp size={13} /> : <CaretDown size={13} />}
        </button>
        {calendarOpen && <MiniCalendar monthValue={monthValue} posts={posts} selectedDate={selectedDate} onDateSelect={onDateSelect} onMonthChange={onMonthChange} />}
      </section>
      <div className="manager-scroll" ref={managerRef}>
        {days.map((date, dayIndex) => {
          const allDayPosts = postsByDate.get(date) || [];
          // The timeline is the schedule's source of truth. Publication changes
          // only the card status/colour; it must never remove or relocate a card.
          const dayPosts = allDayPosts;
          const pendingCount = allDayPosts.filter((post) => !post.isDraft && post.status === "pending").length;
          const publishedCount = allDayPosts.filter((post) => !post.isDraft && post.status === "published").length;
          const isToday = date === today;
          const dateState = isToday ? "today" : date < today ? "past" : "future";
          const meta = formatDay(date);
          const monthChanged = dayIndex === 0 || days[dayIndex - 1].slice(0, 7) !== date.slice(0, 7);
          const [year, month] = date.slice(0, 7).split("-");
          return <div className="manager-day-wrap" key={date}>
            {monthChanged && <div className="manager-month-divider"><strong>{year}年{Number(month)}月</strong><span /></div>}
            <section className={`manager-day is-${dateState}`} data-manager-date={date} onDragOver={(event) => event.preventDefault()} onDrop={() => onDrop(date, "afternoon")}>
            <header>
              <div className="manager-day-date"><strong>{meta.monthDay}</strong><span>{meta.weekday}</span>{isToday && <b className="today-label">今天</b>}</div>
              <div className="manager-day-summary"><span className="pending"><i />待发布 {pendingCount}</span><span className="published"><i />已发布 {publishedCount}</span><button type="button" onClick={() => onNew(date)} aria-label={`在${meta.monthDay}添加朋友圈`}><Plus size={14} weight="bold" /></button></div>
            </header>
            <div className="manager-day-body">
              {dayPosts.map((post) => <ManagerPost key={post.id} post={post} selected={post.id === selectedId} onSelect={onSelect} onDragStart={onDragStart} onDropBefore={(beforeId) => onDrop(date, post.slot, beforeId)} onToggleStatus={onToggleStatus} onUnschedule={onUnschedule} />)}
              {!dayPosts.length && <button className="manager-empty" onClick={() => onNew(date)}><Plus size={15} />添加一条朋友圈</button>}
            </div>
            </section>
          </div>;
        })}
        <section className="manager-extend-panel">
          <div><strong>当前排期至 {formatDay(planningEndDate).monthDay}</strong><span>需要继续安排时，再向后增加工作日期。</span></div>
          <div className="manager-extend-presets">
            {[7, 10, 30].map((count) => <button type="button" key={count} onClick={() => onExtendPlanning(count)}>+ {count} 天</button>)}
          </div>
          <div className="manager-extend-custom"><input type="number" min="1" max="365" value={customDays} onChange={(event) => setCustomDays(event.target.value)} aria-label="自定义扩展天数" /><button type="button" onClick={() => onExtendPlanning(Number(customDays))}>自定义扩展</button></div>
        </section>
      </div>
    </section>
  );
}

function PostPreview({ post, posts, onImageOpen, profile, theme = "light", onSelectPost, watermark, previewWatermark, onWatermarkChange, onUpdate, onPublish, editable = true }) {
  const [mode, setMode] = useState("publish");
  const [showPrivacy, setShowPrivacy] = useState(true);
  const [publishAction, setPublishAction] = useState("");
  const [publishError, setPublishError] = useState("");
  const sensors = useMomentsMediaSensors();
  const renderPreviewImage = useMemo(() => (props) => {
    const { key, image, ...imageProps } = props;
    return <PrivacyPreviewImage
      key={key}
      image={image}
      {...imageProps}
      showPrivacy={showPrivacy}
      onContextMenu={(event) => {
        const showMenu = window.morrowDesktop?.showMediaContextMenu;
        if (!showMenu) return;
        event.preventDefault();
        event.stopPropagation();
        void showMenu(plannerMediaSrc(image)).catch((error) => window.alert(error?.message || "无法在访达中显示这张图片"));
      }}
      renderBase={previewWatermark ? (baseProps) => <WatermarkPreviewImage {...baseProps} settings={previewWatermark} /> : undefined}
    />;
  }, [previewWatermark, showPrivacy]);
  const nativeProfile = plannerNativeProfile(profile);
  const nativePosts = useMemo(() => {
    const recent = sortPosts(posts).slice(-PREVIEW_HOME_LIMIT).reverse();
    const selectedIncluded = !post?.id || recent.some((item) => item.id === post.id);
    return (selectedIncluded ? recent : [post, ...recent]).map(plannerNativePost);
  }, [posts, post]);
  const nativePost = plannerNativePost(post);
  const isSubmitted = Boolean(post?.scheduleSnapshot);
  function openTimelinePost(postId) {
    onSelectPost(postId);
    setMode("detail");
  }
  async function replacePreviewImage(_, index, files) {
    if (index < 0 || index >= post?.images?.length) return;
    try {
      const [replacement] = await importMomentsFiles(files, 1);
      if (replacement) onUpdate?.({ images: replaceMomentsImage(post.images, index, replacement) });
    } catch (error) {
      window.alert?.(error?.message || "图片导入失败");
    }
  }
  async function addPreviewImages(files) {
    const selected = [...(files || [])].filter(isMomentsMediaFile).slice(0, Math.max(0, 9 - (post?.images?.length || 0)));
    if (!selected.length) return;
    try {
      const loaded = await importMomentsFiles(selected, 9 - (post?.images?.length || 0));
      if (loaded.length) onUpdate?.({ images: [...(post?.images || []), ...loaded] });
    } catch (error) {
      window.alert?.(error?.message || "图片导入失败");
    }
  }
  async function pickPreviewImages() {
    if (!editable || !post || post.images.length >= 9) return;
    try {
      const result = await plannerBridgeRequest("images-pick", { limit: 9 - post.images.length });
      if (result.images?.length) onUpdate?.({ images: [...post.images, ...result.images] });
    } catch (error) { window.alert?.(error?.message || "图片选择失败"); }
  }
  function reorderPreviewImages({ active, over }) {
    if (!over || active.id === over.id || !nativePost) return;
    const from = nativePost.images.findIndex((image) => image.id === active.id);
    const to = nativePost.images.findIndex((image) => image.id === over.id);
    if (from >= 0 && to >= 0) onUpdate?.({ images: reorderMomentsImages(post.images, from, to) });
  }
  async function submitFromPreview() {
    if (!post?.id || publishAction || isSubmitted || !onPublish) return;
    setPublishAction("submit");
    setPublishError("");
    try {
      await onPublish(post.id);
    } catch (error) {
      setPublishError(error?.message || "提交失败，请重试");
    } finally {
      setPublishAction("");
    }
  }
  const publishLabel = isSubmitted ? "已提交" : publishAction === "submit" ? "提交中…" : "提交";
  return (
    <section className="planner-preview-column">
      <header>
        <div><strong>预览页</strong></div>
        <div className="planner-preview-actions">
          <button className={watermark?.previewEnabled ? "is-active" : ""} onClick={() => onWatermarkChange?.({ ...watermark, previewEnabled: !watermark?.previewEnabled })}>{watermark?.previewEnabled ? "隐藏水印" : "显示水印"}</button>
          <button type="button" className={showPrivacy ? "is-active" : ""} aria-pressed={showPrivacy} onClick={() => setShowPrivacy((current) => !current)}>{showPrivacy ? "隐藏打码" : "显示打码"}</button>
          <button onClick={() => setMode((current) => current === "publish" ? "home" : "publish")}>{mode === "publish" ? "个人主页预览" : "返回发布页预览"}</button>
        </div>
      </header>
      <div className="planner-phone-stage planner-native-stage">
        <FittedPhonePreview>
          <PhoneDeviceFrame className="planner-phone-device-frame">
            {mode === "home"
              ? <MomentsTimelinePreview posts={nativePosts} profile={nativeProfile} theme={theme} variant={privateDomainAppManifest.adapters.preview} selectedId={post?.id} onOpenPost={openTimelinePost} getImageSrc={(image) => morrowThumbnailUrl(image?.src || image)} renderImage={renderPreviewImage} />
               : mode === "detail" ? <MomentsDetailPreview post={nativePost} profile={nativeProfile} theme={theme} variant={privateDomainAppManifest.adapters.preview} onBack={() => setMode("home")} getImageSrc={(image) => morrowThumbnailUrl(image?.src || image)} getFullImageSrc={(image) => image?.src || image} onImageOpen={(source) => onImageOpen?.(source, post?.images || [], { editable, postId: post?.id })} onReplaceImage={editable ? (index, files) => replacePreviewImage(null, index, files) : undefined} renderImage={renderPreviewImage} />
              : <MomentsPublishPreview draft={nativePost || { text: "", images: [], location: "", visibility: "公开" }} theme={theme} sensors={sensors} onPublish={submitFromPreview} publishLabel={publishLabel} publishDisabled={!editable || isSubmitted || publishAction === "submit"} publishBusy={publishAction === "submit"} publishClassName={isSubmitted ? "is-submitted" : publishAction === "submit" ? "is-submitting" : ""} onImageDrag={reorderPreviewImages} onImageOpen={(source) => onImageOpen?.(source, post?.images || [], { editable, postId: post?.id })} onTextChange={(text) => onUpdate?.({ text })} onAddImages={addPreviewImages} onPickImages={pickPreviewImages} onReplaceImage={replacePreviewImage} getImageSrc={(image) => morrowThumbnailUrl(image?.src || image)} getImageFallbackSrc={(image) => image?.src || image} getFullImageSrc={(image) => image?.src || image} renderImage={renderPreviewImage} interactive={editable && Boolean(nativePost)} />}
          </PhoneDeviceFrame>
        </FittedPhonePreview>
      </div>
      <div className="planner-submit-feedback" role={publishError ? "alert" : "status"} aria-live="polite">
        {publishError ? publishError : isSubmitted ? "已提交：当前内容已进入时间轴。" : publishAction === "submit" ? "正在提交当前内容…" : ""}
      </div>
    </section>
  );
}

function PostEditor({ post, posts, tags, templates, variant, previewWatermark, onUpdate, onFlush, onNew, onDelete, onImageOpen, onPreparePublish, onSubmitPost, onToggleStatus, onCreateTag, onApplyTemplate, onSaveTemplate, onSaveAndSchedule, mode = "schedule", onClose, editorTitle = "朋友圈编辑页", locked = false, onDuplicateLocked, syncStatus = "saved", syncError = "" }) {
  const tagPickerRef = useRef(null);
  const tagPickerPopupRef = useRef(null);
  const [publishAction, setPublishAction] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [prepareProgress, setPrepareProgress] = useState(null);
  const [imagePickerBusy, setImagePickerBusy] = useState(false);
  const [imageBrowserOpen, setImageBrowserOpen] = useState(false);
  const [imageBrowserLoading, setImageBrowserLoading] = useState(false);
  const [imageBrowserDirectory, setImageBrowserDirectory] = useState("");
  const [imageBrowserDisplayPath, setImageBrowserDisplayPath] = useState("");
  const [imageBrowserParent, setImageBrowserParent] = useState("");
  const [imageBrowserRoots, setImageBrowserRoots] = useState([]);
  const [imageBrowserDirectories, setImageBrowserDirectories] = useState([]);
  const [imageBrowserImages, setImageBrowserImages] = useState([]);
  const [selectedImagePaths, setSelectedImagePaths] = useState([]);
  const [imageBrowserError, setImageBrowserError] = useState("");
  const [mediaImportError, setMediaImportError] = useState("");
  const [imageBrowserTruncated, setImageBrowserTruncated] = useState(false);
  const [tagPickerOpen, setTagPickerOpen] = useState(false);
  const [tagQuery, setTagQuery] = useState("");
  const [tagActiveIndex, setTagActiveIndex] = useState(0);
  const [tagPickerPosition, setTagPickerPosition] = useState({ top: 16, left: 16, width: 320 });
  const [templateId, setTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [selectedAdCopyId, setSelectedAdCopyId] = useState("");
  const latestCaptionTargetRef = useRef(null);
  const isSubmitted = Boolean(post.scheduleSnapshot);
  const isPublishedSchedule = post.scheduleSnapshot?.status === "published" || post.status === "published";
  const isPublishedRecord = locked || isPublishedSchedule;
  const isLibraryMetadataOnly = mode === "library" && isPublishedRecord;
  const isPublishedLocked = mode !== "library" && isPublishedRecord;
  const isPublishedDateEditable = mode !== "library" && isPublishedSchedule;
  const validationError = contentValidationErrors(post)[0] || "";
  const watermarkNote = previewWatermark
    ? "普通照片和 Live 封面按预览加水印，视频和原声不变。"
    : "按原件归集，不压缩、不加水印。";
  const deleteLabel = isPublishedLocked
    ? "已发布内容不可删除"
    : isSubmitted ? "删除这条内容" : "删除这条草稿";
  const imageItems = useMemo(
    () => momentsDragItemIds(post.images, { prefix: `planner-image-${post.id}` }),
    [post.id, post.images],
  );
  const editorMediaAnnotationMap = useMemo(
    () => normalizeMediaAnnotationMap(post.mediaAnnotations, post.images || [], post.assetId || post.id || "asset"),
    [post.assetId, post.id, post.images, post.mediaAnnotations],
  );
  const renderEditorMedia = useMemo(() => ({ item, index, id }) => {
    if (isMomentsVideoFile({ name: plannerMediaSrc(item) }) || item?.mediaType === "video") {
      return <video key={id} src={plannerMediaSrc(item)} muted playsInline preload="metadata" />;
    }
    const assetId = post.assetId || post.id || "asset";
    const mediaId = stableMediaIdentity(item, index, assetId);
    const annotation = editorMediaAnnotationMap?.byMediaId?.[mediaId]
      || mediaAnnotationFor(editorMediaAnnotationMap, item, index, assetId);
    const annotatedImage = typeof item === "object"
      ? { ...item, mediaId, annotation }
      : { src: plannerMediaSrc(item), mediaId, annotation };
    return <PrivacyPreviewImage
      key={id || mediaId}
      image={annotatedImage}
      src={morrowThumbnailUrl(plannerMediaSrc(item))}
      fallbackSrc={plannerMediaSrc(item)}
      alt=""
      fit="cover"
    />;
  }, [editorMediaAnnotationMap, post.assetId, post.id]);
  const editorContentType = normalizeContentType(post.contentType || CONTENT_TYPES[0].id);
  const adCopyVariants = useMemo(
    () => editorContentType === "ad" ? normalizeAdCopyVariants(post) : [],
    [editorContentType, post.copyVariants, post.id, post.text],
  );
  const selectedAdCopy = adCopyVariants.find((variant) => variant.id === selectedAdCopyId) || adCopyVariants[0] || null;
  const activeCopyText = mode === "library" && editorContentType === "ad" ? selectedAdCopy?.text || "" : post.text || "";
  latestCaptionTargetRef.current = { postId: post.id, text: activeCopyText, copyId: mode === "library" && editorContentType === "ad" ? selectedAdCopy?.id || "" : "", readOnly: isPublishedRecord };
  const activeCopyLabel = mode === "library" && editorContentType === "ad" ? selectedAdCopy?.label || "广告文案" : "朋友圈配文";
  const scopedTags = useMemo(() => tagsForType(tags, editorContentType), [tags, editorContentType]);
  const tagUsage = useMemo(() => {
    const counts = new Map(scopedTags.map((tag) => [tag, 0]));
    posts
      .filter((item) => item.id !== post.id && normalizeContentType(item.contentType) === editorContentType)
      .forEach((item) => (item.tags || []).forEach((tag) => counts.set(tag, (counts.get(tag) || 0) + 1)));
    return scopedTags
      .map((tag) => ({ tag, count: counts.get(tag) || 0 }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"));
  }, [editorContentType, post.id, posts, scopedTags]);
  const normalizedTagQuery = tagQuery.trim().toLocaleLowerCase();
  const filteredTags = useMemo(
    () => tagUsage.filter((item) => !normalizedTagQuery || item.tag.toLocaleLowerCase().includes(normalizedTagQuery)),
    [normalizedTagQuery, tagUsage],
  );
  const hasExactTag = scopedTags.some((tag) => tag.toLocaleLowerCase() === normalizedTagQuery);
  const tagOptionCount = filteredTags.length + (normalizedTagQuery && !hasExactTag ? 1 : 0);
  useEffect(() => setPrepareProgress(null), [post.id]);
  useEffect(() => {
    if (editorContentType !== "ad") {
      setSelectedAdCopyId("");
      return;
    }
    if (!adCopyVariants.some((variant) => variant.id === selectedAdCopyId)) {
      setSelectedAdCopyId(adCopyVariants[0]?.id || "");
    }
  }, [adCopyVariants, editorContentType, post.id, selectedAdCopyId]);
  useEffect(() => {
    if (!tagPickerOpen) return undefined;
    function closeOnOutsidePointer(event) {
      if (!tagPickerRef.current?.contains(event.target) && !tagPickerPopupRef.current?.contains(event.target)) {
        setTagPickerOpen(false);
        setTagQuery("");
      }
    }
    function closeOnEscape(event) {
      if (event.key === "Escape") {
        setTagPickerOpen(false);
        setTagQuery("");
      }
    }
    document.addEventListener("pointerdown", closeOnOutsidePointer, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer, true);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [tagPickerOpen]);
  useEffect(() => {
    if (!tagPickerOpen) return undefined;
    function positionTagPicker() {
      const anchor = tagPickerRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(320, window.innerWidth - 32);
      const height = tagPickerPopupRef.current?.getBoundingClientRect().height || 330;
      const preferredLeft = rect.left - width - 10;
      const left = Math.max(16, Math.min(preferredLeft, window.innerWidth - width - 16));
      const top = Math.max(16, Math.min(rect.bottom - height, window.innerHeight - height - 16));
      setTagPickerPosition({ top, left, width });
    }
    const frame = requestAnimationFrame(positionTagPicker);
    window.addEventListener("resize", positionTagPicker);
    document.addEventListener("scroll", positionTagPicker, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", positionTagPicker);
      document.removeEventListener("scroll", positionTagPicker, true);
    };
  }, [tagPickerOpen, filteredTags.length]);
  useEffect(() => {
    if (!imageBrowserOpen) return undefined;
    function closeImageBrowserOnEscape(event) {
      if (event.key === "Escape" && !imagePickerBusy) setImageBrowserOpen(false);
    }
    document.addEventListener("keydown", closeImageBrowserOnEscape);
    return () => document.removeEventListener("keydown", closeImageBrowserOnEscape);
  }, [imageBrowserOpen, imagePickerBusy]);
  useEffect(() => {
    setMediaImportError("");
    setSubmitError("");
  }, [post.id]);
  async function addImages(files) {
    const list = [...files].filter(isMomentsMediaFile).slice(0, Math.max(0, 9 - post.images.length));
    if (!list.length) return;
    const existingImages = [...post.images];
    setImagePickerBusy(true);
    setMediaImportError("");
    try {
      const loadedImages = await importMomentsFiles(list, 9 - post.images.length);
      if (loadedImages.length) onUpdate({ images: [...existingImages, ...loadedImages] });
    } catch (error) {
      setMediaImportError(error?.message || "媒体导入失败");
    } finally {
      setImagePickerBusy(false);
    }
  }
  async function replaceImage(index, files) {
    if (index < 0 || index >= post.images.length) return;
    setImagePickerBusy(true);
    setMediaImportError("");
    try {
      const [replacement] = await importMomentsFiles(files, 1);
      if (replacement) onUpdate({ images: replaceMomentsImage(post.images, index, replacement) });
    } catch (error) {
      setMediaImportError(error?.message || "媒体替换失败");
    } finally {
      setImagePickerBusy(false);
    }
  }
  async function browseImageDirectory(directory = "") {
    setImageBrowserLoading(true);
    setImageBrowserError("");
    try {
      const result = await plannerBridgeRequest("files-browse", { directory });
      setImageBrowserDirectory(result.directory || "");
      setImageBrowserDisplayPath(result.displayPath || result.directory || "");
      setImageBrowserParent(result.parent || "");
      setImageBrowserRoots(Array.isArray(result.roots) ? result.roots : []);
      setImageBrowserDirectories(Array.isArray(result.directories) ? result.directories : []);
      setImageBrowserImages(Array.isArray(result.images) ? result.images : []);
      setImageBrowserTruncated(Boolean(result.truncated));
    } catch (error) {
      setImageBrowserError(error.message || "无法读取这个文件夹");
    } finally {
      setImageBrowserLoading(false);
    }
  }
  async function openFastImagePicker() {
    if (imagePickerBusy || post.images.length >= 9) return;
    setImagePickerBusy(true);
    try {
      const result = await plannerBridgeRequest("images-pick", { limit: 9 - post.images.length });
      const images = Array.isArray(result.images) ? result.images : [];
      if (images.length) onUpdate({ images: [...post.images, ...images] });
    } catch (error) {
      setImageBrowserOpen(true);
      setSelectedImagePaths([]);
      setImageBrowserError("");
      void browseImageDirectory("");
    } finally {
      setImagePickerBusy(false);
    }
  }
  function toggleImageBrowserPath(filePath) {
    setSelectedImagePaths((current) => {
      if (current.includes(filePath)) return current.filter((item) => item !== filePath);
      if (current.length >= 9 - post.images.length) return current;
      return [...current, filePath];
    });
  }
  async function importSelectedImages() {
    if (imagePickerBusy || !selectedImagePaths.length) return;
    setImagePickerBusy(true);
    setImageBrowserError("");
    try {
      const result = await plannerBridgeRequest("images-import", {
        paths: selectedImagePaths,
        limit: 9 - post.images.length,
      });
      const images = Array.isArray(result.images) ? result.images : [];
      if (images.length) onUpdate({ images: [...post.images, ...images] });
      setImageBrowserOpen(false);
      setSelectedImagePaths([]);
    } catch (error) {
      setImageBrowserError(error.message || "图片导入失败");
    } finally {
      setImagePickerBusy(false);
    }
  }
  async function openSystemImagePicker() {
    if (imagePickerBusy || post.images.length >= 9) return;
    setImagePickerBusy(true);
    setImageBrowserError("");
    try {
      const result = await plannerBridgeRequest("images-pick", { limit: 9 - post.images.length });
      const images = Array.isArray(result.images) ? result.images : [];
      if (images.length) {
        onUpdate({ images: [...post.images, ...images] });
        setImageBrowserOpen(false);
        setSelectedImagePaths([]);
      }
    } catch (error) {
      setImageBrowserError(error.message || "系统文件窗口打开失败");
    } finally {
      setImagePickerBusy(false);
    }
  }
  async function preparePublish(destination = "originals") {
    if (publishAction) return;
    const iphone = destination === "iphone";
    setPublishAction(iphone ? "iphone" : "prepare");
    setPrepareProgress({
      current: 0,
      total: Math.max(1, (post.images?.length || 0) + 3),
      message: "正在归集发布素材",
    });
    try {
      const result = await onPreparePublish(post.id, setPrepareProgress, destination);
      if (iphone) {
        const report = (message) => setPrepareProgress({ current: 1, total: 1, message });
        if (window.morrowDesktop?.shareIphone) {
          report("请在隔空投送中选择你的 iPhone");
          const shared = await window.morrowDesktop.shareIphone(result.shareToken);
          report(shared?.status === "shared" ? "隔空投送已完成" : "已取消隔空投送");
        } else {
          report("请在访达中选择共享 → 隔空投送");
        }
      }
    } catch (error) {
      setPrepareProgress((current) => ({
        current: current?.current || 0,
        total: current?.total || Math.max(1, (post.images?.length || 0) + 3),
        message: error?.message || "发布归集失败",
        error: true,
      }));
    } finally {
      setPublishAction("");
    }
  }
  async function saveAndSchedule() {
    if (publishAction) return;
    setPublishAction("schedule");
    try {
      await onSaveAndSchedule?.();
    } catch (error) {
      // 同步核心会保留 dirty 状态，排期不会带着未落盘内容继续。
    } finally {
      setPublishAction("");
    }
  }

  async function submitCurrentPost() {
    if (publishAction || imagePickerBusy || isPublishedLocked || !onSubmitPost || validationError) return;
    setPublishAction("submit");
    setSubmitError("");
    try {
      await onSubmitPost(post.id);
    } catch (error) {
      setSubmitError(error?.message || "提交失败，请重试");
    } finally {
      setPublishAction("");
    }
  }
  function toggleTag(tag) {
    const current = post.tags || [];
    onUpdate({ tags: current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag] });
  }
  function createTag(tagValue = tagQuery) {
    const tag = tagValue.trim();
    if (!tag) return;
    onCreateTag(tag, editorContentType);
    if (!(post.tags || []).includes(tag)) onUpdate({ tags: [...(post.tags || []), tag] });
    setTagQuery("");
  }
  function saveTemplate() {
    const name = templateName.trim();
    if (!name) return;
    onSaveTemplate(name, post);
    setTemplateName("");
  }
  function updateSelectedAdCopy(text) {
    if (!selectedAdCopy || typeof onUpdate !== "function") return false;
    const updatedAt = new Date().toISOString();
    const nextVariants = adCopyVariants.map((variant) => variant.id === selectedAdCopy.id
      ? { ...variant, text, updatedAt }
      : variant);
    return onUpdate({
      copyVariants: nextVariants,
      ...(nextVariants[0]?.id === selectedAdCopy.id ? { text } : {}),
    });
  }
  function updateActiveCopyText(text) {
    if (mode === "library" && editorContentType === "ad") return updateSelectedAdCopy(text);
    return typeof onUpdate === "function" ? onUpdate({ text }) : false;
  }
  async function selectLibraryCaption(text) {
    const target = latestCaptionTargetRef.current;
    if (!target?.postId || target.readOnly || typeof onUpdate !== "function" || typeof onFlush !== "function") {
      throw new Error("当前内容无法编辑或保存，未计入引用次数");
    }
    let accepted = false;
    // Planner's layout effect hands the fresh snapshot to the root save queue
    // synchronously. The flush callback then persists that snapshot, not the
    // render closure that existed before the caption was selected.
    flushSync(() => { accepted = updateActiveCopyText(text); });
    const updated = latestCaptionTargetRef.current;
    const expectedPostId = mode === "library" && accepted?.id ? accepted.id : target.postId;
    if (!accepted || updated?.readOnly || updated?.postId !== expectedPostId || updated?.copyId !== target.copyId || updated?.text !== text) {
      throw new Error("文案未写入当前内容，未计入引用次数");
    }
    if (await onFlush() !== true) throw new Error("文案尚未保存，未计入引用次数");
    return true;
  }
  function updateContentType(contentType) {
    const nextType = normalizeContentType(contentType);
    const nextTags = tagsForType(tags, nextType);
    const patch = {
      contentType: nextType,
      tags: (post.tags || []).filter((tag) => nextTags.includes(tag)),
    };
    if (nextType === "ad" && editorContentType !== "ad") {
      const now = new Date().toISOString();
      patch.assetModel = "content-scheme-v2";
      patch.imageSetId = post.imageSetId || `image-set-${post.id || Date.now()}`;
      patch.adStatus = normalizeAdStatus(post.adStatus);
      patch.copyVariants = [{ id: `copy-${post.id || "draft"}-${Date.now()}`, label: adCopyLabel(0), text: post.text || "", createdAt: now, updatedAt: now }];
    } else if (nextType !== "ad" && editorContentType === "ad") {
      patch.text = selectedAdCopy?.text || post.text || "";
      patch.assetModel = undefined;
      patch.imageSetId = undefined;
      patch.adStatus = undefined;
      patch.copyVariants = undefined;
    }
    onUpdate(patch);
  }
  function addAdCopyVariant() {
    const index = adCopyVariants.length;
    const now = new Date().toISOString();
    const variant = {
      id: `copy-${post.id || "draft"}-${Date.now()}`,
      label: adCopyLabel(index),
      text: "",
      createdAt: now,
      updatedAt: now,
    };
    onUpdate({ copyVariants: [...adCopyVariants, variant] });
    setSelectedAdCopyId(variant.id);
  }
  function removeAdCopyVariant(variantId) {
    if (adCopyVariants.length <= 1) return;
    const nextVariants = adCopyVariants.filter((variant) => variant.id !== variantId)
      .map((variant, index) => ({ ...variant, label: adCopyLabel(index) }));
    onUpdate({ copyVariants: nextVariants, text: nextVariants[0]?.text || "" });
    if (selectedAdCopyId === variantId) setSelectedAdCopyId(nextVariants[0]?.id || "");
  }
  return (
    <aside className={`planner-editor planner-sketch-editor ${mode === "library" ? "library-content-editor" : ""} ${isPublishedLocked ? "is-content-locked" : ""}`}>
      <div className="planner-editor-head"><div><strong>{editorTitle}</strong></div><div className="editor-head-actions">{isPublishedLocked && onDuplicateLocked && <button className="primary" onClick={onDuplicateLocked}><Plus size={15} />复制为新内容</button>}{mode === "library" && <button onClick={() => void onClose()}><X size={15} />关闭</button>}</div></div>
      {(isPublishedLocked || isLibraryMetadataOnly) && <section className="editor-content-lock-notice"><strong>{isLibraryMetadataOnly ? "已发布内容" : "已发布内容已锁定"}</strong><span>{isLibraryMetadataOnly ? "正文与素材保持发布记录；分类和内容标签仍可调整。" : "保留发布时的原始内容；误操作可在下方取消发布，需要另做修改时也可复制为新内容。"}</span></section>}
      <div className={`planner-editor-scroll ${isPublishedLocked || isLibraryMetadataOnly ? "is-content-locked" : ""} ${isLibraryMetadataOnly ? "is-meta-editable" : ""} ${isPublishedDateEditable ? "is-published-date-editable" : ""}`}>
        {mode === "library" && <div className="library-editor-type-context"><span className={`content-type-pill tone-${getTypeMeta(post.contentType).tone}`}>{getTypeMeta(post.contentType).name}</span><small>{locked ? "已发布内容可调整分类与标签" : "可在下方修改内容类型"}</small></div>}
        <div className={`planner-editor-grid ${mode === "library" ? "planner-editor-grid-library" : "planner-editor-grid-three"}`}>
          {mode !== "library" && <MomentsDateField label="日期" className={isPublishedDateEditable ? "editor-published-date-field" : ""} value={post.date} onChange={(date) => onUpdate({ date })} />}
          {mode !== "library" && variant.capabilities.publishSlot && <MomentsSelectField label="发布时段" className="" value={normalizeSlotId(post.slot)} onChange={(slot) => onUpdate({ slot: normalizeSlotId(slot) })} options={SLOT_DEFS.map((slot) => ({ value: slot.id, label: slot.name }))} />}
          {variant.capabilities.contentType && (mode === "library" || !isPublishedLocked) && <MomentsSelectField label="内容类型" className="editor-content-type-field" value={normalizeContentType(post.contentType || CONTENT_TYPES[0].id)} onChange={updateContentType} options={CONTENT_TYPES.map((item) => ({ value: item.id, label: item.name }))} />}
        </div>
        {mode === "library" && editorContentType === "ad" && <section className="editor-ad-scheme-panel">
          <header>
            <div><span>广告方案</span><small>一套固定图片，可以持续使用多个文案版本。</small></div>
            <button type="button" className={normalizeAdStatus(post.adStatus) === AD_STATUS_ACTIVE ? "active" : ""} onClick={() => onUpdate({ adStatus: normalizeAdStatus(post.adStatus) === AD_STATUS_ACTIVE ? AD_STATUS_PAUSED : AD_STATUS_ACTIVE })}>
              {normalizeAdStatus(post.adStatus) === AD_STATUS_ACTIVE ? "使用中" : "已暂停"}
            </button>
          </header>
          <div className="editor-ad-copy-tabs">
            {adCopyVariants.map((copyVariant) => <button type="button" className={selectedAdCopy?.id === copyVariant.id ? "active" : ""} key={copyVariant.id} onClick={() => setSelectedAdCopyId(copyVariant.id)}>
              <span>{copyVariant.label}</span>
              {adCopyVariants.length > 1 && <i role="button" tabIndex="0" aria-label={`删除${copyVariant.label}`} onClick={(event) => { event.stopPropagation(); removeAdCopyVariant(copyVariant.id); }} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); event.stopPropagation(); removeAdCopyVariant(copyVariant.id); } }}><X size={10} weight="bold" /></i>}
            </button>)}
            <button type="button" className="add" onClick={addAdCopyVariant}><Plus size={12} weight="bold" />新增文案</button>
          </div>
          <p>{normalizeAdStatus(post.adStatus) === AD_STATUS_ACTIVE ? "使用中的广告方案会持续显示在待排期中，排期后不会消失。" : "已暂停的广告方案仍保留在广告内容库，但不会显示在待排期中。"}</p>
        </section>}
        <MomentsContentEditor
          value={{ ...post, text: activeCopyText }}
          onChange={(patch) => Object.hasOwn(patch, "text") ? updateActiveCopyText(patch.text) : onUpdate(patch)}
          onSelectCaption={selectLibraryCaption}
          variant={variant}
          textLabel={activeCopyLabel}
          readOnly={isPublishedRecord}
          mediaBusy={imagePickerBusy}
          media={{ itemIds: imageItems, onAdd: addImages, onReplace: replaceImage,
            onOpen: (image) => onImageOpen(plannerMediaSrc(image), post.images, { postId: post.id }),
            onPick: openFastImagePicker, renderMedia: renderEditorMedia, acceptMedia: true }}
          slots={{ afterText: (<>{mode !== "library" && normalizeContentType(post.contentType) === "ad" && (
          <section className="editor-template-panel">
            <header><span>广告方案</span><small>保存广告文案、图片、标签和位置，不保存排期时间。</small></header>
            <div className="editor-template-actions">
              <select value={templateId} onChange={(event) => setTemplateId(event.target.value)}>
                <option value="">选择广告方案</option>
                {templates.filter((template) => normalizeContentType(template.contentType) === "ad").map((template) => <option key={template.id} value={template.id}>{template.name}</option>)}
              </select>
              <button type="button" disabled={!templateId} onClick={() => onApplyTemplate(templateId)}>应用方案</button>
            </div>
            <div className="editor-template-actions">
              <input value={templateName} onChange={(event) => setTemplateName(event.target.value)} placeholder="当前广告保存为新方案" />
              <button type="button" disabled={!templateName.trim()} onClick={saveTemplate}>保存方案</button>
            </div>
          </section>
        )}</>),
            afterImages: mediaImportError ? <p className="editor-validation-message" role="alert">{mediaImportError}</p> : null }}
        />
        <section className={`editor-tags-panel ${tagPickerOpen ? "is-picker-open" : ""}`} ref={tagPickerRef}>
          <header><span>内容标签</span><small>可多选，自动生成左侧分类</small></header>
          <div className="editor-selected-tags">
            {(post.tags || []).map((tag) => (
              <span className="editor-tag-chip" key={tag}>
                {tag}
                <button type="button" onClick={() => toggleTag(tag)} aria-label={`移除标签${tag}`}><X size={11} weight="bold" /></button>
              </span>
            ))}
            <button className="editor-tag-add" type="button" onClick={() => { setTagPickerOpen((open) => !open); setTagActiveIndex(0); }} aria-label="添加内容标签" aria-expanded={tagPickerOpen}><Plus size={17} /></button>
          </div>
          {tagPickerOpen && createPortal(
            <div ref={tagPickerPopupRef} className="editor-tag-picker" role="dialog" aria-label="选择或新建标签" style={tagPickerPosition}>
              <div className="editor-tag-search">
                <MagnifyingGlass size={17} />
                <input
                  autoFocus
                  value={tagQuery}
                  onChange={(event) => { setTagQuery(event.target.value); setTagActiveIndex(0); }}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown" && tagOptionCount) {
                      event.preventDefault();
                      setTagActiveIndex((index) => Math.min(tagOptionCount - 1, index + 1));
                    } else if (event.key === "ArrowUp" && tagOptionCount) {
                      event.preventDefault();
                      setTagActiveIndex((index) => Math.max(0, index - 1));
                    } else if (event.key === "Enter" && tagOptionCount) {
                      event.preventDefault();
                      const activeTag = filteredTags[tagActiveIndex]?.tag;
                      if (activeTag) toggleTag(activeTag);
                      else if (normalizedTagQuery && !hasExactTag) createTag();
                    }
                  }}
                  placeholder="搜索或新建标签"
                />
                {tagQuery && <button type="button" onClick={() => setTagQuery("")} aria-label="清空搜索"><X size={13} weight="bold" /></button>}
              </div>
              <div className="editor-tag-picker-list">
                <strong>{normalizedTagQuery ? "搜索结果" : "最近使用"}</strong>
                {filteredTags.map(({ tag, count }, index) => {
                  const selected = (post.tags || []).includes(tag);
                  return (
                    <button type="button" className={`${selected ? "selected" : ""} ${tagActiveIndex === index ? "keyboard-active" : ""}`} key={tag} onMouseEnter={() => setTagActiveIndex(index)} onClick={() => toggleTag(tag)}>
                      <ClockCounterClockwise size={13} />
                      <span>{tag}</span>
                      <small>{count}</small>
                      {selected && <Check size={13} weight="bold" />}
                    </button>
                  );
                })}
                {normalizedTagQuery && !hasExactTag && (
                  <button className={`editor-tag-create-option ${tagActiveIndex === filteredTags.length ? "keyboard-active" : ""}`} type="button" onMouseEnter={() => setTagActiveIndex(filteredTags.length)} onClick={() => createTag()}>
                    <Plus size={14} weight="bold" />
                    <span>新增“{tagQuery.trim()}”</span>
                  </button>
                )}
                {!filteredTags.length && !normalizedTagQuery && <em>输入标签名称，建立第一个标签。</em>}
              </div>
              <footer><span>↑↓ 移动</span><span>Enter 选择</span><span>Esc 关闭</span></footer>
            </div>,
            document.body,
          )}
        </section>
        {mode !== "library" && <section className="editor-prepare-panel">
          {validationError && <p className="editor-validation-message">{validationError}</p>}
          <button
            type="button"
            className={`editor-submit-post ${isSubmitted ? "is-submitted" : publishAction === "submit" ? "is-submitting" : ""}`}
            onClick={submitCurrentPost}
            disabled={Boolean(publishAction) || imagePickerBusy || isPublishedLocked || isSubmitted || Boolean(validationError) || !onSubmitPost}
            aria-label="提交朋友圈编辑"
          >
            <Check size={17} weight="bold" />{isSubmitted ? "已提交" : publishAction === "submit" ? "正在提交…" : "提交"}
          </button>
          {isSubmitted && <p className="editor-submit-success" role="status">已提交：当前内容已进入时间轴；再次点击不会重复提交。</p>}
          {submitError && <p className="editor-validation-message" role="alert">{submitError}</p>}
          <p className="editor-auto-sync-note">编辑内容会自动同步到 Library；“提交”用于完成当前编辑状态。</p>
          {!!post.images?.length && <p className="editor-auto-sync-note">{watermarkNote}发到 iPhone 相册请用隔空投送。</p>}
          <div className="editor-publish-actions">
            <button className="editor-prepare-publish" title={post.images?.length ? watermarkNote : "归集文案"} onClick={() => preparePublish()} disabled={Boolean(publishAction) || !variant.capabilities.assetFolder}>
              <FolderOpen size={17} />{publishAction === "prepare" ? "归集中…" : "发布归集"}
            </button>
            {!!post.images?.length && (
              <button className="editor-prepare-publish editor-iphone-share" title={`${watermarkNote}Live 照片将以 Apple 实况照片包投送。`} onClick={() => preparePublish("iphone")} disabled={Boolean(publishAction) || !variant.capabilities.assetFolder}>
                <DeviceMobile size={17} />{publishAction === "iphone" ? "投送中…" : "隔空投送"}
              </button>
            )}
          </div>
          {prepareProgress && (
            <div className={`editor-prepare-progress ${prepareProgress.error ? "is-error" : ""}`} role="status" aria-live="polite">
              <div><span>{prepareProgress.message}</span><b>{Math.round((prepareProgress.current / Math.max(1, prepareProgress.total)) * 100)}%</b></div>
              <progress max={Math.max(1, prepareProgress.total)} value={prepareProgress.current} />
            </div>
          )}
          <button
            className={`editor-publish-state-toggle ${post.status === "published" ? "is-published" : ""}`}
            onClick={() => onToggleStatus(post.id)}
            disabled={Boolean(publishAction) || !isSubmitted}
            role="checkbox"
            aria-checked={post.status === "published"}
            aria-label={post.status === "published" ? "已发布，点击取消发布" : "未发布，点击标记为已发布"}
          >
            <span className="editor-publish-state-main">
              <span className="editor-state-checkbox">{post.status === "published" && <Check size={14} weight="bold" />}</span>
              <span>已发布</span>
            </span>
            {post.status === "published" && <small>取消发布</small>}
          </button>
        </section>}
        {mode !== "library" && <button className="planner-delete" onClick={onDelete} disabled={isPublishedLocked}><Trash size={15} />{deleteLabel}</button>}
      </div>
      {mode === "library" && <section className="library-editor-sync-panel">
        {validationError && <span className="library-editor-validation">{validationError}</span>}
        <span className={`library-editor-sync-state is-${syncStatus}`} role={syncStatus === "error" || syncStatus === "conflict" ? "alert" : "status"}>{syncStatus === "saving" || syncStatus === "loading" ? "正在同步" : syncStatus === "error" ? `同步失败，正在重试${syncError ? `：${syncError}` : ""}` : syncStatus === "conflict" ? `同步冲突${syncError ? `：${syncError}` : ""}` : "已同步"}</span>
        {!isPublishedLocked && <button type="button" onClick={saveAndSchedule} disabled={Boolean(publishAction) || Boolean(validationError) || syncStatus === "error" || syncStatus === "conflict"}><CaretRight size={17} weight="bold" />{publishAction === "schedule" ? "正在打开排期…" : "排期"}</button>}
      </section>}
      {imageBrowserOpen && createPortal(
        <div className="morrow-image-browser-backdrop" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget && !imagePickerBusy) setImageBrowserOpen(false);
        }}>
          <section className="morrow-image-browser" role="dialog" aria-modal="true" aria-label="选择朋友圈图片">
            <header className="morrow-image-browser-head">
              <div>
                <strong>选择图片</strong>
                <span title={imageBrowserDisplayPath}>{imageBrowserDisplayPath || "正在读取文件夹…"}</span>
              </div>
              <button type="button" onClick={() => setImageBrowserOpen(false)} disabled={imagePickerBusy} aria-label="关闭图片选择器"><X size={18} /></button>
            </header>
            <div className="morrow-image-browser-body">
              <aside className="morrow-image-browser-sidebar">
                {imageBrowserParent && <button type="button" onClick={() => browseImageDirectory(imageBrowserParent)} disabled={imageBrowserLoading}><CaretUp size={16} /><span>上一级</span></button>}
                {imageBrowserRoots.map((root) => (
                  <button type="button" className={root.path === imageBrowserDirectory ? "active" : ""} key={`${root.name}-${root.path}`} onClick={() => browseImageDirectory(root.path)} disabled={imageBrowserLoading}>
                    <FolderOpen size={16} /><span>{root.name}</span>
                  </button>
                ))}
              </aside>
              <main className="morrow-image-browser-content">
                {imageBrowserLoading && <div className="morrow-image-browser-status"><span className="morrow-image-browser-loader" />正在读取当前文件夹…</div>}
                {!imageBrowserLoading && imageBrowserError && <div className="morrow-image-browser-status error">{imageBrowserError}<button type="button" onClick={() => browseImageDirectory(imageBrowserDirectory)}>重试</button></div>}
                {!imageBrowserLoading && !imageBrowserError && (
                  <div className="morrow-image-browser-grid">
                    {imageBrowserDirectories.map((directory) => (
                      <button className="morrow-image-browser-folder" type="button" key={directory.path} onClick={() => browseImageDirectory(directory.path)}>
                        <FolderOpen size={32} weight="fill" />
                        <span title={directory.name}>{directory.name}</span>
                      </button>
                    ))}
                    {imageBrowserImages.map((image) => {
                      const selectedIndex = selectedImagePaths.indexOf(image.path);
                      return (
                        <button className={`morrow-image-browser-image ${selectedIndex >= 0 ? "selected" : ""}`} type="button" key={image.path} onClick={() => toggleImageBrowserPath(image.path)}>
                          <img src={`/api/morrow/file-preview?path=${encodeURIComponent(image.path)}`} alt="" loading="lazy" decoding="async" />
                          <span title={image.name}>{image.name}</span>
                          {selectedIndex >= 0 && <b>{selectedIndex + 1}</b>}
                        </button>
                      );
                    })}
                    {!imageBrowserDirectories.length && !imageBrowserImages.length && <div className="morrow-image-browser-empty"><ImageSquare size={34} /><span>这个文件夹里没有可用图片</span></div>}
                  </div>
                )}
              </main>
            </div>
            <footer className="morrow-image-browser-footer">
              <span>已选 {selectedImagePaths.length} / 最多可添加 {9 - post.images.length} 张{imageBrowserTruncated ? " · 当前目录仅显示前 500 项" : ""}</span>
              <div>
                <button className="system-fallback" type="button" onClick={openSystemImagePicker} disabled={imagePickerBusy}>系统浏览（较慢）</button>
                <button type="button" onClick={() => setImageBrowserOpen(false)} disabled={imagePickerBusy}>取消</button>
                <button className="primary" type="button" onClick={importSelectedImages} disabled={!selectedImagePaths.length || imagePickerBusy}>{imagePickerBusy ? "正在添加…" : `添加 ${selectedImagePaths.length} 张`}</button>
              </div>
            </footer>
          </section>
        </div>,
        document.body,
      )}
    </aside>
  );
}

export function PlannerDemo({ profile, theme = "light", watermark, onWatermarkChange, page = "workbench", initialData, onDataChange, onCommitDataChange, onFlushDataChange, syncStatus = "saved", syncError = "", onPageChange, onCanonicalAssetSelect, onUpdateProfile, onUploadProfileImage, onRecropProfileImage, creationAssetRequest, onCreationAssetRequestConsumed }) {
  const today = toInputDate(new Date());
  const previewWatermark = useMemo(() => publishWatermarkPreset(watermark), [watermark]);
  const normalizedInitialPosts = useMemo(() => {
    const saved = Array.isArray(initialData?.posts) ? initialData.posts : [];
    const events = Array.isArray(initialData?.publishEvents) ? initialData.publishEvents : [];
    if (saved.length) {
      const normalizedPosts = saved.map((post) => {
      const draftRevision = Number(post.draftRevision || 0);
      const normalizedPost = {
        ...post,
        contentType: normalizeContentType(post.contentType),
        images: post.images || [],
        tags: post.tags || [],
        draftRevision,
      };
      delete normalizedPost.assetDirectory;
      if (post.scheduleSnapshot) {
        const scheduled = {
          ...normalizedPost,
          submittedRevision: Number(post.submittedRevision ?? post.draftRevision ?? 0),
          scheduleSnapshot: {
            ...post.scheduleSnapshot,
            contentType: normalizeContentType(post.scheduleSnapshot.contentType),
            images: post.scheduleSnapshot.images || [],
            tags: post.scheduleSnapshot.tags || [],
          },
        };
        delete scheduled.scheduleClearedAt;
        delete scheduled.draftVisible;
        return scheduled;
      }
      if (post.scheduleClearedAt) return normalizedPost;
      const hasSubmissionEvidence = Boolean(
        post.submittedAt
        || post.assetId
        || post.publishedAt
        || post.status === "published"
        || post.copiedFromAssetId
        || events.some((event) => event.postId === post.id && ["submitted", "copied-to-schedule", "published"].includes(event.type)),
      );
      return hasSubmissionEvidence
        ? {
          ...normalizedPost,
          submittedRevision: draftRevision,
          scheduleSnapshot: scheduleSnapshotFromPost(normalizedPost, post.submittedAt || post.createdAt || new Date().toISOString()),
        }
        : normalizedPost;
      });
      const retainedPosts = normalizedPosts.filter((post) => post.scheduleSnapshot || !isEmptyDraftPost(post));
      if (retainedPosts.length) return retainedPosts;
    }
    return [{ id: `plan-${Date.now()}`, date: today, slot: "afternoon", contentType: "share", order: 0, text: "", location: "", status: "pending", images: [], tags: [], draftRevision: 0 }];
  }, []);
  const canonicalInitial = useMemo(() => canonicalizeInlineDrafts(
    normalizedInitialPosts,
    Array.isArray(initialData?.assets) ? initialData.assets.map(normalizeLibraryAsset) : [],
  ), [normalizedInitialPosts]);
  const initialPosts = canonicalInitial.posts;
  const initialAssets = useMemo(() => withReconciledAssetUsage(canonicalInitial.assets, initialPosts), [canonicalInitial, initialPosts]);
  const [posts, setPosts] = useState(initialPosts);
  const [assets, setAssets] = useState(initialAssets);
  const [tags, setTags] = useState(() => buildTypedTags(
    Array.isArray(initialData?.tags) ? initialData.tags : [],
    [
      ...initialPosts,
      ...initialAssets,
      ...(Array.isArray(initialData?.templates) ? initialData.templates : []),
    ],
  ));
  const [templates, setTemplates] = useState(() => Array.isArray(initialData?.templates) ? initialData.templates : []);
  const [publishEvents, setPublishEvents] = useState(() => Array.isArray(initialData?.publishEvents) ? initialData.publishEvents : []);
  const [purgeMediaFiles, setPurgeMediaFiles] = useState(() => Array.isArray(initialData?.purgeMediaFiles) ? initialData.purgeMediaFiles : []);
  const suppressNextAutoSaveRef = useRef(false);
  const canonicalizationPendingRef = useRef(canonicalInitial.changed);
  const pendingSyncPriorityRef = useRef("immediate");
  const assetById = useMemo(() => new Map(assets.map((asset) => [asset.id, asset])), [assets]);
  const lockedAssetIds = useMemo(() => new Set([
    ...assets.filter((asset) => asset.lockedAt).map((asset) => asset.id),
    ...posts.filter((post) => post.assetId && post.scheduleSnapshot?.status === "published").map((post) => post.assetId),
  ]), [assets, posts]);
  const [selectedId, setSelectedId] = useState(initialData?.selectedId || initialPosts[0].id);
  const [selectedDate, setSelectedDate] = useState(initialData?.selectedDate || today);
  const [draggedId, setDraggedId] = useState("");
  const imageViewer = useMomentsImageViewer({ onAnnotationChange: updateImageAnnotation });
  const [accountSettingsOpen, setAccountSettingsOpen] = useState(false);
  const [managerMonth, setManagerMonth] = useState(initialData?.managerMonth || today.slice(0, 7));
  const initialScheduledPosts = useMemo(() => initialPosts.map((post) => scheduledPostFromRecord(post, assetById.get(post.assetId))).filter(Boolean), [initialPosts, assetById]);
  const [planningEndDate, setPlanningEndDate] = useState(() => {
    const latestPostDate = initialScheduledPosts.reduce((latest, post) => post.date > latest ? post.date : latest, today);
    return [today, latestPostDate, initialData?.planningEndDate || ""].filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)).sort().at(-1) || today;
  });
  const deletedAssetIds = useMemo(() => new Set(assets.filter((asset) => asset.deletedAt).map((asset) => asset.id)), [assets]);
  const activePosts = useMemo(() => posts.filter((post) => !post.assetId || !deletedAssetIds.has(post.assetId)), [posts, deletedAssetIds]);
  const scheduledPosts = useMemo(() => activePosts.map((post) => scheduledPostFromRecord(post, assetById.get(post.assetId))).filter(Boolean), [activePosts, assetById]);
  const timelinePosts = useMemo(() => activePosts
    .map((post) => scheduledPostFromRecord(post, assetById.get(post.assetId)) || timelineDraftFromRecord(post, assetById.get(post.assetId)))
    .filter(Boolean), [activePosts, assetById]);
  const days = useMemo(() => buildScheduleDays(timelinePosts, today, planningEndDate), [timelinePosts, today, planningEndDate]);
  const selectedRecord = activePosts.find((post) => post.id === selectedId) || activePosts[0] || posts[0];
  const selected = editablePostFromRecord(selectedRecord, assetById.get(selectedRecord?.assetId));

  function openImageLightbox(source, group = [], options = {}) {
    const sourcePath = plannerMediaSrc(source);
    const targetRecord = options.postId ? posts.find((entry) => entry.id === options.postId) : null;
    const targetPost = targetRecord ? editablePostFromRecord(targetRecord, assetById.get(targetRecord.assetId)) : null;
    const sourceItems = group.length ? group : [source];
    const targetImages = targetPost?.images || [];
    const annotationMap = targetPost ? normalizeMediaAnnotationMap(targetPost.mediaAnnotations, targetImages, targetPost.assetId || targetPost.id || "asset") : null;
    const items = sourceItems.map((item, sourceIndex) => {
      const targetIndex = targetImages.findIndex((candidate) => plannerMediaSrc(candidate) === plannerMediaSrc(item));
      const mediaIndex = targetIndex >= 0 ? targetIndex : sourceIndex;
      const mediaId = targetPost ? stableMediaIdentity(targetImages[mediaIndex] || item, mediaIndex, targetPost.assetId || targetPost.id || "asset") : "";
      return {
        ...(typeof item === "object" ? item : {}),
        src: plannerMediaSrc(item),
        mediaType: typeof item === "object" ? item.mediaType : (isMomentsVideoFile({ name: item }) ? "video" : "image"),
        ...(mediaId ? { mediaId, annotation: annotationMap?.byMediaId?.[mediaId] || mediaAnnotationFor(annotationMap, targetImages[mediaIndex] || item, mediaIndex, targetPost.assetId || targetPost.id || "asset") } : {}),
      };
    }).filter((item) => item.src);
    const index = Math.max(0, items.findIndex((item) => item.src === sourcePath));
    imageViewer.open(index, items, { ...options, editable: Boolean(targetPost || options.editable) });
  }

  function updateImageAnnotation(item, index, recipe, options) {
        const postId = options.postId;
        if (!postId) return;
        const targetRecord = posts.find((entry) => entry.id === postId);
        const target = targetRecord ? editablePostFromRecord(targetRecord, assetById.get(targetRecord.assetId)) : null;
        if (!target) return;
        const mediaAnnotations = normalizeMediaAnnotationMap(target.mediaAnnotations, target.images || [], target.assetId || target.id || "asset");
        const media = target.images?.[index];
        const mediaId = item?.mediaId || (media ? stableMediaIdentity(media, index, target.assetId || target.id || "asset") : "");
        if (!mediaId) return;
        updatePost(postId, { mediaAnnotations: { ...mediaAnnotations, byMediaId: { ...mediaAnnotations.byMediaId, [mediaId]: recipe } } });

  }

  function plannerSnapshot(overrides = {}) {
    const persistentPosts = posts
      .filter((post) => post.scheduleSnapshot || !isEmptyDraftPost(post))
      .map(compactPendingScheduleRecord);
    const overridePosts = overrides.posts
      ? overrides.posts.filter((post) => post.scheduleSnapshot || !isEmptyDraftPost(post)).map(compactPendingScheduleRecord)
      : null;
    return {
      posts: overridePosts || persistentPosts,
      assets: overrides.assets || assets,
      tags: overrides.tags || tags,
      templates: overrides.templates || templates,
      publishEvents: overrides.publishEvents || publishEvents,
      ...((overrides.purgeMediaFiles || purgeMediaFiles).length ? { purgeMediaFiles: overrides.purgeMediaFiles || purgeMediaFiles } : {}),
      selectedId: overrides.selectedId || selectedId,
      selectedDate: overrides.selectedDate || selectedDate,
      managerMonth: overrides.managerMonth || managerMonth,
      planningEndDate: overrides.planningEndDate || planningEndDate,
    };
  }

  useEffect(() => {
    const openLibrary = () => onPageChange?.("library");
    window.addEventListener("planner:open-content-library", openLibrary);
    return () => window.removeEventListener("planner:open-content-library", openLibrary);
  }, [onPageChange]);

  useLayoutEffect(() => {
    if (suppressNextAutoSaveRef.current) {
      suppressNextAutoSaveRef.current = false;
      return;
    }
    const immediate = pendingSyncPriorityRef.current === "immediate";
    const force = canonicalizationPendingRef.current;
    canonicalizationPendingRef.current = false;
    pendingSyncPriorityRef.current = "immediate";
    onDataChange?.(plannerSnapshot(), { immediate: immediate || force, force });
  }, [posts, assets, tags, templates, publishEvents, purgeMediaFiles, selectedId, selectedDate, managerMonth, planningEndDate, onDataChange]);

  useEffect(() => {
    const latestPostDate = scheduledPosts.reduce((latest, post) => post.date > latest ? post.date : latest, today);
    if (latestPostDate > planningEndDate) setPlanningEndDate(latestPostDate);
  }, [scheduledPosts, planningEndDate, today]);

  useEffect(() => {
    const selectedRecord = posts.find((post) => post.id === selectedId);
    if (selectedRecord && (!selectedRecord.assetId || !deletedAssetIds.has(selectedRecord.assetId))) return;
    const fallback = activePosts.find((post) => post.scheduleSnapshot) || activePosts[0];
    if (fallback) {
      setSelectedId(fallback.id);
      setSelectedDate(fallback.date);
      setManagerMonth(fallback.date.slice(0, 7));
      return;
    }
    const emptyDraft = {
      id: `plan-${Date.now()}`,
      date: today,
      slot: "afternoon",
      contentType: "share",
      order: 0,
      text: "",
      location: "",
      status: "pending",
      images: [],
      tags: [],
      draftRevision: 0,
    };
    setPosts((current) => [...current, emptyDraft]);
    setSelectedId(emptyDraft.id);
    setSelectedDate(today);
    setManagerMonth(today.slice(0, 7));
  }, [activePosts, deletedAssetIds, posts, selectedId, today]);

  useEffect(() => {
    const openAccountSettings = () => setAccountSettingsOpen(true);
    window.addEventListener("planner:open-account-settings", openAccountSettings);
    return () => window.removeEventListener("planner:open-account-settings", openAccountSettings);
  }, []);

  useEffect(() => {
    function purgeExpiredTrash() {
      const { retainedAssets, purgedIds } = purgeExpiredAssetRecords(assets);
      if (!purgedIds.size) return;
      const purgedPostIds = new Set(posts.filter((post) => purgedIds.has(post.assetId)).map((post) => post.id));
      setAssets(retainedAssets);
      setPosts((current) => current.filter((post) => !purgedIds.has(post.assetId)));
      setPublishEvents((current) => current.filter((event) => !purgedIds.has(event.assetId) && !purgedPostIds.has(event.postId)));
    }
    purgeExpiredTrash();
    const timer = window.setInterval(purgeExpiredTrash, 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [assets, posts]);

  function updatePost(patchOrPostId, patchOverride) {
    const targetPostId = patchOverride === undefined ? selected?.id : patchOrPostId;
    const patch = patchOverride === undefined ? patchOrPostId : patchOverride;
    const record = posts.find((post) => post.id === targetPostId);
    const patchKeys = Object.keys(patch || {});
    const isDateOnlyPatch = patchKeys.length === 1 && patchKeys[0] === "date" && Boolean(String(patch?.date || "").trim());
    const isAnnotationOnlyPatch = patchKeys.length === 1 && patchKeys[0] === "mediaAnnotations";
    const isPublishedRecord = record?.scheduleSnapshot?.status === "published" || record?.status === "published";
    // Published records support date and image annotation edits independently
    // from the protected content fields.
    if (!record || (isPublishedRecord && !isDateOnlyPatch && !isAnnotationOnlyPatch)) return false;
    const normalizedPatch = patch?.contentType ? { ...patch, contentType: normalizeContentType(patch.contentType) } : (patch || {});
    const normalizedPatchKeys = Object.keys(normalizedPatch);
    pendingSyncPriorityRef.current = normalizedPatchKeys.length && normalizedPatchKeys.every((key) => key === "text" || key === "copyVariants")
      ? "debounced"
      : "immediate";
    const assetPatch = Object.fromEntries(Object.entries(normalizedPatch).filter(([key]) => ROOT_ASSET_FIELDS.has(key)));
    const schedulePatch = Object.fromEntries(Object.entries(normalizedPatch).filter(([key]) => !ROOT_ASSET_FIELDS.has(key)));
    const currentAsset = record.assetId ? assets.find((asset) => asset.id === record.assetId) : null;
    if (record.assetId && Object.keys(assetPatch).length && (!currentAsset || currentAsset.deletedAt || (lockedAssetIds.has(record.assetId) && (Object.hasOwn(assetPatch, "text") || Object.hasOwn(assetPatch, "copyVariants"))))) return false;
    const currentContent = editablePostFromRecord(record, currentAsset);
    const shouldCreateCanonical = !record.assetId
      && Object.keys(assetPatch).length > 0
      && hasCanonicalDraftContent({ ...currentContent, ...assetPatch, ...schedulePatch });
    let promotedAsset = null;
    if (shouldCreateCanonical) {
      const assetId = canonicalAssetIdForPost(record.id, assets);
      promotedAsset = normalizeLibraryAsset(createAssetFromPost({ ...currentContent, ...assetPatch, ...schedulePatch, assetId }, { id: assetId, sourcePostId: record.id }));
      setAssets((current) => current.some((asset) => asset.id === promotedAsset.id)
        ? current.map((asset) => asset.id === promotedAsset.id ? normalizeLibraryAsset({ ...asset, ...promotedAsset }) : asset)
        : [...current, promotedAsset]);
      setTags((current) => buildTypedTags([
        ...current,
        ...(promotedAsset.tags || []).map((name) => ({ name, type: promotedAsset.contentType })),
      ], [promotedAsset]));
    } else if (record.assetId && Object.keys(assetPatch).length) {
      setAssets((current) => current.map((asset) => asset.id === record.assetId
        ? normalizeLibraryAsset({ ...asset, ...assetPatch, updatedAt: new Date().toISOString() })
        : asset));
    }
    setPosts((current) => {
      const updated = current.map((post) => {
      if (post.id !== record.id) return post;
      const revised = {
        ...post,
        ...schedulePatch,
        ...(!post.assetId && !promotedAsset ? assetPatch : {}),
        draftRevision: Number(post.draftRevision || 0) + 1,
        ...(Object.prototype.hasOwnProperty.call(schedulePatch, "date") ? { manualDateLocked: true } : {}),
      };
      const next = promotedAsset ? canonicalScheduleRecord(revised, promotedAsset.id) : revised;
      if (post.scheduleSnapshot && (Object.keys(schedulePatch).length || isAnnotationOnlyPatch)) {
        next.scheduleSnapshot = {
          ...post.scheduleSnapshot,
          ...schedulePatch,
          ...(isAnnotationOnlyPatch ? { mediaAnnotations: normalizedPatch.mediaAnnotations } : {}),
        };
      }
      return next;
      });
      return Object.prototype.hasOwnProperty.call(schedulePatch, "date")
        ? reflowTimelineDates(updated, record.id)
        : updated;
    });
    if (normalizedPatch.date) {
      setSelectedDate(normalizedPatch.date);
      setManagerMonth(normalizedPatch.date.slice(0, 7));
      if (normalizedPatch.date > planningEndDate) setPlanningEndDate(normalizedPatch.date);
    }
    return true;
  }
  function addPublishEvent(type, post, extra = {}) {
    const { assetRecord, ...eventExtra } = extra;
    const linkedAsset = assetRecord || assets.find((asset) => asset.id === (post.assetId || extra.assetId));
    const event = {
      id: `event-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type,
      postId: post.id,
      assetId: post.assetId || extra.assetId || "",
      at: new Date().toISOString(),
      snapshot: publishEventSnapshot(post, linkedAsset),
      ...eventExtra,
    };
    setPublishEvents((current) => [...current, event]);
    return event;
  }
  function createTag(tagValue, typeValue = "share") {
    const tag = String(tagValue || "").trim();
    if (!tag) return;
    const type = normalizeContentType(typeValue);
    setTags((current) => {
      const typedTags = buildTypedTags(current);
      return typedTags.some((record) => typedTagKey(record.name, record.type) === typedTagKey(tag, type))
        ? typedTags
        : [...typedTags, { name: tag, type }];
    });
  }
  function deleteTag(tagValue, typeValue) {
    const tag = String(tagValue || "").trim();
    const type = normalizeContentType(typeValue);
    if (!tag) return;
    setTags((current) => buildTypedTags(current).filter((record) => typedTagKey(record.name, record.type) !== typedTagKey(tag, type)));
    setAssets((current) => current.map((asset) => normalizeContentType(asset.contentType) === type
      ? { ...asset, tags: removeTagFromList(asset.tags, tag) }
      : asset));
    setPosts((current) => current.map((post) => {
      const nextPost = normalizeContentType(post.contentType) === type
        ? { ...post, tags: removeTagFromList(post.tags, tag) }
        : post;
      if (post.scheduleSnapshot && normalizeContentType(post.scheduleSnapshot.contentType) === type) {
        nextPost.scheduleSnapshot = { ...post.scheduleSnapshot, tags: removeTagFromList(post.scheduleSnapshot.tags, tag) };
      }
      return nextPost;
    }));
    setTemplates((current) => current.map((template) => normalizeContentType(template.contentType) === type
      ? { ...template, tags: removeTagFromList(template.tags, tag) }
      : template));
    setPublishEvents((current) => current.map((event) => event.snapshot && normalizeContentType(event.snapshot.contentType) === type
      ? { ...event, snapshot: { ...event.snapshot, tags: removeTagFromList(event.snapshot.tags, tag) } }
      : event));
  }
  function renameTag(oldTagValue, newTagValue, typeValue) {
    const oldTag = String(oldTagValue || "").trim();
    const newTag = String(newTagValue || "").trim();
    const type = normalizeContentType(typeValue);
    if (!oldTag || !newTag || oldTag === newTag) return;
    setTags((current) => {
      const withoutOld = buildTypedTags(current).filter((record) => typedTagKey(record.name, record.type) !== typedTagKey(oldTag, type));
      return withoutOld.some((record) => typedTagKey(record.name, record.type) === typedTagKey(newTag, type))
        ? withoutOld
        : [...withoutOld, { name: newTag, type }].sort((a, b) => CONTENT_TYPES.findIndex((item) => item.id === a.type) - CONTENT_TYPES.findIndex((item) => item.id === b.type)
          || a.name.localeCompare(b.name, "zh-CN"));
    });
    setAssets((current) => current.map((asset) => normalizeContentType(asset.contentType) === type
      ? { ...asset, tags: renameTagInList(asset.tags, oldTag, newTag) }
      : asset));
    setPosts((current) => current.map((post) => {
      const nextPost = normalizeContentType(post.contentType) === type
        ? { ...post, tags: renameTagInList(post.tags, oldTag, newTag) }
        : post;
      if (post.scheduleSnapshot && normalizeContentType(post.scheduleSnapshot.contentType) === type) {
        nextPost.scheduleSnapshot = { ...post.scheduleSnapshot, tags: renameTagInList(post.scheduleSnapshot.tags, oldTag, newTag) };
      }
      return nextPost;
    }));
    setTemplates((current) => current.map((template) => normalizeContentType(template.contentType) === type
      ? { ...template, tags: renameTagInList(template.tags, oldTag, newTag) }
      : template));
    setPublishEvents((current) => current.map((event) => event.snapshot && normalizeContentType(event.snapshot.contentType) === type
      ? { ...event, snapshot: { ...event.snapshot, tags: renameTagInList(event.snapshot.tags, oldTag, newTag) } }
      : event));
  }
  function createLibraryAsset(draft, triggeringPatch = {}) {
    const saved = normalizeLibraryAsset(createAssetFromPost({ ...draft, assetId: "" }));
    const patchKeys = Object.keys(triggeringPatch);
    pendingSyncPriorityRef.current = patchKeys.length && patchKeys.every((key) => key === "text" || key === "copyVariants")
      ? "debounced"
      : "immediate";
    setAssets((current) => [...current, saved]);
    setTags((current) => buildTypedTags([
      ...current,
      ...(saved.tags || []).map((name) => ({ name, type: saved.contentType })),
    ], [saved]));
    return saved;
  }
  function updateLibraryAsset(assetId, patch) {
    const existing = assets.find((asset) => asset.id === assetId);
    if (!existing || existing.deletedAt) return false;
    const lockedMetadataEdit = lockedAssetIds.has(existing.id);
    const allowedPatch = lockedMetadataEdit ? {
      ...(patch.contentType ? { contentType: normalizeContentType(patch.contentType) } : {}),
      ...(patch.tags ? { tags: [...new Set(patch.tags)] } : {}),
    } : patch;
    if (!Object.keys(allowedPatch).length) return false;
    const nextAsset = normalizeLibraryAsset(createAssetFromPost({
      ...existing,
      ...allowedPatch,
      assetId: existing.id,
    }, existing));
    const patchKeys = Object.keys(allowedPatch);
    pendingSyncPriorityRef.current = patchKeys.every((key) => key === "text" || key === "copyVariants")
      ? "debounced"
      : "immediate";
    setAssets((current) => current.map((asset) => asset.id === assetId ? nextAsset : asset));
    if (allowedPatch.tags || allowedPatch.contentType) {
      setTags((current) => buildTypedTags([
        ...current,
        ...(nextAsset.tags || []).map((name) => ({ name, type: nextAsset.contentType })),
      ], [nextAsset]));
    }
    return nextAsset;
  }
  function cloneRootAsset(assetId, contentOverride = null) {
    const sourceAsset = assets.find((asset) => asset.id === assetId && !asset.deletedAt);
    const source = contentOverride || sourceAsset;
    if (!source) return null;
    const now = new Date().toISOString();
    const cloneId = `asset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const clone = normalizeLibraryAsset(createAssetFromPost({
      ...source,
      id: `draft-${Date.now()}`,
      assetId: cloneId,
      status: "pending",
      publishedAt: "",
      createdAt: now,
    }, { id: cloneId }));
    clone.createdAt = now;
    clone.updatedAt = now;
    clone.sourcePostId = "";
    clone.derivedFromAssetId = assetId;
    clone.useCount = 0;
    clone.lastPublishedAt = "";
    delete clone.lockedAt;
    delete clone.deletedAt;
    delete clone.purgeAt;
    setAssets((current) => [...current, clone]);
    setPublishEvents((current) => [...current, {
      id: `event-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type: "asset-cloned",
      postId: "",
      assetId: clone.id,
      at: now,
      derivedFromAssetId: assetId,
      snapshot: contentVersionFromEntity(clone),
    }]);
    return clone;
  }
  function duplicateLockedPostForEditing(postId) {
    const record = posts.find((post) => post.id === postId);
    if (!record?.assetId) return;
    const source = editablePostFromRecord(record, assetById.get(record.assetId));
    const clone = cloneRootAsset(record.assetId, source);
    if (!clone) return;
    if (record.scheduleSnapshot?.status === "pending") {
      setPosts((current) => current.map((post) => post.id === record.id ? { ...post, assetId: clone.id, copiedFromAssetId: record.assetId } : post));
      setSelectedId(record.id);
      return;
    }
    const draftId = `plan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const draft = {
      id: draftId,
      assetId: clone.id,
      copiedFromAssetId: record.assetId,
      date: today,
      slot: normalizeSlotId(record.slot),
      order: 0,
      status: "pending",
      createdAt: new Date().toISOString(),
      draftRevision: 0,
      draftVisible: false,
    };
    setPosts((current) => [...current, draft]);
    setSelectedId(draftId);
    setSelectedDate(today);
    setManagerMonth(today.slice(0, 7));
  }
  function setAdStatus(assetId, status) {
    const nextStatus = normalizeAdStatus(status);
    setAssets((current) => current.map((asset) => asset.id === assetId && normalizeContentType(asset.contentType) === "ad"
      ? { ...asset, adStatus: nextStatus, updatedAt: new Date().toISOString() }
      : asset));
  }
  function moveAssetToTrash(assetId) {
    const deletedAt = new Date().toISOString();
    setAssets((current) => current.map((asset) => asset.id === assetId
      ? { ...asset, deletedAt, purgeAt: assetTrashPurgeAt(deletedAt) }
      : asset));
  }
  function restoreAsset(assetId) {
    setAssets((current) => current.map((asset) => {
      if (asset.id !== assetId) return asset;
      const restored = { ...asset };
      delete restored.deletedAt;
      delete restored.purgeAt;
      return restored;
    }));
  }
  function deleteAssetPermanently(assetIdsInput) {
    const assetIds = new Set((Array.isArray(assetIdsInput) ? assetIdsInput : [assetIdsInput]).filter(Boolean));
    if (!assetIds.size) return;
    const removedAssets = assets.filter((asset) => assetIds.has(asset.id));
    const removedPosts = posts.filter((post) => assetIds.has(post.assetId));
    const removedPostIds = new Set(removedPosts.map((post) => post.id));
    const removedEvents = publishEvents.filter((event) => assetIds.has(event.assetId)
      || assetIds.has(event.legacyAssetId)
      || removedPostIds.has(event.postId)
      || removedPostIds.has(event.legacyPostId));
    const removedMediaFiles = collectMorrowMediaFiles([...removedAssets, ...removedPosts, ...removedEvents]);
    if (removedMediaFiles.size) setPurgeMediaFiles((current) => [...new Set([...current, ...removedMediaFiles])]);
    setAssets((current) => current.filter((asset) => !assetIds.has(asset.id)));
    setPosts((current) => current.filter((post) => !assetIds.has(post.assetId)));
    setPublishEvents((current) => current.filter((event) => !assetIds.has(event.assetId)
      && !assetIds.has(event.legacyAssetId)
      && !removedPostIds.has(event.postId)
      && !removedPostIds.has(event.legacyPostId)));
  }
  function saveTemplate(name, post) {
    const template = {
      id: `template-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      contentType: normalizeContentType(post.contentType),
      text: post.text || "",
      images: [...(post.images || [])],
      location: post.location || "",
      tags: [...(post.tags || [])],
      createdAt: new Date().toISOString(),
    };
    setTemplates((current) => [...current, template]);
    template.tags.forEach((tag) => createTag(tag, template.contentType));
  }
  function applyTemplate(templateId) {
    const template = templates.find((item) => item.id === templateId);
    if (!template) return;
    updatePost({
      contentType: normalizeContentType(template.contentType),
      text: template.text || "",
      images: [...(template.images || [])],
      location: template.location || "",
      tags: [...(template.tags || [])],
    });
  }
  function createPost(date, { visible = true } = {}) {
    const previous = selectedRecord || sortPosts(timelinePosts).at(-1);
    const nextDate = date || addDays(previous?.date || today, timelineGap(0));
    date = nextDate;
    const id = `plan-${Date.now()}`;
    const post = { id, date, slot: "afternoon", contentType: "share", text: "", location: "", status: "pending", images: [], tags: [], draftRevision: 0, draftVisible: visible };
    setPosts((current) => {
      const order = current
        .filter((item) => !item.assetId || !deletedAssetIds.has(item.assetId))
        .map((item) => scheduledPostFromRecord(item, assetById.get(item.assetId)) || timelineDraftFromRecord(item, assetById.get(item.assetId)))
        .filter((item) => item && item.date === date)
        .length;
      const retained = current.filter((item) => item.scheduleSnapshot || !isEmptyDraftPost(item));
      return [...retained, { ...post, order }];
    });
    setSelectedId(id);
    setSelectedDate(date);
    setManagerMonth(date.slice(0, 7));
    if (date > planningEndDate) setPlanningEndDate(date);
  }
  function dropPost(date, slot, beforeId = "") {
    if (!draggedId) return;
    const targetSlot = normalizeSlotId(slot);
    setPosts((current) => {
      const moving = current.find((post) => post.id === draggedId);
      if (!moving?.scheduleSnapshot) return current;
      const scheduled = current
        .filter((post) => !post.assetId || !deletedAssetIds.has(post.assetId))
        .map((item) => scheduledPostFromRecord(item, assetById.get(item.assetId)))
        .filter(Boolean);
      const target = scheduled.filter((post) => post.id !== draggedId && post.date === date && normalizeSlotId(post.slot) === targetSlot).sort((a, b) => a.order - b.order);
      const insertAt = beforeId ? Math.max(0, target.findIndex((post) => post.id === beforeId)) : target.length;
      target.splice(insertAt, 0, { ...scheduledPostFromRecord(moving, assetById.get(moving.assetId)), date, slot: targetSlot });
      const orderById = new Map(target.map((post, index) => [post.id, index]));
      const reordered = current.map((post) => {
        if (!post.scheduleSnapshot) return post;
        if (post.id === draggedId) {
          const nextOrder = orderById.get(post.id) ?? post.scheduleSnapshot.order;
          return { ...post, date, slot: targetSlot, order: nextOrder, manualDateLocked: true, scheduleSnapshot: { ...post.scheduleSnapshot, date, slot: targetSlot, order: nextOrder } };
        }
        if (!orderById.has(post.id)) return post;
        const nextOrder = orderById.get(post.id);
        return { ...post, order: nextOrder, scheduleSnapshot: { ...post.scheduleSnapshot, order: nextOrder } };
      });
      return reflowTimelineDates(reordered, draggedId);
    });
    setSelectedDate(date);
    if (date > planningEndDate) setPlanningEndDate(date);
    setDraggedId("");
  }
  function togglePostStatus(id) {
    const targetRecord = posts.find((post) => post.id === id);
    if (targetRecord?.assetId && deletedAssetIds.has(targetRecord.assetId)) return;
    const target = scheduledPostFromRecord(targetRecord, assetById.get(targetRecord?.assetId));
    if (!target || !targetRecord) return;
    if (target.status === "published") {
      const confirmed = window.confirm?.("确认取消发布吗？\n\n这条内容会恢复为待发布；如果没有其他发布记录，内容也会重新允许编辑。") ?? true;
      if (!confirmed) return;
      const cancelledAt = new Date().toISOString();
      const submittedAt = targetRecord.submittedAt || targetRecord.scheduleSnapshot?.submittedAt || cancelledAt;
      const restoredPost = compactPendingScheduleRecord({
        ...targetRecord,
        status: "pending",
        publishedAt: "",
        scheduleSnapshot: pendingScheduleFromPost({ ...target, status: "pending", publishedAt: "" }, submittedAt),
      });
      delete restoredPost.publishedAt;
      const nextRecords = posts.map((post) => post.id === id ? restoredPost : post);
      const remainingPublishedForAsset = Boolean(targetRecord.assetId && nextRecords.some((post) => post.assetId === targetRecord.assetId && post.scheduleSnapshot?.status === "published"));
      setPosts(nextRecords);
      setAssets((current) => withReconciledAssetUsage(current.map((asset) => {
        if (asset.id !== targetRecord.assetId) return asset;
        const nextAsset = { ...asset, updatedAt: cancelledAt };
        if (!remainingPublishedForAsset) delete nextAsset.lockedAt;
        return nextAsset;
      }), nextRecords));
      const cancellationEventId = `event-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const linkedAsset = assets.find((asset) => asset.id === targetRecord.assetId);
      setPublishEvents((current) => [
        ...current.map((event) => event.type === "published" && event.postId === id && !event.revertedAt
          ? { ...event, revertedAt: cancelledAt, revertedByEventId: cancellationEventId }
          : event),
        {
          id: cancellationEventId,
          type: "publication-cancelled",
          postId: id,
          assetId: targetRecord.assetId || "",
          at: cancelledAt,
          snapshot: publishEventSnapshot({ ...target, status: "pending", publishedAt: "", scheduleSnapshot: restoredPost.scheduleSnapshot }, linkedAsset),
        },
      ]);
      setSelectedId(id);
      return;
    }
    const publishedAt = new Date().toISOString();
    const existingAsset = targetRecord.assetId ? assets.find((asset) => asset.id === targetRecord.assetId) : null;
    const ensuredAsset = existingAsset || createAssetFromPost(target);
    const nextPost = {
      ...target,
      assetId: ensuredAsset?.id || targetRecord.assetId || "",
      status: "published",
      publishedAt,
    };
    const frozenSnapshot = scheduleSnapshotFromPost(nextPost, targetRecord.submittedAt || publishedAt);
    setPosts((current) => current.map((post) => post.id === id ? {
      ...post,
      assetId: nextPost.assetId,
      status: nextPost.status,
      publishedAt: nextPost.publishedAt,
      scheduleSnapshot: frozenSnapshot,
    } : post));
    const nextRecords = posts.map((post) => post.id === id ? {
      ...post,
      assetId: nextPost.assetId,
      status: nextPost.status,
      publishedAt: nextPost.publishedAt,
      scheduleSnapshot: frozenSnapshot,
    } : post);
    if (ensuredAsset) {
      setAssets((current) => {
        const base = current.some((asset) => asset.id === ensuredAsset.id)
          ? current
          : [...current, ensuredAsset];
        return withReconciledAssetUsage(base, nextRecords);
      });
    } else {
      setAssets((current) => withReconciledAssetUsage(current, nextRecords));
    }
    if (ensuredAsset) {
      (nextPost.tags || []).forEach((tag) => createTag(tag, nextPost.contentType));
      setAssets((current) => current.map((asset) => asset.id === ensuredAsset.id
        ? { ...asset, lockedAt: asset.lockedAt || publishedAt, updatedAt: asset.updatedAt || publishedAt }
        : asset));
    }
    addPublishEvent("published", { ...nextPost, scheduleSnapshot: frozenSnapshot }, { assetId: nextPost.assetId });
    setSelectedId(id);
  }
  async function prepareContentForPublishing(content, onProgress, destination = "originals") {
    assertValidContent(content, "发布归集");
    const payload = publishStagingPayload(content, destination, previewWatermark);
    return startPublishCollectionRequest({
      request: () => onProgress
        ? plannerBridgeProgressRequest("publish-staging-open-progress", payload, onProgress)
        : plannerBridgeRequest("publish-staging-open", payload),
      copyText: () => copyTextToClipboardBestEffort(content.text),
    });
  }
  async function preparePostForPublishing(id, onProgress, destination) {
    const postRecord = posts.find((item) => item.id === id);
    if (!postRecord) throw new Error("这条内容已不存在，请刷新后重试");
    if (postRecord.assetId && deletedAssetIds.has(postRecord.assetId)) throw new Error("这条内容的根资产已在回收站，无法发布归集");
    // Published/submitted records read through their schedule snapshot;
    // unsubmitted drafts have no snapshot and must use their live editor data.
    const post = editablePostFromRecord(postRecord, assetById.get(postRecord.assetId));
    try {
      return await prepareContentForPublishing(post, onProgress, destination);
    } catch (error) {
      window.alert?.(error?.message || "发布暂存区暂时无法打开");
      throw error;
    }
  }
  async function submitPost(id) {
    const post = posts.find((item) => item.id === id);
    if (!post) return;
    const editable = editablePostFromRecord(post, assetById.get(post.assetId));
    // A submitted schedule record is already complete. Re-clicking either
    // workbench submit button must be an immediate, visible no-op rather than
    // starting another full Library flush.
    if (post.scheduleSnapshot) return editable;
    assertValidContent(editable, "提交");
    const existingAsset = post.assetId ? assets.find((asset) => asset.id === post.assetId) : null;
    const asset = existingAsset || createAssetFromPost(editable);
    const submittedAt = new Date().toISOString();
    const submittedRevision = Number(post.draftRevision || 0);
    const submittedPost = compactPendingScheduleRecord({
      ...post,
      assetId: asset.id,
      submittedAt,
      draftRevision: submittedRevision,
      submittedRevision,
      scheduleSnapshot: pendingScheduleFromPost({ ...editable, assetId: asset.id, submittedAt }, submittedAt),
    });
    delete submittedPost.scheduleClearedAt;
    delete submittedPost.draftVisible;
    const nextAssets = existingAsset ? assets : [...assets, asset];
    const nextPosts = posts.map((item) => item.id === id ? submittedPost : item);
    const nextTags = buildTypedTags([
      ...tags,
      ...(asset.tags || []).map((name) => ({ name, type: asset.contentType })),
    ], nextAssets);
    const submittedEventPost = {
      ...editable,
      id,
      assetId: asset.id,
      submittedAt,
      scheduleSnapshot: scheduleSnapshotFromPost({ ...editable, assetId: asset.id, submittedAt }, submittedAt),
    };
    const event = {
      id: `event-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type: "submitted",
      postId: id,
      assetId: asset.id,
      at: submittedAt,
      snapshot: publishEventSnapshot(submittedEventPost, asset),
    };
    const nextPublishEvents = [...publishEvents, event];
    const nextPlanningEndDate = submittedPost.date > planningEndDate ? submittedPost.date : planningEndDate;
    await onCommitDataChange?.(plannerSnapshot({
      posts: nextPosts,
      assets: nextAssets,
      tags: nextTags,
      publishEvents: nextPublishEvents,
      selectedId: id,
      selectedDate: submittedPost.date,
      managerMonth: submittedPost.date.slice(0, 7),
      planningEndDate: nextPlanningEndDate,
    }));
    suppressNextAutoSaveRef.current = Boolean(onCommitDataChange);
    setAssets(nextAssets);
    setPosts(nextPosts);
    setTags(nextTags);
    setPublishEvents(nextPublishEvents);
    if (nextPlanningEndDate !== planningEndDate) setPlanningEndDate(nextPlanningEndDate);
    createPost(submittedPost.date, { visible: false });
    return submittedPost;
  }
  async function openPostFolder(id, onProgress, destination) {
    const post = posts.find((item) => item.id === id);
    const result = await preparePostForPublishing(id, onProgress, destination);
    if (post) addPublishEvent("prepared", post);
    return result;
  }
  async function prepareLibraryAsset(assetId) {
    const sourceAsset = assets.find((item) => item.id === assetId && !item.deletedAt);
    if (!sourceAsset) return;
    assertValidContent(sourceAsset, "发布归集");
    const copyVariant = normalizeContentType(sourceAsset.contentType) === "ad" ? schedulableAdCopyVariants(sourceAsset)[0] : null;
    const source = {
      ...sourceAsset,
      id: `asset-collection-${sourceAsset.id}`,
      assetId: sourceAsset.id,
      date: today,
      slot: SLOT_DEFS[0].id,
      contentType: normalizeContentType(sourceAsset.contentType),
      status: sourceAsset.status || "",
      text: copyVariant?.text || sourceAsset.text || "",
      images: [...(sourceAsset.images || [])],
      location: sourceAsset.location || "",
      tags: [...(sourceAsset.tags || [])],
      copyVariantId: copyVariant?.id || "",
      copyVariantLabel: copyVariant?.label || "",
    };
    try {
      const result = await prepareContentForPublishing(source);
      addPublishEvent("prepared", source, { assetId: sourceAsset.id, source: "asset-library", createdSchedule: false });
      return result;
    } catch (error) {
      window.alert?.(error?.message || "发布暂存区暂时无法打开");
      throw error;
    }
  }
  async function duplicateAssetToDate(assetId, date, slot) {
    const sourceAsset = assets.find((item) => item.id === assetId && !item.deletedAt);
    if (!sourceAsset || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return;
    const asset = lockedAssetIds.has(sourceAsset.id) ? cloneRootAsset(sourceAsset.id) : sourceAsset;
    if (!asset) return;
    const copyVariant = normalizeContentType(asset.contentType) === "ad" ? schedulableAdCopyVariants(asset)[0] : null;
    const duplicateId = `plan-${Date.now()}`;
    const duplicateSlot = normalizeSlotId(slot);
    const duplicate = {
      id: duplicateId,
      assetId: asset.id,
      date,
      slot: duplicateSlot,
      contentType: normalizeContentType(asset.contentType),
      order: activePosts.filter((post) => post.date === date && post.slot === duplicateSlot).length,
      status: "pending",
      text: copyVariant?.text || asset.text || "",
      images: [...(asset.images || [])],
      location: asset.location || "",
      tags: [...(asset.tags || [])],
      social: { likeIds: [], comments: [] },
      copiedFromAssetId: asset.id,
      copyVariantId: copyVariant?.id || "",
      copyVariantLabel: copyVariant?.label || "",
      createdAt: new Date().toISOString(),
      draftRevision: 0,
      submittedRevision: 0,
    };
    duplicate.submittedAt = duplicate.createdAt;
    duplicate.scheduleSnapshot = pendingScheduleFromPost(duplicate, duplicate.submittedAt);
    const scheduledDuplicate = compactPendingScheduleRecord(duplicate);
    setPosts((current) => [...current, scheduledDuplicate]);
    addPublishEvent("copied-to-schedule", duplicate, { assetId: asset.id });
    setSelectedId(duplicateId);
    setSelectedDate(date);
    setManagerMonth(date.slice(0, 7));
    if (date > planningEndDate) setPlanningEndDate(date);
    onPageChange?.("workbench");
    return scheduledDuplicate;
  }
  async function batchScheduleAssets(rows, options = {}) {
    const validRows = (rows || []).filter((row) => assets.some((asset) => asset.id === row.assetId && !asset.deletedAt)
      && /^\d{4}-\d{2}-\d{2}$/.test(String(row.date || "")));
    if (!validRows.length) return null;
    // Scheduling only creates timeline records. It must never clone a
    // library asset; the selected advertising scheme remains the single
    // source of truth and every row keeps its original assetId.
    const scheduledAssets = new Map(assets.map((asset) => [asset.id, asset]));
    const normalizedRows = validRows.map((row) => ({
      ...row,
      asset: scheduledAssets.get(row.assetId) || row.asset,
    }));
    const batchId = `batch-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const createdAt = new Date().toISOString();
    const orderOffsets = new Map();
    const createdPosts = normalizedRows.map((row, index) => {
      const asset = scheduledAssets.get(row.assetId);
      const copyVariant = row.copyVariant && normalizeContentType(asset.contentType) === "ad"
        ? normalizeAdCopyVariants(asset).find((variant) => variant.id === row.copyVariant.id) || row.copyVariant
        : null;
      const slot = normalizeSlotId(row.slot);
      const orderKey = `${row.date}:${slot}`;
      const existingCount = activePosts.filter((post) => post.scheduleSnapshot && post.date === row.date && post.slot === slot).length;
      const offset = orderOffsets.get(orderKey) || 0;
      orderOffsets.set(orderKey, offset + 1);
      const post = {
        id: `plan-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 6)}`,
        assetId: asset.id,
        date: row.date,
        slot,
        contentType: normalizeContentType(asset.contentType),
        order: existingCount + offset,
        status: "pending",
        text: copyVariant?.text || asset.text || "",
        images: [...(asset.images || [])],
        location: asset.location || "",
        tags: [...(asset.tags || [])],
        social: { likeIds: [], comments: [] },
        copiedFromAssetId: asset.id,
        copyVariantId: copyVariant?.id || "",
        copyVariantLabel: copyVariant?.label || "",
        batchScheduleId: batchId,
        batchScheduleIndex: index,
        createdAt,
        submittedAt: createdAt,
        draftRevision: 0,
        submittedRevision: 0,
      };
      post.scheduleSnapshot = pendingScheduleFromPost(post, createdAt);
      return compactPendingScheduleRecord(post);
    });
    const events = createdPosts.map((post) => ({
      id: `event-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type: "copied-to-schedule",
      postId: post.id,
      assetId: post.assetId,
      at: createdAt,
      batchId,
      source: "batch-schedule",
    }));
    setPosts((current) => [...current, ...createdPosts]);
    setPublishEvents((current) => [...current, ...events]);
    const firstPost = createdPosts[0];
    const lastPost = createdPosts.at(-1);
    setSelectedId(firstPost.id);
    setSelectedDate(firstPost.date);
    setManagerMonth(firstPost.date.slice(0, 7));
    if (lastPost.date > planningEndDate) setPlanningEndDate(lastPost.date);
    return {
      batchId,
      postIds: createdPosts.map((post) => post.id),
      firstPostId: firstPost.id,
      count: createdPosts.length,
      contentType: normalizeContentType(options.contentType || scheduledAssets.get(firstPost.assetId)?.contentType),
      startDate: options.startDate || firstPost.date,
      endDate: options.endDate || lastPost.date,
      dailyCount: Number(options.dailyCount || 1),
      slot: options.slot || firstPost.slot,
    };
  }
  async function undoBatchSchedule(batchId) {
    const batchPosts = posts.filter((post) => post.batchScheduleId === batchId);
    if (!batchPosts.length) return { undone: false, count: 0 };
    if (batchPosts.some((post) => post.status !== "pending")) {
      window.alert?.("这批内容已经发生发布状态变化，不能整批撤销。");
      return { undone: false, count: 0 };
    }
    const batchPostIds = new Set(batchPosts.map((post) => post.id));
    const remainingPosts = posts.filter((post) => !batchPostIds.has(post.id));
    setPosts(remainingPosts);
    setPublishEvents((current) => [
      ...current.filter((event) => event.batchId !== batchId),
      {
        id: `event-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        type: "batch-schedule-undone",
        postId: "",
        assetId: "",
        at: new Date().toISOString(),
        batchId,
        count: batchPosts.length,
      },
    ]);
    const fallback = remainingPosts.find((post) => post.scheduleSnapshot) || remainingPosts[0];
    if (fallback) {
      setSelectedId(fallback.id);
      setSelectedDate(fallback.date);
      setManagerMonth(fallback.date.slice(0, 7));
    }
    return { undone: true, count: batchPosts.length };
  }
  async function deleteSelectedPost() {
    if (!selected?.id) return;
    if (selected.scheduleSnapshot?.status === "published" || selected.status === "published" || (selected.assetId && lockedAssetIds.has(selected.assetId))) {
      window.alert?.("已发布内容属于不可修改的发布历史。需要误操作纠正时先取消发布；需要再次使用时，请复制为新内容。");
      return;
    }
    if (selected.assetId) {
      moveAssetToTrash(selected.assetId);
      return;
    }
    let remaining = posts.filter((post) => post.id !== selected.id);
    if (!remaining.length) {
      remaining = [{ id: `plan-${Date.now()}`, date: today, slot: "afternoon", contentType: "share", order: 0, text: "", location: "", status: "pending", images: [], tags: [], draftRevision: 0 }];
    }
    setPosts(remaining);
    setSelectedId(remaining[0]?.id || "");
    setSelectedDate(remaining[0]?.date || selectedDate);
    if (remaining[0]?.date) setManagerMonth(remaining[0].date.slice(0, 7));
    setPublishEvents((current) => current.filter((event) => event.postId !== selected.id));
  }
  function clearPostSchedule(postId) {
    const target = posts.find((post) => post.id === postId);
    if (!target?.scheduleSnapshot || target.status !== "pending") {
      return;
    }
    const existingAsset = target.assetId ? assets.find((asset) => asset.id === target.assetId && !asset.deletedAt) : null;
    const targetView = editablePostFromRecord(target, existingAsset);
    const asset = existingAsset || { ...createAssetFromPost({ ...targetView, assetId: "" }), sourcePostId: target.id };
    const scheduleClearedAt = new Date().toISOString();
    const unscheduledPost = {
      ...target,
      assetId: asset.id,
      status: "pending",
      draftVisible: false,
      scheduleClearedAt,
    };
    delete unscheduledPost.scheduleSnapshot;
    delete unscheduledPost.submittedAt;
    delete unscheduledPost.publishedAt;
    setAssets((current) => existingAsset ? current : [...current, asset]);
    setPosts((current) => current.map((post) => post.id === target.id ? unscheduledPost : post));
    addPublishEvent("schedule-cleared", { ...targetView, assetId: asset.id }, { assetId: asset.id });
  }
  function selectPost(id) {
    const target = posts.find((post) => post.id === id);
    if (!target || (target.assetId && deletedAssetIds.has(target.assetId))) return;
    setPosts((current) => current.filter((post) => post.id === id || post.scheduleSnapshot || !isEmptyDraftPost(post)));
    setSelectedId(id);
    setSelectedDate(target.date);
    setManagerMonth(target.date.slice(0, 7));
    if (target.date > planningEndDate) setPlanningEndDate(target.date);
  }
  function locateAsset(assetId) {
    const target = sortLibraryPosts(posts.filter((post) => post.assetId === assetId))[0];
    if (!target) return;
    selectPost(target.id);
    onPageChange?.("workbench");
  }
  function locatePublishRecord(postId, date) {
    const target = postId ? posts.find((post) => post.id === postId) : null;
    if (!target?.scheduleSnapshot || target.scheduleSnapshot.status !== "published" || (target.assetId && deletedAssetIds.has(target.assetId))) return;
    selectPost(target.id);
    onPageChange?.("workbench");
  }
  function locateScheduleRecord(postId) {
    const target = posts.find((post) => post.id === postId);
    if (!target?.scheduleSnapshot || (target.assetId && deletedAssetIds.has(target.assetId))) return;
    selectPost(target.id);
    onPageChange?.("workbench");
  }
  function selectDate(date) {
    setSelectedDate(date);
    setManagerMonth(date.slice(0, 7));
    if (date > planningEndDate) setPlanningEndDate(date);
    const first = sortPosts(timelinePosts.filter((post) => post.date === date))[0];
    if (first) setSelectedId(first.id);
  }
  function goToToday(date) {
    setManagerMonth(date.slice(0, 7));
    setSelectedDate(date);
  }
  function changeManagerMonth(monthValue) {
    setManagerMonth(monthValue);
    const preferredDate = `${monthValue}-01`;
    setSelectedDate(preferredDate);
    const first = sortPosts(timelinePosts.filter((post) => post.date.startsWith(monthValue)))[0];
    if (first) setSelectedId(first.id);
  }
  function extendPlanning(count) {
    const safeCount = Math.max(1, Math.min(365, Math.round(Number(count) || 0)));
    setPlanningEndDate((current) => addDays(current < today ? today : current, safeCount));
  }
  const panels = {
    manager: <PublishManager days={days} posts={timelinePosts} monthValue={managerMonth} selectedId={timelinePosts.some((post) => post.id === selected?.id) ? selected.id : ""} selectedDate={selectedDate} planningEndDate={planningEndDate} onSelect={(id) => selectPost(id)} onNew={createPost} onDragStart={setDraggedId} onDrop={dropPost} onToggleStatus={togglePostStatus} onUnschedule={clearPostSchedule} onGoToday={goToToday} onDateSelect={selectDate} onMonthChange={changeManagerMonth} onExtendPlanning={extendPlanning} />,
    preview: <PostPreview post={selected} posts={scheduledPosts} onImageOpen={openImageLightbox} profile={profile} theme={theme} watermark={watermark} previewWatermark={previewWatermark} onWatermarkChange={onWatermarkChange} onSelectPost={(id) => selectPost(id)} onUpdate={updatePost} onPublish={(id) => submitPost(id)} editable={Boolean(selected && selected.status !== "published" && selected.scheduleSnapshot?.status !== "published" && !(selected.assetId && lockedAssetIds.has(selected.assetId)))} />,
    editor: <PostEditor post={selected} previewWatermark={previewWatermark} posts={posts} tags={tags} templates={templates} variant={privateDomainAppManifest.adapters.editor} onUpdate={updatePost} onFlush={onFlushDataChange} onNew={() => createPost()} onDelete={deleteSelectedPost} onImageOpen={openImageLightbox} onPreparePublish={openPostFolder} onSubmitPost={submitPost} onToggleStatus={togglePostStatus} onCreateTag={createTag} onApplyTemplate={applyTemplate} onSaveTemplate={saveTemplate} locked={Boolean(selected?.assetId && lockedAssetIds.has(selected.assetId))} onDuplicateLocked={() => duplicateLockedPostForEditing(selected?.id)} />,
  };
  return (
    <main className="morrow-product-shell" data-morrow-page={page}>
      {page === "library"
        ? <ContentLibraryPanel assets={assets} posts={posts} tags={tags} templates={templates} incomingAssetRequest={creationAssetRequest} onIncomingAssetRequestConsumed={onCreationAssetRequestConsumed} onCanonicalAssetSelect={onCanonicalAssetSelect} onDuplicate={duplicateAssetToDate} onBatchSchedule={batchScheduleAssets} onUndoBatchSchedule={undoBatchSchedule} onOpenFolder={prepareLibraryAsset} onMoveToTrash={moveAssetToTrash} onRestoreAsset={restoreAsset} onDeleteAsset={deleteAssetPermanently} onCreateAsset={createLibraryAsset} onUpdateAsset={updateLibraryAsset} onFlush={onFlushDataChange} syncStatus={syncStatus} syncError={syncError} onCloneAsset={cloneRootAsset} onSetAdStatus={setAdStatus} onCreateTag={createTag} onDeleteTag={deleteTag} onRenameTag={renameTag} onSaveTemplate={saveTemplate} onImageOpen={openImageLightbox} onLocatePublishRecord={locatePublishRecord} onLocateScheduleRecord={locateScheduleRecord} />
        : <SortableWorkspace config={privateDomainWorkspaceLayout} modules={panels} className="planner-workspace sketch-layout" />}
      {accountSettingsOpen && <div className="planner-library-overlay"><AccountSettingsPanel profile={profile} onClose={() => setAccountSettingsOpen(false)} onUpdateProfile={onUpdateProfile} onUploadProfileImage={onUploadProfileImage} onRecropProfileImage={onRecropProfileImage} /></div>}
      {imageViewer.element}
    </main>
  );
}
