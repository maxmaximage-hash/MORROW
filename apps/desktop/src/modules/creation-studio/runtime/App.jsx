import { MOMENTS_IMAGE_ACCEPT, isLivePhotoFile, isLivePhotoMedia, importLivePhotoFile } from "../../shared/media/live-photo-client.mjs";
import { MomentsContentEditor, useMomentsMediaSensors } from "../../shared/moments-workspace/editor.jsx";
import { addCaption } from "../../shared/caption-library/client.js";
import { useMomentsImageViewer } from "../../shared/moments-workspace/viewer.jsx";
import { OriginalStatusProvider, OriginalStatusToggle, OriginalImageMarker, OriginalMissingCount } from "../../shared/moments-workspace/original-status.jsx";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, rectSortingStrategy, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { simulatorAppManifest, simulatorEditorTabs, simulatorWorkspaceLayout } from "./apps/simulator/manifest";
import { cropProfileImage, ProfileAssetUploaders, ProfileCropModal, readProfileImage } from "./modules/shared/account-profile/index.jsx";
import {
  EditorField as Field,
  isMomentsImageFile,
  MomentsDateField,
  MomentsSelectField,
  readMomentsMediaFiles,
  reorderMomentsImages,
  replaceMomentsImage,
  validateMomentsContent,
} from "./modules/shared/moments-editor/index.jsx";
import {
  MomentsDetailPreview,
  MomentsPublishPreview,
  MomentsTimelinePreview,
  FittedPhonePreview,
  PhoneDeviceFrame,
} from "./modules/shared/moments-preview/index.jsx";
import { SortableWorkspace } from "./modules/shared/workspace-layout/index.jsx";
import {
  PeopleLibraryDialog,
  uniquePeople,
  usePeopleLibrary,
} from "./modules/shared/people-library/index.jsx";
import { capturePreviewPixels } from "../../shared/export/capture.js";
import { creationAssetTransferReferences } from "../../shared/media/creation-asset-transfer.mjs";
import { mediaAnnotationFor, patchMediaAnnotationMap, stableMediaIdentity } from "../../shared/media-annotation/index.mjs";
import { moveMomentPost, reflowMomentsDatesAfter, reflowMomentsDatesFromSequence, sortMomentsPosts, upsertMomentPost } from "../../shared/moments-order.js";
import { buildMomentsExportItems } from "../../shared/moments-export-order.js";
import { findMomentsDuplicates } from "../../shared/moments-duplicates.mjs";
import DeliveryCopyDialog, { deliveryErrorMessage } from "./DeliveryCopy.jsx";
import { buildMomentsDeliveryPlan } from "../../shared/moments-delivery-plan.js";
import { normalizeLikeIds, resolveUniqueLikedPeople, uniquePeopleByAvatar } from "../../shared/social-interactions/likes.js";
import { ChatNewRecordDialog, ChatStudio, createDefaultChat, normalizeChat } from "./modules/simulator/chat/index.jsx";
import { createSimulatorPeopleLibraryAdapter } from "./apps/simulator/people-library-adapter";
import {
  ArrowUUpLeft,
  CaretRight,
  Check,
  Copy,
  DotsSixVertical,
  DotsThree,
  DownloadSimple,
  FolderOpen,
  ImageSquare,
  Moon,
  Plus,
  PushPin,
  FloppyDisk,
  CalendarBlank,
  ChatCircle,
  PaperPlaneTilt,
  PencilSimple,
  MagnifyingGlass,
  Shuffle,
  Smiley,
  Sun,
  Tag,
  Trash,
  User,
  UsersThree,
  X,
} from "@phosphor-icons/react";

const todayForInput = () => {
  const now = new Date();
  const pad = (value) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

function normalizeDateInput(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) return `${match[1]}-${match[2]}-${match[3]}`;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return todayForInput();
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addMomentsDays(value, amount) {
  const date = new Date(`${normalizeDateInput(value)}T12:00:00`);
  date.setDate(date.getDate() + Number(amount || 0));
  return normalizeDateInput(date);
}

function formatChineseDate(value) {
  const [year, month, day] = normalizeDateInput(value).split("-");
  return `${year}年${month}月${day}日`;
}

const emptyDraft = (profile, datetime = todayForInput(), layoutMode = "standard") => ({
  id: null,
  text: "",
  location: "",
  datetime: normalizeDateInput(datetime),
  visibility: "公开",
  images: [],
  layoutMode,
});

const initialProfile = {
  nickname: "",
  avatar: "",
  avatarOriginal: "",
  cover: "",
  coverOriginal: "",
  signature: "在这里写下个性签名",
};

const CURRENT_SCHEMA_VERSION = 8;
const DIRECTORY_HANDLE_DB = "moments-simulator-directory-handles";
const DIRECTORY_HANDLE_STORE = "handles";

function openDirectoryHandleDatabase() {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DIRECTORY_HANDLE_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DIRECTORY_HANDLE_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeDirectoryHandle(key, handle) {
  const database = await openDirectoryHandleDatabase();
  await new Promise((resolve, reject) => {
    const transaction = database.transaction(DIRECTORY_HANDLE_STORE, "readwrite");
    transaction.objectStore(DIRECTORY_HANDLE_STORE).put(handle, key);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
  database.close();
}

async function readDirectoryHandle(key) {
  const database = await openDirectoryHandleDatabase();
  const handle = await new Promise((resolve, reject) => {
    const request = database.transaction(DIRECTORY_HANDLE_STORE).objectStore(DIRECTORY_HANDLE_STORE).get(key);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => reject(request.error);
  });
  database.close();
  return handle;
}

async function ensureDirectoryWritePermission(handle) {
  if (!handle) return false;
  const options = { mode: "readwrite" };
  if ((await handle.queryPermission(options)) === "granted") return true;
  return (await handle.requestPermission(options)) === "granted";
}

async function previewBridgeRequest(path, options = {}) {
  const response = await fetch(`/api/morrow/creation/${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "本地预览服务不可用");
  return result;
}

const DEMO_PEOPLE = [
  { id: "person-01", name: "林悦", gender: "female", avatar: "./demo/person-01.png" },
  { id: "person-02", name: "安然", gender: "female", avatar: "./demo/person-02.png" },
  { id: "person-03", name: "小满", gender: "female", avatar: "./demo/person-03.png" },
  { id: "person-04", name: "周宁", gender: "male", avatar: "./demo/person-04.png" },
  { id: "person-05", name: "陈屿", gender: "male", avatar: "./demo/person-05.png" },
  { id: "person-06", name: "阿泽", gender: "male", avatar: "./demo/person-06.png" },
];

function createProject() {
  const now = new Date().toISOString();
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    projectId: crypto.randomUUID(),
    createdAt: now,
    projectName: "",
    theme: "light",
    profile: { ...initialProfile },
    posts: [],
    singleSeriesMode: false,
  };
}

function migrateProject(data) {
  if (!data || typeof data !== "object") throw new Error("invalid project");
  const { chat: _legacyChat, exportDirectory: _legacyExportDirectory, ...projectData } = data;
  const sourceProfile = data.profile && typeof data.profile === "object" ? data.profile : {};
  const projectName = data.projectName === "未命名客户" || data.projectName === "未命名项目" ? "" : data.projectName;
  return {
    ...projectData,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    projectId: data.projectId || crypto.randomUUID(),
    createdAt: data.createdAt || new Date().toISOString(),
    projectName: projectName || "",
    theme: data.theme === "dark" ? "dark" : "light",
    singleSeriesMode: Boolean(data.singleSeriesMode),
    profile: {
      ...sourceProfile,
      nickname: sourceProfile.nickname || "",
      avatar: sourceProfile.avatar || "",
      avatarOriginal: sourceProfile.avatarOriginal || sourceProfile.avatar || "",
      cover: sourceProfile.cover || "",
      coverOriginal: sourceProfile.coverOriginal || sourceProfile.cover || "",
      signature: sourceProfile.signature || "",
    },
    posts: Array.isArray(data.posts) ? data.posts.map((post) => ({
      ...post,
      id: post.id || crypto.randomUUID(),
      text: post.text || "",
      location: post.location || "",
      datetime: normalizeDateInput(post.datetime),
      visibility: post.visibility || "公开",
      layoutMode: post.layoutMode || "standard",
      images: Array.isArray(post.images) ? post.images.map((image) => ({
        ...image,
        id: image.id || crypto.randomUUID(),
      })).filter((image) => image.src) : [],
    })) : [],
  };
}

function momentsProjectPayload(project) {
  const { chat: _legacyChat, expectedHash: _expectedHash, __morrowSaveGuard: _saveGuard, __morrowReadOnlySource: _readOnlySource, ...momentsProject } = project || {};
  return { ...momentsProject, schemaVersion: CURRENT_SCHEMA_VERSION };
}

function projectFingerprint(project) {
  return JSON.stringify(momentsProjectPayload(project));
}

function projectSnapshotWithDraft(project, draft) {
  if (!draft || (!draft.id && !String(draft.text || "").trim() && !String(draft.location || "").trim() && !draft.images?.length)) {
    return project;
  }
  const existing = draft.id ? project.posts.find((post) => post.id === draft.id) : null;
  const post = {
    ...draft,
    id: draft.id || crypto.randomUUID(),
    datetime: normalizeDateInput(draft.datetime),
    images: Array.isArray(draft.images) ? [...draft.images] : [],
    social: draft.social || existing?.social || { likeIds: [], comments: [] },
  };
  return { ...project, posts: upsertMomentPost(project.posts, post) };
}

function isBlankProject(project) {
  return !project.projectName
    && !project.profile.nickname
    && !project.profile.avatar
    && !project.profile.cover
    && (!project.profile.signature || project.profile.signature === "在这里写下个性签名")
    && project.posts.length === 0;
}

const thumbnailPlaceholder = "data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='2' height='2' viewBox='0 0 2 2'%3E%3Cpath fill='%23f1f1ef' d='M0 0h2v2H0z'/%3E%3C/svg%3E";
const IMAGE_THUMBNAIL_VERSION = 2;

async function createImageThumbnail(src, maxEdge = 360) {
  if (window.desktop?.createThumbnail) {
    try {
      return await window.desktop.createThumbnail(src, maxEdge);
    } catch {
      return "";
    }
  }
  try {
    const result = await previewBridgeRequest("thumbnail", {
      method: "POST",
      body: JSON.stringify({ dataUrl: src, maxEdge }),
    });
    if (result?.dataUrl && result.dataUrl.length < 750_000) return result.dataUrl;
  } catch {
    // Fall back to the browser canvas when the Electron preview bridge is unavailable.
  }
  return createCanvasThumbnail(src, maxEdge);
}

function createCanvasThumbnail(src, maxEdge = 360) {
  return new Promise((resolve) => {
    const image = new Image();
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timeout);
      resolve(value);
    };
    const timeout = window.setTimeout(() => finish(""), 15_000);
    image.onload = () => {
      try {
        const scale = Math.min(1, maxEdge / Math.max(image.naturalWidth, image.naturalHeight));
        if (scale === 1) {
          finish(src);
          return;
        }
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) {
          finish("");
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        finish(canvas.toDataURL("image/jpeg", 0.76));
      } catch {
        finish("");
      }
    };
    image.onerror = () => finish("");
    image.decoding = "async";
    image.src = src;
  });
}

async function readImages(fileList) {
  const files = [...fileList];
  const filePaths = files.map((file) => String(window.desktop?.getFilePath?.(file) || file?.path || "").trim());
  // Electron exposes the dropped file's source path. Import it directly in
  // the Host so the editor state only receives stable Library references;
  // reading large originals into renderer Data URLs made a 14-post project
  // stall while React cloned and re-rendered the whole draft.
  if (files.length && filePaths.every(Boolean)) {
    try {
      const result = await previewBridgeRequest("import-project-images", {
        method: "POST",
        body: JSON.stringify({ filePaths }),
      });
      if (Array.isArray(result?.images) && result.images.length === files.length) return result.images;
    } catch (error) {
      if (files.some(isLivePhotoFile)) throw error;
      console.warn("[MORROW moments] direct media import unavailable; preserving uploaded original bytes", error?.message || error);
    }
  }
  const readOriginal = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  const images = [];
  for (const file of files) {
    if (isLivePhotoFile(file)) {
      images.push(await importLivePhotoFile(file));
      continue;
    }
    const dataUrl = await readOriginal(file);
    // Upload the original File bytes one at a time. Never mistake a generated
    // display thumbnail for the source file when a native path is unavailable.
    const result = await previewBridgeRequest("import-project-image-data", {
      method: "POST",
      body: JSON.stringify({ files: [{ name: file.name, dataUrl }] }),
    });
    if (!result?.images?.[0]?.src) throw new Error(`原图导入失败：${file.name}`);
    images.push(result.images[0]);
  }
  return images;
}

function uniqueIds(ids) {
  const seen = new Set();
  return ids.filter((id) => {
    if (!id || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function hasUsableThumbnail(image) {
  const thumbnail = image?.thumbSrc;
  return (image?.thumbVersion === IMAGE_THUMBNAIL_VERSION
    && typeof thumbnail === "string"
    && thumbnail.startsWith("data:image/")
    && thumbnail.length > 100
    && thumbnail.length < 750_000)
    || (typeof thumbnail === "string" && thumbnail.startsWith("/api/morrow/creation/"));
}

function displayImageSrc(image, preferThumbnail = false) {
  return (preferThumbnail && hasUsableThumbnail(image) ? image.thumbSrc : "")
    || image?.src
    || (hasUsableThumbnail(image) ? image.thumbSrc : "")
    || thumbnailPlaceholder;
}

function ThumbnailBackedImage({ image, ...props }) {
  const previewSource = displayImageSrc(image, true);
  const fullSource = image?.src && image.src !== previewSource ? image.src : undefined;
  return <img {...props} src={previewSource} data-morrow-full-src={fullSource} decoding="async" onError={(event) => { if (event.currentTarget.dataset.morrowExportPromote === "true") return; props.onError?.(event); }} />;
}

function safeName(value) {
  return (value || "未命名项目").replace(/[\\/:*?"<>|]/g, "-").trim();
}


function ExportResultPreview({ result, onClose, onReveal }) {
  useEffect(() => {
    const closeOnEscape = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  if (!result) return null;
  return (
    <div className="export-result-overlay" role="dialog" aria-modal="true" aria-label="导出完成提醒" onClick={onClose}>
      <div className="export-result-card" onClick={onClose}>
        <div className="export-result-header">
          <strong>已保存到下载</strong>
          <button type="button" className="export-result-close" onClick={onClose} aria-label="关闭导出提醒"><X size={25} weight="bold" /></button>
        </div>
        <div className="export-result-name" title={result.name}>{result.name}</div>
        <button type="button" className="export-result-reveal" onClick={(event) => { event.stopPropagation(); onReveal(); }}>在访达中显示</button>
      </div>
    </div>
  );
}

function deliveryIssueKey(issue, index = 0) {
  return `${issue.postId || issue.groupIndex}:${issue.imageId || issue.imageIndex || index}`;
}

function DeliveryErrorDialog({ result, onClose, onRetry, onRelink, relinking }) {
  useEffect(() => {
    const onKeyDown = (event) => { if (event.key === "Escape" && !relinking) onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, relinking]);
  return <div className="delivery-result-overlay" data-morrow-export-exclude>
    <section className="delivery-result-dialog" role="dialog" aria-modal="true" aria-labelledby="delivery-result-title" data-testid="delivery-result" data-status="error">
      <header><strong id="delivery-result-title">交付未完成</strong><button type="button" aria-label="关闭交付输出结果" disabled={Boolean(relinking)} onClick={onClose}><X size={20} /></button></header>
      <p role="alert">{result.message}</p>
      {result.issues?.length > 0 && <ul className="delivery-issue-list">{result.issues.map((issue, index) => <li key={deliveryIssueKey(issue, index)}>
        <div><strong>{issue.groupName || `第 ${issue.groupIndex || "?"} 组`} · 第 {issue.sequence || Number(issue.imageIndex || 0) + 1} 张</strong><span>{issue.name || "未命名图片"}</span><small>{issue.resolved ? "已关联原图" : issue.message}</small></div>
        {issue.postId && <button type="button" data-testid="delivery-relink" disabled={Boolean(relinking)} onClick={() => onRelink(issue, index)}>{relinking === deliveryIssueKey(issue, index) ? "正在关联…" : issue.resolved ? "重新选择" : "关联原图"}</button>}
      </li>)}</ul>}
      <footer><button type="button" className="primary" data-testid="delivery-retry" disabled={Boolean(relinking)} onClick={onRetry}>重试</button></footer>
    </section>
  </div>;
}

function DatePickerField({ value, onChange }) {
  const inputRef = useRef(null);
  return (
    <div className="date-picker-field">
      <button type="button" onClick={() => inputRef.current?.showPicker()} aria-label={`选择发布日期，当前为${formatChineseDate(value)}`}>
        <span>{formatChineseDate(value)}</span><CalendarBlank size={18} />
      </button>
      <input ref={inputRef} type="date" value={normalizeDateInput(value)} onChange={(event) => onChange(event.target.value)} tabIndex="-1" aria-hidden="true" />
    </div>
  );
}

function exportFilePart(value, fallback) {
  return (String(value || "").trim() || fallback)
    .replace(/[\r\n]+/g, " ")
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, " ")
    .slice(0, 50);
}

function batchExportFileName(projectName, item) {
  const prefix = `0-${exportFilePart(projectName, "未命名项目")}-第${item.mainIndex}条`;
  return item.subIndex
    ? `${prefix}-${item.subIndex}-单图排版无配文.jpg`
    : `${prefix}-${exportFilePart(item.post.text, "无配文")}.jpg`;
}

const TimelinePreview = memo(function TimelinePreview({ profile, posts, theme, exportRef, onOpenPost, selectedId, onPostContextMenu }) {
  return <MomentsTimelinePreview profile={profile} posts={posts} theme={theme} exportRef={exportRef} onOpenPost={onOpenPost} onPostContextMenu={onPostContextMenu} selectedId={selectedId} getImageSrc={(image) => displayImageSrc(image, true)} getImageFallbackSrc={(image) => image?.src || displayImageSrc(image, true)} variant={simulatorAppManifest.adapters.preview} />;
}, (previous, next) => previous.profile === next.profile && previous.posts === next.posts && previous.theme === next.theme && previous.selectedId === next.selectedId && previous.onPostContextMenu === next.onPostContextMenu);

const SortablePost = memo(function SortablePost({ post, sequenceNumber, active, onEdit, onSocial, onDelete, onPostContextMenu }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: post.id });
  const images = Array.isArray(post.images) ? post.images : [];
  const previewCount = Math.min(images.length, 4);
  return (
    <div
      ref={setNodeRef}
      className={`post-row ${active ? "active" : ""} ${isDragging ? "is-dragging" : ""}`}
      data-published-post-id={post.id}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      onContextMenu={(event) => onPostContextMenu(event, post)}
    >
      <span className="post-sequence-number" aria-label={`第${sequenceNumber}条`}>{sequenceNumber}</span>
      <button className="post-drag" {...attributes} {...listeners} aria-label="拖动调整顺序"><DotsSixVertical size={18} /></button>
      <div className={`post-mini-grid post-mini-grid-${previewCount || "empty"}`} data-preview-count={previewCount} aria-label={`${images.length}张图片预览`}>{images.slice(0, 4).map((image) => <span className="original-mini-image" key={image.id}><img src={displayImageSrc(image, true)} alt="" loading="lazy" decoding="async" /><OriginalImageMarker image={image} /></span>)}</div>
      <button className="post-main" onClick={() => onEdit(post)}>
        <strong>{post.layoutMode === "single-series" ? "连续单图" : post.text || "无文案朋友圈"}</strong>
        <span>{formatChineseDate(post.datetime)} · {post.images.length} 张图片<OriginalMissingCount images={images} /></span>
      </button>
      <button className="icon-button social" onClick={() => onSocial(post)} aria-label="编辑社交互动"><ChatCircle size={16} /></button>
      <button className="icon-button danger" onClick={() => onDelete(post.id)} aria-label="删除朋友圈"><Trash size={16} /></button>
    </div>
  );
}, (previous, next) => previous.post === next.post && previous.active === next.active && previous.sequenceNumber === next.sequenceNumber && previous.onPostContextMenu === next.onPostContextMenu);

function ProjectManagementModal({ kind, records, categories = [], categoryFilter = "all", loading, openingId = "", pinSavingId = "", onClose, onOpen, onReveal, onCopy, onRename, onDelete, onFilterCategory, onCreateCategory, onRenameCategory, onDeleteCategory, onReorderProjects, onAssignCategory, onTogglePin }) {
  const isChat = kind === "chat";
  const [draggedProjectId, setDraggedProjectId] = useState("");
  const [projectContextMenu, setProjectContextMenu] = useState(null);
  useEffect(() => {
    if (!projectContextMenu) return undefined;
    const close = () => setProjectContextMenu(null);
    const onKeyDown = (event) => { if (event.key === "Escape") { event.preventDefault(); close(); } };
    window.addEventListener("pointerdown", close);
    window.addEventListener("scroll", close, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [projectContextMenu]);
  const categoryCounts = useMemo(() => {
    const counts = { all: records.length, uncategorized: records.filter((item) => !item.categoryId).length };
    for (const category of categories) counts[category.id] = records.filter((item) => item.categoryId === category.id).length;
    return counts;
  }, [categories, records]);
  const groupedRecords = useMemo(() => {
    if (isChat) return [{ id: "chat", name: "", items: records }];
    const visibleRecords = categoryFilter === "all" ? records.filter((item) => !item.pinned) : [...records].sort((left, right) => Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)));
    const categoryGroups = categories.map((category) => ({ id: category.id, name: category.name, items: visibleRecords.filter((item) => item.categoryId === category.id) }));
    const uncategorized = { id: "uncategorized", name: "未分类", items: visibleRecords.filter((item) => !item.categoryId) };
    if (categoryFilter === "all") {
      const pinned = records.filter((item) => item.pinned);
      return [...(pinned.length ? [{ id: "pinned-projects", name: "已置顶", isPinned: true, items: pinned }] : []), ...categoryGroups, uncategorized];
    }
    if (categoryFilter === "uncategorized") return [uncategorized];
    return categoryGroups.filter((group) => group.id === categoryFilter);
  }, [categories, categoryFilter, isChat, records]);
  const dropProject = (projectId, beforeProjectId = "", categoryId = "") => {
    setDraggedProjectId("");
    if (projectId && onReorderProjects) onReorderProjects(projectId, beforeProjectId, categoryId);
  };
  const openProjectContextMenu = (event, item) => {
    if (isChat || !onTogglePin || openingId || pinSavingId) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    setProjectContextMenu({
      x: Math.max(12, Math.min(window.innerWidth - 190, event.clientX || bounds.left + 24)),
      y: Math.max(12, Math.min(window.innerHeight - 70, event.clientY || bounds.top + 24)),
      item,
    });
  };
  return (
    <div className="library-overlay" role="dialog" aria-modal="true" aria-label="项目管理" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="library-modal project-management-modal">
        <div className="library-header">
          <div><strong>项目管理</strong><span>{isChat ? "聊天项目" : "朋友圈项目"}自动保存在当前 Library</span></div>
          <button className="library-close" onClick={onClose} aria-label="关闭项目管理"><X size={18} /></button>
        </div>
        {!isChat && <div className="project-category-toolbar" aria-label="项目分类">
          <div className="project-category-heading"><Tag size={15} /><span>分类管理</span></div>
          <div className="project-category-filters">
            <button type="button" className={categoryFilter === "all" ? "is-active" : ""} onClick={() => onFilterCategory("all")}>全部 <small>{categoryCounts.all}</small></button>
            <button type="button" className={categoryFilter === "uncategorized" ? "is-active" : ""} onClick={() => onFilterCategory("uncategorized")}>未分类 <small>{categoryCounts.uncategorized}</small></button>
            {categories.map((category) => <span className={`project-category-filter ${categoryFilter === category.id ? "is-active" : ""}`} key={category.id}>
              <button type="button" onClick={() => onFilterCategory(category.id)}>{category.name} <small>{categoryCounts[category.id] || 0}</small></button>
              <button type="button" className="project-category-tool" onClick={() => onRenameCategory(category)} aria-label={`重命名分类${category.name}`}><PencilSimple size={12} /></button>
              <button type="button" className="project-category-tool danger" onClick={() => onDeleteCategory(category)} aria-label={`删除分类${category.name}`}><Trash size={12} /></button>
            </span>)}
            <button type="button" className="project-category-add" onClick={onCreateCategory}><Plus size={13} />添加分类</button>
          </div>
        </div>}
        <div className="library-list">
          {loading ? <div className="library-empty">正在读取项目…</div> : groupedRecords.length ? groupedRecords.map((group) => <section className={`project-group ${group.isPinned ? "project-group-pinned" : ""}`} key={group.id} onDragOver={(event) => { if (!isChat && !group.isPinned) event.preventDefault(); }} onDrop={(event) => { if (!isChat && !group.isPinned) dropProject(draggedProjectId || event.dataTransfer?.getData("text/plain"), "", group.id === "uncategorized" ? "uncategorized" : group.id); }}>
            {!isChat && <header className="project-group-header"><span>{group.isPinned ? <PushPin size={15} weight="fill" /> : <Tag size={15} />}<strong>{group.name}</strong><small>{group.items.length} 个项目</small></span><span>{group.isPinned ? "右键项目可取消置顶" : "拖到这里归类"}</span></header>}
            <div className="project-group-items">{group.items.length ? group.items.map((item) => {
              const itemId = isChat ? item.chatId : item.projectId;
              const opening = openingId === itemId;
              const title = isChat ? `${item.selfName || "我方"} · ${item.peerName || "对方"}` : item.projectName;
              const detail = isChat
                ? `${item.messageCount || 0} 条消息`
                : opening
                  ? (item.needsShadowCache && !item.shadowCacheReady ? "首次安全外置素材中（不会修改原文件）…" : "正在读取轻量素材索引…")
                  : item.nickname || "未填写微信昵称";
              const count = isChat ? "聊天项目" : `${item.postCount || 0} 条内容`;
              return <article className={`library-project ${draggedProjectId === itemId ? "is-dragging" : ""} ${item.pinned ? "is-pinned" : ""}`} key={item.filePath || itemId} data-project-id={isChat ? undefined : itemId} tabIndex={isChat ? undefined : 0} draggable={!isChat && !openingId && !pinSavingId} onContextMenu={(event) => openProjectContextMenu(event, item)} onKeyDown={(event) => { if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) openProjectContextMenu(event, item); }} onDragStart={(event) => { if (!isChat) { setProjectContextMenu(null); event.dataTransfer?.setData("text/plain", itemId); if (event.dataTransfer) event.dataTransfer.effectAllowed = "move"; setDraggedProjectId(itemId); } }} onDragEnd={() => setDraggedProjectId("")} onDragOver={(event) => { if (!isChat && !group.isPinned) event.preventDefault(); }} onDrop={(event) => { event.stopPropagation(); if (!isChat && !group.isPinned) dropProject(draggedProjectId || event.dataTransfer?.getData("text/plain"), itemId, item.categoryId || ""); }}>
                <span className={`library-project-icon ${isChat ? "is-chat" : ""}`}>
                  {isChat ? <>{item.selfAvatar ? <img src={item.selfAvatar} alt="" /> : <i />}{item.peerAvatar ? <img src={item.peerAvatar} alt="" /> : <i />}</> : <><DotsSixVertical className="library-project-drag-handle" size={18} /><FolderOpen size={20} /></>}
                </span>
                <span className="library-project-main"><strong>{title}{!isChat && item.pinned && <em className="library-project-pin"><PushPin size={12} weight="fill" />已置顶</em>}</strong><small>{detail}</small>{!isChat && <select className="library-project-category-select" aria-label={`修改${title}的项目分类`} value={item.categoryId || ""} onChange={(event) => onAssignCategory(item, event.target.value)} disabled={Boolean(openingId)}><option value="">未分类</option>{categories.map((category) => <option value={category.id} key={category.id}>{category.name}</option>)}</select>}</span>
                <span className="library-project-meta"><b>{opening ? "正在打开" : count}</b><small>{item.updatedAt ? new Date(item.updatedAt).toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : ""}</small></span>
                <span className="library-project-actions">
                  <button type="button" disabled={Boolean(openingId)} onClick={() => onOpen(item)}>打开</button>
                  {onCopy && <button type="button" disabled={Boolean(openingId)} onClick={() => onCopy(item)}><Copy size={13} />复制</button>}
                  {onRename && <button type="button" disabled={Boolean(openingId)} onClick={() => onRename(item)}>重命名</button>}
                  <button type="button" onClick={() => onReveal(item)}>访达</button>
                  {onDelete && <button className="danger" type="button" onClick={() => onDelete(item)}>删除</button>}
                </span>
              </article>;
            }) : <div className="project-group-empty">暂无项目，可将项目拖到此分类</div>}</div>
          </section>) : <div className="library-empty">{categoryFilter === "all" || isChat ? "还没有保存过的项目" : "该分类还没有项目"}</div>}
        </div>
      </div>
      {projectContextMenu && <div className="project-context-menu" role="menu" aria-label="项目操作" style={{ left: projectContextMenu.x, top: projectContextMenu.y }} onPointerDown={(event) => event.stopPropagation()} onContextMenu={(event) => event.preventDefault()}>
        <button type="button" role="menuitem" autoFocus onClick={() => { const item = projectContextMenu.item; setProjectContextMenu(null); void onTogglePin(item); }}><PushPin size={15} weight={projectContextMenu.item.pinned ? "fill" : "regular"} />{projectContextMenu.item.pinned ? "取消置顶" : "置顶"}</button>
      </div>}
    </div>
  );
}

function ProjectCopyDialog({ source, saving, onCancel, onConfirm }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    setName(source ? `${source.projectName || "未命名项目"} - 副本` : "");
    setError("");
  }, [source]);
  if (!source) return null;
  const submit = (event) => {
    event.preventDefault();
    const value = name.trim();
    if (!value) { setError("项目名称不能为空"); return; }
    if (value.length > 80) { setError("项目名称不能超过 80 个字"); return; }
    if (/[\\/:*?"<>|]/.test(value)) { setError("项目名称不能包含路径或文件名特殊字符"); return; }
    onConfirm(value, setError);
  };
  return (
    <div className="library-overlay project-copy-overlay" role="dialog" aria-modal="true" aria-label="复制项目并重命名">
      <form className="project-copy-dialog" onSubmit={submit}>
        <header><div><Copy size={20} /><strong>复制项目</strong></div><button type="button" onClick={onCancel} disabled={saving} aria-label="取消复制"><X size={18} /></button></header>
        <p>复制“{source.projectName || "未命名项目"}”会生成独立项目，请先输入新名称。</p>
        <label>新项目名称<input autoFocus value={name} onChange={(event) => { setName(event.target.value); setError(""); }} disabled={saving} /></label>
        {error && <small className="project-copy-error">{error}</small>}
        <footer><button type="button" onClick={onCancel} disabled={saving}>取消</button><button type="submit" className="primary" disabled={saving}>{saving ? "复制中…" : "确认复制"}</button></footer>
      </form>
    </div>
  );
}

function ProjectRenameDialog({ source, saving, onCancel, onConfirm }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { setName(source?.projectName || ""); setError(""); }, [source]);
  if (!source) return null;
  const submit = (event) => {
    event.preventDefault();
    const value = name.trim();
    if (!value) return setError("项目名称不能为空");
    if (value.length > 80) return setError("项目名称不能超过 80 个字");
    if (/[\\/:*?"<>|]/.test(value)) return setError("项目名称不能包含路径或文件名特殊字符");
    onConfirm(value, setError);
  };
  return <div className="library-overlay project-copy-overlay" role="dialog" aria-modal="true" aria-label="重命名项目">
    <form className="project-copy-dialog" onSubmit={submit}>
      <header><div><PencilSimple size={20} /><strong>重命名项目</strong></div><button type="button" onClick={onCancel} disabled={saving} aria-label="取消重命名"><X size={18} /></button></header>
      <p>项目名称、项目文件夹和个人资料中的项目名称会同步更新。</p>
      <label>新项目名称<input autoFocus value={name} onChange={(event) => { setName(event.target.value); setError(""); }} disabled={saving} /></label>
      {error && <small className="project-copy-error">{error}</small>}
      <footer><button type="button" onClick={onCancel} disabled={saving}>取消</button><button type="submit" className="primary" disabled={saving}>{saving ? "重命名中…" : "确认重命名"}</button></footer>
    </form>
  </div>;
}

function ProjectCategoryDialog({ source, saving, onCancel, onConfirm }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { setName(source?.category?.name || ""); setError(""); }, [source]);
  if (!source) return null;
  const submit = (event) => {
    event.preventDefault();
    const value = name.trim();
    if (!value) return setError("分类名称不能为空");
    if (value.length > 80) return setError("分类名称不能超过 80 个字");
    if (/[\\/:*?"<>|]/.test(value)) return setError("分类名称不能包含路径或文件名特殊字符");
    onConfirm(value, setError);
  };
  const renaming = source.mode === "rename";
  return <div className="library-overlay project-copy-overlay" role="dialog" aria-modal="true" aria-label={renaming ? "重命名分类" : "添加分类"}>
    <form className="project-copy-dialog" onSubmit={submit}>
      <header><div><Tag size={20} /><strong>{renaming ? "重命名分类" : "添加分类"}</strong></div><button type="button" onClick={onCancel} disabled={saving} aria-label="取消分类操作"><X size={18} /></button></header>
      <p>{renaming ? "分类名称会同步更新到项目管理中的筛选和项目归类。" : "创建一个业务分类，之后可以把朋友圈项目归入其中。"}</p>
      <label>分类名称<input autoFocus value={name} onChange={(event) => { setName(event.target.value); setError(""); }} disabled={saving} placeholder="例如：医美客户" /></label>
      {error && <small className="project-copy-error">{error}</small>}
      <footer><button type="button" onClick={onCancel} disabled={saving}>取消</button><button type="submit" className="primary" disabled={saving}>{saving ? (renaming ? "重命名中…" : "添加中…") : (renaming ? "确认重命名" : "确认添加")}</button></footer>
    </form>
  </div>;
}

function PostCopyTargetDialog({ source, targets, loading, saving, error, onCancel, onConfirm }) {
  const [targetId, setTargetId] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    setTargetId(targets[0]?.projectId || "");
    setQuery("");
  }, [source, targets]);
  if (!source) return null;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visibleTargets = normalizedQuery
    ? targets.filter((item) => `${item.projectName || "未命名项目"} ${item.nickname || ""}`.toLocaleLowerCase().includes(normalizedQuery))
    : targets;
  const selectedTarget = visibleTargets.find((item) => item.projectId === targetId);
  const submit = (event) => {
    event.preventDefault();
    if (selectedTarget && !loading && !saving) onConfirm(selectedTarget);
  };
  return <div className="library-overlay project-copy-overlay" role="dialog" aria-modal="true" aria-label="复制朋友圈到其他项目">
    <form className="project-copy-dialog post-copy-dialog post-copy-dialog-compact" onSubmit={submit}>
      <header><div><Copy size={20} /><strong>复制到其他项目</strong></div><button type="button" onClick={onCancel} disabled={saving} aria-label="取消复制"><X size={18} /></button></header>
      <div className="post-copy-source"><strong>{source.post?.text?.trim() || "无文案朋友圈"}</strong><span>来源：{source.projectName || "未命名项目"} · {source.post?.images?.length || 0} 张图片</span></div>
      {!loading && targets.length > 0 && <div className="post-copy-search"><MagnifyingGlass size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索项目名称或微信昵称" aria-label="搜索目标项目" /></div>}
      <div className="post-copy-targets" role="radiogroup" aria-label="目标项目">
        {loading ? <div className="library-empty">正在读取项目…</div> : targets.length ? visibleTargets.length ? visibleTargets.map((item) => (
          <label className={`post-copy-target ${targetId === item.projectId ? "is-selected" : ""}`} key={item.projectId}>
            <input type="radio" name="post-copy-target" value={item.projectId} checked={targetId === item.projectId} onChange={() => { setTargetId(item.projectId); }} />
            <span><strong>{item.projectName || "未命名项目"}</strong><small>{item.nickname || "未填写微信昵称"} · {item.postCount || 0} 条内容</small></span>
          </label>
        )) : <div className="library-empty">没有匹配的项目</div> : <div className="library-empty">没有可复制到的其他项目</div>}
      </div>
      {error && <small className="project-copy-error" role="alert">{error}</small>}
      <footer><button type="button" onClick={onCancel} disabled={saving}>取消</button><button type="submit" className="primary" disabled={saving || loading || !selectedTarget}>{saving ? "复制中…" : "确认复制"}</button></footer>
    </form>
  </div>;
}

function detailTime(value, fallback = "15:14") {
  return `${formatChineseDate(value)} ${fallback}`;
}

function detailPostTime(value, fallback = "15:14") {
  const [year, month, day] = normalizeDateInput(value).split("-");
  return `${year}年${Number(month)}月${Number(day)}日 ${fallback}`;
}

function detailCommentTime(value, fallbackDate) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    const [, month, day] = normalizeDateInput(fallbackDate).split("-");
    return `${Number(month)}月${Number(day)}日 15:14`;
  }
  const pad = (part) => String(part).padStart(2, "0");
  return `${date.getMonth() + 1}月${date.getDate()}日 ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function postPublishDate(value, fallbackTime = "15:14") {
  const [year, month, day] = normalizeDateInput(value).split("-").map(Number);
  const [hour, minute] = fallbackTime.split(":").map(Number);
  return new Date(year, month - 1, day, hour || 15, minute || 14, 0, 0);
}

function commentWindow(postDatetime) {
  const start = postPublishDate(postDatetime);
  return {
    start,
    end: new Date(start.getTime() + 3 * 60 * 60 * 1000),
  };
}

function stableNumber(value) {
  return [...String(value || "")].reduce((total, character) => ((total * 31) + character.charCodeAt(0)) >>> 0, 0);
}

function normalizeCommentsForPost(comments = [], postDatetime) {
  const { start, end } = commentWindow(postDatetime);
  const total = Math.max(1, comments.length);
  return comments
    .map((comment, index) => {
      const parsed = new Date(comment.datetime);
      const valid = !Number.isNaN(parsed.getTime()) && parsed > start && parsed <= end;
      if (valid) return comment;
      const slotSeconds = Math.floor((3 * 60 * 60 - 60) / (total + 1));
      const offsetSeconds = Math.min(3 * 60 * 60 - 30, 60 + slotSeconds * (index + 1) + (stableNumber(comment.id || comment.text) % 45));
      return { ...comment, datetime: new Date(start.getTime() + offsetSeconds * 1000).toISOString() };
    })
    .sort((a, b) => new Date(a.datetime).getTime() - new Date(b.datetime).getTime());
}

function nextCommentDatetime(postDatetime, comments = [], replyTo = null) {
  const { start, end } = commentWindow(postDatetime);
  const normalized = normalizeCommentsForPost(comments, postDatetime);
  const parent = normalized.find((comment) => comment.id === replyTo);
  const latest = normalized[normalized.length - 1];
  const lowerBound = Math.max(
    start.getTime() + 60 * 1000,
    parent ? new Date(parent.datetime).getTime() + 60 * 1000 : 0,
    latest ? new Date(latest.datetime).getTime() + 60 * 1000 : 0,
  );
  if (lowerBound < end.getTime()) {
    const maxExtra = Math.min(16 * 60 * 1000, end.getTime() - lowerBound);
    return new Date(lowerBound + Math.floor(Math.random() * Math.max(60 * 1000, maxExtra))).toISOString();
  }
  const randomOffset = 60 * 1000 + Math.floor(Math.random() * (3 * 60 * 60 * 1000 - 90 * 1000));
  return new Date(start.getTime() + randomOffset).toISOString();
}

function SocialEditor({ post, people, onOpenPeople, onGenerateLikes, onAddComment, onDeleteComment, onBack }) {
  const [likeCount, setLikeCount] = useState(String(post?.social?.likeIds?.length || 0));
  const [femaleRatio, setFemaleRatio] = useState(70);
  const [personId, setPersonId] = useState("");
  const [commentText, setCommentText] = useState("");
  const [replyTo, setReplyTo] = useState(null);

  useEffect(() => {
    setLikeCount(String(uniqueIds(post?.social?.likeIds || []).length));
    setReplyTo(null);
    setCommentText("");
    setPersonId("");
  }, [post?.id]);

  if (!post) return <div className="editor-empty">请先从已发布内容中选择一条朋友圈</div>;
  const uniqueEditorPeople = uniquePeople(people);
  const comments = normalizeCommentsForPost(post.social?.comments || [], post.datetime);
  const replyComment = comments.find((comment) => comment.id === replyTo);
  const replyPerson = uniqueEditorPeople.find((person) => person.id === replyComment?.personId);
  const selectedLikePeople = resolveUniqueLikedPeople(post.social?.likeIds || [], uniqueEditorPeople);
  const femaleCommentPeople = uniqueEditorPeople.filter((person) => person.gender === "female");
  const maleCommentPeople = uniqueEditorPeople.filter((person) => person.gender === "male");
  const normalizedLikeCount = likeCount === "" ? 0 : Math.min(999, Math.max(0, Number(likeCount) || 0));
  return (
    <section className="form-section social-editor">
      <div className="section-heading"><div><span>01</span><strong>社交互动</strong></div><button className="text-button" onClick={onBack}>返回内容</button></div>
      <div className="social-post-summary">
        {post.images[0] ? <ThumbnailBackedImage image={post.images[0]} alt="当前朋友圈" /> : <ImageSquare size={24} />}
        <div><strong>{post.text || "无配文朋友圈"}</strong><span>{post.images.length} 张图片 · {formatChineseDate(post.datetime)}</span></div>
      </div>
      <div className="social-panel-heading"><strong>点赞设置</strong><button className="text-button" onClick={onOpenPeople}><UsersThree size={15} />查看可用人物</button></div>
      <div className="social-number-row">
        <Field label="点赞人数"><input type="number" min="0" max="999" value={likeCount} onChange={(event) => {
          const nextValue = event.target.value;
          if (nextValue === "") {
            setLikeCount("");
            return;
          }
          setLikeCount(String(Math.min(999, Math.max(0, Number(nextValue) || 0))));
        }} /></Field>
        <div className="ratio-output"><span>女性 {femaleRatio}%</span><span>男性 {100 - femaleRatio}%</span></div>
      </div>
      <label className="ratio-slider"><input type="range" min="0" max="100" step="5" value={femaleRatio} onChange={(event) => setFemaleRatio(Number(event.target.value))} /><span style={{ width: `${femaleRatio}%` }} /></label>
      <button className="social-generate" onClick={() => onGenerateLikes(normalizedLikeCount, femaleRatio)}><Shuffle size={17} weight="bold" />按比例随机生成点赞</button>
      <div className="selected-likes">
        {selectedLikePeople.map((person) => <img key={person.id} src={person.avatar} alt={person.name} title={person.name} />)}
        {!selectedLikePeople.length && <span>尚未生成点赞头像</span>}
      </div>
      <div className="social-panel-heading comments-heading"><strong>评论与回复</strong><span>{comments.length} 条</span></div>
      {replyTo && <div className="reply-target">正在回复 {replyPerson?.name || "评论者"}<button onClick={() => setReplyTo(null)}><X size={13} /></button></div>}
      <div className="comment-compose">
        <div className="comment-person-selectors">
          <label>
            <span>女性评论者</span>
            <select value={femaleCommentPeople.some((person) => person.id === personId) ? personId : ""} onChange={(event) => { if (event.target.value) setPersonId(event.target.value); }} aria-label="选择女性评论者">
              <option value="">{femaleCommentPeople.length ? `女性 ${femaleCommentPeople.length} 人` : "暂无女性"}</option>
              {femaleCommentPeople.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </label>
          <label>
            <span>男性评论者</span>
            <select value={maleCommentPeople.some((person) => person.id === personId) ? personId : ""} onChange={(event) => { if (event.target.value) setPersonId(event.target.value); }} aria-label="选择男性评论者">
              <option value="">{maleCommentPeople.length ? `男性 ${maleCommentPeople.length} 人` : "暂无男性"}</option>
              {maleCommentPeople.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select>
          </label>
        </div>
        <textarea rows="3" placeholder="输入一条评论…" value={commentText} onChange={(event) => setCommentText(event.target.value)} />
        <button className={!personId ? "is-waiting" : ""} onClick={() => { if (!personId) return; if (commentText.trim()) { onAddComment(personId, commentText.trim(), replyTo); setCommentText(""); setReplyTo(null); setPersonId(""); } }}><PaperPlaneTilt size={16} weight="bold" />{personId ? "添加评论" : "先选择评论者"}</button>
      </div>
      <div className="comment-editor-list">
        {comments.map((comment) => {
          const person = uniqueEditorPeople.find((item) => item.id === comment.personId);
          return <div key={comment.id}><img src={person?.avatar} alt="" /><div><strong>{person?.name || "未知人物"}</strong><p>{comment.text}</p></div><button onClick={() => setReplyTo(comment.id)}>回复</button><button className="danger" onClick={() => onDeleteComment(comment.id)}><Trash size={14} /></button></div>;
        })}
      </div>
    </section>
  );
}



const DetailPreview = memo(function DetailPreview({ profile, post, people, theme, exportRef, onBack, onImageOpen, onReplaceImage }) {
  return <MomentsDetailPreview profile={profile} post={post} people={people} theme={theme} variant={simulatorAppManifest.adapters.preview} exportRef={exportRef} onBack={onBack} getImageSrc={(image) => displayImageSrc(image, true)} getImageFallbackSrc={(image) => image?.src || displayImageSrc(image, true)} getFullImageSrc={(image) => image?.src || displayImageSrc(image, true)} onImageOpen={onImageOpen} onReplaceImage={onReplaceImage} normalizeComments={normalizeCommentsForPost} formatPostTime={detailPostTime} formatCommentTime={detailCommentTime} />;
}, (previous, next) => previous.profile === next.profile && previous.post === next.post && previous.people === next.people && previous.theme === next.theme && previous.onImageOpen === next.onImageOpen && previous.onReplaceImage === next.onReplaceImage);


function SimulatorToolbar({
  activeTheme,
  onNew,
  newDisabled,
  onToggleTheme,
  onImport,
  importing,
  onProjectManagement,
  onSave,
  onUndo,
  undoDisabled,
  saveDisabled,
  saving,
  onDelivery,
  onDeliveryCopy,
  deliveryDisabled,
  busy = false,
  saveStatus = "saved",
}) {
  const saveLabel = saveStatus === "error" ? "重试保存" : saving ? "保存中…" : "保存项目";
  return (
    <div className="header-actions" aria-label="模拟器工具栏">
      <button onClick={onNew} disabled={newDisabled || busy} aria-label="新建"><Plus size={17} />新建</button>
      <button className="theme-switch" onClick={onToggleTheme} disabled={busy} aria-label={activeTheme === "light" ? "切换到黑色" : "切换到白色"}>
        {activeTheme === "light" ? <Moon size={17} /> : <Sun size={17} />}
        {activeTheme === "light" ? "切换到黑色" : "切换到白色"}
      </button>
      <button onClick={onImport} disabled={importing || busy} aria-label="加入到内容库" aria-busy={importing}><PaperPlaneTilt size={17} />加入到内容库</button>
      <button onClick={onProjectManagement} disabled={busy} aria-label="项目管理"><FolderOpen size={17} />项目管理</button>
      {onDelivery && <OriginalStatusToggle disabled={deliveryDisabled || busy} />}
      {onDeliveryCopy && <button type="button" onClick={onDeliveryCopy} disabled={deliveryDisabled || busy} data-testid="delivery-copy" aria-label="交付文案"><Copy size={17} />交付文案</button>}
      {onDelivery && <button type="button" onClick={() => onDelivery()} disabled={deliveryDisabled || busy} data-testid="delivery-export" aria-label="交付输出"><DownloadSimple size={17} />交付输出</button>}
      {onUndo && <button onClick={onUndo} disabled={undoDisabled || busy} aria-label="撤销上一步"><ArrowUUpLeft size={17} />撤销</button>}
      <button className={`primary ${saveStatus === "error" ? "save-error" : ""}`} onClick={onSave} disabled={saveDisabled || busy} aria-label={saveLabel} aria-busy={saving}><FloppyDisk size={17} />{saveLabel}</button>
    </div>
  );
}

const CANONICAL_CONTENT_TYPES = [
  { value: "ad", label: "广告" },
  { value: "work", label: "作品" },
  { value: "case", label: "案例" },
  { value: "share", label: "分享" },
];

const CANONICAL_SLOTS = [
  { value: "afternoon", label: "下午" },
  { value: "evening", label: "晚上" },
  { value: "late", label: "深夜" },
];

function canonicalMediaSource(media) {
  return typeof media === "string" ? media : media?.src || "";
}

function canonicalMediaId(media, index, assetId) {
  return stableMediaIdentity(media, index, assetId);
}

function canonicalMediaItems(asset) {
  return (asset.images || []).map((media, index) => ({
    ...(typeof media === "object" && media ? media : {}),
    id: canonicalMediaId(media, index, asset.assetId),
    src: canonicalMediaSource(media),
    name: typeof media === "object" ? media.name || `图片 ${index + 1}` : `图片 ${index + 1}`,
    canonicalRef: media,
    annotation: mediaAnnotationFor(asset.mediaAnnotations, media, index, asset.assetId),
  })).filter((media) => media.src);
}

async function canonicalMorrowRequest(path, payload = {}) {
  const response = await fetch(`/api/morrow/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "MORROW Library 服务不可用");
  return result;
}

function CanonicalMomentsApp({ canonicalAsset, onCanonicalChange }) {
  const imageViewer = useMomentsImageViewer({ onAnnotationChange: updateImageAnnotation });
  const [tagDraft, setTagDraft] = useState("");
  const [actionError, setActionError] = useState("");
  const [mediaBusy, setMediaBusy] = useState(false);
  const editorImageInputRef = useRef(null);
  const publishExportRef = useRef(null);
  const timelineExportRef = useRef(null);
  const sensors = useMomentsMediaSensors();
  const images = useMemo(() => canonicalMediaItems(canonicalAsset), [canonicalAsset]);
  const locked = Boolean(canonicalAsset.locked);
  const conflicted = canonicalAsset.syncStatus === "conflict";
  const syncFailed = canonicalAsset.syncStatus === "error" || canonicalAsset.syncStatus === "conflict" || Boolean(actionError);
  const syncLabel = syncFailed
    ? canonicalAsset.syncStatus === "conflict" ? "同步冲突" : "同步失败"
    : canonicalAsset.syncStatus === "saving" ? "正在同步" : "已同步";
  const draft = {
    id: canonicalAsset.postId,
    text: canonicalAsset.text || "",
    location: canonicalAsset.location || "",
    datetime: normalizeDateInput(canonicalAsset.date),
    visibility: canonicalAsset.visibility || "公开",
    images,
    layoutMode: "standard",
    social: { likeIds: [], comments: [] },
  };
  const profile = canonicalAsset.profile || initialProfile;
  const theme = canonicalAsset.theme === "dark" ? "dark" : "light";

  useEffect(() => {
    setActionError("");
    setTagDraft("");
  }, [canonicalAsset.assetId, canonicalAsset.postId]);

  async function applyPatch(patch, options = {}) {
    setActionError("");
    try {
      await onCanonicalChange?.(patch, options);
      return true;
    } catch (error) {
      setActionError(error?.message || "同步失败，更改已保留待重试");
      return false;
    }
  }

  async function importMedia(files, limit) {
    const selected = Array.from(files || []).filter(isMomentsImageFile).slice(0, Math.max(0, limit));
    if (!selected.length) throw new Error("请拖入图片文件");
    const imported = [];
    for (const file of selected) {
      const media = await readMomentsMediaFiles([file]);
      const result = await canonicalMorrowRequest("moments-media-import", { media });
      if (!result.media?.[0]) throw new Error("有图片未能完整导入 Library");
      imported.push(result.media[0]);
    }
    return imported;
  }

  async function addImages(files) {
    if (locked || mediaBusy) return;
    const remaining = 9 - images.length;
    if (remaining <= 0) return;
    setMediaBusy(true);
    setActionError("");
    try {
      const imported = await importMedia(files, remaining);
      await applyPatch({ images: [...(canonicalAsset.images || []), ...imported] }, { commit: true });
    } catch (error) {
      setActionError(error?.message || "图片导入失败");
    } finally {
      setMediaBusy(false);
    }
  }

  async function pickImages() {
    if (locked || mediaBusy || images.length >= 9) return;
    setMediaBusy(true);
    setActionError("");
    try {
      const result = await canonicalMorrowRequest("images-pick", { limit: 9 - images.length });
      const imported = Array.isArray(result.images) ? result.images.filter(Boolean) : [];
      if (imported.length) await applyPatch({ images: [...(canonicalAsset.images || []), ...imported] }, { commit: true });
    } catch (error) {
      setActionError(error?.message || "图片选择失败");
    } finally {
      setMediaBusy(false);
    }
  }

  async function replaceImage(index, files) {
    if (locked || mediaBusy || index < 0 || index >= images.length) return;
    setMediaBusy(true);
    setActionError("");
    try {
      const [replacement] = await importMedia(files, 1);
      const next = [...(canonicalAsset.images || [])];
      next[index] = replacement;
      await applyPatch({ images: next }, { commit: true });
    } catch (error) {
      setActionError(error?.message || "图片替换失败");
    } finally {
      setMediaBusy(false);
    }
  }

  function reorderImages(from, to) {
    if (locked) return;
    const reordered = reorderMomentsImages(images, from, to).map((media) => media.canonicalRef);
    void applyPatch({ images: reordered }, { commit: true });
  }

  function handlePreviewImageDrag({ active, over }) {
    if (locked || !over || active.id === over.id) return;
    const from = images.findIndex((image) => image.id === active.id);
    const to = images.findIndex((image) => image.id === over.id);
    if (from >= 0 && to >= 0) reorderImages(from, to);
  }

  function changeContentType(contentType) {
    const allowedTags = canonicalAsset.tagOptionsByType?.[contentType] || [];
    const tags = (canonicalAsset.tags || []).filter((tag) => allowedTags.includes(tag));
    void applyPatch({ contentType, tags }, { commit: true });
  }

  function toggleTag(tag) {
    const current = canonicalAsset.tags || [];
    const tags = current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag];
    void applyPatch({ tags }, { commit: true });
  }

  function updateImageAnnotation(image, index, recipe, options) {
    if (locked || conflicted || options?.assetId !== canonicalAsset.assetId) return;
    const mediaId = stableMediaIdentity(image, index, canonicalAsset.assetId);
    void applyPatch({ mediaAnnotations: patchMediaAnnotationMap(canonicalAsset.mediaAnnotations, mediaId, recipe, canonicalAsset.images || [], canonicalAsset.assetId) }, { commit: true });
  }

  function openCanonicalImage(image, index) {
    imageViewer.open(index, images, { editable: !locked && !conflicted, assetId: canonicalAsset.assetId });
  }

  function createTag() {
    const tag = tagDraft.trim();
    if (!tag) return;
    if (!(canonicalAsset.tags || []).includes(tag)) void applyPatch({ tags: [...(canonicalAsset.tags || []), tag] }, { commit: true });
    setTagDraft("");
  }

  return (
    <div className="app-shell desktop-shell canonical-moments-shell">
      <header className="app-header canonical-moments-header">
        <div className="canonical-moments-title"><strong>朋友圈</strong><span>正在编辑内容库唯一主记录</span></div>
        <div className={`canonical-sync-state is-${syncFailed ? "error" : canonicalAsset.syncStatus || "saved"}`} role={syncFailed ? "alert" : "status"}>
          <span>{syncLabel}</span>
          <small>{actionError || canonicalAsset.syncError || `revision ${canonicalAsset.revision}`}</small>
          {canonicalAsset.syncStatus === "error" && <button type="button" onClick={() => void canonicalAsset.onFlush?.()}>重试同步</button>}
        </div>
      </header>
      <SortableWorkspace
        config={simulatorWorkspaceLayout}
        className="workspace canonical-moments-workspace"
        sensorDistance={8}
        modules={{
          editor: <aside className="editor-panel">
            <div className="editor-scroll">
              <section className="form-section canonical-content-section">
                <div className="section-heading"><div><span>01</span><strong>内容库实时编辑</strong></div><p>{locked ? "已发布内容仅可调整分类与标签" : "不需要手动保存"}</p></div>
                <div className="canonical-meta-grid">
                  <fieldset className="canonical-schedule-fields" disabled={locked || conflicted}>
                    <MomentsDateField label="日期" value={draft.datetime} onChange={(date) => void applyPatch({ date }, { commit: true })} />
                    <MomentsSelectField label="时段" value={canonicalAsset.slot || "afternoon"} onChange={(slot) => void applyPatch({ slot }, { commit: true })} options={CANONICAL_SLOTS} />
                  </fieldset>
                  <fieldset className="canonical-type-field" disabled={conflicted}><MomentsSelectField label="内容类型" value={canonicalAsset.contentType || "share"} onChange={changeContentType} options={CANONICAL_CONTENT_TYPES} /></fieldset>
                </div>
                <MomentsContentEditor value={draft} variant={simulatorAppManifest.adapters.editor}
                  readOnly={locked || conflicted} mediaBusy={mediaBusy}
                  onSelectCaption={async (text) => {
                    if (locked || conflicted || !onCanonicalChange) return false;
                    return applyPatch({ text }, { commit: true });
                  }}
                  onChange={(patch) => void applyPatch(patch, { immediate: false })}
                  media={{ onAdd: addImages, onReplace: replaceImage, onPick: pickImages, onOpen: openCanonicalImage,
                    onReorder: reorderImages, onRemove: (index) => void applyPatch({ images: (canonicalAsset.images || []).filter((_, itemIndex) => itemIndex !== index) }, { commit: true }),
                    renderMedia: ({ item }) => <ThumbnailBackedImage image={item} alt={item.name || "已上传图片"} draggable="false" /> }} />
                <section className="canonical-tag-panel">
                  <header><span>内容标签</span><small>与内容库分类实时一致</small></header>
                  <div className="canonical-selected-tags">
                    {(canonicalAsset.tags || []).map((tag) => <button type="button" key={tag} disabled={conflicted} onClick={() => toggleTag(tag)}>{tag}<X size={11} /></button>)}
                    {!(canonicalAsset.tags || []).length && <span>未设置标签</span>}
                  </div>
                  <div className="canonical-tag-options">
                    {(canonicalAsset.tagOptionsByType?.[canonicalAsset.contentType] || []).filter((tag) => !(canonicalAsset.tags || []).includes(tag)).map((tag) => <button type="button" key={tag} disabled={conflicted} onClick={() => toggleTag(tag)}><Plus size={11} />{tag}</button>)}
                  </div>
                  <div className="canonical-tag-create"><input value={tagDraft} disabled={conflicted} onChange={(event) => setTagDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); createTag(); } }} placeholder="新建标签" /><button type="button" onClick={createTag} disabled={conflicted || !tagDraft.trim()}>添加</button></div>
                </section>
                {(actionError || canonicalAsset.syncError) && <p className="canonical-sync-error" role="alert">{actionError || canonicalAsset.syncError}</p>}
              </section>
            </div>
          </aside>,
          publish: <section className="preview-column publish-column">
            <div className="preview-heading"><div><span>发布页预览</span><small>{images.length} 张图片 · 自动同步</small></div></div>
          <div className="preview-stage fitted-preview-stage"><FittedPhonePreview><PhoneDeviceFrame><MomentsPublishPreview draft={draft} theme={theme} onPublish={() => {}} interactive={!locked && !conflicted} publishDisabled exportRef={publishExportRef} sensors={sensors} onImageDrag={handlePreviewImageDrag} onImageOpen={(_, index) => openCanonicalImage(images[index], index)} onTextChange={locked ? undefined : (text) => void applyPatch({ text }, { immediate: false })} onAddImages={locked ? undefined : addImages} onReplaceImage={locked ? undefined : (image, __, files) => replaceImage(images.findIndex((item) => item.id === image.id), files)} onPickImages={pickImages} getImageSrc={(image) => displayImageSrc(image, true)} getImageFallbackSrc={(image) => image?.src || displayImageSrc(image, true)} getFullImageSrc={(image) => image?.src || displayImageSrc(image, true)} /></PhoneDeviceFrame></FittedPhonePreview></div>
          </section>,
          timeline: <section className="preview-column timeline-column">
            <div className="preview-heading"><div><span>个人主页预览</span><small>当前 canonical asset</small></div></div>
            <div className="preview-stage timeline-stage fitted-preview-stage"><FittedPhonePreview><PhoneDeviceFrame><TimelinePreview profile={profile} posts={[draft]} theme={theme} exportRef={timelineExportRef} selectedId={draft.id} onOpenPost={() => {}} /></PhoneDeviceFrame></FittedPhonePreview></div>
          </section>,
        }}
      />
      {imageViewer.element}
    </div>
  );
}

function StandaloneCreationApp({ embedded = false, onCreateAsset, entryWorkspace = "chat", lockWorkspace = false }) {
  const [project, setProject] = useState(() => createProject());
  const peopleLibraryAdapter = useMemo(() => createSimulatorPeopleLibraryAdapter({ request: previewBridgeRequest }), []);
  const {
    people,
    busy: peopleLibraryBusy,
    sharedAvatarSource,
    refresh: refreshPeopleLibrary,
  } = usePeopleLibrary({
    adapter: peopleLibraryAdapter,
    initialPeople: DEMO_PEOPLE,
    loadOnMount: false,
    onNotify: notify,
    onDeletePerson: (personId) => {
      setProject((current) => ({
        ...current,
        posts: current.posts.map((post) => post.social ? {
          ...post,
          social: {
            ...post.social,
            likeIds: (post.social.likeIds || []).filter((id) => id !== personId),
            comments: (post.social.comments || []).filter((comment) => comment.personId !== personId),
          },
        } : post),
      }));
    },
  });
  const [chat, setChat] = useState(() => createDefaultChat());
  const [chatTheme, setChatTheme] = useState("light");
  const requestedWorkspace = entryWorkspace === "moments" ? "moments" : "chat";
  const [activeWorkspace, setActiveWorkspace] = useState(requestedWorkspace);
  const [managedProjectPath, setManagedProjectPath] = useState("");
  const [projectReadOnlySource, setProjectReadOnlySource] = useState(null);
  const [draft, setDraft] = useState(() => emptyDraft(initialProfile));
  const [activeSection, setActiveSection] = useState("content");
  const [previewMode, setPreviewMode] = useState("timeline");
  const [socialPostId, setSocialPostId] = useState(null);
  const [toast, setToast] = useState("");
  const [duplicateNotice, setDuplicateNotice] = useState(null);
  const [exporting, setExporting] = useState("");
  const [cropper, setCropper] = useState(null);
  const [cropBusy, setCropBusy] = useState(false);
  const imageViewer = useMomentsImageViewer({ onLivePhotoChange: updateLivePhoto });
  const [exportResult, setExportResult] = useState(null);
  const [deliveryProgress, setDeliveryProgress] = useState(null);
  const [deliveryCopyDialog, setDeliveryCopyDialog] = useState(null);
  const [deliveryResult, setDeliveryResult] = useState(null);
  const [deliverySnapshot, setDeliverySnapshot] = useState(null);
  const [deliveryCaptureDraft, setDeliveryCaptureDraft] = useState(null);
  const [deliveryRelinking, setDeliveryRelinking] = useState("");
  const [momentMediaBusy, setMomentMediaBusy] = useState(false);
  const [originalInspectionRevision, setOriginalInspectionRevision] = useState(0);
  const deliveryRunRef = useRef(null);
  const momentMediaImportsRef = useRef(0);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryProjects, setLibraryProjects] = useState([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [projectCategories, setProjectCategories] = useState([]);
  const [projectCategoryFilter, setProjectCategoryFilter] = useState("all");
  const [projectCategoryDialog, setProjectCategoryDialog] = useState(null);
  const [projectCategorySaving, setProjectCategorySaving] = useState(false);
  const [projectOrderSaving, setProjectOrderSaving] = useState(false);
  const [projectPinSavingId, setProjectPinSavingId] = useState("");
  const [openingProjectId, setOpeningProjectId] = useState("");
  const [copyProjectSource, setCopyProjectSource] = useState(null);
  const [copyProjectSaving, setCopyProjectSaving] = useState(false);
  const [postCopyMenu, setPostCopyMenu] = useState(null);
  const [postCopySource, setPostCopySource] = useState(null);
  const [postCopyTargets, setPostCopyTargets] = useState([]);
  const [postCopyLoading, setPostCopyLoading] = useState(false);
  const [postCopySaving, setPostCopySaving] = useState(false);
  const [postCopyError, setPostCopyError] = useState("");

  useEffect(() => {
    if (!postCopyMenu) return undefined;
    const close = () => setPostCopyMenu(null);
    const onKeyDown = (event) => { if (event.key === "Escape") close(); };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", close);
    window.addEventListener("pointerdown", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", close);
    };
  }, [postCopyMenu]);
  const [renameProjectSource, setRenameProjectSource] = useState(null);
  const [renameProjectSaving, setRenameProjectSaving] = useState(false);
  const [libraryDirectory, setLibraryDirectory] = useState("");
  const [batchProgress, setBatchProgress] = useState({ current: 0, total: 0 });
  const [dateReflowOpen, setDateReflowOpen] = useState(false);
  const [dateReflowFromSequence, setDateReflowFromSequence] = useState(1);
  const [dateReflowStartDate, setDateReflowStartDate] = useState("");
  const [dateReflowPattern, setDateReflowPattern] = useState("7-6");
  const [dateReflowCustomInterval, setDateReflowCustomInterval] = useState("7");
  const [peopleLibraryOpen, setPeopleLibraryOpen] = useState(false);
  const [chatArchiveOpen, setChatArchiveOpen] = useState(false);
  const [chatArchives, setChatArchives] = useState([]);
  const [chatArchivesLoading, setChatArchivesLoading] = useState(false);
  const [chatArchiveDirectory, setChatArchiveDirectory] = useState("");
  const [currentChatArchiveId, setCurrentChatArchiveId] = useState("");
  const [currentChatArchivePath, setCurrentChatArchivePath] = useState("");
  const [currentChatArchiveDirectory, setCurrentChatArchiveDirectory] = useState("");
  const [currentChatArchiveCreatedAt, setCurrentChatArchiveCreatedAt] = useState("");
  const [chatRecordStarted, setChatRecordStarted] = useState(false);
  const savedChatRef = useRef(null);
  const [chatSessionKey, setChatSessionKey] = useState(0);
  const [chatNewRecordPromptOpen, setChatNewRecordPromptOpen] = useState(false);
  const [savingChatArchive, setSavingChatArchive] = useState(false);
  const [savingProject, setSavingProject] = useState(false);
  const [projectSaveStatus, setProjectSaveStatus] = useState("saved");
  const [sendingToMorrow, setSendingToMorrow] = useState(false);
  const openInputRef = useRef(null);
  const editorImageInputRef = useRef(null);
  const publishExportRef = useRef(null);
  const timelineExportRef = useRef(null);
  const detailExportRef = useRef(null);
  const chatExportRef = useRef(null);
  const publishCaptureRef = useRef(null);
  const timelineCaptureRef = useRef(null);
  const detailCaptureRef = useRef(null);
  const chatCaptureRef = useRef(null);
  const chatPrivacyExportRef = useRef(null);
  const browserProjectDirectoryRef = useRef(null);
  const projectReadOnlyBaselineRef = useRef("");
  const managedProjectSaveGuardRef = useRef(null);
  const projectSaveBaseRef = useRef(projectSnapshotWithDraft(project, null));
  const projectSaveErrorRef = useRef("");
  const momentsSavedBaselineRef = useRef(projectFingerprint(project));
  const projectSaveQueueRef = useRef(Promise.resolve());
  const projectSaveInFlightRef = useRef(null);
  const projectSaveNeedsFlushRef = useRef(false);
  const projectSavePendingSilentRef = useRef(true);
  const projectAutoSaveTimerRef = useRef(null);
  const projectHistoryRef = useRef({ ready: false, previous: null, entries: [] });
  const suppressProjectHistoryRef = useRef(0);
  const latestProjectStateRef = useRef({ project, draft });
  latestProjectStateRef.current = { project, draft, managedProjectPath, projectReadOnlySource };
  const duplicateFeedbackRef = useRef({ scope: 0, draftSession: 0, textTimer: null, hideTimer: null });
  const latestSaveProjectRef = useRef(null);
  const sensors = useMomentsMediaSensors();

  useEffect(() => () => {
    window.clearTimeout(duplicateFeedbackRef.current.textTimer);
    window.clearTimeout(duplicateFeedbackRef.current.hideTimer);
  }, []);

  useEffect(() => {
    // Block user navigation/edits during a capture transaction without adding
    // an overlay that would contaminate the native screenshot pixels.
    const freezeDuringDelivery = (event) => {
      if (!deliveryRunRef.current) return;
      const path = event.composedPath();
      if (!path.some((node) => node?.classList?.contains("app-shell")) || path.some((node) => node?.hasAttribute?.("data-delivery-control"))) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const types = ["pointerdown", "click", "dblclick", "contextmenu", "keydown", "drop", "wheel", "touchmove"];
    types.forEach((type) => window.addEventListener(type, freezeDuringDelivery, { capture: true, passive: false }));
    return () => {
      types.forEach((type) => window.removeEventListener(type, freezeDuringDelivery, true));
      const run = deliveryRunRef.current;
      if (run) {
        run.canceled = true;
        run.unmounted = true;
        void window.desktop?.deliveryCopy?.({ action: "cancel", projectId: run.projectId }).catch(() => {});
        if (run.sessionId && !run.committing) void window.desktop?.deliveryAbort?.({ sessionId: run.sessionId }).catch(() => {});
        else if (!run.sessionId && run.beginRequestId) void window.desktop?.deliveryCancelBegin?.({ requestId: run.beginRequestId }).catch(() => {});
      }
    };
  }, []);

  useEffect(() => {
    setActiveWorkspace(requestedWorkspace);
  }, [requestedWorkspace]);

  useEffect(() => {
    const current = { project, draft, socialPostId, previewMode, activeSection };
    const history = projectHistoryRef.current;
    if (!history.ready) {
      history.ready = true;
      history.previous = current;
      return;
    }
    if (suppressProjectHistoryRef.current > 0) {
      suppressProjectHistoryRef.current -= 1;
      history.previous = current;
      return;
    }
    const previous = history.previous;
    if (previous
      && previous.project === project
      && previous.draft === draft
      && previous.socialPostId === socialPostId
      && previous.previewMode === previewMode
      && previous.activeSection === activeSection) return;
    if (previous) {
      history.entries.push(previous);
      if (history.entries.length > 50) history.entries.shift();
    }
    history.previous = current;
  }, [project, draft, socialPostId, previewMode, activeSection]);

  function undoLastMomentsChange() {
    const history = projectHistoryRef.current;
    const previous = history.entries.pop();
    if (!previous) return;
    imageViewer.close();
    resetDuplicateFeedback({ projectScope: true });
    suppressProjectHistoryRef.current += 1;
    setProject(previous.project);
    setDraft(previous.draft);
    setSocialPostId(previous.socialPostId);
    setPreviewMode(previous.previewMode);
    setActiveSection(previous.activeSection);
    notify("已撤销上一步操作");
  }

  useEffect(() => {
    const handleUndoShortcut = (event) => {
      if (event.composedPath().some((node) => node?.classList?.contains("delivery-copy-dialog"))) return;
      if (activeWorkspace !== "moments" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.key.toLowerCase() !== "z") return;
      event.preventDefault();
      undoLastMomentsChange();
    };
    window.addEventListener("keydown", handleUndoShortcut);
    return () => window.removeEventListener("keydown", handleUndoShortcut);
  }, [activeWorkspace]);

  const profile = project.profile;
  const activeIndex = useMemo(() => project.posts.findIndex((post) => post.id === draft.id), [project.posts, draft.id]);
  const activeExportItem = useMemo(() => buildMomentsExportItems(project.posts).find((item) => item.post.id === draft.id) || null, [project.posts, draft.id]);
  const socialPost = useMemo(() => project.posts.find((post) => post.id === socialPostId) || null, [project.posts, socialPostId]);
  const sortedProjectPosts = useMemo(() => sortMomentsPosts(project.posts), [project.posts]);
  const previewProject = deliverySnapshot || project;
  const publishPreviewDraft = deliveryCaptureDraft || draft;
  const timelinePreviewMode = deliverySnapshot ? "timeline" : previewMode;
  const timelinePreviewPosts = useMemo(() => deliverySnapshot ? sortMomentsPosts(deliverySnapshot.posts) : sortedProjectPosts, [deliverySnapshot, sortedProjectPosts]);
  const updateChat = (nextChat) => {
    setChat(normalizeChat(nextChat));
    setChatRecordStarted(true);
  };
  const activeTheme = activeWorkspace === "chat" ? chatTheme : project.theme;

  useEffect(() => {
    if (projectReadOnlySource?.kind === "legacy-inline-assets") return undefined;
    const activePost = project.posts.find((post) => post.id === draft.id);
    const missingImages = (activePost?.images || []).filter((image) => image.src && !hasUsableThumbnail(image));
    if (!missingImages.length) return undefined;
    let cancelled = false;
    const hydrate = async () => {
      const thumbnails = new Map();
      for (const image of missingImages) {
        if (cancelled) return;
        const thumbnail = await createImageThumbnail(image.src);
        if (thumbnail) thumbnails.set(image.id, thumbnail);
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      }
      if (cancelled) return;
      if (!thumbnails.size) return;
      suppressProjectHistoryRef.current += 1;
      setProject((current) => current.projectId !== project.projectId ? current : ({
        ...current,
        posts: current.posts.map((post) => ({
          ...post,
          images: post.images.map((image) => thumbnails.has(image.id) ? { ...image, thumbSrc: thumbnails.get(image.id), thumbVersion: IMAGE_THUMBNAIL_VERSION } : image),
        })),
      }));
      setDraft((current) => ({
        ...current,
        images: current.images.map((image) => thumbnails.has(image.id) ? { ...image, thumbSrc: thumbnails.get(image.id), thumbVersion: IMAGE_THUMBNAIL_VERSION } : image),
      }));
    };
    hydrate();
    return () => { cancelled = true; };
  }, [project.projectId, project.posts, projectReadOnlySource, draft.id]);

  useEffect(() => {
    if (window.desktop || !window.indexedDB) return;
    readDirectoryHandle("project").catch(() => null).then((projectHandle) => {
      if (projectHandle) browserProjectDirectoryRef.current = projectHandle;
    });
  }, []);

  function notify(message) {
    setToast(message);
    window.clearTimeout(notify.timer);
    notify.timer = window.setTimeout(() => setToast(""), 2600);
  }

  function resetDuplicateFeedback({ projectScope = false } = {}) {
    const feedback = duplicateFeedbackRef.current;
    if (projectScope) feedback.scope += 1;
    feedback.draftSession += 1;
    window.clearTimeout(feedback.textTimer);
    window.clearTimeout(feedback.hideTimer);
    setDuplicateNotice(null);
  }

  function duplicateContext() {
    return {
      scope: duplicateFeedbackRef.current.scope,
      draftSession: duplicateFeedbackRef.current.draftSession,
      projectId: latestProjectStateRef.current.project.projectId,
    };
  }

  function isDuplicateContextCurrent(context, requireDraft = false) {
    return context.scope === duplicateFeedbackRef.current.scope
      && context.projectId === latestProjectStateRef.current.project.projectId
      && (!requireDraft || context.draftSession === duplicateFeedbackRef.current.draftSession);
  }

  function updateUserDraft(patch, { checkText = true } = {}) {
    if (deliveryRunRef.current) return;
    const latest = latestProjectStateRef.current;
    const previous = latest.draft;
    const next = { ...previous, ...patch };
    latestProjectStateRef.current = { ...latest, draft: next };
    setDraft(next);
    if (checkText && Object.hasOwn(patch, "text") && previous.text !== next.text) {
      scheduleDuplicateTextCheck(previous.text, next.text);
    }
    return next;
  }

  function scheduleDuplicateTextCheck(previousText, text) {
    const context = duplicateContext();
    window.clearTimeout(duplicateFeedbackRef.current.textTimer);
    duplicateFeedbackRef.current.textTimer = window.setTimeout(() => {
      if (!isDuplicateContextCurrent(context, true)) return;
      const latest = latestProjectStateRef.current;
      if (latest.draft.text !== text) return;
      reportDuplicateContent(latest.project.posts, latest.draft, { previousPost: { ...latest.draft, text: previousText }, text: true, context });
    }, 500);
  }

  function reportDuplicateContent(posts, candidatePost, { previousPost = null, text = false, images = false, context = duplicateContext(), projectName = "" } = {}) {
    if (!isDuplicateContextCurrent(context) || deliveryRunRef.current) return;
    let duplicates;
    try {
      duplicates = findMomentsDuplicates({ posts, candidatePost, previousPost, checkText: text, checkImages: images });
    } catch (error) {
      // Duplicate feedback is advisory and must never reject the user's edit,
      // an already successful save, or a successful cross-project copy.
      console.warn("[MORROW moments] duplicate feedback unavailable", error);
      return;
    }
    const groups = (matches, includeImageNumber = false) => [...new Set(matches.map((match) => {
      const group = match.groupNumber ? `第${match.groupNumber}组` : "本组";
      return includeImageNumber && match.groupImageNumber ? `${group}第${match.groupImageNumber}张` : group;
    }))].join("、");
    const messages = [];
    if (duplicates.textMatches.length) messages.push(`这条配文已在${groups(duplicates.textMatches)}使用过`);
    for (const duplicate of duplicates.imageMatches) {
      messages.push(`第${duplicate.imageIndex + 1}张照片已在${groups(duplicate.matches, true)}使用过`);
    }
    if (!messages.length) return;
    window.clearTimeout(duplicateFeedbackRef.current.hideTimer);
    setDuplicateNotice({ messages, projectName });
    duplicateFeedbackRef.current.hideTimer = window.setTimeout(() => setDuplicateNotice(null), 6000);
  }

  function updateProfile(key, value) {
    setProject((current) => ({ ...current, profile: { ...current.profile, [key]: value } }));
  }

  function selectPost(postOrId, section = "content") {
    const post = typeof postOrId === "string"
      ? project.posts.find((item) => item.id === postOrId)
      : postOrId;
    if (!post) return;
    resetDuplicateFeedback();
    setDraft({ ...post, images: [...post.images] });
    setSocialPostId(post.id);
    setPreviewMode("detail");
    setActiveSection(section);
  }

  function openPostDetail(postId, editSocial = false) {
    selectPost(postId, editSocial ? "social" : "content");
  }

  function updatePostSocial(postId, updater) {
    setProject((current) => ({
      ...current,
      posts: current.posts.map((post) => {
        if (post.id !== postId) return post;
        const social = updater(post.social || { likeIds: [], comments: [] });
        return { ...post, social: { ...social, likeIds: normalizeLikeIds(social.likeIds || [], people) } };
      }),
    }));
  }

  function shuffle(items) {
    const result = [...items];
    for (let index = result.length - 1; index > 0; index -= 1) {
      const target = Math.floor(Math.random() * (index + 1));
      [result[index], result[target]] = [result[target], result[index]];
    }
    return result;
  }

  function generateLikes(total, femaleRatio) {
    const availablePeople = uniquePeopleByAvatar(uniquePeople(people));
    const femaleNeeded = Math.round(total * femaleRatio / 100);
    const maleNeeded = total - femaleNeeded;
    const femalePool = availablePeople.filter((person) => person.gender === "female");
    const malePool = availablePeople.filter((person) => person.gender === "male");
    if (femaleNeeded > femalePool.length || maleNeeded > malePool.length) {
      notify(`人物不足：需要女性 ${femaleNeeded} 位、男性 ${maleNeeded} 位`);
      return;
    }
    const likeIds = uniqueIds(shuffle([
      ...shuffle(femalePool).slice(0, femaleNeeded),
      ...shuffle(malePool).slice(0, maleNeeded),
    ]).map((person) => person.id));
    updatePostSocial(socialPostId, (social) => ({ ...social, likeIds }));
    notify(`已生成 ${likeIds.length} 个点赞`);
  }

  function addComment(personId, text, replyTo) {
    const post = project.posts.find((item) => item.id === socialPostId);
    const existingComments = post?.social?.comments || [];
    const datetime = nextCommentDatetime(post?.datetime || todayForInput(), existingComments, replyTo);
    updatePostSocial(socialPostId, (social) => ({
      ...social,
      comments: normalizeCommentsForPost([
        ...(social.comments || []),
        { id: crypto.randomUUID(), personId, text, replyTo: replyTo || null, datetime },
      ], post?.datetime || todayForInput()),
    }));
  }

  function deleteComment(commentId) {
    updatePostSocial(socialPostId, (social) => ({
      ...social,
      comments: (social.comments || []).filter((comment) => comment.id !== commentId).map((comment) => comment.replyTo === commentId ? { ...comment, replyTo: null } : comment),
    }));
  }

  async function uploadProfileImage(key, files) {
    if (!files?.length) return;
    try {
      const source = await readProfileImage(files);
      if (source?.src) {
        const { src, thumbSrc, ...sourceMeta } = source;
        setCropper({ key, src: source.src, sourceMeta, x: 50, y: 50, zoom: 1 });
      }
    } catch (error) { notify(error?.message || "图片导入失败"); }
  }

  function recropProfileImage(key) {
    const src = profile[`${key}Original`] || profile[key];
    const sourceMeta = profile[`${key}OriginalSource`] && typeof profile[`${key}OriginalSource`] === "object"
      ? profile[`${key}OriginalSource`]
      : { sourcePath: "", sourceName: "" };
    if (src) setCropper({ key, src, sourceMeta, x: 50, y: 50, zoom: 1 });
  }

  async function confirmCrop() {
    setCropBusy(true);
    try {
      const cropped = await cropProfileImage(cropper);
      setProject((current) => ({
        ...current,
        profile: {
          ...current.profile,
          [cropper.key]: cropped,
          [`${cropper.key}Original`]: cropper.src,
          [`${cropper.key}OriginalSource`]: cropper.sourceMeta || null,
        },
      }));
      notify(cropper.key === "avatar" ? "头像裁切已应用" : "背景图裁切已应用");
      setCropper(null);
    } catch {
      notify("图片裁切失败，请更换图片重试");
    } finally {
      setCropBusy(false);
    }
  }

  async function addDraftImages(files) {
    if (deliveryRunRef.current) return;
    if (!files?.length) return;
    const imageFiles = Array.from(files).filter(isMomentsImageFile);
    if (!imageFiles.length) return notify("请拖入图片文件");
    const isSeries = draft.layoutMode === "single-series";
    const remaining = (isSeries ? 1 : 9) - draft.images.length;
    if (remaining <= 0) return notify("每条朋友圈最多 9 张图片");
    const context = duplicateContext();
    await runMomentMediaImport(async () => {
      const incoming = await readImages(imageFiles.slice(0, remaining));
      if (!isDuplicateContextCurrent(context, true)) return;
      appendUserDraftImages(incoming, context);
      if (isSeries && imageFiles.length > remaining) notify("连续单图排版每次只添加 1 张图片");
      else if (imageFiles.length > remaining) notify(`本次已添加 ${remaining} 张，每条朋友圈最多 9 张图片`);
    });
  }

  function appendUserDraftImages(incoming, context) {
    const current = latestProjectStateRef.current.draft;
    const limit = current.layoutMode === "single-series" ? 1 : 9;
    const added = incoming.slice(0, Math.max(0, limit - current.images.length));
    if (!added.length) return;
    const next = updateUserDraft({ images: [...current.images, ...added] });
    if (!next) return;
    reportDuplicateContent(latestProjectStateRef.current.project.posts, next, { previousPost: current, images: true, context });
  }

  async function runMomentMediaImport(task) {
    if (deliveryRunRef.current) return;
    momentMediaImportsRef.current += 1;
    setMomentMediaBusy(true);
    try {
      const result = await task();
      // Re-importing the exact same original can restore a missing archive
      // without changing any source identity fields. Recheck after disk I/O.
      setOriginalInspectionRevision((value) => value + 1);
      return result;
    }
    catch (error) { notify(`原图导入失败：${error?.message || "请重试"}`); }
    finally {
      momentMediaImportsRef.current -= 1;
      setMomentMediaBusy(momentMediaImportsRef.current > 0);
    }
  }

  function updateLivePhoto(target, enabled, { postId }) {
    if (deliveryRunRef.current || exporting || !target.id) return false;
    const latest = latestProjectStateRef.current;
    // New drafts can receive an id from autosave while the lightbox is open.
    // Match the image within this post only, even when other posts share its source.
    const id = postId || latest.draft.id;
    const editingDraft = !postId || latest.draft.id === postId;
    const update = (post) => {
      const index = post.images.findIndex((image) => image.id === target.id && isLivePhotoMedia(image));
      if (index < 0) return post;
      const images = post.images.slice();
      images[index] = { ...images[index], livePhotoEnabled: enabled };
      return { ...post, images };
    };
    const draft = editingDraft ? update(latest.draft) : latest.draft;
    const saved = id && latest.project.posts.find((post) => post.id === id);
    const updated = saved && update(saved);
    if (editingDraft ? draft === latest.draft : !updated || updated === saved) {
      imageViewer.close();
      notify("照片已变更，请重新打开大图。");
      return false;
    }
    const project = updated && updated !== saved
      ? { ...latest.project, posts: latest.project.posts.map((post) => post === saved ? updated : post) }
      : latest.project;
    latestProjectStateRef.current = { ...latest, project, draft };
    setProject(project);
    setDraft(draft);
    return true;
  }

  async function replaceDraftImage(imageId, files) {
    if (deliveryRunRef.current) return;
    const imageFiles = Array.from(files || []).filter(isMomentsImageFile);
    if (!imageFiles.length) return notify("请拖入图片文件");
    const context = duplicateContext();
    try {
      const [replacement] = await runMomentMediaImport(() => readImages([imageFiles[0]])) || [];
      if (!replacement || !isDuplicateContextCurrent(context, true)) return;
      const current = latestProjectStateRef.current.draft;
      const targetIndex = current.images.findIndex((image) => image.id === imageId);
      if (targetIndex < 0) return;
      const next = updateUserDraft({ images: replaceMomentsImage(current.images, targetIndex, replacement) });
      if (next) reportDuplicateContent(latestProjectStateRef.current.project.posts, next, { previousPost: current, images: true, context });
      if (Array.from(files || []).length > 1) notify("已替换目标图片；一次只替换一张，其余文件未处理");
    } catch (error) {
      console.error(error);
      notify("图片替换失败，请更换图片重试");
    }
  }

  async function replaceSavedPostImage(postId, index, files) {
    if (deliveryRunRef.current) return;
    const imageFiles = Array.from(files || []).filter(isMomentsImageFile);
    if (!imageFiles.length) return notify("请拖入图片文件");
    const context = duplicateContext();
    try {
      const [replacement] = await runMomentMediaImport(() => readImages([imageFiles[0]])) || [];
      if (!replacement || !isDuplicateContextCurrent(context)) return;
      const latest = latestProjectStateRef.current;
      const post = latest.draft.id === postId ? latest.draft : latest.project.posts.find((item) => item.id === postId);
      if (!post?.images[index]) return;
      const nextPost = { ...post, images: replaceMomentsImage(post.images, index, replacement) };
      const nextProject = { ...latest.project, posts: latest.project.posts.map((item) => item.id === postId ? nextPost : item) };
      const nextDraft = latest.draft.id === postId ? nextPost : latest.draft;
      latestProjectStateRef.current = { ...latest, project: nextProject, draft: nextDraft };
      setProject(nextProject);
      if (nextDraft !== latest.draft) setDraft(nextDraft);
      reportDuplicateContent(nextProject.posts, nextPost, { previousPost: post, images: true, context });
      if (Array.from(files || []).length > 1) notify("已替换目标图片；一次只替换一张，其余文件未处理");
    } catch (error) {
      console.error(error);
      notify("图片替换失败，请更换图片重试");
    }
  }

  async function pickDraftImages() {
    if (deliveryRunRef.current) return;
    if (!window.desktop?.pickPostImages) {
      editorImageInputRef.current?.click();
      return;
    }
    const isSeries = draft.layoutMode === "single-series";
    const remaining = (isSeries ? 1 : 9) - draft.images.length;
    if (remaining <= 0) return notify("每条朋友圈最多 9 张图片");
    const context = duplicateContext();
    try {
      const selected = await runMomentMediaImport(() => window.desktop.pickPostImages({ multiple: !isSeries, limit: remaining, requestedAt: Date.now() }));
      if (!Array.isArray(selected) || !selected.length || !isDuplicateContextCurrent(context, true)) return;
      const incoming = selected.map((image) => ({
        ...image,
        id: image.id || crypto.randomUUID(),
        assetId: image.assetId,
        hash: image.hash,
        src: image.src,
        thumbSrc: image.thumbSrc || image.src,
        thumbVersion: image.thumbVersion || IMAGE_THUMBNAIL_VERSION,
        name: image.name || "已选择图片",
      })).filter((image) => image.src);
      appendUserDraftImages(incoming, context);
    } catch (error) {
      console.error(error);
      notify(error?.message || "图片选择失败");
    }
  }

  function handleImageDrag({ active, over }) {
    if (!over || active.id === over.id) return;
    setDraft((current) => {
      const from = current.images.findIndex((image) => image.id === active.id);
      const to = current.images.findIndex((image) => image.id === over.id);
      return { ...current, images: reorderMomentsImages(current.images, from, to) };
    });
  }

  function handlePostDrag({ active, over }) {
    if (!over || active.id === over.id) return;
    const overPost = project.posts.find((post) => post.id === over.id);
    if (!overPost) return;
    const previewPosts = moveMomentPost(project.posts, active.id, over.id);
    const movedPost = previewPosts.find((post) => post.id === active.id);
    setProject((current) => ({ ...current, posts: moveMomentPost(current.posts, active.id, over.id) }));
    if (draft.id === active.id && movedPost) {
      setDraft((currentDraft) => ({ ...currentDraft, datetime: movedPost.datetime, manualOrder: movedPost.manualOrder }));
    }
    notify("已按手动顺序调整，发布日期已同步到目标位置");
  }

  function openDateReflow() {
    const ordered = sortMomentsPosts(project.posts);
    const bottom = ordered.at(-1);
    setDateReflowFromSequence(1);
    setDateReflowStartDate(bottom?.datetime || todayForInput());
    setDateReflowPattern("7-6");
    setDateReflowCustomInterval("7");
    setDateReflowOpen(true);
  }

  function changeDateReflowStart(sequence) {
    const nextSequence = Number(sequence) || 1;
    const ordered = sortMomentsPosts(project.posts);
    const target = ordered.at(-nextSequence);
    setDateReflowFromSequence(nextSequence);
    if (target?.datetime) setDateReflowStartDate(target.datetime);
  }

  function applyDateReflow() {
    const customInterval = Number(dateReflowCustomInterval);
    if (dateReflowPattern === "custom" && (!Number.isInteger(customInterval) || customInterval < 1 || customInterval > 365)) {
      return notify("自定义间隔请输入1到365之间的整数天数");
    }
    const pattern = dateReflowPattern === "7" ? [7] : dateReflowPattern === "6" ? [6] : dateReflowPattern === "custom" ? [customInterval] : [7, 6];
    const nextPosts = reflowMomentsDatesFromSequence(project.posts, {
      fromSequence: dateReflowFromSequence,
      startDate: dateReflowStartDate,
      pattern,
      preserveManual: false,
    });
    setProject((current) => ({ ...current, posts: reflowMomentsDatesFromSequence(current.posts, { fromSequence: dateReflowFromSequence, startDate: dateReflowStartDate, pattern, preserveManual: false }) }));
    if (draft.id) {
      const updatedDraft = nextPosts.find((post) => post.id === draft.id);
      if (updatedDraft) setDraft((current) => ({ ...current, ...updatedDraft, images: [...updatedDraft.images] }));
    }
    setDateReflowOpen(false);
    notify(`已从第${dateReflowFromSequence}条开始按${dateReflowPattern === "7-6" ? "7/6" : dateReflowPattern === "custom" ? customInterval : dateReflowPattern}天重排`);
  }

  function newPost() {
    resetDuplicateFeedback();
    const latestPost = sortMomentsPosts(project.posts)[0];
    const baseDate = draft.id ? draft.datetime : latestPost?.datetime;
    const nextDate = baseDate ? addMomentsDays(baseDate, 7) : todayForInput();
    setDraft(emptyDraft(profile, nextDate, project.singleSeriesMode ? "single-series" : "standard"));
    setSocialPostId(null);
    setPreviewMode("timeline");
    setActiveSection("content");
  }

  function requestNewPost() {
    const sourceDraft = draft.id ? project.posts.find((post) => post.id === draft.id) : null;
    const changed = sourceDraft
      ? JSON.stringify(draft) !== JSON.stringify({ ...sourceDraft, images: [...sourceDraft.images] })
      : Boolean(draft.text.trim() || draft.location.trim() || draft.images.length);
    if (changed) void queueProjectSave({ silent: true });
    newPost();
  }

  function editPost(post) {
    selectPost(post, "content");
  }

  function updateDraftDate(datetime) {
    const normalized = normalizeDateInput(datetime);
    setDraft((current) => ({ ...current, datetime: normalized, manualDateLocked: true }));
    if (!draft.id) return;
    setProject((current) => {
      const updated = current.posts.map((post) => post.id === draft.id
        ? { ...post, datetime: normalized, manualDateLocked: true }
        : post);
      return { ...current, posts: reflowMomentsDatesAfter(updated, draft.id) };
    });
  }

  function publishDraft() {
    const [validationError] = validateMomentsContent(draft, simulatorAppManifest.adapters.editor);
    if (validationError) return notify(validationError === "连续单图排版不能配文" ? "连续单图排版不能配文，请删除配文或关闭开关" : validationError);
    const existingPost = draft.id ? project.posts.find((item) => item.id === draft.id) : null;
    const post = { ...draft, datetime: normalizeDateInput(draft.datetime), id: draft.id || crypto.randomUUID(), social: existingPost?.social || { likeIds: [], comments: [] } };
    const previewPosts = post.manualDateLocked
      ? reflowMomentsDatesAfter(upsertMomentPost(project.posts, post), post.id)
      : upsertMomentPost(project.posts, post);
    const savedPost = previewPosts.find((item) => item.id === post.id) || post;
    setProject((current) => ({
      ...current,
      posts: post.manualDateLocked
        ? reflowMomentsDatesAfter(upsertMomentPost(current.posts, post), post.id)
        : upsertMomentPost(current.posts, post),
    }));
    setDraft({ ...savedPost, images: [...savedPost.images] });
    setSocialPostId(post.id);
    setPreviewMode("detail");
    setActiveSection("content");
    notify(draft.id ? "朋友圈已更新" : "已发布到模拟主页");
  }

  function updateSingleSeriesMode(enabled) {
    setProject((current) => ({ ...current, singleSeriesMode: enabled }));
    if (!draft.id) setDraft((current) => ({ ...current, layoutMode: enabled ? "single-series" : "standard" }));
    notify(enabled ? "已开启连续单图排版" : "已恢复基础发布排版");
  }

  function deletePost(id) {
    setProject((current) => ({ ...current, posts: current.posts.filter((post) => post.id !== id) }));
    if (draft.id === id) newPost();
    if (socialPostId === id) { setSocialPostId(null); setPreviewMode("timeline"); setActiveSection("content"); }
    notify("已删除这条朋友圈");
  }

  async function saveProject({ silent = false } = {}) {
    const { project, draft, managedProjectPath, projectReadOnlySource } = latestProjectStateRef.current;
    const report = (message, force = false) => {
      if (!silent || force) notify(message);
    };
    const draftHasContent = Boolean(String(draft?.text || "").trim() || String(draft?.location || "").trim() || draft?.images?.length);
    // Allocate the new post identity before building the save snapshot so the
    // renderer can reconcile the reread result back into the active editor.
    const draftForSave = draftHasContent && !draft.id
      ? { ...draft, id: crypto.randomUUID() }
      : draft;
    if (draftForSave !== draft) {
      latestProjectStateRef.current = { ...latestProjectStateRef.current, draft: draftForSave };
      setDraft((current) => current === draft ? draftForSave : current);
    }
    const snapshot = projectSnapshotWithDraft(project, draftForSave);
    const snapshotFingerprint = projectFingerprint(snapshot);
    if (snapshotFingerprint === momentsSavedBaselineRef.current) {
      setProjectSaveStatus("saved");
      projectSaveErrorRef.current = "";
      return true;
    }
    const savedDraftId = draftForSave?.id || "";
    const legacyProjectUnchanged = projectReadOnlySource
      && projectReadOnlyBaselineRef.current === projectFingerprint(snapshot);
    if (legacyProjectUnchanged) {
      momentsSavedBaselineRef.current = projectFingerprint(snapshot);
      setProjectSaveStatus("saved");
      report("旧项目尚未修改，不会重写原始文件。");
      return true;
    }
    const personName = snapshot.projectName || snapshot.profile.nickname;
    const name = `${safeName(personName)}-朋友圈搭建方案.json`;
    const payload = {
      ...momentsProjectPayload(snapshot),
      ...(projectReadOnlySource ? { __morrowLegacyUpgrade: projectReadOnlySource } : {}),
    };
    const expectedHash = managedProjectSaveGuardRef.current?.expectedHash || "";
    if (window.desktop?.saveManagedProject) {
      try {
        payload.expectedHash = expectedHash;
        const result = await window.desktop.saveManagedProject(payload, managedProjectPath, projectSaveBaseRef.current);
        if (!result?.project || !String(result.filePath || "").trim()) {
          throw new Error("保存后未能重读项目快照或文件路径");
        }
        setManagedProjectPath(result.filePath);
        latestProjectStateRef.current = { ...latestProjectStateRef.current, managedProjectPath: result.filePath };
        if (result.saveGuard) managedProjectSaveGuardRef.current = result.saveGuard;
        const saved = migrateProject(result.project);
        const currentSnapshot = projectSnapshotWithDraft(latestProjectStateRef.current.project, latestProjectStateRef.current.draft);
        const savedFingerprint = projectFingerprint(saved);
        if (projectFingerprint(currentSnapshot) === snapshotFingerprint) {
          const savedDraft = saved.posts.find((post) => post.id === (latestProjectStateRef.current.draft.id || savedDraftId));
          latestProjectStateRef.current = { ...latestProjectStateRef.current, project: saved, draft: savedDraft ? { ...savedDraft, images: [...savedDraft.images] } : latestProjectStateRef.current.draft };
          suppressProjectHistoryRef.current += 1;
          setProject(saved);
          setDraft((current) => {
            const savedPost = saved.posts.find((post) => post.id === (current.id || savedDraftId));
            return savedPost ? { ...savedPost, images: [...savedPost.images] } : current;
          });
        }
        momentsSavedBaselineRef.current = savedFingerprint;
        projectSaveBaseRef.current = JSON.parse(JSON.stringify(saved));
        projectSaveErrorRef.current = "";
        setProjectSaveStatus("saved");
        if (result.legacyProjectUpgraded) {
          projectReadOnlyBaselineRef.current = "";
          setProjectReadOnlySource(null);
          report("项目已升级保存，原始内嵌图片版本已保留备份");
        } else report("项目已保存到项目管理文件夹");
      } catch (error) {
        setProjectSaveStatus("error");
        projectSaveErrorRef.current = error?.message || "项目保存失败，请重试";
        report(`保存失败：${projectSaveErrorRef.current}`, true);
        return false;
      }
      return true;
    }
    const directory = browserProjectDirectoryRef.current;
    if (!directory) {
      try {
        const result = await previewBridgeRequest("save-project", { method: "POST", body: JSON.stringify({ project: payload, baseProject: projectSaveBaseRef.current, filePath: managedProjectPath, expectedHash }) });
        if (!result?.project || !String(result.filePath || "").trim()) {
          throw new Error("保存后未能重读项目快照或文件路径");
        }
        setManagedProjectPath(result.filePath);
        latestProjectStateRef.current = { ...latestProjectStateRef.current, managedProjectPath: result.filePath };
        if (result?.saveGuard) managedProjectSaveGuardRef.current = result.saveGuard;
        const saved = result?.project ? migrateProject(result.project) : snapshot;
        const currentSnapshot = projectSnapshotWithDraft(latestProjectStateRef.current.project, latestProjectStateRef.current.draft);
        const savedFingerprint = projectFingerprint(saved);
        if (projectFingerprint(currentSnapshot) === snapshotFingerprint) {
          const savedDraft = saved.posts.find((post) => post.id === (latestProjectStateRef.current.draft.id || savedDraftId));
          latestProjectStateRef.current = { ...latestProjectStateRef.current, project: saved, draft: savedDraft ? { ...savedDraft, images: [...savedDraft.images] } : latestProjectStateRef.current.draft };
          suppressProjectHistoryRef.current += 1;
          setProject(saved);
          setDraft((current) => {
            const savedPost = saved.posts.find((post) => post.id === (current.id || savedDraftId));
            return savedPost ? { ...savedPost, images: [...savedPost.images] } : current;
          });
        }
        momentsSavedBaselineRef.current = savedFingerprint;
        projectSaveBaseRef.current = JSON.parse(JSON.stringify(saved));
        projectSaveErrorRef.current = "";
        setProjectSaveStatus("saved");
        report("项目已保存到项目管理文件夹");
      } catch (error) {
        setProjectSaveStatus("error");
        projectSaveErrorRef.current = error?.message || "请先在项目管理中设置项目保存文件夹";
        report(`保存失败：${projectSaveErrorRef.current}`, true);
        return false;
      }
      return true;
    }
    try {
      if (!(await ensureDirectoryWritePermission(directory))) {
        setProjectSaveStatus("error");
        report("项目文件夹权限已失效，请在项目管理中重新设置", true);
        return false;
      }
      const projectFolder = await directory.getDirectoryHandle(safeName(personName), { create: true });
      await projectFolder.getDirectoryHandle("导出图片", { create: true });
      const fileHandle = await projectFolder.getFileHandle(name, { create: true });
      const writable = await fileHandle.createWritable();
      await writable.write(JSON.stringify(momentsProjectPayload(snapshot), null, 2));
      await writable.close();
      momentsSavedBaselineRef.current = projectFingerprint(snapshot);
      projectSaveBaseRef.current = JSON.parse(JSON.stringify(snapshot));
      projectSaveErrorRef.current = "";
      setProjectSaveStatus("saved");
      report("项目已保存到项目管理文件夹");
      return true;
    } catch (error) {
      setProjectSaveStatus("error");
      projectSaveErrorRef.current = error?.message || "项目保存失败，请重新设置项目保存文件夹";
      report(projectSaveErrorRef.current, true);
      return false;
    }
  }
  latestSaveProjectRef.current = saveProject;

  async function selectSavedCaption(text) {
    if (deliveryRunRef.current || exporting === "delivery") return false;
    const projectId = latestProjectStateRef.current.project.projectId;
    const context = duplicateContext();
    const previousText = latestProjectStateRef.current.draft.text;
    // Update the same editor/draft used by manual typing before requesting a
    // save. Draining the old save first prevents counting its stale snapshot.
    window.clearTimeout(duplicateFeedbackRef.current.textTimer);
    flushSync(() => updateUserDraft({ text }, { checkText: false }));
    try {
      window.clearTimeout(projectAutoSaveTimerRef.current);
      await projectSaveQueueRef.current;
      if (latestProjectStateRef.current.project.projectId !== projectId) throw new Error("项目已切换，未计入引用次数");
      if (await queueProjectSave({ silent: true }) !== true) throw new Error(projectSaveErrorRef.current || "文案尚未保存，未计入引用次数");
      const latest = latestProjectStateRef.current;
      const saved = JSON.parse(momentsSavedBaselineRef.current || "{}");
      if (latest.project.projectId !== projectId || latest.draft.text !== text || !saved.posts?.some((post) => post.id === latest.draft.id && post.text === text)) {
        throw new Error("文案保存结果尚未确认，未计入引用次数，请重试");
      }
      return true;
    } finally {
      // Saving can allocate the draft ID. Its editing session stays the same,
      // so compare the applied text against the latest saved project, not the
      // pre-save empty ID; a rejected save still leaves the user's text intact.
      const latest = latestProjectStateRef.current;
      if (previousText !== text && isDuplicateContextCurrent(context, true) && latest.draft.text === text) {
        reportDuplicateContent(latest.project.posts, latest.draft, { previousPost: { ...latest.draft, text: previousText }, text: true, context });
      }
    }
  }

  function queueProjectSave({ silent = true } = {}) {
    if (projectSaveInFlightRef.current) {
      projectSaveNeedsFlushRef.current = true;
      projectSavePendingSilentRef.current = projectSavePendingSilentRef.current && silent;
      return projectSaveInFlightRef.current;
    }
    const task = projectSaveQueueRef.current
      .catch(() => null)
      .then(async () => {
        setSavingProject(true);
        setProjectSaveStatus("saving");
        try {
          return await latestSaveProjectRef.current({ silent });
        } finally {
          setSavingProject(false);
        }
      });
    const trackedTask = task.catch(() => null);
    projectSaveQueueRef.current = trackedTask;
    projectSaveInFlightRef.current = trackedTask;
    trackedTask.then((result) => {
      if (projectSaveInFlightRef.current !== trackedTask) return;
      projectSaveInFlightRef.current = null;
      if (!projectSaveNeedsFlushRef.current) return;
      projectSaveNeedsFlushRef.current = false;
      if (result !== true) {
        projectSavePendingSilentRef.current = true;
        return;
      }
      const followupSilent = projectSavePendingSilentRef.current;
      projectSavePendingSilentRef.current = true;
      const latest = latestProjectStateRef.current;
      const pending = projectFingerprint(projectSnapshotWithDraft(latest.project, latest.draft)) !== momentsSavedBaselineRef.current;
      if (pending) void queueProjectSave({ silent: followupSilent });
    });
    return trackedTask;
  }

  useEffect(() => {
    const hasMeaningfulContent = Boolean(
      project.projectName
      || project.profile.nickname
      || project.profile.signature
      || project.profile.avatar
      || project.profile.cover
      || project.posts.length
      || draft.text.trim()
      || draft.location.trim()
      || draft.images.length,
    );
    if (!hasMeaningfulContent) return undefined;
    const snapshot = projectSnapshotWithDraft(project, draft);
    if (projectFingerprint(snapshot) === momentsSavedBaselineRef.current) return undefined;
    setProjectSaveStatus("saving");
    window.clearTimeout(projectAutoSaveTimerRef.current);
    projectAutoSaveTimerRef.current = window.setTimeout(() => {
      void queueProjectSave({ silent: true });
    }, 400);
    return () => window.clearTimeout(projectAutoSaveTimerRef.current);
  }, [project, draft]);

  useEffect(() => () => window.clearTimeout(projectAutoSaveTimerRef.current), []);

  useEffect(() => {
    const hasPendingProjectSave = () => {
      const latest = latestProjectStateRef.current;
      return projectFingerprint(projectSnapshotWithDraft(latest.project, latest.draft)) !== momentsSavedBaselineRef.current;
    };
    const flushManagedProject = async () => {
      window.clearTimeout(projectAutoSaveTimerRef.current);
      await projectSaveQueueRef.current;
      if (!hasPendingProjectSave()) return true;
      const saved = await queueProjectSave({ silent: true });
      if (saved !== true) throw new Error(projectSaveErrorRef.current || "创作项目同步失败");
      return !hasPendingProjectSave();
    };
    const resumeAfterRenewal = () => { void flushManagedProject().catch(() => false); };
    const flushBeforeClose = (event) => {
      if (Array.isArray(event.detail?.promises)) event.detail.promises.push(flushManagedProject().catch((error) => {
        if (event.detail) event.detail.error = error?.message || projectSaveErrorRef.current || "创作项目同步失败";
        return false;
      }));
    };
    window.addEventListener("morrow:license-restored", resumeAfterRenewal);
    window.addEventListener("morrow:flush-creation", flushBeforeClose);
    return () => {
      window.removeEventListener("morrow:license-restored", resumeAfterRenewal);
      window.removeEventListener("morrow:flush-creation", flushBeforeClose);
    };
  }, []);

  async function openProject() {
    if (window.desktop) {
      try {
        const result = await window.desktop.openProject();
        if (result?.project && loadProject(result.project, result.path)) setLibraryOpen(false);
      } catch { notify("项目文件无法打开"); }
      return;
    }
    openInputRef.current?.click();
  }

  function loadProject(data, filePath = "") {
    try {
      const { __morrowReadOnlySource, __morrowSaveGuard, ...projectData } = data || {};
      const loaded = migrateProject(projectData);
      const posts = sortMomentsPosts(loaded.posts);
      resetDuplicateFeedback({ projectScope: true });
      projectReadOnlyBaselineRef.current = __morrowReadOnlySource ? projectFingerprint({ ...loaded, posts }) : "";
      setProjectReadOnlySource(__morrowReadOnlySource || null);
      suppressProjectHistoryRef.current += 1;
      setProject({ ...loaded, posts });
      momentsSavedBaselineRef.current = projectFingerprint({ ...loaded, posts });
      projectSaveBaseRef.current = JSON.parse(JSON.stringify({ ...loaded, posts }));
      projectSaveErrorRef.current = "";
      setManagedProjectPath(filePath);
      managedProjectSaveGuardRef.current = __morrowSaveGuard || null;
      setDraft(posts.length
        ? { ...posts[0], images: [...posts[0].images] }
        : emptyDraft(loaded.profile, todayForInput(), loaded.singleSeriesMode ? "single-series" : "standard"));
      setSocialPostId(posts[0]?.id || null);
      setProjectSaveStatus("saved");
      setPreviewMode(posts.length ? "detail" : "timeline");
      setActiveWorkspace("moments");
      notify(__morrowReadOnlySource
        ? "旧项目已按安全兼容方式打开；未修改不会写回原始文件"
        : data.schemaVersion === CURRENT_SCHEMA_VERSION ? "项目已打开" : "旧项目已自动升级并打开");
      return true;
    } catch {
      notify("项目文件格式不正确");
      return false;
    }
  }

  async function openProjectLibrary() {
    setLibraryOpen(true);
    setProjectCategoryFilter("all");
    if (!window.desktop?.listManagedProjects) {
      setLibraryLoading(true);
      try {
        const [projects, settings, categoryState] = await Promise.all([previewBridgeRequest("projects"), previewBridgeRequest("settings"), previewBridgeRequest("project-categories")]);
        setLibraryProjects(projects);
        setLibraryDirectory(settings.projectDirectory || "");
        setProjectCategories(Array.isArray(categoryState?.categories) ? categoryState.categories : []);
      } catch {
        setLibraryDirectory(window.localStorage.getItem("moments-project-directory-label") || "");
        setProjectCategories([]);
      } finally {
        setLibraryLoading(false);
      }
      return;
    }
    setLibraryLoading(true);
    try {
      const [projects, settings, categoryState] = await Promise.all([window.desktop.listManagedProjects(), window.desktop.getProjectLibrarySettings(), window.desktop.listProjectCategories()]);
      setLibraryProjects(projects);
      setLibraryDirectory(settings?.directory || "");
      setProjectCategories(Array.isArray(categoryState?.categories) ? categoryState.categories : []);
    } catch {
      notify("项目列表读取失败");
      setProjectCategories([]);
    } finally {
      setLibraryLoading(false);
    }
  }

  function requestCreateProjectCategory() {
    setProjectCategoryDialog({ mode: "create", category: null });
  }

  function requestRenameProjectCategory(category) {
    setProjectCategoryDialog({ mode: "rename", category });
  }

  async function createProjectCategory(name, setError) {
    setProjectCategorySaving(true);
    try {
      const result = window.desktop?.createProjectCategory
        ? await window.desktop.createProjectCategory(name)
        : await previewBridgeRequest("project-categories-create", { method: "POST", body: JSON.stringify({ name }) });
      if (!result?.id) throw new Error("分类创建结果无效");
      setProjectCategories((current) => [...current, result]);
      setProjectCategoryDialog(null);
      setProjectCategoryFilter(result.id);
      notify(`已添加分类“${result.name}”`);
    } catch (error) {
      setError(error?.message || "分类创建失败");
    } finally {
      setProjectCategorySaving(false);
    }
  }

  async function renameProjectCategory(category, name, setError) {
    setProjectCategorySaving(true);
    try {
      const result = window.desktop?.renameProjectCategory
        ? await window.desktop.renameProjectCategory(category.id, name)
        : await previewBridgeRequest("project-categories-rename", { method: "POST", body: JSON.stringify({ categoryId: category.id, name }) });
      if (!result?.id) throw new Error("分类重命名结果无效");
      setProjectCategories((current) => current.map((item) => item.id === result.id ? result : item));
      setLibraryProjects((current) => current.map((item) => item.categoryId === result.id ? { ...item, categoryName: result.name } : item));
      setProjectCategoryDialog(null);
      notify(`分类已重命名为“${result.name}”`);
    } catch (error) {
      setError(error?.message || "分类重命名失败");
    } finally {
      setProjectCategorySaving(false);
    }
  }

  async function deleteProjectCategory(category) {
    if (!window.confirm(`确认删除“${category.name}”分类吗？\n\n分类下的项目会回到未分类，项目内容不会删除。`)) return;
    try {
      if (window.desktop?.deleteProjectCategory) await window.desktop.deleteProjectCategory(category.id);
      else await previewBridgeRequest("project-categories-delete", { method: "POST", body: JSON.stringify({ categoryId: category.id }) });
      setProjectCategories((current) => current.filter((item) => item.id !== category.id));
      setLibraryProjects((current) => current.map((item) => item.categoryId === category.id ? { ...item, categoryId: "", categoryName: "" } : item));
      if (projectCategoryFilter === category.id) setProjectCategoryFilter("all");
      notify(`分类“${category.name}”已删除`);
    } catch (error) {
      notify(`分类删除失败：${error?.message || "请重试"}`);
    }
  }

  async function assignProjectCategory(item, categoryId = "") {
    if (!item?.projectId) return;
    try {
      const result = window.desktop?.assignProjectCategory
        ? await window.desktop.assignProjectCategory(item.projectId, categoryId)
        : await previewBridgeRequest("project-categories-assign", { method: "POST", body: JSON.stringify({ projectId: item.projectId, categoryId }) });
      if (!result?.projectId) throw new Error("归类结果无效");
      setLibraryProjects((current) => current.map((project) => project.projectId === item.projectId
        ? { ...project, categoryId: result.categoryId || "", categoryName: result.categoryName || "" }
        : project));
      notify(result.categoryName ? `项目已归入“${result.categoryName}”` : "项目已移出分类");
    } catch (error) {
      notify(`项目归类失败：${error?.message || "请重试"}`);
    }
  }

  async function reorderManagedProjects(projectId, beforeProjectId = "", categoryId = "") {
    if (!projectId || projectOrderSaving) return;
    setProjectOrderSaving(true);
    try {
      const result = window.desktop?.reorderManagedProjects
        ? await window.desktop.reorderManagedProjects(projectId, beforeProjectId, categoryId)
        : await previewBridgeRequest("project-reorder", { method: "POST", body: JSON.stringify({ projectId, beforeProjectId, categoryId }) });
      if (!result?.projectId) throw new Error("排序结果无效");
      setLibraryProjects((current) => {
        const moved = current.find((item) => item.projectId === projectId);
        if (!moved) return current;
        const targetCategoryId = categoryId === "uncategorized" ? "" : categoryId || moved.categoryId || "";
        const nextMoved = { ...moved, categoryId: targetCategoryId, categoryName: result.categoryName || (targetCategoryId ? moved.categoryName : "") };
        const remaining = current.filter((item) => item.projectId !== projectId);
        if (beforeProjectId) {
          const targetIndex = remaining.findIndex((item) => item.projectId === beforeProjectId);
          if (targetIndex >= 0) {
            remaining.splice(targetIndex, 0, nextMoved);
            return remaining;
          }
        }
        let insertIndex = -1;
        for (let index = remaining.length - 1; index >= 0; index -= 1) {
          if ((remaining[index].categoryId || "") === targetCategoryId) { insertIndex = index + 1; break; }
        }
        remaining.splice(insertIndex < 0 ? remaining.length : insertIndex, 0, nextMoved);
        return remaining;
      });
      notify(result.categoryName ? `项目已移入“${result.categoryName}”并完成排序` : "项目顺序已保存");
    } catch (error) {
      notify(`项目排序失败：${error?.message || "请重试"}`);
    } finally {
      setProjectOrderSaving(false);
    }
  }

  async function toggleManagedProjectPin(item) {
    if (!item?.projectId || projectPinSavingId || projectOrderSaving) return;
    setProjectPinSavingId(item.projectId);
    try {
      const pinned = !item.pinned;
      const result = window.desktop?.pinManagedProject
        ? await window.desktop.pinManagedProject(item.projectId, pinned)
        : await previewBridgeRequest("project-pin", { method: "POST", body: JSON.stringify({ projectId: item.projectId, pinned }) });
      if (result?.projectId !== item.projectId || result.pinned !== pinned) throw new Error("置顶结果无效");
      const projects = window.desktop?.listManagedProjects
        ? await window.desktop.listManagedProjects()
        : await previewBridgeRequest("projects");
      setLibraryProjects(projects);
      notify(pinned ? `“${item.projectName}”已置顶` : `“${item.projectName}”已取消置顶`);
    } catch (error) {
      notify(`项目置顶操作失败：${error?.message || "请重试"}`);
    } finally {
      setProjectPinSavingId("");
    }
  }

  async function openManagedProject(item) {
    const projectId = typeof item === "string" ? item : item.projectId;
    const filePath = typeof item === "string" ? "" : item.filePath;
    setOpeningProjectId(projectId);
    try {
      const data = window.desktop?.openManagedProject
        ? await window.desktop.openManagedProject(projectId, filePath)
        : await previewBridgeRequest("open-project", { method: "POST", body: JSON.stringify({ projectId, filePath }) });
      if (loadProject(data, filePath)) setLibraryOpen(false);
    } catch {
      notify("项目无法打开");
    } finally {
      setOpeningProjectId("");
    }
  }

  async function revealManagedProject(item) {
    const projectId = typeof item === "string" ? item : item.projectId;
    const filePath = typeof item === "string" ? "" : item.filePath;
    try {
      if (window.desktop?.revealManagedProject) await window.desktop.revealManagedProject(projectId, filePath);
      else await previewBridgeRequest("reveal-project", { method: "POST", body: JSON.stringify({ projectId, filePath }) });
    } catch {
      notify("无法在访达中显示项目文件");
    }
  }

  function requestCopyManagedProject(item) {
    setCopyProjectSource(item);
  }

  const requestCopyPost = useCallback((event, post) => {
    event.preventDefault();
    event.stopPropagation();
    setPostCopyMenu({
      x: Math.max(12, Math.min(window.innerWidth - 220, Number(event?.clientX) || 0)),
      y: Math.max(12, Math.min(window.innerHeight - 110, Number(event?.clientY) || 0)),
      post,
    });
  }, []);

  async function collectPostCaption(post) {
    setPostCopyMenu(null);
    if (!String(post?.text || "").trim()) {
      notify("这条朋友圈还没有配文");
      return;
    }
    try {
      const result = await addCaption(post.text);
      notify(result.duplicate ? "已收录" : "已添加到文案库");
    } catch (error) {
      notify(error.message || "添加文案失败，请重试");
    }
  }

  async function openPostCopyDialog(postId) {
    setPostCopyMenu(null);
    if (!managedProjectPath) {
      notify("请先保存当前项目，再复制朋友圈到其他项目");
      return;
    }
    const currentSnapshot = projectSnapshotWithDraft(project, draft);
    const currentFingerprint = projectFingerprint(currentSnapshot);
    if (momentsSavedBaselineRef.current !== currentFingerprint) {
      notify("正在保存当前修改…");
      await queueProjectSave({ silent: false });
      if (momentsSavedBaselineRef.current !== currentFingerprint) {
        notify("当前修改尚未保存，复制已取消");
        return;
      }
    }
    const post = currentSnapshot.posts.find((item) => item.id === postId);
    if (!post) return notify("找不到这条朋友圈，请重新选择");
    setPostCopySource({ projectName: project.projectName, post });
    setPostCopyTargets([]);
    setPostCopyError("");
    setPostCopyLoading(true);
    try {
      const records = window.desktop?.listManagedProjects
        ? await window.desktop.listManagedProjects()
        : await previewBridgeRequest("projects");
      setPostCopyTargets((Array.isArray(records) ? records : []).filter((item) => item.projectId && item.projectId !== project.projectId));
    } catch (error) {
      setPostCopyError(error?.message || "项目列表读取失败");
    } finally {
      setPostCopyLoading(false);
    }
  }

  async function copyPostToProject(target) {
    if (!target || !postCopySource?.post?.id) return;
    const context = duplicateContext();
    setPostCopySaving(true);
    setPostCopyError("");
    try {
      const result = window.desktop?.copyPostToManagedProject
        ? await window.desktop.copyPostToManagedProject(project.projectId, managedProjectPath, postCopySource.post.id, target.projectId, target.filePath)
        : await previewBridgeRequest("copy-post-to-project", { method: "POST", body: JSON.stringify({ sourceProjectId: project.projectId, sourceFilePath: managedProjectPath, postId: postCopySource.post.id, targetProjectId: target.projectId, targetFilePath: target.filePath }) });
      if (!result?.copiedPostId) throw new Error("复制结果无效");
      setPostCopySource(null);
      notify(`已复制到“${result.targetProjectName || target.projectName || "目标项目"}”`);
      const copiedPost = result.project?.posts?.find((post) => post.id === result.copiedPostId);
      if (copiedPost) reportDuplicateContent(result.project.posts, copiedPost, {
        text: true, images: true, context, projectName: result.targetProjectName || target.projectName || "目标项目",
      });
    } catch (error) {
      setPostCopyError(error?.message || "复制朋友圈失败");
    } finally {
      setPostCopySaving(false);
    }
  }

  function requestRenameManagedProject(item) {
    setRenameProjectSource(item);
  }

  async function copyManagedProject(item, projectName, setError) {
    setCopyProjectSaving(true);
    try {
      const result = window.desktop?.duplicateManagedProject
        ? await window.desktop.duplicateManagedProject(item.projectId, item.filePath, projectName)
        : await previewBridgeRequest("duplicate-project", { method: "POST", body: JSON.stringify({ projectId: item.projectId, filePath: item.filePath, projectName }) });
      if (!result?.projectId) throw new Error("复制结果无效");
      setCopyProjectSource(null);
      await openManagedProject({ projectId: result.projectId, filePath: result.filePath });
      notify(`项目已复制为“${projectName}”`);
    } catch (error) {
      setError(error?.message || "复制项目失败");
    } finally {
      setCopyProjectSaving(false);
    }
  }

  async function renameManagedProject(item, projectName, setError) {
    setRenameProjectSaving(true);
    try {
      const result = window.desktop?.renameManagedProject
        ? await window.desktop.renameManagedProject(item.projectId, item.filePath, projectName)
        : await previewBridgeRequest("rename-project", { method: "POST", body: JSON.stringify({ projectId: item.projectId, filePath: item.filePath, projectName }) });
      setLibraryProjects((current) => current.map((project) => project.projectId === item.projectId ? { ...project, projectName: result.projectName, filePath: result.filePath, updatedAt: result.project?.updatedAt || new Date().toISOString() } : project));
      if (managedProjectPath === item.filePath && result?.project) loadProject(result.project, result.filePath);
      setRenameProjectSource(null);
      notify(`项目已重命名为“${projectName}”`);
    } catch (error) {
      setError(error?.message || "项目重命名失败");
    } finally {
      setRenameProjectSaving(false);
    }
  }

  async function deleteManagedProject(item) {
    const projectName = item?.projectName || "这个项目";
    if (!window.confirm(`确认删除“${projectName}”吗？\n\n项目会先移入 MORROW 回收区，可由工程人员恢复。`)) return;
    try {
      const result = window.desktop?.deleteManagedProject
        ? await window.desktop.deleteManagedProject(item.projectId, item.filePath)
        : await previewBridgeRequest("delete-project", { method: "POST", body: JSON.stringify({ projectId: item.projectId, filePath: item.filePath }) });
      setLibraryProjects((current) => current.filter((project) => project.projectId !== item.projectId));
      if (managedProjectPath && managedProjectPath === item.filePath) createNewProject();
      notify(`项目“${result?.projectName || projectName}”已移入回收区`);
    } catch (error) {
      notify(`项目删除失败：${error?.message || "请重试"}`);
    }
  }

  function createNewProject() {
    const nextProject = createProject();
    resetDuplicateFeedback({ projectScope: true });
    suppressProjectHistoryRef.current += 1;
    projectHistoryRef.current.entries = [];
    setProject(nextProject);
    setManagedProjectPath("");
    managedProjectSaveGuardRef.current = null;
    projectReadOnlyBaselineRef.current = "";
    setProjectReadOnlySource(null);
    setDraft(emptyDraft(nextProject.profile));
    setSocialPostId(null);
    setPreviewMode("timeline");
    setActiveSection("profile");
    setLibraryOpen(false);
    momentsSavedBaselineRef.current = projectFingerprint(nextProject);
    projectSaveBaseRef.current = JSON.parse(JSON.stringify(nextProject));
    projectSaveErrorRef.current = "";
    setProjectSaveStatus("saved");
    notify("已新建项目");
  }

  function requestNewMomentsProject() {
    const savedProjectChanged = momentsSavedBaselineRef.current !== projectFingerprint(project);
    const sourceDraft = draft.id ? project.posts.find((post) => post.id === draft.id) : null;
    const draftChanged = sourceDraft
      ? JSON.stringify(draft) !== JSON.stringify({ ...sourceDraft, images: [...sourceDraft.images] })
      : Boolean(draft.text.trim() || draft.location.trim() || draft.images.length);
    if ((savedProjectChanged || draftChanged) && !window.confirm("当前朋友圈项目有未保存的修改。确定放弃这些修改并新建项目吗？")) return;
    createNewProject();
  }

  async function refreshChatArchives() {
    setChatArchivesLoading(true);
    try {
      const [records, settings] = window.desktop?.listChatArchives
        ? await Promise.all([
          window.desktop.listChatArchives(),
          window.desktop.getChatArchiveSettings(),
        ])
        : await Promise.all([
          previewBridgeRequest("chat-archives"),
          previewBridgeRequest("chat-archive-settings"),
        ]);
      setChatArchives(Array.isArray(records) ? records : []);
      setChatArchiveDirectory(settings?.directory || "");
      return records;
    } catch (error) {
      console.error(error);
      notify("聊天记录读取失败");
      return [];
    } finally {
      setChatArchivesLoading(false);
    }
  }

  async function openChatArchiveLibrary() {
    setChatArchiveOpen(true);
    await refreshChatArchives();
  }

  // Chat archives are manually saved. Changing Library remounts this editor,
  // so keep an unsaved conversation in place until the user saves or discards it.
  useEffect(() => {
    if (!chatRecordStarted) return undefined;
    const guardChat = (event) => {
      if (!event.detail?.switching) return;
      const saved = savedChatRef.current;
      if (!savingChatArchive && saved?.chat === chat && saved.theme === chatTheme) return;
      event.detail.error = "聊天记录还未保存，请先在聊天模拟器保存或放弃本次编辑，再打开资源库。";
      event.detail.promises.push(false);
    };
    window.addEventListener("morrow:flush-creation", guardChat);
    return () => window.removeEventListener("morrow:flush-creation", guardChat);
  }, [chatRecordStarted, chat, chatTheme, savingChatArchive]);

  async function saveCurrentChatArchive() {
    if (!chatRecordStarted) return null;
    setSavingChatArchive(true);
    try {
      const chatId = currentChatArchiveId || crypto.randomUUID();
      const createdAt = currentChatArchiveCreatedAt || new Date().toISOString();
      const record = {
        archiveSchemaVersion: 1,
        chatId,
        createdAt,
        theme: chatTheme,
        chat: normalizeChat(chat),
      };
      const result = window.desktop?.saveChatArchive
        ? await window.desktop.saveChatArchive(record, currentChatArchivePath)
        : await previewBridgeRequest("chat-archive-save", {
          method: "POST",
          body: JSON.stringify({ record, filePath: currentChatArchivePath }),
        });
      savedChatRef.current = { chat, theme: chatTheme };
      setCurrentChatArchiveId(chatId);
      setCurrentChatArchivePath(result?.filePath || currentChatArchivePath);
      setCurrentChatArchiveDirectory(result?.directory || currentChatArchiveDirectory);
      setCurrentChatArchiveCreatedAt(createdAt);
      if (chatArchiveOpen) await refreshChatArchives();
      notify(currentChatArchiveId ? "聊天记录已更新" : "当前聊天已保存");
      return result;
    } catch (error) {
      console.error(error);
      notify(error?.message || "聊天保存失败");
      return null;
    } finally {
      setSavingChatArchive(false);
    }
  }

  async function openSavedChat(record) {
    try {
      const result = window.desktop?.openChatArchive
        ? await window.desktop.openChatArchive(record.chatId, record.filePath)
        : await previewBridgeRequest("chat-archive-open", {
          method: "POST",
          body: JSON.stringify({ chatId: record.chatId, filePath: record.filePath }),
        });
      if (!result?.record?.chat) throw new Error("聊天记录格式不正确");
      const opened = { chat: normalizeChat(result.record.chat, result.record.chatId), theme: result.record.theme === "dark" ? "dark" : "light" };
      savedChatRef.current = opened;
      setChatTheme(opened.theme);
      setChat(opened.chat);
      setCurrentChatArchiveId(result.record.chatId);
      setCurrentChatArchivePath(result.filePath || record.filePath);
      setCurrentChatArchiveDirectory(result.directory || record.directory || "");
      setCurrentChatArchiveCreatedAt(result.record.createdAt || "");
      setChatRecordStarted(true);
      setChatSessionKey((current) => current + 1);
      setActiveWorkspace("chat");
      setChatArchiveOpen(false);
      notify("聊天记录已打开");
    } catch (error) {
      console.error(error);
      notify("聊天记录无法打开");
    }
  }

  async function revealSavedChat(record) {
    try {
      if (window.desktop?.revealChatArchive) await window.desktop.revealChatArchive(record.chatId, record.filePath);
      else await previewBridgeRequest("chat-archive-reveal", {
        method: "POST",
        body: JSON.stringify({ chatId: record.chatId, filePath: record.filePath }),
      });
    } catch {
      notify("无法在访达中打开聊天记录");
    }
  }

  async function deleteSavedChat(record) {
    if (!window.confirm(`确定删除“${record.selfName} · ${record.peerName}”这份聊天记录吗？`)) return;
    try {
      if (window.desktop?.deleteChatArchive) await window.desktop.deleteChatArchive(record.chatId, record.filePath);
      else await previewBridgeRequest("chat-archive-delete", {
        method: "POST",
        body: JSON.stringify({ chatId: record.chatId, filePath: record.filePath }),
      });
      if (record.chatId === currentChatArchiveId) {
        setCurrentChatArchiveId("");
        setCurrentChatArchivePath("");
        setCurrentChatArchiveDirectory("");
        setCurrentChatArchiveCreatedAt("");
      }
      await refreshChatArchives();
      notify("聊天记录已删除");
    } catch {
      notify("聊天记录删除失败");
    }
  }

  function resetToEmptyChat() {
    setChat(createDefaultChat());
    setChatTheme("light");
    setCurrentChatArchiveId("");
    setCurrentChatArchivePath("");
    setCurrentChatArchiveDirectory("");
    setCurrentChatArchiveCreatedAt("");
    setChatRecordStarted(false);
    setChatSessionKey((current) => current + 1);
    setChatNewRecordPromptOpen(false);
    setChatArchiveOpen(false);
    notify("已建立空白聊天记录");
  }

  function requestNewChatRecord() {
    if (!chatRecordStarted || savingChatArchive) return;
    setChatNewRecordPromptOpen(true);
  }

  async function saveAndCreateNewChat() {
    const saved = await saveCurrentChatArchive();
    if (saved) resetToEmptyChat();
  }

  async function handleBrowserProject(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    try { if (loadProject(JSON.parse(await file.text()), "")) setLibraryOpen(false); } catch { notify("项目文件无法打开"); }
    event.target.value = "";
  }

  async function capturePixels(node, {
    scope = "current",
    pixelRatio: preferredPixelRatio = 3,
    kind = "moments",
    onScrollSettled,
    expectedImageSources = [],
  } = {}) {
    // A fixed feedback toast can overlap the fitted phone in the desktop
    // compositor.  Unmount it before any capture rather than attempting to
    // crop or visually hide it after the fact.
    window.clearTimeout(notify.timer);
    window.clearTimeout(duplicateFeedbackRef.current.textTimer);
    window.clearTimeout(duplicateFeedbackRef.current.hideTimer);
    flushSync(() => { setToast(""); setDuplicateNotice(null); });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return capturePreviewPixels(node, {
      scope,
      pixelRatio: preferredPixelRatio,
      kind,
      onScrollSettled,
      expectedImageSources,
    });
  }

  async function saveCaptureArtifacts(capture, fileName) {
    if (!window.desktop?.saveSimulatorExport) {
      throw new Error("请在 MORROW 桌面应用中导出到系统下载文件夹");
    }
    return window.desktop.saveSimulatorExport(capture.jpegDataUrl, fileName);
  }

  async function revealExportedFile(filePath) {
    if (!filePath || !filePath.startsWith("/")) {
      notify("当前浏览器只返回了文件名，无法直接在访达中定位");
      return;
    }
    try {
      if (window.desktop?.revealExportedFile) await window.desktop.revealExportedFile(filePath);
      else {
        await previewBridgeRequest("reveal-exported-file", {
          method: "POST",
          body: JSON.stringify({ filePath }),
        });
      }
      setExportResult(null);
    } catch (error) {
      console.error(error);
      notify("无法在访达中显示导出图片");
    }
  }

  async function requestExport(type, scope = type === "timeline" ? "full" : "current") {
    if (exporting || deliveryRunRef.current) return;
    if (!window.desktop?.saveSimulatorExport) {
      notify("请在 MORROW 桌面应用中导出到系统下载文件夹");
      return;
    }
    setExportResult(null);
    if (type === "batch") await exportAllPublishPages();
    else await exportJpg(type, scope);
  }

  function cancelDelivery() {
    const run = deliveryRunRef.current;
    if (!run || run.canceled) return;
    run.canceled = true;
    setDeliveryProgress({ label: "正在取消…", canceling: true });
    void window.desktop.deliveryCopy({ action: "cancel", projectId: run.projectId }).catch(() => {});
    if (run.committing) return;
    if (run.sessionId) void window.desktop.deliveryAbort({ sessionId: run.sessionId }).catch(() => {});
    else if (run.beginRequestId) void window.desktop.deliveryCancelBegin?.({ requestId: run.beginRequestId }).catch(() => {});
  }

  function showDeliveryCopy(record) {
    if (record?.cloudError || !record?.link || !record.copy?.trim() || !record.copy.includes(record.link)) {
      setDeliveryResult({ message: deliveryErrorMessage(record?.cloudError || "未取得交付链接，请重试。"), retryCloud: true });
      return;
    }
    setDeliveryCopyDialog({ copy: record.copy });
  }

  async function exportDelivery(retryCloud = false) {
    if (deliveryRunRef.current || exporting || momentMediaImportsRef.current || sendingToMorrow) return;
    if (!["deliveryBegin", "deliveryAppend", "deliveryFinish", "deliveryAbort", "deliveryCopy"].every((method) => typeof window.desktop?.[method] === "function")) {
      notify("请在最新版 MORROW 桌面应用中使用交付输出");
      return;
    }
    if (!projectSnapshotWithDraft(project, draft).posts.length) return notify("请先添加需要交付的朋友圈内容");
    const run = {
      projectId: project.projectId,
      canceled: false,
      sessionId: "",
      beginRequestId: globalThis.crypto?.randomUUID?.() || `delivery-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      committing: false,
      unmounted: false,
    };
    deliveryRunRef.current = run;
    const unsubscribe = window.desktop.onDeliveryProgress?.((progress) => {
      if (deliveryRunRef.current === run && !run.unmounted && !run.canceled) {
        setDeliveryProgress(progress);
      }
    });
    const assertActive = () => {
      if (run.canceled || run.unmounted || latestProjectStateRef.current.project.projectId !== run.projectId) {
        run.canceled = true;
        throw new Error("交付输出已取消");
      }
    };
    setDeliveryResult(null);
    setExportResult(null);
    setExporting("delivery");
    setDeliveryProgress({ label: "正在保存当前项目…", current: 0, total: 0 });
    imageViewer.close();
    try {
      window.clearTimeout(projectAutoSaveTimerRef.current);
      await projectSaveQueueRef.current;
      assertActive();
      const pendingState = latestProjectStateRef.current;
      if (projectFingerprint(projectSnapshotWithDraft(pendingState.project, pendingState.draft)) !== momentsSavedBaselineRef.current) {
        if (await queueProjectSave({ silent: true }) !== true) throw new Error("项目未保存成功，请先解决保存问题后重新交付输出。");
      }
      assertActive();
      const latest = latestProjectStateRef.current;
      const snapshot = projectSnapshotWithDraft(latest.project, latest.draft);
      if (!snapshot.posts.length) throw new Error("项目中没有可交付的朋友圈内容。");
      const payload = { project: momentsProjectPayload(snapshot), currentFilePath: latest.managedProjectPath };
      if (retryCloud) {
        run.committing = true;
        setDeliveryProgress({ label: "正在重试网盘交付…" });
        const record = await window.desktop.deliveryCopy({ action: "retry", projectId: run.projectId, ...payload });
        assertActive();
        showDeliveryCopy(record);
        return;
      }
      const plan = buildMomentsDeliveryPlan(snapshot, { baiduCompatible: true });
      setDeliveryProgress({ label: "正在归集素材…" });
      const started = await window.desktop.deliveryBegin({ ...payload, requestId: run.beginRequestId });
      if (started?.sessionId) run.sessionId = started.sessionId;
      if (started?.canceled) { run.canceled = true; return; }
      assertActive();
      if (started?.resumed) {
        showDeliveryCopy(started.deliveryCopy);
        return;
      }
      if (started?.ok === false || started?.issues?.length) {
        const error = new Error(started.message || "未能找到全部可验证的原图，请先关联原图。此次未生成交付文件夹。");
        error.issues = started.issues || [];
        throw error;
      }
      if (!run.sessionId) throw new Error("未能建立交付输出任务，请重试。");
      flushSync(() => setDeliverySnapshot(snapshot));
      const selectedPreviewNames = new Set(started.previewNames || []);
      const previewItems = plan.previews.filter((item) => selectedPreviewNames.has(item.name));
      for (let index = 0; index < previewItems.length; index += 1) {
        assertActive();
        const item = previewItems[index];
        flushSync(() => {
          setDeliveryCaptureDraft({ ...item.post, images: [...item.post.images] });
          setDeliveryProgress({ label: "正在生成排版图…", current: index, total: previewItems.length + (started.previewNames?.includes(plan.timelineName) ? 1 : 0) });
        });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        assertActive();
        if (!publishCaptureRef.current) throw new Error("发布页预览未准备好，请重试。");
        const capture = await capturePixels(publishCaptureRef.current, {
          expectedImageSources: item.post.images.slice(0, 9).map((image) => displayImageSrc(image, true)),
        });
        assertActive();
        await window.desktop.deliveryAppend({ sessionId: run.sessionId, name: item.name, jpegDataUrl: capture.jpegDataUrl });
      }
      assertActive();
      if (started.previewNames?.includes(plan.timelineName)) {
        flushSync(() => setDeliveryProgress({ label: "正在生成主页长图…", current: previewItems.length, total: previewItems.length + 1 }));
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (!timelineCaptureRef.current) throw new Error("个人主页预览未准备好，请重试。");
        const timelineCapture = await capturePixels(timelineCaptureRef.current, { scope: "full", pixelRatio: 3, kind: "moments", onScrollSettled: assertActive });
        assertActive();
        await window.desktop.deliveryAppend({ sessionId: run.sessionId, name: plan.timelineName, jpegDataUrl: timelineCapture.jpegDataUrl });
      }
      assertActive();
      run.committing = true;
      setDeliveryProgress({ label: "正在核对交付文件…" });
      const result = await window.desktop.deliveryFinish({ sessionId: run.sessionId });
      if (!result?.verified) throw new Error("交付文件未通过核验，请重试。");
      run.sessionId = "";
      assertActive();
      showDeliveryCopy(result.deliveryCopy);
    } catch (error) {
      if (!run.canceled && !run.unmounted) {
        const message = deliveryErrorMessage(error);
        if (message.includes("请先填写")) setDeliveryCopyDialog({ required: true, retryCloud, forProject: run.projectId });
        else setDeliveryResult({ message, retryCloud, issues: error?.issues || [] });
      }
    } finally {
      if (run.sessionId) {
        try { await window.desktop.deliveryAbort({ sessionId: run.sessionId }); }
        catch (error) { if (!run.unmounted) setDeliveryResult({ status: "error", message: `输出未完成，临时文件清理失败：${error?.message || "请重试"}` }); }
      }
      if (unsubscribe) unsubscribe();
      if (deliveryRunRef.current === run) deliveryRunRef.current = null;
      if (!run.unmounted) {
        flushSync(() => { setDeliveryCaptureDraft(null); setDeliverySnapshot(null); setDeliveryProgress(null); setExporting(""); });
        if (run.canceled) notify(run.committing ? "已停止交付，已完成的文件会保留" : "已取消交付");
      }
    }
  }

  async function relinkDeliveryOriginal(issue, issueIndex) {
    if (deliveryRelinking || !window.desktop?.pickPostImages) return;
    const context = duplicateContext();
    const key = deliveryIssueKey(issue, issueIndex);
    setDeliveryRelinking(key);
    try {
      const selected = await window.desktop.pickPostImages({ multiple: false, limit: 1, requestedAt: Date.now() });
      const replacement = selected?.[0];
      if (!replacement?.src || !isDuplicateContextCurrent(context)) return;
      const latest = latestProjectStateRef.current;
      const previousPost = latest.draft.id === issue.postId ? latest.draft : latest.project.posts.find((post) => post.id === issue.postId);
      const replace = (post) => post?.id === issue.postId ? { ...post, images: post.images.map((image, index) => (
        issue.imageId ? image.id === issue.imageId : index === issue.imageIndex
      ) ? {
        ...replacement, id: image.id,
        ...(image.annotation ? { annotation: image.annotation } : {}),
        ...(isLivePhotoMedia(image) && isLivePhotoMedia(replacement) && image.livePhotoEnabled === false ? { livePhotoEnabled: false } : {}),
      } : image) } : post;
      const nextProject = { ...latest.project, posts: latest.project.posts.map(replace) };
      const nextDraft = replace(latest.draft);
      latestProjectStateRef.current = { ...latest, project: nextProject, draft: nextDraft };
      setProject(nextProject);
      setDraft(nextDraft);
      setOriginalInspectionRevision((value) => value + 1);
      setDeliveryResult((current) => current && ({ ...current, issues: current.issues?.map((item, index) => index === issueIndex ? { ...item, resolved: true, name: replacement.name || item.name } : item) }));
      if (previousPost) reportDuplicateContent(nextProject.posts, replace(previousPost), { previousPost, images: true, context });
    } catch (error) {
      setDeliveryResult((current) => current && ({ ...current, message: `关联原图失败：${error?.message || "请重试"}` }));
    } finally {
      setDeliveryRelinking("");
    }
  }

  async function exportAllPublishPages() {
    if (!project.posts.length) {
      notify("还没有可批量导出的朋友圈");
      return;
    }
    const items = buildMomentsExportItems(project.posts);
    setExporting("batch");
    setBatchProgress({ current: 0, total: items.length });
    notify(`开始导出 ${items.length} 张发布页`);
    const previousDraft = draft;
    try {
      for (let index = 0; index < items.length; index += 1) {
        const item = items[index];
        flushSync(() => setDraft({ ...item.post, images: [...item.post.images] }));
        setBatchProgress({ current: index + 1, total: items.length });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (!publishCaptureRef.current) throw new Error("发布页渲染失败");
        const capture = await capturePixels(publishCaptureRef.current, {
          expectedImageSources: item.post.images.slice(0, 9).map((image) => displayImageSrc(image, true)),
        });
        await saveCaptureArtifacts(capture, batchExportFileName(project.projectName, item));
      }
      notify(`已保存到下载：${items.length} 张发布页`);
    } catch (error) {
      console.error(error);
      notify(`批量导出失败：${error?.message || "无法保存到下载"}`);
    } finally {
      flushSync(() => setDraft(previousDraft));
      setBatchProgress({ current: 0, total: 0 });
      setExporting("");
    }
  }

  async function exportJpg(type, scope = "current") {
    const node = type === "publish"
      ? publishCaptureRef.current || publishExportRef.current
      : type === "detail"
        ? detailCaptureRef.current || detailExportRef.current
        : type === "chat"
          ? chatCaptureRef.current || chatExportRef.current
          : timelineCaptureRef.current || timelineExportRef.current;
    const screenNode = type === "chat" ? chatExportRef.current : node;
    if (!node) return;
    const labelBase = type === "publish" ? "发布页" : type === "detail" ? "详情页" : type === "chat" ? "聊天预览" : "主页流";
    const label = scope === "full" ? `${labelBase}完整长图` : `${labelBase}当前屏`;
    setExporting(type);
    screenNode?.querySelector(":focus")?.blur?.();
    if (type === "chat") screenNode?.classList.add("is-pixel-capturing");
    let chatPixelCapture = null;
    try {
      if (type === "chat") {
        if (!chatPrivacyExportRef.current?.preparePixelCapture) {
          throw new Error("聊天隐私导出控制器尚未准备完成，请稍后重试");
        }
        chatPixelCapture = await chatPrivacyExportRef.current.preparePixelCapture();
      }
      const capture = await capturePixels(node, {
        scope,
        kind: type === "chat" ? "chat" : "moments",
        pixelRatio: 3,
        onScrollSettled: type === "chat" ? chatPixelCapture?.refresh : undefined,
        expectedImageSources: type === "publish" || type === "detail"
          ? draft.images.slice(0, 9).map((image) => displayImageSrc(image, true))
          : [],
      });
      const postNumber = activeExportItem?.mainIndex || (draft.id && activeIndex >= 0 ? project.posts.length - activeIndex : project.posts.length + 1);
      const name = type === "publish"
        ? `${safeName(project.projectName)}-第${postNumber}条-发布页预览.jpg`
        : type === "detail"
          ? `${safeName(project.projectName)}-朋友圈详情页.jpg`
          : type === "chat"
            ? `${safeName(`${chat.self?.name || "我方"}和${chat.peer?.name || "对方"}`)}-微信聊天${scope === "full" ? "完整长图" : "当前屏"}.jpg`
            : `${safeName(project.projectName)}-朋友圈主页${scope === "full" ? "完整长图" : "当前屏"}.jpg`;
      const artifacts = await saveCaptureArtifacts(capture, name);
      setExportResult({
        src: capture.jpegDataUrl,
        filePath: artifacts.filePath,
        name: artifacts.name || name,
        label,
      });
      notify(`${label} JPG 已保存到下载：${artifacts.name || name}`);
    } catch (error) {
      console.error(error);
      notify(`导出失败：${error?.message || "无法保存到下载"}`);
    } finally {
      if (type === "chat") screenNode?.classList.remove("is-pixel-capturing");
      try {
        await chatPixelCapture?.restore?.();
      } catch (restoreError) {
        console.error("聊天导出预览恢复失败", restoreError);
      } finally {
        setExporting("");
      }
    }
  }

  async function openInMorrowEditor() {
    if (!onCreateAsset || sendingToMorrow) return;
    const isChat = activeWorkspace === "chat";
    if (!isChat) {
      const text = String(draft.text || "").trim();
      const images = creationAssetTransferReferences(draft.images).slice(0, 9);
      if (!text && !images.length) {
        notify("请先填写朋友圈配文或添加图片");
        return;
      }
      setSendingToMorrow(true);
      try {
        await onCreateAsset({
          requestId: `creation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          source: "moments-simulator",
          transferMode: "structured-moments",
          sourceProjectId: project.id || "",
          sourcePostId: draft.id || "",
          contentType: "share",
          text,
          images,
          location: draft.location || "",
          datetime: draft.datetime || "",
          visibility: draft.visibility || "公开",
          tags: [],
        });
      } catch (error) {
        console.error(error);
        notify(error?.message || "无法打开 MORROW 内容编辑器");
      } finally {
        setSendingToMorrow(false);
      }
      return;
    }
    const node = isChat ? (chatCaptureRef.current || chatExportRef.current) : (publishCaptureRef.current || publishExportRef.current);
    if (!node) {
      notify("当前创作预览还没有准备好");
      return;
    }
    setSendingToMorrow(true);
    if (isChat) chatExportRef.current?.classList.add("is-pixel-capturing");
    let chatPixelCapture = null;
    try {
      if (isChat) {
        if (!chatPrivacyExportRef.current?.preparePixelCapture) {
          throw new Error("聊天隐私导出控制器尚未准备完成，请稍后重试");
        }
        chatPixelCapture = await chatPrivacyExportRef.current.preparePixelCapture();
      }
      const capture = await capturePixels(node, {
        pixelRatio: 3,
        kind: isChat ? "chat" : "moments",
      });
      await onCreateAsset({
        requestId: `creation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        source: isChat ? "chat-simulator" : "moments-simulator",
        contentType: isChat ? "case" : "work",
        text: "",
        images: [capture.jpegDataUrl],
        location: "",
        tags: [],
      });
    } catch (error) {
      console.error(error);
      notify(error?.message || "无法打开 MORROW 内容编辑器");
    } finally {
      if (isChat) chatExportRef.current?.classList.remove("is-pixel-capturing");
      try {
        await chatPixelCapture?.restore?.();
      } catch (restoreError) {
        console.error("聊天预览恢复失败", restoreError);
      } finally {
        setSendingToMorrow(false);
      }
    }
  }

  const originalInspectionImages = [...project.posts.flatMap((post) => post.images || []), ...(draft.images || [])];

  return (
    <OriginalStatusProvider images={originalInspectionImages} scopeKey={`${managedProjectPath}|${project.projectId || ""}`} refreshKey={originalInspectionRevision} active={activeWorkspace === "moments"} suppressed={Boolean(exporting)}>
    <div className={`app-shell ${window.desktop ? "desktop-shell" : ""}`}>
      <header className="app-header">
        {lockWorkspace ? (
          <div className="product-mode-title" aria-label={`当前独立工作区：${activeWorkspace === "moments" ? "朋友圈模拟器" : "聊天模拟器"}`}>
            <strong>{activeWorkspace === "moments" ? "朋友圈模拟器" : "聊天模拟器"}</strong>
            <span>独立工作区</span>
          </div>
        ) : (
          <nav className="product-mode-switch" aria-label="模拟器页面">
            <button className={activeWorkspace === "moments" ? "active" : ""} onClick={() => setActiveWorkspace("moments")}>朋友圈</button>
            <button className={activeWorkspace === "chat" ? "active" : ""} onClick={() => setActiveWorkspace("chat")}>聊天</button>
          </nav>
        )}
        <SimulatorToolbar
          activeTheme={activeTheme}
          onNew={activeWorkspace === "chat" ? requestNewChatRecord : requestNewMomentsProject}
          newDisabled={activeWorkspace === "chat" && (!chatRecordStarted || savingChatArchive)}
          onToggleTheme={() => {
            if (activeWorkspace === "chat") setChatTheme((current) => current === "light" ? "dark" : "light");
            else setProject((current) => ({ ...current, theme: current.theme === "light" ? "dark" : "light" }));
          }}
          onImport={openInMorrowEditor}
          importing={sendingToMorrow}
          onProjectManagement={activeWorkspace === "chat" ? openChatArchiveLibrary : openProjectLibrary}
          onSave={activeWorkspace === "chat" ? saveCurrentChatArchive : () => queueProjectSave({ silent: false })}
          onUndo={activeWorkspace === "moments" ? undoLastMomentsChange : undefined}
          undoDisabled={activeWorkspace !== "moments" || projectHistoryRef.current.entries.length === 0}
          saveDisabled={activeWorkspace === "chat" && (!chatRecordStarted || savingChatArchive)}
          saving={activeWorkspace === "chat" ? savingChatArchive : savingProject}
          saveStatus={activeWorkspace === "chat" ? "saved" : projectSaveStatus}
          onDelivery={activeWorkspace === "moments" ? exportDelivery : undefined}
          onDeliveryCopy={activeWorkspace === "moments" && window.desktop?.deliveryCopy ? () => setDeliveryCopyDialog({}) : undefined}
          deliveryDisabled={Boolean(exporting || momentMediaBusy || sendingToMorrow)}
          busy={exporting === "delivery"}
        />
        <input ref={openInputRef} type="file" accept="application/json,.json" hidden onChange={handleBrowserProject} />
      </header>

      {deliveryProgress && <div className="delivery-progress" data-testid="delivery-progress" role="status" aria-live="polite">
        <div><strong>交付输出</strong><span>{deliveryProgress.label}</span></div>
        {deliveryProgress.total > 0 && <progress max={deliveryProgress.total} value={deliveryProgress.current} aria-label="交付输出进度" />}
        <button type="button" data-delivery-control data-testid="delivery-cancel" onClick={cancelDelivery} disabled={Boolean(deliveryProgress.canceling)}>{deliveryProgress.canceling ? "正在取消…" : "取消"}</button>
      </div>}

      {deliveryCopyDialog && <DeliveryCopyDialog
        {...deliveryCopyDialog} projectId={project.projectId} currentFilePath={managedProjectPath}
        onClose={() => setDeliveryCopyDialog(null)}
        onSaved={() => {
          setDeliveryCopyDialog(null);
          if (deliveryCopyDialog.required && deliveryCopyDialog.forProject === latestProjectStateRef.current.project.projectId) {
            void exportDelivery(deliveryCopyDialog.retryCloud);
          }
        }}
      />}
      <>{activeWorkspace === "chat" ? (
          <ChatStudio
          key={chatSessionKey}
          chat={chat}
          onChange={updateChat}
          theme={chatTheme}
          people={people}
            exportRef={chatExportRef}
            captureRef={chatCaptureRef}
          privacyExportRef={chatPrivacyExportRef}
          onExport={(scope) => requestExport("chat", scope)}
          onOpenPeople={() => void refreshPeopleLibrary(false)}
          exporting={exporting === "chat"}
        />
      ) : <SortableWorkspace
        config={simulatorWorkspaceLayout}
        className="workspace"
        sensorDistance={8}
        modules={{
          editor: <aside className="editor-panel">
          <div className="editor-tabs">
            {simulatorEditorTabs.map((tab) => <button key={tab.id} className={activeSection === tab.id ? "active" : ""} onClick={() => setActiveSection(tab.id)}>{tab.id === "profile" ? `${tab.label} · ${project.projectName || "未命名项目"}` : tab.label}</button>)}
            <span className={`project-save-status is-${projectSaveStatus}`} role="status" aria-live="polite">
              {projectSaveStatus === "saving" ? <FloppyDisk size={12} weight="bold" /> : projectSaveStatus === "error" ? <X size={12} weight="bold" /> : <Check size={12} weight="bold" />}
              {projectSaveStatus === "saving" ? "保存中…" : projectSaveStatus === "error" ? "保存失败" : "已保存"}
            </span>
          </div>

          <div className="editor-scroll">
            {activeSection === "social" ? (
              <SocialEditor post={socialPost} people={people} onOpenPeople={() => { setPeopleLibraryOpen(true); void refreshPeopleLibrary(false); }} onGenerateLikes={generateLikes} onAddComment={addComment} onDeleteComment={deleteComment} onBack={() => setActiveSection("content")} />
            ) : activeSection === "profile" ? (
              <section className="form-section">
                <div className="section-heading"><div><span>01</span><strong>个人资料</strong></div><p>同步到右侧个人主页</p></div>
                <Field label="项目"><input value={project.projectName} onChange={(event) => setProject({ ...project, projectName: event.target.value })} /></Field>
                <Field label="微信昵称"><input value={profile.nickname} onChange={(event) => updateProfile("nickname", event.target.value)} /></Field>
                <ProfileAssetUploaders profile={profile} onUpload={uploadProfileImage} onInvalidUpload={() => notify("请拖入图片文件")} onRecrop={recropProfileImage} />
                <Field label="个性签名"><textarea rows="3" value={profile.signature} onChange={(event) => updateProfile("signature", event.target.value)} /></Field>
              </section>
            ) : (
              <>
                <section className="form-section">
                  <div className="section-heading"><div><span>01</span><strong>{draft.id ? "编辑朋友圈" : "新建朋友圈"}</strong></div><button className="text-button" onClick={requestNewPost}><Plus size={15} />新建</button></div>
                  <div className={`series-mode-panel ${project.singleSeriesMode ? "is-active" : ""}`}>
                    <div><strong>连续单图排版</strong><span>同一天逐张发布，新图片从左侧加入，满三张后向上换行</span></div>
                    <button className="mode-switch" type="button" role="switch" aria-checked={project.singleSeriesMode} onClick={() => updateSingleSeriesMode(!project.singleSeriesMode)}>{project.singleSeriesMode ? "已开启" : "已关闭"}</button>
                  </div>
                  <MomentsContentEditor value={draft} onChange={updateUserDraft}
                    onSelectCaption={selectSavedCaption}
                    readOnly={exporting === "delivery"} mediaBusy={momentMediaBusy}
                    variant={simulatorAppManifest.adapters.editor} maxItems={draft.layoutMode === "single-series" ? 1 : 9}
                    media={{ onAdd: addDraftImages, onReplace: (index, files) => replaceDraftImage(draft.images[index]?.id, files),
                      onOpen: (image, index) => imageViewer.open(index, draft.images), onPick: pickDraftImages,
                      renderMedia: ({ item }) => <ThumbnailBackedImage image={item} alt={item.name || "已上传图片"} draggable="false" /> }}
                    date={{ value: draft.datetime, onChange: updateDraftDate, renderInput: ({ value, onChange }) => <DatePickerField value={value} onChange={onChange} /> }}
                    slots={{ afterText: draft.layoutMode === "single-series" && draft.text.trim() ? <p className="series-warning">连续单图排版不能配文：请删除配文，或关闭上方开关。</p> : null,
                      footer: <button className="publish-action" onClick={publishDraft}><Check size={18} weight="bold" />{draft.id ? "保存修改" : "发布到模拟朋友圈"}</button> }} />
                  <input ref={editorImageInputRef} type="file" accept={MOMENTS_IMAGE_ACCEPT} multiple={draft.layoutMode !== "single-series"} hidden onChange={(event) => { addDraftImages(event.target.files); event.target.value = ""; }} />
                </section>

                <section className="form-section published-section">
                  <div className="section-heading"><div><span>02</span><strong>已发布内容</strong></div><div className="section-heading-actions"><p>底部为第1条 · 手动排序优先</p>{project.posts.length > 1 && <button className="text-button" type="button" onClick={openDateReflow}>时间重排</button>}</div></div>
                  {dateReflowOpen && <div className="date-reflow-panel">
                    <label>从第几条开始
                      <select value={dateReflowFromSequence} onChange={(event) => changeDateReflowStart(event.target.value)}>{sortedProjectPosts.map((post, index) => <option key={post.id} value={sortedProjectPosts.length - index}>第{sortedProjectPosts.length - index}条 · {post.text || "无文案朋友圈"}</option>)}</select>
                    </label>
                    <label>该条发布日期
                      <input type="date" value={dateReflowStartDate} onChange={(event) => setDateReflowStartDate(event.target.value)} />
                    </label>
                    <label>后续间隔
                      <select value={dateReflowPattern} onChange={(event) => setDateReflowPattern(event.target.value)}><option value="7-6">7天、6天交替</option><option value="7">每7天</option><option value="6">每6天</option><option value="custom">自定义</option></select>
                      {dateReflowPattern === "custom" && <span className="date-reflow-custom-interval"><input type="number" min="1" max="365" step="1" value={dateReflowCustomInterval} onChange={(event) => setDateReflowCustomInterval(event.target.value)} aria-label="自定义间隔天数" /><em>天</em></span>}
                    </label>
                    <div><button type="button" onClick={() => setDateReflowOpen(false)}>取消</button><button className="primary" type="button" onClick={applyDateReflow}>应用重排</button></div>
                    <small>应用后会覆盖所选范围内旧的手动日期，从选中条目开始统一重新计算。</small>
                  </div>}
                  {!project.posts.length ? <div className="editor-empty">发布后可在这里统一管理</div> : (
                    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handlePostDrag}>
                      <SortableContext items={sortedProjectPosts.map((post) => post.id)} strategy={verticalListSortingStrategy}>
                        <div className="post-list">{sortedProjectPosts.map((post, index) => <SortablePost key={post.id} post={post} sequenceNumber={sortedProjectPosts.length - index} active={post.id === draft.id || post.id === socialPostId} onEdit={editPost} onSocial={(item) => openPostDetail(item.id, true)} onDelete={deletePost} onPostContextMenu={requestCopyPost} />)}</div>
                      </SortableContext>
                    </DndContext>
                  )}
                </section>
              </>
            )}
          </div>
          </aside>,

          publish: <section className="preview-column publish-column">
          <div className="preview-heading">
            <div><span>发布页预览</span><small>{project.theme === "dark" ? "黑色主题" : "白色主题"}</small></div>
            <div className="preview-actions">
              <button onClick={() => requestExport("publish")} disabled={!!exporting}><DownloadSimple size={16} />{exporting === "publish" ? "导出中…" : "导出当前"}</button>
              <button onClick={() => requestExport("batch")} disabled={!!exporting}><DownloadSimple size={16} />{exporting === "batch" ? `${batchProgress.current}/${batchProgress.total}` : "批量导出"}</button>
            </div>
          </div>
          <div className="preview-stage fitted-preview-stage"><FittedPhonePreview><PhoneDeviceFrame ref={publishCaptureRef}><MomentsPublishPreview draft={publishPreviewDraft} theme={previewProject.theme} onPublish={publishDraft} exportRef={publishExportRef} sensors={sensors} onImageDrag={handleImageDrag} onImageOpen={(_, index) => imageViewer.open(index, draft.images)} onTextChange={(text) => updateUserDraft({ text })} onAddImages={addDraftImages} onReplaceImage={(image, __, files) => replaceDraftImage(image.id, files)} onPickImages={pickDraftImages} getImageSrc={(image) => displayImageSrc(image, true)} getImageFallbackSrc={(image) => image?.src || displayImageSrc(image, true)} getFullImageSrc={(image) => image?.src || displayImageSrc(image, true)} /></PhoneDeviceFrame></FittedPhonePreview></div>
          </section>,

          timeline: <section className="preview-column timeline-column">
          <div className="preview-heading">
            <div><span>{timelinePreviewMode === "detail" ? "朋友圈详情" : "个人主页预览"}</span><small>{timelinePreviewMode === "detail" ? "点赞与评论预览" : `${project.posts.length} 条朋友圈`}</small></div>
            <div className="preview-actions">
              <button onClick={() => requestExport(timelinePreviewMode === "detail" ? "detail" : "timeline", "current")} disabled={!!exporting}><DownloadSimple size={17} />{exporting ? "导出中…" : "导出当前"}</button>
              {timelinePreviewMode !== "detail" && <button onClick={() => requestExport("timeline", "full")} disabled={!!exporting}><DownloadSimple size={17} />完整长图</button>}
            </div>
          </div>
          <div className="preview-stage timeline-stage fitted-preview-stage"><FittedPhonePreview>{timelinePreviewMode === "detail" && socialPost ? <PhoneDeviceFrame ref={detailCaptureRef}><DetailPreview profile={profile} post={socialPost} people={people} theme={project.theme} exportRef={detailExportRef} onBack={() => setPreviewMode("timeline")} onImageOpen={(_, index) => imageViewer.open(index, socialPost.images, { postId: socialPost.id })} onReplaceImage={(index, files) => replaceSavedPostImage(socialPost.id, index, files)} /></PhoneDeviceFrame> : <PhoneDeviceFrame ref={timelineCaptureRef}><TimelinePreview profile={previewProject.profile} posts={timelinePreviewPosts} theme={previewProject.theme} exportRef={timelineExportRef} selectedId={socialPostId || draft.id} onOpenPost={(postId) => openPostDetail(postId)} onPostContextMenu={requestCopyPost} /></PhoneDeviceFrame>}</FittedPhonePreview></div>
          </section>,
        }}
      />}

      {imageViewer.element}
      {deliveryResult && <DeliveryErrorDialog result={deliveryResult} relinking={deliveryRelinking} onClose={() => setDeliveryResult(null)} onRetry={() => exportDelivery(deliveryResult.retryCloud)} onRelink={relinkDeliveryOriginal} />}
      {exportResult && <ExportResultPreview result={exportResult} onClose={() => setExportResult(null)} onReveal={() => revealExportedFile(exportResult.filePath)} />}
      {libraryOpen && <ProjectManagementModal kind="moments" records={libraryProjects} categories={projectCategories} categoryFilter={projectCategoryFilter} loading={libraryLoading} openingId={openingProjectId} pinSavingId={projectPinSavingId} onClose={() => setLibraryOpen(false)} onOpen={openManagedProject} onCopy={requestCopyManagedProject} onRename={requestRenameManagedProject} onReveal={revealManagedProject} onDelete={deleteManagedProject} onFilterCategory={setProjectCategoryFilter} onCreateCategory={requestCreateProjectCategory} onRenameCategory={requestRenameProjectCategory} onDeleteCategory={deleteProjectCategory} onReorderProjects={reorderManagedProjects} onAssignCategory={assignProjectCategory} onTogglePin={toggleManagedProjectPin} />}
      <ProjectCopyDialog source={copyProjectSource} saving={copyProjectSaving} onCancel={() => { if (!copyProjectSaving) setCopyProjectSource(null); }} onConfirm={(name, setError) => copyManagedProject(copyProjectSource, name, setError)} />
      <ProjectRenameDialog source={renameProjectSource} saving={renameProjectSaving} onCancel={() => { if (!renameProjectSaving) setRenameProjectSource(null); }} onConfirm={(name, setError) => renameManagedProject(renameProjectSource, name, setError)} />
      <ProjectCategoryDialog source={projectCategoryDialog} saving={projectCategorySaving} onCancel={() => { if (!projectCategorySaving) setProjectCategoryDialog(null); }} onConfirm={(name, setError) => projectCategoryDialog?.mode === "rename" ? renameProjectCategory(projectCategoryDialog.category, name, setError) : createProjectCategory(name, setError)} />
      {postCopyMenu && <div className="post-copy-context-menu" role="menu" aria-label="朋友圈操作" style={{ left: postCopyMenu.x, top: postCopyMenu.y }} onPointerDown={(event) => event.stopPropagation()}>
        <button type="button" role="menuitem" onClick={() => void openPostCopyDialog(postCopyMenu.post.id)}><Copy size={15} />复制到其他项目</button>
        <button type="button" role="menuitem" onClick={() => void collectPostCaption(postCopyMenu.post)}><Plus size={15} />将配文添加到文案库</button>
      </div>}
      <PostCopyTargetDialog source={postCopySource} targets={postCopyTargets} loading={postCopyLoading} saving={postCopySaving} error={postCopyError} onCancel={() => { if (!postCopySaving) setPostCopySource(null); }} onConfirm={copyPostToProject} />
      {chatArchiveOpen && <ProjectManagementModal kind="chat" records={chatArchives} loading={chatArchivesLoading} onOpen={openSavedChat} onReveal={revealSavedChat} onDelete={deleteSavedChat} onClose={() => setChatArchiveOpen(false)} />}
      {chatNewRecordPromptOpen && <ChatNewRecordDialog saving={savingChatArchive} onCancel={() => setChatNewRecordPromptOpen(false)} onDiscard={resetToEmptyChat} onSave={saveAndCreateNewChat} />}
      {peopleLibraryOpen && <PeopleLibraryDialog people={people} busy={peopleLibraryBusy} sharedAvatarSource={sharedAvatarSource} writebackMode="readonly" onRefresh={() => void refreshPeopleLibrary()} onClose={() => setPeopleLibraryOpen(false)} />}</>
      {toast && <div className="toast" data-morrow-export-exclude><Check size={17} weight="bold" />{toast}</div>}
      {duplicateNotice && activeWorkspace === "moments" && !exporting && !sendingToMorrow && <div className="moments-duplicate-notice" data-testid="moments-duplicate-notice" data-morrow-export-exclude role="status" aria-live="polite" aria-atomic="true">
        <div><strong>{duplicateNotice.projectName ? `“${duplicateNotice.projectName}”内有重复内容` : "项目内重复提醒"}</strong>
          {duplicateNotice.messages.map((message, index) => <p key={index}>{message}</p>)}
        </div>
        <button type="button" aria-label="关闭重复提醒" data-testid="moments-duplicate-dismiss" onClick={() => { window.clearTimeout(duplicateFeedbackRef.current.hideTimer); setDuplicateNotice(null); }}><X size={16} /></button>
      </div>}
      {cropper && <ProfileCropModal cropper={cropper} setCropper={setCropper} onCancel={() => setCropper(null)} onConfirm={confirmCrop} busy={cropBusy} />}
    </div>
    </OriginalStatusProvider>
  );
}

export function App({ canonicalAsset = null, onCanonicalChange, lockWorkspace = false, ...props }) {
  return canonicalAsset && !lockWorkspace
    ? <CanonicalMomentsApp canonicalAsset={canonicalAsset} onCanonicalChange={onCanonicalChange} />
    : <StandaloneCreationApp lockWorkspace={lockWorkspace} {...props} />;
}
