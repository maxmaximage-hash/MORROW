import { MOMENTS_IMAGE_ACCEPT, isLivePhotoFile, importLivePhotoFile } from "../../../../../shared/media/live-photo-client.mjs";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowDown,
  ArrowUp,
  Archive,
  ArrowsLeftRight,
  ChatCircleText,
  Check,
  DownloadSimple,
  File,
  FolderOpen,
  ImageSquare,
  Microphone,
  PaperPlaneRight,
  Plus,
  Selection,
  TextT,
  Trash,
  UsersThree,
  X,
} from "@phosphor-icons/react";
import { PhoneDeviceFrame, PhoneNavigationIcon, PhoneStatusDisplay, usePlatformSystemStatus } from "../../shared/moments-preview/index.jsx";
import { PeopleLibraryPicker } from "../../shared/people-library/index.jsx";
import {
  PrivacyCanvas,
  PrivacyControlPanel,
  PrivacyEditor,
  clampPrivacyRect as clampSharedPrivacyRect,
  createPrivacyLayer,
  intersectPrivacyRects,
  logicalRectForElement as sharedLogicalRectForElement,
  normalizePrivacyItem as normalizeSharedPrivacyItem,
  normalizePrivacyLayer as normalizeSharedPrivacyLayer,
  privacyLayerHasActiveMasks,
  privacyLayerHasMasks,
} from "../../shared/privacy-editor/index.jsx";
import {
  TEXT_ANNOTATION_AVAILABLE,
  TextAnnotationCanvas,
  TextAnnotationControlPanel,
  createTextAnnotation,
  createTextAnnotationLayer,
  normalizeTextAnnotationLayer,
  useTextAnnotationFonts,
} from "../../shared/text-annotation/index.jsx";
import { defineModule } from "../../../platform/modules";
import { dataTransferHasImage, eventOccurredWithin, firstDroppedImage } from "./chat-input.js";
import { prepareChatPixelCapture, prepareChatPrivacyExport } from "./privacy-export.js";
import { mergeChatPrivacyRegions } from "./privacy-regions.js";

export const simulatorChatModule = defineModule({
  id: "simulator.wechat-chat",
  name: "微信单聊模拟",
  scope: "application",
  appId: "simulator",
  description: "双人信息、背景时间、实时占位发送和历史消息修改。",
});

const createId = () => crypto.randomUUID();
const CHAT_BACK_COUNT_MIN = 1;
const CHAT_BACK_COUNT_MAX = 99;
const CHAT_BACK_COUNT_RANGE = CHAT_BACK_COUNT_MAX - CHAT_BACK_COUNT_MIN + 1;
const createRandomBackCount = () => CHAT_BACK_COUNT_MIN + Math.floor(Math.random() * CHAT_BACK_COUNT_RANGE);
const stableBackCountFromSeed = (seed) => {
  let hash = 2166136261;
  for (const character of String(seed || "")) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return CHAT_BACK_COUNT_MIN + ((hash >>> 0) % CHAT_BACK_COUNT_RANGE);
};
const normalizeBackCount = (value, seed = "") => {
  if (value === null) return null;
  const count = String(value ?? "").trim();
  if (/^\d+$/.test(count) && /[1-9]/.test(count)) return count;
  return seed ? stableBackCountFromSeed(seed) : createRandomBackCount();
};
const defaultDraft = () => ({ mode: "text", text: "", duration: "", media: "", fileName: "", mimeType: "", amount: "", transferStatus: "pending", activatedAt: 0 });
const validMessageType = (type) => ["text", "voice", "image", "file", "quote", "recall", "transfer"].includes(type) ? type : "text";
const CHAT_PRIVACY_OPTIONS = Object.freeze({
  width: 430,
  height: 932,
  allowedAnchors: ["screen", "message", "avatar", "title", "chatContent"],
  defaultAnchor: "screen",
  relativeAnchors: ["chatContent"],
  smartMasks: {
    selfAvatars: false,
    peerAvatars: false,
    title: false,
  },
});
const defaultPrivacyLayer = () => createPrivacyLayer(CHAT_PRIVACY_OPTIONS);
const defaultTextAnnotationLayer = () => createTextAnnotationLayer();
const defaultHighlightLayer = () => ({ enabled: false, darkness: 50, borderWidth: 3, borderColor: "#ff3b30", items: [] });
const CHAT_TEXT_OPTIONS = Object.freeze({ width: 430, height: 932 });

function normalizePrivacyItem(item = {}, index = 0) {
  return normalizeSharedPrivacyItem(item, index, CHAT_PRIVACY_OPTIONS);
}

function normalizePrivacyLayer(value) {
  return normalizeSharedPrivacyLayer(value, CHAT_PRIVACY_OPTIONS);
}

function normalizeHighlightLayer(value) {
  const source = value && typeof value === "object" ? value : {};
  const darkness = Number(source.darkness);
  const borderWidth = Number(source.borderWidth);
  return {
    enabled: Boolean(source.enabled),
    darkness: Math.max(0, Math.min(90, Number.isFinite(darkness) ? darkness : 50)),
    borderWidth: Math.max(1, Math.min(12, Number.isFinite(borderWidth) ? borderWidth : 3)),
    borderColor: /^#[0-9a-f]{6}$/i.test(String(source.borderColor || "")) ? source.borderColor : "#ff3b30",
    items: Array.isArray(source.items)
      ? source.items.map((item, index) => normalizeSharedPrivacyItem({ ...item, anchor: "screen" }, index, CHAT_PRIVACY_OPTIONS))
      : [],
  };
}

function drawHighlightOverlay(context, { phase, overlay, width, height }) {
  if (!overlay?.enabled) return;
  const items = overlay.items || [];
  context.save();
  if (phase === "under-masks") {
    context.fillStyle = `rgba(0, 0, 0, ${Math.max(0, Math.min(90, Number(overlay.darkness) || 50)) / 100})`;
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = "destination-out";
    items.forEach((item) => context.fillRect(item.x, item.y, item.width, item.height));
  } else if (phase === "above-masks") {
    context.strokeStyle = overlay.borderColor;
    context.lineWidth = overlay.borderWidth;
    items.forEach((item) => context.strokeRect(item.x + context.lineWidth / 2, item.y + context.lineWidth / 2, Math.max(0, item.width - context.lineWidth), Math.max(0, item.height - context.lineWidth)));
  }
  context.restore();
}

function normalizeTimeOffsetMinutes(value) {
  if (value === null || value === undefined || value === "") return null;
  const minutes = Number(value);
  return Number.isFinite(minutes) ? Math.max(0, minutes) : null;
}

function normalizeTransferAmount(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  const amount = Number(raw);
  return Number.isFinite(amount) && amount >= 0 ? raw : "";
}

function formatTransferAmount(value) {
  return Math.max(0, Number(value) || 0).toFixed(2);
}

function localDateTimeValue(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function createDefaultChat() {
  const start = new Date();
  start.setMinutes(0, 0, 0);
  start.setHours(Math.max(0, start.getHours() - 2));
  return {
    backCount: createRandomBackCount(),
    muted: false,
    composerMode: "voice",
    continuousMode: false,
    startAt: localDateTimeValue(start),
    durationMinutes: 120,
    self: { name: "", avatar: "" },
    peer: { name: "", avatar: "" },
    privacyLayer: defaultPrivacyLayer(),
    highlightLayer: defaultHighlightLayer(),
    textAnnotationLayer: defaultTextAnnotationLayer(),
    messages: [],
  };
}

function normalizeMessage(message = {}) {
  return {
    id: message.id || createId(),
    type: validMessageType(message.type),
    direction: message.direction === "incoming" ? "incoming" : "outgoing",
    text: message.text || "",
    quote: message.quote || "",
    image: message.image || message.media || "",
    ...(message.mediaAsset ? { mediaAsset: message.mediaAsset } : {}),
    fileName: message.fileName || "",
    duration: Math.max(1, Math.min(60, Number(message.duration) || 1)),
    unread: Boolean(message.unread),
    transcript: message.transcript || "",
    transcriptExpanded: Boolean(message.transcriptExpanded || message.transcript),
    continuous: Boolean(message.continuous),
    timeOffsetMinutes: normalizeTimeOffsetMinutes(message.timeOffsetMinutes),
    amount: normalizeTransferAmount(message.amount),
    transferStatus: message.transferStatus === "received" ? "received" : "pending",
    transferReceipt: Boolean(message.transferReceipt),
    transferSourceId: message.transferSourceId || "",
    transferReceiptId: message.transferReceiptId || "",
    transferFooter: message.transferFooter || "",
  };
}

function transferFamilyRootId(message) {
  return message?.transferSourceId || message?.id || "";
}

function isTransferFamilyMember(message, rootId) {
  return Boolean(rootId)
    && message?.type === "transfer"
    && (message.id === rootId || message.transferSourceId === rootId);
}

export function normalizeChat(value, stableSeed = "") {
  const fallback = createDefaultChat();
  if (!value || typeof value !== "object") return fallback;
  const legacyMessages = Array.isArray(value.messages)
    ? value.messages.filter((message) => message.type !== "time").map(normalizeMessage)
    : fallback.messages;
  return {
    ...fallback,
    ...value,
    backCount: normalizeBackCount(value.backCount, stableSeed),
    composerMode: value.composerMode === "text" ? "text" : "voice",
    continuousMode: Boolean(value.continuousMode),
    startAt: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value.startAt || "") ? value.startAt : fallback.startAt,
    durationMinutes: Math.max(1, Math.min(24 * 60, Number(value.durationMinutes) || fallback.durationMinutes)),
    self: {
      ...(value.self && typeof value.self === "object" ? value.self : {}),
      name: value.self?.name ?? value.selfName ?? fallback.self.name,
      avatar: value.self?.avatar ?? value.selfAvatar ?? fallback.self.avatar,
      avatarSource: value.self?.avatarSource || null,
      avatarMedia: value.self?.avatarMedia || null,
      avatarSourceStatus: value.self?.avatarSourceStatus || "",
      avatarSourceSnapshot: Boolean(value.self?.avatarSourceSnapshot),
    },
    peer: {
      ...(value.peer && typeof value.peer === "object" ? value.peer : {}),
      name: value.peer?.name ?? value.title ?? fallback.peer.name,
      avatar: value.peer?.avatar ?? value.peerAvatar ?? fallback.peer.avatar,
      avatarSource: value.peer?.avatarSource || null,
      avatarMedia: value.peer?.avatarMedia || null,
      avatarSourceStatus: value.peer?.avatarSourceStatus || "",
      avatarSourceSnapshot: Boolean(value.peer?.avatarSourceSnapshot),
    },
    privacyLayer: normalizePrivacyLayer(value.privacyLayer),
    highlightLayer: normalizeHighlightLayer(value.highlightLayer),
    textAnnotationLayer: normalizeTextAnnotationLayer(value.textAnnotationLayer, CHAT_TEXT_OPTIONS),
    messages: legacyMessages,
  };
}

function voiceWidth(duration) {
  const samples = [
    [1, 78],
    [2, 84],
    [5, 111],
    [6, 120],
    [9, 147],
    [10, 156],
    [11, 157],
    [12, 158],
    [15, 161],
    [16, 162],
    [20, 166],
    [23, 169],
    [28, 174],
    [32, 178],
    [33, 179],
    [60, 204],
  ];
  const seconds = Math.max(1, Math.min(60, Number(duration) || 1));
  for (let index = 1; index < samples.length; index += 1) {
    const [endSeconds, endWidth] = samples[index];
    const [startSeconds, startWidth] = samples[index - 1];
    if (seconds <= endSeconds) {
      const progress = (seconds - startSeconds) / (endSeconds - startSeconds);
      return startWidth + ((endWidth - startWidth) * progress);
    }
  }
  return samples.at(-1)[1];
}

function scheduledMessages(messages, startAt, durationMinutes) {
  const start = new Date(startAt);
  const safeStart = Number.isNaN(start.getTime()) ? new Date() : start;
  const count = messages.length;
  if (count <= 1) return messages.map((message) => ({ ...message, simulatedAt: safeStart }));

  const transitions = messages.slice(1);
  const continuousCount = transitions.filter((message) => message.continuous).length;
  const regularCount = transitions.length - continuousCount;
  const continuousGap = continuousCount
    ? Math.min(1, durationMinutes / transitions.length)
    : 0;
  const regularGap = regularCount
    ? Math.max(0, durationMinutes - (continuousGap * continuousCount)) / regularCount
    : continuousGap;
  let elapsedMinutes = 0;

  return messages.map((message, index) => {
    if (index > 0) elapsedMinutes += message.continuous ? continuousGap : regularGap;
    const automaticOffset = Math.round(elapsedMinutes);
    const timeOffsetMinutes = message.timeOffsetMinutes === null
      ? automaticOffset
      : Math.min(durationMinutes, message.timeOffsetMinutes);
    return {
      ...message,
      simulatedAt: new Date(safeStart.getTime() + Math.round(timeOffsetMinutes * 60_000)),
      scheduleOffsetMinutes: timeOffsetMinutes,
      scheduleSourceIndex: index,
    };
  }).sort((left, right) => (
    left.scheduleOffsetMinutes - right.scheduleOffsetMinutes
    || left.scheduleSourceIndex - right.scheduleSourceIndex
  ));
}

const WECHAT_TIME_LABEL_GAP_MS = 5 * 60_000;
function formatMessageTime(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function parseMessageClock(value, startAt, durationMinutes) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || "").trim());
  if (!match) return { ok: false, error: "请输入 HH:MM 格式的时间" };
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return { ok: false, error: "请输入有效时间" };

  const start = new Date(startAt);
  const end = new Date(start.getTime() + durationMinutes * 60_000);
  const candidate = new Date(start);
  candidate.setHours(hours, minutes, 0, 0);
  if (candidate < start && end.getDate() !== start.getDate()) candidate.setDate(candidate.getDate() + 1);
  if (candidate < start || candidate > end) {
    return {
      ok: false,
      error: `时间需在 ${formatMessageTime(start)}—${formatMessageTime(end)} 内`,
    };
  }
  return {
    ok: true,
    offsetMinutes: Math.round((candidate.getTime() - start.getTime()) / 60_000),
  };
}

function EditableMessageTime({ value, canClear, onCommit, onSelect }) {
  const inputRef = useRef(null);
  const cancelRef = useRef(false);
  const committingRef = useRef(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!editing) setDraft(value);
  }, [editing, value]);

  useEffect(() => {
    if (!error) return undefined;
    const timer = window.setTimeout(() => setError(""), 2800);
    return () => window.clearTimeout(timer);
  }, [error]);

  useEffect(() => {
    if (!editing) return;
    window.requestAnimationFrame(() => inputRef.current?.select());
  }, [editing]);

  const commit = () => {
    if (committingRef.current) return;
    if (cancelRef.current) {
      cancelRef.current = false;
      return;
    }
    committingRef.current = true;
    const result = onCommit?.(draft) || { ok: true };
    if (!result.ok) {
      setDraft(value);
      setError(result.error || "时间修改失败");
    } else {
      setError("");
    }
    setEditing(false);
    window.requestAnimationFrame(() => {
      committingRef.current = false;
    });
  };

  return (
    <div className={`wechat-chat-time-editor ${error ? "has-error" : ""}`} onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
      {editing ? (
        <input
          ref={inputRef}
          autoFocus
          value={draft}
          inputMode="numeric"
          maxLength={5}
          aria-label="编辑消息时间"
          placeholder={canClear ? "删除即连续" : "首条必填"}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            } else if (event.key === "Escape") {
              event.preventDefault();
              cancelRef.current = true;
              setDraft(value);
              setError("");
              setEditing(false);
            }
          }}
        />
      ) : (
        <button
          className="wechat-chat-time-button"
          type="button"
          aria-label={`修改消息时间 ${value}`}
          onClick={() => {
            onSelect?.();
            setDraft(value);
            setError("");
            committingRef.current = false;
            setEditing(true);
          }}
        >
          {value}
        </button>
      )}
      {error && <span className="wechat-chat-time-error" role="status">{error}</span>}
    </div>
  );
}

async function fileToData(file, callback) {
  if (!file) return;
  if (isLivePhotoFile(file)) {
    try {
      const mediaAsset = await importLivePhotoFile(file, { stableMedia: true });
      callback({ media: mediaAsset.src, mediaAsset, fileName: file.name, mimeType: "image/jpeg", mode: "image" });
    } catch (error) { window.alert(error?.message || "Live Photo 导入失败"); }
    return;
  }
  const reader = new FileReader();
  reader.onload = () => callback({
    media: String(reader.result || ""),
    mediaAsset: null,
    fileName: file.name || "文件",
    mimeType: file.type || "",
    mode: file.type?.startsWith("image/") ? "image" : "file",
  });
  reader.readAsDataURL(file);
}

const CHAT_AVATAR_FALLBACK = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(`
  <svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
    <rect width="120" height="120" rx="10" fill="#d6d6d6"/>
    <circle cx="60" cy="43" r="22" fill="#f1f1f1"/>
    <path d="M21 112c3-27 17-40 39-40s36 13 39 40" fill="#f1f1f1"/>
  </svg>
`)}`;

function ChatAvatar({ src, alt }) {
  return (
    <span className="wechat-chat-avatar">
      <img
        src={src || CHAT_AVATAR_FALLBACK}
        alt={alt}
        onError={(event) => {
          const image = event.currentTarget;
          if (image.dataset.fallbackAvatar === "true") return;
          image.dataset.fallbackAvatar = "true";
          image.src = CHAT_AVATAR_FALLBACK;
        }}
      />
    </span>
  );
}

function VoiceContent({ message }) {
  return (
    <div className="wechat-voice-content">
      {message.direction === "incoming" && <i className="wechat-native-voice-wave" />}
      <span>{message.duration}&quot;</span>
      {message.direction === "outgoing" && <i className="wechat-native-voice-wave is-outgoing-wave" />}
    </div>
  );
}

function TranscriptEditor({ message, onChange, onBlur }) {
  const inputRef = useRef(null);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const text = message.transcript || "";
    const computed = getComputedStyle(input);
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (context) context.font = `${computed.fontWeight} ${computed.fontSize} ${computed.fontFamily}`;
    const measuredWidth = text
      ? Math.max(...text.split("\n").map((line) => context?.measureText(line || " ").width || 0))
      : 270;
    const horizontalPadding = Number.parseFloat(computed.paddingLeft) + Number.parseFloat(computed.paddingRight);
    const width = text ? Math.min(294, Math.max(64, Math.ceil(measuredWidth + horizontalPadding + 2))) : 294;
    input.style.width = `${width}px`;
    input.style.height = "0px";
    input.style.height = `${Math.max(44, input.scrollHeight)}px`;
  }, [message.transcript]);
  return (
    <textarea
      ref={inputRef}
      className="wechat-transcript"
      rows="1"
      value={message.transcript}
      placeholder="在这里输入语音转文字内容"
      autoFocus
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => onChange?.(message, event.target.value)}
      onBlur={() => onBlur?.(message)}
    />
  );
}

function TransferMessage({ message }) {
  const received = message.transferStatus === "received";
  const incoming = message.direction === "incoming";
  const status = received
    ? (message.transferReceipt || incoming ? "已收款" : "已被接收")
    : (incoming ? "请收款" : "你发起了一笔转账");
  const footer = message.transferFooter || (incoming ? "微信转账" : "转账");
  return (
    <div className={`wechat-transfer-card is-${message.transferStatus}`}>
      <span className="wechat-transfer-tail" aria-hidden="true" />
      <div className="wechat-transfer-main">
        <span className={`wechat-transfer-icon ${received ? "is-received" : "is-pending"}`} aria-hidden="true" />
        <span className="wechat-transfer-copy">
          <strong>¥{formatTransferAmount(message.amount)}</strong>
          <small>{status}</small>
        </span>
      </div>
      <div className="wechat-transfer-footer">{footer}</div>
    </div>
  );
}

function ChatMessage({ message, chat, selected, compactAfter, onSelect, onToggleTranscript, onTranscriptChange, onTranscriptBlur, onCollectTransfer }) {
  if (message.type === "recall") {
    return <div className={`wechat-chat-system ${selected ? "is-selected" : ""}`} onClick={() => onSelect?.(message)}>{message.text || `"${chat.peer.name}" 撤回了一条消息`}</div>;
  }
  const incoming = message.direction === "incoming";
  const identity = incoming ? chat.peer : chat.self;
  const selectMessage = (event) => {
    event.stopPropagation();
    onSelect?.(message);
  };
  const toggleTranscript = (event) => {
    event.stopPropagation();
    onToggleTranscript?.(message);
  };
  return (
    <div className={`wechat-message-row is-${message.direction} is-${message.type} ${message.continuous ? "is-continuous" : ""} ${compactAfter ? "is-continuous-after" : ""} ${message.pending ? "is-pending" : ""} ${selected ? "is-selected" : ""}`} onClick={selectMessage} role="button" tabIndex={0}>
      {incoming && <ChatAvatar src={identity.avatar} alt={`${identity.name}头像`} />}
      <div className="wechat-message-content">
        {message.type === "image" ? (
          <img className="wechat-image-message" src={message.image || "./chat/sample-message.png"} alt="聊天图片" />
        ) : message.type === "file" ? (
          <div className="wechat-file-message"><span><strong>{message.fileName || "未命名文件"}</strong><small>文件</small></span><File size={34} weight="duotone" /></div>
        ) : message.type === "transfer" ? (
          <TransferMessage message={message} />
        ) : (
          <div className={`wechat-bubble is-${message.type}`} style={message.type === "voice" ? { width: `${voiceWidth(message.duration)}px` } : undefined} onClick={message.type === "voice" ? toggleTranscript : undefined}>
            {message.type === "voice" ? <VoiceContent message={message} /> : (
              <>
                <span>{message.text || (message.pending ? "输入消息内容" : "")}</span>
                {message.type === "quote" && message.quote && <small>{message.quote}</small>}
              </>
            )}
          </div>
        )}
        {message.type === "voice" && message.transcriptExpanded && (
          <TranscriptEditor message={message} onChange={onTranscriptChange} onBlur={onTranscriptBlur} />
        )}
      </div>
      {message.type === "transfer" && message.transferStatus === "pending" && selected && (
        <button className="wechat-transfer-collect" type="button" onClick={(event) => { event.stopPropagation(); onCollectTransfer?.(message); }}>收款</button>
      )}
      {message.type === "voice" && message.unread && <div className="wechat-voice-unread"><i /><span>转文字</span></div>}
      {!incoming && <ChatAvatar src={identity.avatar} alt={`${identity.name}头像`} />}
    </div>
  );
}

function SortableChatMessageBlock({ message, continuousWithPrevious, dropTarget, children }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: message.id,
    disabled: Boolean(message.pending),
  });
  const { onPointerDown, ...remainingListeners } = listeners || {};
  return (
    <div
      ref={setNodeRef}
      data-message-id={message.id}
      data-reorderable={!message.pending ? "true" : "false"}
      className={`wechat-message-block ${continuousWithPrevious ? "is-continuous-with-previous" : ""} ${isDragging ? "is-dragging" : ""} ${dropTarget?.id === message.id ? `is-drop-${dropTarget.placement}` : ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      {...attributes}
      {...remainingListeners}
      onPointerDown={(event) => {
        if (event.target.closest("button, textarea, input, select")) return;
        onPointerDown?.(event);
      }}
    >
      {children}
    </div>
  );
}

function elementMessageId(element) {
  return element?.closest?.("[data-message-id]")?.getAttribute("data-message-id") || "";
}

function privacyMessageBlock(screen, messageId) {
  if (!screen || !messageId) return null;
  return Array.from(screen.querySelectorAll("[data-message-id]"))
    .find((candidate) => candidate.getAttribute("data-message-id") === messageId) || null;
}

function privacyElementForItem(screen, item) {
  if (!screen || item.anchor === "screen") return null;
  if (item.anchor === "title") return screen.querySelector(".wechat-chat-nav > strong");
  const block = privacyMessageBlock(screen, item.messageId);
  if (!block) return null;
  if (item.anchor === "avatar") return block.querySelector(".wechat-chat-avatar");
  if (item.anchor === "message") return block.querySelector(".wechat-message-content");
  return block;
}

function logicalRectForElement(screen, element, padding = 0) {
  return sharedLogicalRectForElement(screen, element, {
    width: CHAT_PRIVACY_OPTIONS.width,
    height: CHAT_PRIVACY_OPTIONS.height,
    padding,
  });
}

function privacyMessageClipRect(screen) {
  return logicalRectForElement(screen, screen?.querySelector(".wechat-chat-messages"));
}

function privacyItemClipsToMessages(item) {
  return item?.anchor === "chatContent" || item?.anchor === "message" || item?.anchor === "avatar";
}

function visiblePrivacyRect(screen, rect, clipToMessages) {
  if (!rect || !clipToMessages) return rect;
  return intersectPrivacyRects(rect, privacyMessageClipRect(screen));
}

function clampPrivacyRect(rect) {
  return clampSharedPrivacyRect(rect, CHAT_PRIVACY_OPTIONS);
}

function resolvedPrivacyRect(screen, item) {
  if (item.anchor === "chatContent") {
    const block = privacyMessageBlock(screen, item.messageId);
    const blockRect = logicalRectForElement(screen, block);
    if (!blockRect) return null;
    return clampPrivacyRect({
      x: blockRect.x + item.x,
      y: blockRect.y + item.y,
      width: item.width,
      height: item.height,
    });
  }
  const anchoredElement = privacyElementForItem(screen, item);
  return logicalRectForElement(screen, anchoredElement, item.anchor === "avatar" ? 2 : 3) || clampPrivacyRect({
    x: item.x,
    y: item.y,
    width: item.width,
    height: item.height,
  });
}

function privacyPatchForAbsoluteRect(screen, rect, preferredMessageId = "") {
  const messageBlocks = Array.from(screen?.querySelectorAll?.("[data-message-id][data-reorderable=\"true\"]") || []);
  const candidates = messageBlocks
    .map((block) => {
      const blockRect = logicalRectForElement(screen, block);
      if (!blockRect) return null;
      const overlapWidth = Math.max(0, Math.min(rect.x + rect.width, blockRect.x + blockRect.width) - Math.max(rect.x, blockRect.x));
      const overlapHeight = Math.max(0, Math.min(rect.y + rect.height, blockRect.y + blockRect.height) - Math.max(rect.y, blockRect.y));
      return {
        block,
        blockRect,
        messageId: block.getAttribute("data-message-id") || "",
        overlapArea: overlapWidth * overlapHeight,
      };
    })
    .filter(Boolean);
  const preferred = candidates.find((candidate) => candidate.messageId === preferredMessageId && candidate.overlapArea > 0);
  const best = preferred || candidates.sort((left, right) => right.overlapArea - left.overlapArea)[0];
  if (best?.overlapArea > 0) {
    return {
      anchor: "chatContent",
      messageId: best.messageId,
      x: rect.x - best.blockRect.x,
      y: rect.y - best.blockRect.y,
      width: rect.width,
      height: rect.height,
    };
  }
  return {
    anchor: "screen",
    messageId: "",
    ...clampPrivacyRect(rect),
  };
}

function smartPrivacyRegions(screen, layer) {
  if (!screen) return [];
  const regions = [];
  const screenRect = screen.getBoundingClientRect();
  const appendElements = (selector, kind, label, padding) => {
    Array.from(screen.querySelectorAll(selector)).forEach((element, index) => {
      const elementRect = element.getBoundingClientRect();
      const clippingRect = element.closest(".wechat-chat-messages")?.getBoundingClientRect() || screenRect;
      if (
        elementRect.right <= screenRect.left
        || elementRect.left >= screenRect.right
        || elementRect.bottom <= screenRect.top
        || elementRect.top >= screenRect.bottom
        || elementRect.right <= clippingRect.left
        || elementRect.left >= clippingRect.right
        || elementRect.bottom <= clippingRect.top
        || elementRect.top >= clippingRect.bottom
      ) return;
      const rect = logicalRectForElement(screen, element, padding);
      if (!rect) return;
      regions.push({
        id: `smart-${kind}-${elementMessageId(element) || index}`,
        kind,
        label,
        rect,
        clipToMessages: kind !== "title",
      });
    });
  };
  if (layer.smartMasks?.selfAvatars) {
    appendElements(".wechat-message-row.is-outgoing .wechat-chat-avatar", "self-avatar", "我方头像", 2);
  }
  if (layer.smartMasks?.peerAvatars) {
    appendElements(".wechat-message-row.is-incoming .wechat-chat-avatar", "peer-avatar", "对方头像", 2);
  }
  if (layer.smartMasks?.title) {
    appendElements(".wechat-chat-nav > strong", "title", "聊天名称", 3);
  }
  return regions;
}

function alignedPrivacySample(destinationRect) {
  return {
    sourceRect: { ...destinationRect },
    destinationRect: { ...destinationRect },
  };
}

async function waitForPrivacyCaptureImages(node) {
  const images = Array.from(node.querySelectorAll("img"));
  await Promise.all(images.map(async (image) => {
    if (!image.complete) {
      await new Promise((resolve) => {
        const finish = () => resolve();
        image.addEventListener("load", finish, { once: true });
        image.addEventListener("error", finish, { once: true });
        window.setTimeout(finish, 600);
      });
    }
    if (typeof image.decode === "function") {
      try {
        await image.decode();
      } catch {
        // The capture can still proceed with a browser-decoded or failed optional image.
      }
    }
  }));
}

async function captureChatPrivacySource({ target }) {
  if (!window.desktop?.capturePreviewPixels) {
    throw new Error("隐私打码实时预览需要在 MORROW 桌面版 4178 中运行");
  }
  const rect = target.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) throw new Error("聊天预览当前不可见");
  const hiddenNodes = [
    target.querySelector(".wechat-privacy-canvas"),
    target.querySelector(".wechat-privacy-editor"),
    target.querySelector(".wechat-highlight-editor"),
    target.querySelector(".wechat-text-layer"),
  ].filter(Boolean);
  const previousVisibility = hiddenNodes.map((node) => node.style.visibility);
  const previousCaptureNode = target.getAttribute("data-morrow-capture-node");
  const captureNodeId = `chat-privacy-${crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
  target.setAttribute("data-morrow-capture-node", captureNodeId);
  hiddenNodes.forEach((node) => { node.style.visibility = "hidden"; });
  try {
    await waitForPrivacyCaptureImages(target);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const capture = await window.desktop.capturePreviewPixels({
      rect: {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      },
      captureNodeId,
      targetWidth: 430,
      targetHeight: 932,
    });
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = capture.pngDataUrl;
    });
    return { image };
  } finally {
    hiddenNodes.forEach((node, index) => { node.style.visibility = previousVisibility[index]; });
    if (previousCaptureNode == null) target.removeAttribute("data-morrow-capture-node");
    else target.setAttribute("data-morrow-capture-node", previousCaptureNode);
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

function resolveChatPrivacyRegions({ target, layer }) {
  const manualRegions = layer.manualEnabled === false ? [] : layer.items.map((item) => ({
    id: item.id,
    kind: "manual",
    item,
    rect: resolvedPrivacyRect(target, item),
    clipToMessages: privacyItemClipsToMessages(item),
    anchor: item.anchor,
  }));
  return mergeChatPrivacyRegions({
    manualRegions,
    smartRegions: smartPrivacyRegions(target, layer),
  });
}

function resolveChatPrivacySamples({ target, region }) {
  const destinationRect = visiblePrivacyRect(target, region.rect, region.clipToMessages);
  if (!destinationRect || destinationRect.width <= 0 || destinationRect.height <= 0) return [];
  return [alignedPrivacySample(destinationRect)];
}

function subscribeChatPrivacyLayout({ target, onChange }) {
  const messages = target?.querySelector(".wechat-chat-messages");
  if (!messages) return undefined;
  messages.addEventListener("scroll", onChange, { passive: true });
  return () => messages.removeEventListener("scroll", onChange);
}

const CHAT_PRIVACY_EDITOR_CLASSES = Object.freeze({
  overlay: "wechat-privacy-editor",
  region: "wechat-privacy-region",
  selected: "is-selected",
  smart: "is-smart",
  draft: "wechat-privacy-draft",
  resizeHandle: "",
});

const CHAT_PRIVACY_PANEL_CLASSES = Object.freeze({
  inner: "chat-privacy-panel-inner",
  heading: "chat-privacy-panel-heading",
  section: "chat-privacy-panel-section",
  toolGroup: "chat-privacy-tool-group",
  selectionMode: "chat-privacy-selection-mode",
  intensity: "chat-privacy-intensity",
  smartGroup: "chat-privacy-smart-group",
  check: "chat-privacy-check",
  layerActions: "chat-privacy-layer-actions",
  danger: "danger",
  active: "is-active",
});

function resolveChatPrivacyItemRect({ target, item }) {
  return resolvedPrivacyRect(target, item);
}

function resolveChatPrivacyVisibleRect({ target, rect, item, region }) {
  return visiblePrivacyRect(
    target,
    rect,
    region?.clipToMessages ?? privacyItemClipsToMessages(item),
  );
}

function createChatPrivacyItemFromRect({ target, rect, preferredItem }) {
  return {
    ...privacyPatchForAbsoluteRect(target, rect, preferredItem?.messageId),
    ...(preferredItem?.rotation != null ? { rotation: preferredItem.rotation } : {}),
  };
}

function HighlightControlPanel({ layer, selectedId, onToggle, onDarknessChange, onBorderWidthChange, onBorderColorChange, onDeleteSelected, onClear }) {
  const enabled = Boolean(layer?.enabled);
  return (
    <section className="chat-privacy-panel-section chat-highlight-section">
      <label>高亮打码</label>
      <button className={`chat-highlight-toggle ${enabled ? "is-active" : ""}`} type="button" role="checkbox" aria-checked={enabled} onClick={onToggle}>
        <span className="chat-privacy-check">{enabled && <Check size={11} weight="bold" />}</span><Selection size={16} />高亮框选
      </button>
      {enabled && <div className="chat-highlight-controls">
        <label>背景暗度 <b>{layer.darkness}%</b><input type="range" min="0" max="90" value={layer.darkness} onInput={(event) => onDarknessChange(Number(event.currentTarget.value))} /></label>
        <label>边框粗细 <b>{layer.borderWidth}px</b><input type="range" min="1" max="12" value={layer.borderWidth} onInput={(event) => onBorderWidthChange(Number(event.currentTarget.value))} /></label>
        <label>边框颜色 <input type="color" value={layer.borderColor} onInput={(event) => onBorderColorChange(event.currentTarget.value)} /></label>
        <button type="button" disabled={!selectedId} onClick={onDeleteSelected}>删除所选高亮框</button>
        <button className="danger" type="button" disabled={!layer.items.length} onClick={onClear}>清除全部高亮框</button>
      </div>}
    </section>
  );
}

export function WechatChatPreview({
  chat,
  theme,
  messages,
  exportRef,
  captureRef,
  selectedMessageId,
  scrollAnchorMessageId,
  onSelectMessage,
  onBlankClick,
  onToggleTranscript,
  onTranscriptChange,
  onTranscriptBlur,
  onCollectTransfer,
  onReorderMessage,
  onMessageTimeChange,
  onComposerModeChange,
  onBackCountChange,
  timeNotice,
  privacyLayer,
  highlightLayer,
  privacyEditing,
  privacyTool,
  selectedPrivacyId,
  onSelectPrivacy,
  onAddPrivacy,
  onUpdatePrivacy,
  highlightEditing,
  selectedHighlightId,
  onSelectHighlight,
  onAddHighlight,
  onUpdateHighlight,
  privacyCanvasRef,
  privacyExportRef,
  textAnnotationLayer,
  textEditing,
  selectedTextAnnotationId,
  onSelectTextAnnotation,
  onUpdateTextAnnotation,
  applyTextFontPreview,
  previewScale = 1,
}) {
  const messageRef = useRef(null);
  const screenRef = useRef(null);
  const messageLayoutRef = useRef({ ids: [], anchorId: null, anchorTop: null });
  const systemStatus = usePlatformSystemStatus();
  const [exportStatusSnapshot, setExportStatusSnapshot] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const timeline = useMemo(() => scheduledMessages(messages, chat.startAt, chat.durationMinutes), [messages, chat.startAt, chat.durationMinutes]);
  const sortableMessageIds = useMemo(() => timeline.filter((message) => !message.pending).map((message) => message.id), [timeline]);
  useEffect(() => {
    if (!privacyExportRef) return undefined;
    const privacyCaptureActive = Boolean(
      (privacyLayer?.previewVisible && privacyLayerHasActiveMasks(privacyLayer))
      || highlightLayer?.enabled,
    );
    const controller = {
      prepare: () => prepareChatPrivacyExport({
        messages: messageRef.current,
        privacyCanvas: privacyCaptureActive ? privacyCanvasRef.current : null,
        requirePrivacy: privacyCaptureActive,
        freezeStatus: () => setExportStatusSnapshot({
          ...systemStatus,
          now: new Date(systemStatus.now),
        }),
        restoreStatus: () => setExportStatusSnapshot(null),
      }),
      preparePixelCapture: () => prepareChatPixelCapture({
        privacyCanvas: privacyCaptureActive ? privacyCanvasRef.current : null,
        requirePrivacy: privacyCaptureActive,
        freezeStatus: () => setExportStatusSnapshot({
          ...systemStatus,
          now: new Date(systemStatus.now),
        }),
        restoreStatus: () => setExportStatusSnapshot(null),
      }),
    };
    privacyExportRef.current = controller;
    return () => {
      if (privacyExportRef.current === controller) privacyExportRef.current = null;
    };
  }, [highlightLayer?.enabled, privacyCanvasRef, privacyExportRef, privacyLayer, systemStatus]);

  useLayoutEffect(() => {
    const node = messageRef.current;
    if (!node) return;
    const ids = timeline.map((message) => message.id);
    const previous = messageLayoutRef.current;
    const anchorId = scrollAnchorMessageId || selectedMessageId || null;
    const anchor = anchorId ? node.querySelector(`[data-message-id="${anchorId}"]`) : null;
    if (anchor && previous.anchorId === anchorId && previous.anchorTop != null) {
      const nodeRect = node.getBoundingClientRect();
      const currentTop = anchor.getBoundingClientRect().top - nodeRect.top;
      const renderedScale = node.clientHeight ? nodeRect.height / node.clientHeight : 1;
      node.scrollTop += (currentTop - previous.anchorTop) / Math.max(renderedScale, .01);
    } else if (!previous.ids.length) {
      node.scrollTop = node.scrollHeight;
    } else {
      const previousIds = new Set(previous.ids);
      const addedIndexes = ids.map((id, index) => previousIds.has(id) ? -1 : index).filter((index) => index >= 0);
      const lastMessageChanged = ids.at(-1) !== previous.ids.at(-1);
      if ((addedIndexes.length && addedIndexes.every((index) => index >= previous.ids.length)) || lastMessageChanged) node.scrollTop = node.scrollHeight;
    }
    const settledAnchor = anchorId ? node.querySelector(`[data-message-id="${anchorId}"]`) : null;
    messageLayoutRef.current = {
      ids,
      anchorId,
      anchorTop: settledAnchor ? settledAnchor.getBoundingClientRect().top - node.getBoundingClientRect().top : null,
    };
  }, [timeline, scrollAnchorMessageId, selectedMessageId]);

  const dragPlacement = (activeId, overId) => {
    const from = sortableMessageIds.indexOf(String(activeId));
    const to = sortableMessageIds.indexOf(String(overId));
    return from >= 0 && to >= 0 && from < to ? "after" : "before";
  };

  const handleDragOver = ({ active, over }) => {
    if (!over || active.id === over.id) {
      setDropTarget(null);
      return;
    }
    setDropTarget({ id: String(over.id), placement: dragPlacement(active.id, over.id) });
  };

  const handleDragEnd = ({ active, over }) => {
    if (over && active.id !== over.id) onReorderMessage?.(String(active.id), String(over.id), dragPlacement(active.id, over.id));
    setDropTarget(null);
  };

  const setScreenNode = useCallback((node) => {
    screenRef.current = node;
    if (typeof exportRef === "function") exportRef(node);
    else if (exportRef) exportRef.current = node;
  }, [exportRef]);
  const privacyContentKey = useMemo(() => JSON.stringify({
    theme,
    self: { name: chat.self.name, avatar: `${String(chat.self.avatar || "").slice(0, 72)}:${String(chat.self.avatar || "").length}` },
    peer: { name: chat.peer.name, avatar: `${String(chat.peer.avatar || "").slice(0, 72)}:${String(chat.peer.avatar || "").length}` },
    startAt: chat.startAt,
    durationMinutes: chat.durationMinutes,
    messages: messages.map((message) => ({
      id: message.id,
      type: message.type,
      direction: message.direction,
      text: message.text,
      image: `${String(message.image || "").slice(0, 72)}:${String(message.image || "").length}`,
      duration: message.duration,
      transcript: message.transcript,
      transcriptExpanded: message.transcriptExpanded,
      amount: message.amount,
      transferStatus: message.transferStatus,
      pending: message.pending,
      timeOffsetMinutes: message.timeOffsetMinutes,
    })),
  }), [chat.durationMinutes, chat.peer, chat.self, chat.startAt, messages, theme]);
  return (
    <PhoneDeviceFrame ref={captureRef} className="wechat-chat-device">
      <div
        className={`wechat-chat-screen theme-${theme}`}
        ref={setScreenNode}
        onClick={onBlankClick}
      >
        <div className="wechat-chat-top">
          <PhoneStatusDisplay value={exportStatusSnapshot || systemStatus} />
          <div className="wechat-chat-nav">
            <button
              className="wechat-chat-back"
              type="button"
              aria-label={chat.backCount == null ? "设置返回消息数" : `修改返回消息数，当前 ${chat.backCount}`}
              onClick={(event) => {
                event.stopPropagation();
                onBackCountChange?.();
              }}
            >
              <PhoneNavigationIcon type="back" />
              {chat.backCount != null
                ? <span className="wechat-chat-back-count">{chat.backCount}</span>
                : <span className="wechat-chat-back-add" aria-hidden="true" />}
            </button>
            <strong>
              <span>{chat.peer.name || "微信好友"}</span>
            </strong>
            <PhoneNavigationIcon type="more" className="wechat-chat-more" />
          </div>
        </div>
        {timeNotice && <div className="wechat-chat-time-notice" role="status">{timeNotice}</div>}
        <div className="wechat-chat-messages" ref={messageRef}>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragOver={handleDragOver}
            onDragEnd={handleDragEnd}
            onDragCancel={() => setDropTarget(null)}
          >
            <SortableContext items={sortableMessageIds} strategy={verticalListSortingStrategy}>
              {timeline.map((message, index) => {
                const previous = timeline[index - 1]?.simulatedAt;
                const gapFromPrevious = previous ? message.simulatedAt - previous : Number.POSITIVE_INFINITY;
                const continuousWithPrevious = gapFromPrevious < WECHAT_TIME_LABEL_GAP_MS;
                const nextMessage = timeline[index + 1];
                const compactAfter = Boolean(nextMessage) && (nextMessage.simulatedAt - message.simulatedAt) < WECHAT_TIME_LABEL_GAP_MS;
                const showTime = !previous || !continuousWithPrevious;
                const selected = selectedMessageId === message.id;
                return (
                  <SortableChatMessageBlock key={message.id} message={message} continuousWithPrevious={continuousWithPrevious} dropTarget={dropTarget}>
                    {(showTime || (selected && !message.pending)) && (
                      message.pending ? (
                        <div className="wechat-chat-time">{formatMessageTime(message.simulatedAt)}</div>
                      ) : (
                        <EditableMessageTime
                          value={formatMessageTime(message.simulatedAt)}
                          canClear={index > 0}
                          onSelect={() => onSelectMessage?.(message)}
                          onCommit={(value) => onMessageTimeChange?.(message, value, index === 0)}
                        />
                      )
                    )}
                    <ChatMessage
                      message={message}
                      chat={chat}
                      selected={selected}
                      compactAfter={compactAfter}
                      onSelect={onSelectMessage}
                      onToggleTranscript={onToggleTranscript}
                      onTranscriptChange={onTranscriptChange}
                      onTranscriptBlur={onTranscriptBlur}
                      onCollectTransfer={onCollectTransfer}
                    />
                  </SortableChatMessageBlock>
                );
              })}
            </SortableContext>
          </DndContext>
          {scrollAnchorMessageId && <div className="wechat-insert-scroll-buffer" aria-hidden="true" />}
        </div>
        <div className={`wechat-chat-composer is-${chat.composerMode}`}>
          <button
            type="button"
            aria-label={chat.composerMode === "voice" ? "切换键盘" : "切换语音"}
            onClick={(event) => {
              event.stopPropagation();
              onComposerModeChange?.(chat.composerMode === "voice" ? "text" : "voice");
            }}
          >
            <i className={`wechat-native-composer-icon ${chat.composerMode === "voice" ? "is-keyboard" : "is-voice"}`} aria-hidden="true" />
          </button>
          <div className="wechat-composer-field">
            {chat.composerMode === "voice" ? <strong>按住 说话</strong> : <i className="wechat-native-composer-icon is-mic" aria-hidden="true" />}
          </div>
          <button type="button" aria-label="表情"><i className="wechat-native-composer-icon is-smile" aria-hidden="true" /></button>
          <button type="button" aria-label="更多"><i className="wechat-native-composer-icon is-plus" aria-hidden="true" /></button>
        </div>
        <PrivacyCanvas
          ref={privacyCanvasRef}
          targetRef={screenRef}
          layer={privacyLayer}
          contentKey={privacyContentKey}
          width={CHAT_PRIVACY_OPTIONS.width}
          height={CHAT_PRIVACY_OPTIONS.height}
          className="wechat-privacy-canvas"
          captureSource={captureChatPrivacySource}
          resolveRegions={resolveChatPrivacyRegions}
          resolveSamples={resolveChatPrivacySamples}
          subscribeLayout={subscribeChatPrivacyLayout}
          overlay={highlightLayer}
          drawOverlay={drawHighlightOverlay}
        />
        {TEXT_ANNOTATION_AVAILABLE && (
          <TextAnnotationCanvas
            layer={textAnnotationLayer}
            selectedId={textEditing ? selectedTextAnnotationId : ""}
            width={CHAT_TEXT_OPTIONS.width}
            height={CHAT_TEXT_OPTIONS.height}
            displayScale={previewScale}
            classNames={{
              layer: `wechat-text-layer${textEditing ? " is-editing" : ""}`,
              item: "wechat-text-annotation",
              selected: "is-selected",
              placeholder: "wechat-text-placeholder",
            }}
            onSelect={textEditing ? onSelectTextAnnotation : undefined}
            onUpdate={textEditing ? onUpdateTextAnnotation : undefined}
            applyFontPreview={applyTextFontPreview}
          />
        )}
        {privacyEditing && !highlightEditing && privacyLayer.manualEnabled !== false && (
          <PrivacyEditor
            targetRef={screenRef}
            layer={privacyLayer}
            tool={privacyTool}
            selectedId={selectedPrivacyId}
            width={CHAT_PRIVACY_OPTIONS.width}
            height={CHAT_PRIVACY_OPTIONS.height}
            classNames={CHAT_PRIVACY_EDITOR_CLASSES}
            resolveItemRect={resolveChatPrivacyItemRect}
            resolveVisibleRect={resolveChatPrivacyVisibleRect}
            resolveSmartRegions={({ target, layer: currentLayer }) => smartPrivacyRegions(target, currentLayer)}
            createItemFromRect={createChatPrivacyItemFromRect}
            subscribeLayout={subscribeChatPrivacyLayout}
            onSelect={onSelectPrivacy}
            onAdd={onAddPrivacy}
            onUpdate={onUpdatePrivacy}
          />
        )}
        {highlightEditing && highlightLayer?.enabled && (
          <PrivacyEditor
            targetRef={screenRef}
            layer={{ ...highlightLayer, manualEnabled: true }}
            tool="draw"
            selectedId={selectedHighlightId}
            width={CHAT_PRIVACY_OPTIONS.width}
            height={CHAT_PRIVACY_OPTIONS.height}
            classNames={{ ...CHAT_PRIVACY_EDITOR_CLASSES, overlay: "wechat-highlight-editor", region: "wechat-highlight-region", draft: "wechat-highlight-draft" }}
            resolveItemRect={({ item }) => clampPrivacyRect(item)
            }
            createItemFromRect={({ rect, preferredItem }) => ({ ...clampPrivacyRect(rect), ...(preferredItem || {}), anchor: "screen", messageId: "" })}
            itemStyle={() => ({ borderColor: highlightLayer.borderColor, "--wechat-highlight-color": highlightLayer.borderColor })}
            onSelect={onSelectHighlight}
            onAdd={onAddHighlight}
            onUpdate={onUpdateHighlight}
          />
        )}
      </div>
    </PhoneDeviceFrame>
  );
}

function FittedChatPreview(props) {
  const hostRef = useRef(null);
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const measure = () => {
      const availableWidth = Math.max(1, host.clientWidth - 44);
      const availableHeight = Math.max(1, host.clientHeight - 44);
      const nextScale = Math.min(1, availableWidth / 430, availableHeight / 932);
      setScale(Math.max(.35, Math.floor(nextScale * 1000) / 1000));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="chat-preview-fit" ref={hostRef}>
      <div className="chat-preview-scaled-shell" style={{ width: 430 * scale, height: 932 * scale }}>
        <div className="chat-preview-scaled-content" style={{ transform: `scale(${scale})` }}>
          <WechatChatPreview {...props} previewScale={scale} />
        </div>
      </div>
    </div>
  );
}

function IdentityField({ label, identity, onChange, onOpenPeople }) {
  return (
    <div className="chat-identity-field">
      <label className="chat-identity-avatar">
        {identity.avatar ? <img src={identity.avatar} alt={`${label}头像`} /> : <ImageSquare size={22} />}
        <input type="file" accept={MOMENTS_IMAGE_ACCEPT} hidden onChange={(event) => fileToData(event.target.files?.[0], ({ media, mediaAsset }) => onChange({ avatar: media, avatarMedia: mediaAsset || null }))} />
      </label>
      <div className="chat-identity-copy">
        <div className="chat-identity-heading">
          <span>{label}</span>
          <button type="button" onClick={onOpenPeople} aria-label={`从人物库选择${label}`}><UsersThree size={12} />选择人物</button>
        </div>
        <input aria-label={`${label}昵称`} value={identity.name} onChange={(event) => onChange({ name: event.target.value })} />
      </div>
    </div>
  );
}

export function ChatArchiveModal({
  records,
  directory,
  loading,
  onOpen,
  onReveal,
  onDelete,
  onClose,
}) {
  return (
    <div className="library-overlay chat-archive-overlay" role="dialog" aria-modal="true" aria-label="聊天记录管理" onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="chat-archive-modal">
        <header>
          <div><Archive size={21} /><span><strong>聊天记录管理</strong><small>{directory || "自动保存在当前 Library"}</small></span></div>
          <button type="button" onClick={onClose} aria-label="关闭聊天记录"><X size={19} /></button>
        </header>
        <div className="chat-archive-list">
          {loading ? (
            <div className="chat-archive-empty">正在读取聊天记录…</div>
          ) : records.length ? records.map((record) => (
            <article key={record.chatId} className="chat-archive-item">
              <div className="chat-archive-people">
                <div>{record.selfAvatar ? <img src={record.selfAvatar} alt="" /> : <span />}{record.peerAvatar ? <img src={record.peerAvatar} alt="" /> : <span />}</div>
                <span><strong>{record.selfName} · {record.peerName}</strong></span>
              </div>
              <div className="chat-archive-meta">
                <span>{record.messageCount} 条消息</span>
                <small>{record.updatedAt ? new Date(record.updatedAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }) : ""}</small>
              </div>
              <div className="chat-archive-actions">
                <button type="button" onClick={() => onOpen(record)}>打开</button>
                <button type="button" onClick={() => onReveal(record)}>访达</button>
                <button className="danger" type="button" onClick={() => onDelete(record)}>删除</button>
              </div>
            </article>
          )) : (
            <div className="chat-archive-empty"><Archive size={28} /><strong>还没有保存聊天</strong><span>填写聊天信息后，点击页面顶部的“保存”即可建立第一份记录。</span></div>
          )}
        </div>
      </section>
    </div>
  );
}

export function ChatNewRecordDialog({
  saving,
  onCancel,
  onDiscard,
  onSave,
}) {
  return (
    <div className="library-overlay chat-new-record-overlay" role="dialog" aria-modal="true" aria-label="新建聊天记录" onPointerDown={(event) => { if (event.target === event.currentTarget && !saving) onCancel(); }}>
      <section className="chat-new-record-dialog">
        <header>
          <div><Plus size={20} /><strong>新建聊天记录</strong></div>
          <button type="button" onClick={onCancel} disabled={saving} aria-label="关闭新建聊天记录"><X size={18} /></button>
        </header>
        <div className="chat-new-record-copy">
          <strong>当前聊天已有内容</strong>
          <p>是否先保存当前聊天，再建立一份空白聊天记录？</p>
        </div>
        <footer>
          <button type="button" onClick={onCancel} disabled={saving}>取消</button>
          <button type="button" onClick={onDiscard} disabled={saving}>不保存并新建</button>
          <button className="primary" type="button" onClick={onSave} disabled={saving}>{saving ? "保存中…" : "保存并新建"}</button>
        </footer>
      </section>
    </div>
  );
}

function SenderInput({ side, label, identity, draft, onDraftChange, onToggleVoice, onClear, onSend }) {
  const inputRef = useRef(null);
  const fileInputRef = useRef(null);
  const attachmentRef = useRef(null);
  const dragDepthRef = useRef(0);
  const [attachmentOpen, setAttachmentOpen] = useState(false);
  const [imageDragging, setImageDragging] = useState(false);
  useEffect(() => {
    if (!attachmentOpen) return undefined;
    const closeMenu = (event) => {
      if (!eventOccurredWithin(event, attachmentRef.current)) setAttachmentOpen(false);
    };
    document.addEventListener("pointerdown", closeMenu);
    return () => document.removeEventListener("pointerdown", closeMenu);
  }, [attachmentOpen]);
  const handleInputKeyDown = (event) => {
    if (event.key !== "Enter" || event.nativeEvent?.isComposing || event.isComposing) return;
    if (event.metaKey && event.currentTarget instanceof HTMLTextAreaElement) {
      event.preventDefault();
      const start = event.currentTarget.selectionStart ?? draft.text.length;
      const end = event.currentTarget.selectionEnd ?? start;
      const nextText = `${draft.text.slice(0, start)}\n${draft.text.slice(end)}`;
      const nextCaret = start + 1;
      onDraftChange({ text: nextText });
      window.requestAnimationFrame(() => inputRef.current?.setSelectionRange(nextCaret, nextCaret));
      return;
    }
    if (event.metaKey) return;
    event.preventDefault();
    onSend();
  };
  const handleDragEnter = (event) => {
    if (!dataTransferHasImage(event.dataTransfer?.items, event.dataTransfer?.types)) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setImageDragging(true);
  };
  const handleDragLeave = (event) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (!dragDepthRef.current) setImageDragging(false);
  };
  const handleDrop = (event) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setImageDragging(false);
    const image = firstDroppedImage(event.dataTransfer?.files);
    if (image) fileToData(image, onDraftChange);
  };
  return (
    <section
      className={`chat-sender-input is-${side}${imageDragging ? " is-image-dragging" : ""}`}
      onDragEnter={handleDragEnter}
      onDragOver={(event) => {
        if (dataTransferHasImage(event.dataTransfer?.items, event.dataTransfer?.types)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      }}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <header>{identity.avatar ? <img src={identity.avatar} alt="" /> : <span className="chat-sender-avatar-placeholder"><ImageSquare size={13} /></span>}<strong>{label}</strong><span>{identity.name}</span></header>
      <div className="chat-sender-controls">
        <button className={draft.mode === "voice" ? "active" : ""} type="button" onClick={onToggleVoice} aria-label={`${label}语音模式`}><Microphone size={20} weight={draft.mode === "voice" ? "fill" : "regular"} /></button>
        {draft.mode === "voice" ? (
          <div className="chat-live-input"><input ref={inputRef} type="number" min="1" max="60" value={draft.duration} placeholder="输入语音时长" aria-keyshortcuts="Enter" onKeyDown={handleInputKeyDown} onChange={(event) => onDraftChange({ duration: event.target.value })} /><em>秒</em></div>
        ) : draft.mode === "transfer" ? (
          <div className="chat-live-input chat-transfer-input"><span>¥</span><input ref={inputRef} type="number" min="0.01" step="0.01" value={draft.amount} placeholder="输入转账金额" aria-keyshortcuts="Enter" onKeyDown={handleInputKeyDown} onChange={(event) => onDraftChange({ amount: event.target.value })} /></div>
        ) : draft.mode === "image" || draft.mode === "file" ? (
          <div className="chat-live-input chat-media-ready"><span>{draft.fileName || "已选择素材"}</span></div>
        ) : (
          <textarea ref={inputRef} rows="2" value={draft.text} placeholder={`${label}输入文字…`} aria-keyshortcuts="Enter Meta+Enter" onKeyDown={handleInputKeyDown} onChange={(event) => onDraftChange({ text: event.target.value })} />
        )}
        <div className="chat-attachment-control" ref={attachmentRef}>
          <button className="chat-control-button" type="button" aria-label={`${label}添加消息`} aria-expanded={attachmentOpen} onClick={() => setAttachmentOpen((open) => !open)}><Plus size={21} /></button>
          {attachmentOpen && (
            <div className="chat-attachment-menu" role="menu" aria-label={`${label}消息类型`}>
              <button type="button" role="menuitem" onClick={() => { setAttachmentOpen(false); fileInputRef.current?.click(); }}><ImageSquare size={18} /><span>图片</span></button>
              <button type="button" role="menuitem" onClick={() => { setAttachmentOpen(false); onDraftChange({ mode: "transfer", text: "", amount: "", media: "", fileName: "", mimeType: "" }); }}><ArrowsLeftRight size={18} /><span>转账</span></button>
            </div>
          )}
          <input ref={fileInputRef} type="file" accept={MOMENTS_IMAGE_ACCEPT} hidden onChange={(event) => { fileToData(event.target.files?.[0], onDraftChange); event.target.value = ""; }} />
        </div>
        <button className="chat-control-button" type="button" onClick={onClear} aria-label={`${label}清空`}><X size={18} /></button>
        <button className="chat-send-button" type="button" onClick={onSend} title="回车发送；Command + 回车换行"><PaperPlaneRight size={18} weight="fill" /><span>发送</span></button>
      </div>
    </section>
  );
}

function HistoryEditor({ state, onChange, onToggleVoice, onPickFile, onInsert, onSave, onDelete, onCancel, onCollectTransfer }) {
  const fileInputRef = useRef(null);
  const attachmentRef = useRef(null);
  const [attachmentOpen, setAttachmentOpen] = useState(false);
  useEffect(() => setAttachmentOpen(false), [state?.draft?.id]);
  useEffect(() => {
    if (!attachmentOpen) return undefined;
    const closeMenu = (event) => {
      if (!eventOccurredWithin(event, attachmentRef.current)) setAttachmentOpen(false);
    };
    document.addEventListener("pointerdown", closeMenu);
    return () => document.removeEventListener("pointerdown", closeMenu);
  }, [attachmentOpen]);
  if (!state) return <section className="chat-history-editor is-empty"><div><strong>消息修改</strong><span>点击右侧任意消息后在这里修改</span></div></section>;
  const message = state.draft;
  return (
    <section className="chat-history-editor">
      <header>
        <div><strong>{state.kind === "insert" ? "插入消息" : "修改消息"}</strong><span>{message.direction === "outgoing" ? "我方" : "对方"}</span></div>
        <button type="button" onClick={onCancel}><X size={17} /></button>
      </header>
      <div className="chat-history-typebar">
        <button className={message.type === "voice" ? "active" : ""} type="button" onClick={onToggleVoice}><Microphone size={19} /></button>
        <div className="chat-attachment-control" ref={attachmentRef}>
          <button className={message.type === "image" || message.type === "transfer" ? "active" : ""} type="button" aria-label="添加消息" aria-expanded={attachmentOpen} onClick={() => setAttachmentOpen((open) => !open)}><Plus size={19} /></button>
          {attachmentOpen && (
            <div className="chat-attachment-menu" role="menu" aria-label="历史消息类型">
              <button type="button" role="menuitem" onClick={() => { setAttachmentOpen(false); fileInputRef.current?.click(); }}><ImageSquare size={18} /><span>图片</span></button>
              <button type="button" role="menuitem" onClick={() => { setAttachmentOpen(false); onChange({ type: "transfer", amount: message.amount || "", transferStatus: "pending", transferReceipt: false, image: "", fileName: "" }); }}><ArrowsLeftRight size={18} /><span>转账</span></button>
            </div>
          )}
          <input ref={fileInputRef} type="file" accept={MOMENTS_IMAGE_ACCEPT} hidden onChange={(event) => { fileToData(event.target.files?.[0], onPickFile); event.target.value = ""; }} />
        </div>
        <button className={message.type === "text" ? "active" : ""} type="button" onClick={() => onChange({ type: "text" })}>文字</button>
      </div>
      {message.type === "voice" ? (
        <div className="chat-history-voice">
          <label>语音时长<input type="number" min="1" max="60" value={message.duration} onChange={(event) => onChange({ duration: event.target.value })} /><em>秒</em></label>
          <textarea rows="2" value={message.transcript || ""} placeholder="语音转文字内容" onChange={(event) => onChange({ transcript: event.target.value, transcriptExpanded: Boolean(event.target.value) })} />
        </div>
      ) : message.type === "transfer" ? (
        <div className="chat-history-transfer">
          <label><span>转账金额</span><div><b>¥</b><input type="number" min="0.01" step="0.01" value={message.amount} placeholder="输入金额" onChange={(event) => onChange({ amount: event.target.value })} /></div></label>
          <label><span>转账状态</span><select value={message.transferStatus} onChange={(event) => onChange({ transferStatus: event.target.value })}><option value="pending">未收款</option><option value="received">已收款</option></select></label>
        </div>
      ) : message.type === "image" || message.type === "file" ? (
        <div className="chat-history-media">{message.type === "image" ? <img src={message.image} alt="待修改图片" /> : <><File size={28} /><span>{message.fileName}</span></>}</div>
      ) : (
        <textarea className="chat-history-copy" rows="4" value={message.text || ""} placeholder="输入消息内容" onChange={(event) => onChange({ text: event.target.value })} />
      )}
      {state.kind === "edit" && message.type === "transfer" && message.transferStatus === "pending" && !message.transferReceipt && !message.transferReceiptId && (
        <button className="chat-transfer-collect-editor" type="button" onClick={() => onCollectTransfer?.(message)}><Check size={17} />收取转账</button>
      )}
      <div className="chat-history-actions">
        <button type="button" onClick={() => onInsert(-1)}><ArrowUp size={16} />向上插入</button>
        <button type="button" onClick={() => onInsert(1)}><ArrowDown size={16} />向下插入</button>
        <button className="danger" type="button" onClick={onDelete}><Trash size={16} />删除</button>
        <button className="primary" type="button" onClick={onSave}><PaperPlaneRight size={16} weight="fill" />{state.kind === "insert" ? "发送这条" : "发送修改"}</button>
      </div>
    </section>
  );
}

function hasDraftContent(draft) {
  if (draft.mode === "voice") return Number(draft.duration) > 0;
  if (draft.mode === "image" || draft.mode === "file") return Boolean(draft.media);
  if (draft.mode === "transfer") return Number(draft.amount) > 0;
  return Boolean(draft.text.trim());
}

function draftAsMessage(draft, direction, id) {
  return normalizeMessage({
    id,
    type: draft.mode,
    direction,
    text: draft.text,
    duration: draft.duration,
    image: draft.media,
    mediaAsset: draft.mediaAsset || null,
    fileName: draft.fileName,
    transcript: "",
    transcriptExpanded: false,
    continuous: draft.continuous,
    amount: draft.amount,
    transferStatus: draft.transferStatus || "pending",
    transferReceipt: false,
  });
}

function messageIsSendable(message) {
  if (message.type === "voice") return Number(message.duration) > 0;
  if (message.type === "image") return Boolean(message.image);
  if (message.type === "file") return Boolean(message.fileName || message.image);
  if (message.type === "transfer") return Number(message.amount) > 0;
  return Boolean(message.text?.trim());
}

export function ChatStudio({
  chat,
  onChange,
  theme,
  people = [],
  exportRef,
  captureRef,
  privacyExportRef,
  onExport,
  onOpenPeople,
  exporting = false,
}) {
  const normalized = useMemo(() => normalizeChat(chat), [chat]);
  const textFonts = useTextAnnotationFonts();
  const [drafts, setDrafts] = useState({ self: defaultDraft(), peer: defaultDraft() });
  const [editState, setEditState] = useState(null);
  const [peoplePickerSide, setPeoplePickerSide] = useState(null);
  const [backCountEditor, setBackCountEditor] = useState(null);
  const [timeNotice, setTimeNotice] = useState("");
  const [privacyEditing, setPrivacyEditing] = useState(false);
  const [selectedPrivacyId, setSelectedPrivacyId] = useState("");
  const [highlightEditing, setHighlightEditing] = useState(false);
  const [selectedHighlightId, setSelectedHighlightId] = useState("");
  const [textEditing, setTextEditing] = useState(false);
  const [selectedTextAnnotationId, setSelectedTextAnnotationId] = useState("");
  const privacyCanvasRef = useRef(null);
  const pendingTextSelectionRef = useRef("");
  const privacyTool = normalized.privacyLayer.manualEnabled === false ? "" : "draw";
  const patchChat = (patch) => onChange({ ...normalized, ...patch });
  const patchIdentity = (side, patch) => patchChat({ [side]: { ...normalized[side], ...patch } });
  const patchPrivacyLayer = (patch) => patchChat({ privacyLayer: normalizePrivacyLayer({ ...normalized.privacyLayer, ...patch }) });
  const patchHighlightLayer = (patch) => patchChat({ highlightLayer: normalizeHighlightLayer({ ...normalized.highlightLayer, ...patch }) });
  const patchTextAnnotationLayer = (patch) => patchChat({
    textAnnotationLayer: normalizeTextAnnotationLayer({ ...normalized.textAnnotationLayer, ...patch }, CHAT_TEXT_OPTIONS),
  });

  useEffect(() => {
    if (selectedPrivacyId && !normalized.privacyLayer.items.some((item) => item.id === selectedPrivacyId)) setSelectedPrivacyId("");
  }, [normalized.privacyLayer.items, selectedPrivacyId]);

  useEffect(() => {
    if (selectedHighlightId && !normalized.highlightLayer.items.some((item) => item.id === selectedHighlightId)) setSelectedHighlightId("");
  }, [normalized.highlightLayer.items, selectedHighlightId]);

  useEffect(() => {
    if (!selectedTextAnnotationId) return;
    const selectionExists = normalized.textAnnotationLayer.items.some((item) => item.id === selectedTextAnnotationId);
    if (selectionExists) {
      if (pendingTextSelectionRef.current === selectedTextAnnotationId) pendingTextSelectionRef.current = "";
      return;
    }
    // Adding an annotation writes through the parent chat state. During that render
    // hand-off the new id is selected before the new item arrives back in `chat`.
    // Keep that one pending selection instead of treating it as a deleted item.
    if (pendingTextSelectionRef.current !== selectedTextAnnotationId) setSelectedTextAnnotationId("");
  }, [normalized.textAnnotationLayer.items, selectedTextAnnotationId]);

  const addPrivacyItem = (item) => {
    const next = normalizePrivacyItem({
      ...item,
      id: createId(),
      order: normalized.privacyLayer.items.length,
    }, normalized.privacyLayer.items.length);
    patchPrivacyLayer({
      previewVisible: true,
      items: [...normalized.privacyLayer.items, next],
    });
    setSelectedPrivacyId(next.id);
  };

  const updatePrivacyItem = (itemId, patch) => {
    if (!patch) {
      patchPrivacyLayer({ items: normalized.privacyLayer.items.filter((item) => item.id !== itemId) });
      if (selectedPrivacyId === itemId) setSelectedPrivacyId("");
      return;
    }
    patchPrivacyLayer({
      items: normalized.privacyLayer.items.map((item, index) => (
        item.id === itemId ? normalizePrivacyItem({ ...item, ...patch, id: item.id }, index) : item
      )),
    });
  };

  const addHighlightItem = (item) => {
    const next = normalizeSharedPrivacyItem({ ...item, id: createId(), anchor: "screen", order: normalized.highlightLayer.items.length }, normalized.highlightLayer.items.length, CHAT_PRIVACY_OPTIONS);
    patchHighlightLayer({ items: [...normalized.highlightLayer.items, next] });
    setSelectedHighlightId(next.id);
  };

  const updateHighlightItem = (itemId, patch) => {
    if (!patch) {
      patchHighlightLayer({ items: normalized.highlightLayer.items.filter((item) => item.id !== itemId) });
      if (selectedHighlightId === itemId) setSelectedHighlightId("");
      return;
    }
    patchHighlightLayer({ items: normalized.highlightLayer.items.map((item, index) => item.id === itemId ? normalizeSharedPrivacyItem({ ...item, ...patch, id: item.id, anchor: "screen" }, index, CHAT_PRIVACY_OPTIONS) : item) });
  };

  const changePrivacyType = (type) => {
    const nextLayer = normalizePrivacyLayer({ ...normalized.privacyLayer, effectType: type });
    privacyCanvasRef.current?.redraw(nextLayer);
    onChange({ ...normalized, privacyLayer: nextLayer });
  };

  const changePrivacyIntensity = (intensity) => {
    const nextLayer = normalizePrivacyLayer({ ...normalized.privacyLayer, intensity });
    privacyCanvasRef.current?.redraw(nextLayer);
    onChange({ ...normalized, privacyLayer: nextLayer });
  };

  const toggleSmartMask = (key) => {
    const nextLayer = normalizePrivacyLayer({
      ...normalized.privacyLayer,
      previewVisible: true,
      smartMasks: {
        ...normalized.privacyLayer.smartMasks,
        [key]: !normalized.privacyLayer.smartMasks[key],
      },
    });
    privacyCanvasRef.current?.redraw(nextLayer);
    onChange({ ...normalized, privacyLayer: nextLayer });
  };

  const togglePrivacyPreview = () => {
    const nextLayer = normalizePrivacyLayer({
      ...normalized.privacyLayer,
      previewVisible: !normalized.privacyLayer.previewVisible,
    });
    privacyCanvasRef.current?.redraw(nextLayer);
    onChange({ ...normalized, privacyLayer: nextLayer });
  };

  const selectPrivacyItem = (itemId) => {
    setSelectedPrivacyId(itemId);
    pendingTextSelectionRef.current = "";
    setSelectedTextAnnotationId("");
  };

  const togglePrivacyEditor = () => {
    const next = !privacyEditing;
    setPrivacyEditing(next);
    if (next) { setTextEditing(false); setHighlightEditing(false); }
    if (next && !normalized.privacyLayer.previewVisible) {
      const nextLayer = normalizePrivacyLayer({ ...normalized.privacyLayer, previewVisible: true });
      privacyCanvasRef.current?.redraw(nextLayer);
      onChange({ ...normalized, privacyLayer: nextLayer });
    }
    if (!next) setSelectedPrivacyId("");
  };

  const toggleHighlight = () => {
    const enabled = !normalized.highlightLayer.enabled;
    patchHighlightLayer({ enabled });
    if (enabled) {
      setPrivacyEditing(true);
      setTextEditing(false);
      setHighlightEditing(true);
      setSelectedPrivacyId("");
    } else {
      setHighlightEditing(false);
      setSelectedHighlightId("");
    }
  };

  const toggleTextEditor = () => {
    if (!TEXT_ANNOTATION_AVAILABLE) return;
    const next = !textEditing;
    setTextEditing(next);
    if (next) {
      setPrivacyEditing(false);
      setHighlightEditing(false);
      setSelectedPrivacyId("");
      if (!normalized.textAnnotationLayer.previewVisible) patchTextAnnotationLayer({ previewVisible: true });
    } else {
      pendingTextSelectionRef.current = "";
      setSelectedTextAnnotationId("");
    }
  };

  const addTextAnnotation = () => {
    const base = createTextAnnotation({
      ...CHAT_TEXT_OPTIONS,
      order: normalized.textAnnotationLayer.items.length,
    });
    const next = base ? { ...base, ...textFonts.patchForFamily(base.fontFamily) } : null;
    if (!next) return;
    pendingTextSelectionRef.current = next.id;
    patchTextAnnotationLayer({
      previewVisible: true,
      items: [...normalized.textAnnotationLayer.items, next],
    });
    setSelectedTextAnnotationId(next.id);
  };

  const updateTextAnnotation = (itemId, patch) => {
    patchTextAnnotationLayer({
      items: normalized.textAnnotationLayer.items.map((item) => item.id === itemId ? { ...item, ...patch } : item),
    });
  };

  const deleteTextAnnotation = (itemId) => {
    patchTextAnnotationLayer({
      items: normalized.textAnnotationLayer.items.filter((item) => item.id !== itemId),
    });
    if (selectedTextAnnotationId === itemId) {
      pendingTextSelectionRef.current = "";
      setSelectedTextAnnotationId("");
    }
  };

  const exportPreview = async (scope) => {
    setSelectedTextAnnotationId("");
    await onExport?.(scope);
  };

  useEffect(() => {
    if (!timeNotice) return undefined;
    const timer = window.setTimeout(() => setTimeNotice(""), 2800);
    return () => window.clearTimeout(timer);
  }, [timeNotice]);

  const updateSenderDraft = (side, patch) => {
    if (hasDraftContent({ ...drafts[side], ...patch })) setEditState(null);
    setDrafts((current) => {
      const hadContent = hasDraftContent(current[side]);
      const next = { ...current[side], ...patch };
      if (!hadContent && hasDraftContent(next)) {
        next.activatedAt = Date.now();
        next.continuous = normalized.continuousMode;
      }
      if (!hasDraftContent(next)) next.activatedAt = 0;
      return { ...current, [side]: next };
    });
  };

  const toggleContinuousMode = () => {
    const nextMode = !normalized.continuousMode;
    patchChat({ continuousMode: nextMode });
    setDrafts((current) => ({
      self: hasDraftContent(current.self) ? { ...current.self, continuous: nextMode } : current.self,
      peer: hasDraftContent(current.peer) ? { ...current.peer, continuous: nextMode } : current.peer,
    }));
    setEditState((current) => current?.kind === "insert"
      ? { ...current, draft: { ...current.draft, continuous: nextMode } }
      : current);
  };

  const pendingMessages = Object.entries(drafts)
    .filter(([, draft]) => hasDraftContent(draft))
    .map(([side, draft]) => ({ ...draftAsMessage(draft, side === "self" ? "outgoing" : "incoming", `pending-${side}`), pending: true, activatedAt: draft.activatedAt }))
    .sort((a, b) => a.activatedAt - b.activatedAt);

  let previewMessages = [...normalized.messages];
  if (editState?.kind === "edit") {
    const formalMessage = normalized.messages.find((message) => message.id === editState.messageId);
    const familyRootId = formalMessage?.type === "transfer" && editState.draft.type === "transfer"
      ? transferFamilyRootId(formalMessage)
      : "";
    if (familyRootId) {
      const draftStatus = editState.draft.transferStatus;
      const source = normalized.messages.find((message) => message.id === familyRootId);
      const receipt = normalized.messages.find((message) => message.transferSourceId === familyRootId);
      previewMessages = previewMessages
        .filter((message) => !(draftStatus === "pending" && message.transferSourceId === familyRootId))
        .map((message) => {
          if (message.id === familyRootId) {
            return {
              ...message,
              amount: editState.draft.amount,
              transferStatus: draftStatus,
              transferReceiptId: draftStatus === "received" ? (receipt?.id || message.transferReceiptId) : "",
              editing: message.id === editState.messageId,
            };
          }
          if (message.transferSourceId === familyRootId) {
            return {
              ...message,
              amount: editState.draft.amount,
              transferStatus: draftStatus,
              editing: message.id === editState.messageId,
            };
          }
          return message;
        });
      if (draftStatus === "received" && source && !receipt) {
        previewMessages.push({ ...normalizeMessage({
          id: `preview-receipt-${familyRootId}`,
          type: "transfer",
          direction: source.direction === "incoming" ? "outgoing" : "incoming",
          amount: editState.draft.amount,
          transferStatus: "received",
          transferReceipt: true,
          transferSourceId: familyRootId,
          continuous: normalized.continuousMode,
        }), pending: true });
      }
    } else {
      previewMessages = previewMessages.map((message) => message.id === editState.messageId ? { ...editState.draft, editing: true } : message);
    }
  } else if (editState?.kind === "insert") {
    previewMessages.splice(editState.insertIndex, 0, { ...editState.draft, pending: true });
  }
  previewMessages.push(...pendingMessages);

  const clearSender = (side) => setDrafts((current) => ({ ...current, [side]: defaultDraft() }));
  const toggleSenderVoice = (side) => updateSenderDraft(side, { mode: drafts[side].mode === "voice" ? "text" : "voice", media: "", fileName: "", mimeType: "", amount: "" });
  const sendSender = (side) => {
    const draft = drafts[side];
    if (!hasDraftContent(draft)) return;
    patchChat({ messages: [...normalized.messages, draftAsMessage(draft, side === "self" ? "outgoing" : "incoming", createId())] });
    clearSender(side);
  };

  const swapSides = () => {
    patchChat({
      self: normalized.peer,
      peer: normalized.self,
      messages: normalized.messages.map((message) => ({ ...message, direction: message.direction === "incoming" ? "outgoing" : "incoming" })),
    });
    setDrafts((current) => ({ self: current.peer, peer: current.self }));
    setEditState((current) => current ? { ...current, draft: { ...current.draft, direction: current.draft.direction === "incoming" ? "outgoing" : "incoming" } } : null);
  };

  const selectMessage = (message) => {
    if (message.pending && message.id.startsWith("pending-")) return;
    const formal = normalized.messages.find((item) => item.id === message.id);
    if (!formal) return;
    setEditState({ kind: "edit", messageId: formal.id, insertIndex: normalized.messages.findIndex((item) => item.id === formal.id), draft: { ...formal } });
  };

  const changeEdit = (patch) => setEditState((current) => current ? { ...current, draft: normalizeMessage({ ...current.draft, ...patch, id: current.draft.id }) } : current);
  const toggleEditVoice = () => changeEdit({ type: editState?.draft.type === "voice" ? "text" : "voice" });
  const pickEditFile = ({ media, mediaAsset, fileName, mode }) => changeEdit({ type: mode, image: media, mediaAsset, fileName });
  const insertMessage = (offset) => {
    if (!editState) return;
    const baseIndex = editState.kind === "insert" ? editState.insertIndex : normalized.messages.findIndex((message) => message.id === editState.messageId);
    const insertIndex = Math.max(0, Math.min(normalized.messages.length, baseIndex + (offset > 0 ? 1 : 0)));
    setEditState({
      kind: "insert",
      messageId: null,
      anchorMessageId: editState.kind === "insert" ? editState.anchorMessageId : editState.messageId,
      insertIndex,
      draft: normalizeMessage({ id: `insert-${createId()}`, type: "text", direction: editState.draft.direction, text: "", continuous: normalized.continuousMode }),
    });
  };
  const saveEdit = () => {
    if (!editState || !messageIsSendable(editState.draft)) return;
    if (editState.kind === "insert") {
      const messages = [...normalized.messages];
      messages.splice(editState.insertIndex, 0, { ...editState.draft, id: createId() });
      patchChat({ messages });
    } else {
      const formalMessage = normalized.messages.find((message) => message.id === editState.messageId);
      const familyRootId = formalMessage?.type === "transfer" && editState.draft.type === "transfer"
        ? transferFamilyRootId(formalMessage)
        : "";
      if (familyRootId) {
        const source = normalized.messages.find((message) => message.id === familyRootId);
        const existingReceipt = normalized.messages.find((message) => message.transferSourceId === familyRootId);
        const amount = normalizeTransferAmount(editState.draft.amount);
        if (editState.draft.transferStatus === "pending") {
          patchChat({
            messages: normalized.messages
              .filter((message) => message.transferSourceId !== familyRootId)
              .map((message) => message.id === familyRootId
                ? { ...message, amount, transferStatus: "pending", transferReceiptId: "" }
                : message),
          });
        } else if (source) {
          const receipt = existingReceipt || normalizeMessage({
            id: createId(),
            type: "transfer",
            direction: source.direction === "incoming" ? "outgoing" : "incoming",
            amount,
            transferStatus: "received",
            transferReceipt: true,
            transferSourceId: familyRootId,
            continuous: normalized.continuousMode,
          });
          const messages = normalized.messages.map((message) => {
            if (message.id === familyRootId) return { ...message, amount, transferStatus: "received", transferReceiptId: receipt.id };
            if (message.transferSourceId === familyRootId) return { ...message, amount, transferStatus: "received" };
            return message;
          });
          if (!existingReceipt) messages.push(receipt);
          patchChat({ messages });
        }
      } else {
        patchChat({
          messages: normalized.messages.map((message) => message.id === editState.messageId ? { ...editState.draft, id: message.id } : message),
        });
      }
    }
    setEditState(null);
  };
  const deleteEdit = () => {
    if (!editState) return;
    if (editState.kind === "edit") {
      const formalMessage = normalized.messages.find((message) => message.id === editState.messageId);
      if (formalMessage?.type === "transfer" && formalMessage.transferSourceId) {
        patchChat({
          messages: normalized.messages
            .filter((message) => message.id !== formalMessage.id)
            .map((message) => message.id === formalMessage.transferSourceId
              ? { ...message, transferStatus: "pending", transferReceiptId: "" }
              : message),
        });
      } else if (formalMessage?.type === "transfer" && formalMessage.transferReceiptId) {
        patchChat({ messages: normalized.messages.filter((message) => message.id !== formalMessage.id && message.id !== formalMessage.transferReceiptId) });
      } else {
        patchChat({ messages: normalized.messages.filter((message) => message.id !== editState.messageId) });
      }
    }
    setEditState(null);
  };

  const collectTransfer = (message) => {
    const sourceIndex = normalized.messages.findIndex((item) => item.id === message.id);
    const source = normalized.messages[sourceIndex];
    if (sourceIndex < 0 || source?.type !== "transfer" || source.transferStatus !== "pending") return;
    const existingReceipt = normalized.messages.find((item) => item.transferSourceId === source.id);
    if (existingReceipt) {
      setEditState({ kind: "edit", messageId: existingReceipt.id, insertIndex: normalized.messages.findIndex((item) => item.id === existingReceipt.id), draft: existingReceipt });
      return;
    }
    const amount = normalizeTransferAmount(message.amount || source.amount);
    if (!(Number(amount) > 0)) return;
    const receipt = normalizeMessage({
      id: createId(),
      type: "transfer",
      direction: source.direction === "incoming" ? "outgoing" : "incoming",
      amount,
      transferStatus: "received",
      transferReceipt: true,
      transferSourceId: source.id,
      continuous: normalized.continuousMode,
    });
    const messages = normalized.messages.map((item) => item.id === source.id
      ? { ...source, amount, transferStatus: "received", transferReceiptId: receipt.id }
      : item);
    messages.push(receipt);
    patchChat({ messages });
    setEditState({ kind: "edit", messageId: receipt.id, insertIndex: messages.length - 1, draft: receipt });
  };

  const reorderMessage = (sourceId, targetId, placement) => {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const messages = [...normalized.messages];
    const sourceIndex = messages.findIndex((message) => message.id === sourceId);
    if (sourceIndex < 0 || messages.findIndex((message) => message.id === targetId) < 0) return;
    const [moved] = messages.splice(sourceIndex, 1);
    const shiftedTargetIndex = messages.findIndex((message) => message.id === targetId);
    messages.splice(shiftedTargetIndex + (placement === "after" ? 1 : 0), 0, moved);
    patchChat({ messages });
    setEditState((current) => current?.kind === "edit"
      ? { ...current, insertIndex: messages.findIndex((message) => message.id === current.messageId) }
      : current);
  };

  const updateTranscript = (message, transcript) => {
    if (message.id === editState?.draft.id) {
      changeEdit({ transcript, transcriptExpanded: true });
      return;
    }
    if (message.id === "pending-self" || message.id === "pending-peer") return;
    patchChat({ messages: normalized.messages.map((item) => item.id === message.id ? { ...item, transcript, transcriptExpanded: true } : item) });
  };
  const toggleTranscript = (message) => {
    if (message.id.startsWith("pending-")) return;
    if (message.id === editState?.draft.id) {
      changeEdit({ transcriptExpanded: !message.transcriptExpanded });
      return;
    }
    const formal = normalized.messages.find((item) => item.id === message.id);
    if (!formal) return;
    setEditState({
      kind: "edit",
      messageId: formal.id,
      insertIndex: normalized.messages.findIndex((item) => item.id === formal.id),
      draft: { ...formal, transcriptExpanded: !formal.transcriptExpanded },
    });
  };
  const closeEmptyTranscript = (message) => {
    if (message.transcript?.trim()) return;
    if (message.id === editState?.draft.id) {
      changeEdit({ transcriptExpanded: false });
      return;
    }
    if (message.id.startsWith("pending-")) return;
    patchChat({ messages: normalized.messages.map((item) => item.id === message.id ? { ...item, transcriptExpanded: false } : item) });
  };

  const updateMessageTime = (message, value, isFirst) => {
    const trimmed = String(value || "").trim();
    if (!trimmed && isFirst) {
      const error = "第一条消息的时间不能删除";
      setTimeNotice(error);
      return { ok: false, error };
    }

    const currentTimeline = scheduledMessages(
      normalized.messages,
      normalized.startAt,
      normalized.durationMinutes
    );
    const currentMessageIndex = currentTimeline.findIndex((item) => item.id === message.id);
    let timePatch;
    if (!trimmed) {
      const previousMessage = currentTimeline[currentMessageIndex - 1];
      if (!previousMessage) {
        const error = "第一条消息的时间不能删除";
        setTimeNotice(error);
        return { ok: false, error };
      }
      const nextMessage = currentTimeline[currentMessageIndex + 1];
      const compactOffset = Math.min(
        normalized.durationMinutes,
        previousMessage.scheduleOffsetMinutes + 1,
        nextMessage?.scheduleOffsetMinutes ?? Number.POSITIVE_INFINITY
      );
      timePatch = { continuous: true, timeOffsetMinutes: compactOffset };
    } else {
      const parsed = parseMessageClock(trimmed, normalized.startAt, normalized.durationMinutes);
      if (!parsed.ok) {
        setTimeNotice(parsed.error);
        return parsed;
      }
      timePatch = { continuous: false, timeOffsetMinutes: parsed.offsetMinutes };
    }

    const lockedMessages = currentTimeline
      .map(({ simulatedAt, scheduleOffsetMinutes, scheduleSourceIndex, ...item }) => ({
        ...item,
        timeOffsetMinutes: scheduleOffsetMinutes,
      }));
    const updatedMessages = lockedMessages.map((item) => (
      item.id === message.id ? { ...item, ...timePatch } : item
    ));
    const sortedMessages = scheduledMessages(updatedMessages, normalized.startAt, normalized.durationMinutes)
      .map(({ simulatedAt, scheduleOffsetMinutes, scheduleSourceIndex, ...item }) => item);
    patchChat({ messages: sortedMessages });
    if (!trimmed) {
      setEditState(null);
    } else {
      setEditState((current) => {
        if (!current || current.messageId !== message.id) return current;
        const nextMessage = sortedMessages.find((item) => item.id === message.id);
        return {
          ...current,
          insertIndex: sortedMessages.findIndex((item) => item.id === message.id),
          draft: nextMessage ? { ...current.draft, ...nextMessage } : current.draft,
        };
      });
    }
    setTimeNotice(trimmed ? "时间已更新，消息已按时间重新排序" : "时间已删除，本条消息已紧贴上一条");
    return { ok: true };
  };

  const endTime = new Date(new Date(normalized.startAt).getTime() + normalized.durationMinutes * 60_000);
  const startDate = normalized.startAt.slice(0, 10);
  const startClock = normalized.startAt.slice(11, 16);
  const updateStartAt = (date, time) => patchChat({ startAt: `${date || startDate}T${time || startClock}` });
  const selectedPreviewMessageId = editState?.kind === "insert"
    ? editState.anchorMessageId
    : (editState?.draft.type === "transfer" && editState.draft.transferStatus === "pending" && editState.draft.transferReceipt
      ? editState.draft.transferSourceId
      : editState?.draft.id);
  const editBackCount = () => setBackCountEditor({ value: normalized.backCount == null ? "" : String(normalized.backCount), error: "" });
  const saveBackCount = () => {
    if (!backCountEditor) return;
    const count = backCountEditor.value.trim();
    if (!/^\d+$/.test(count) || !/[1-9]/.test(count)) {
      setBackCountEditor((current) => ({ ...current, error: "请输入正整数" }));
      return;
    }
    patchChat({ backCount: count });
    setBackCountEditor(null);
  };

  return (
    <main className="chat-workspace">
      <aside className="chat-editor-panel">
        <div className="chat-editor-heading"><div><ChatCircleText size={20} /><span><strong>聊天模拟页</strong></span></div></div>
        <div className="chat-editor-scroll">
          <section className="chat-layer chat-info-layer">
            <div className="chat-layer-title"><span>01</span><strong>信息层</strong></div>
            <div className="chat-identities">
              <IdentityField label="我方" identity={normalized.self} onChange={(patch) => patchIdentity("self", patch)} onOpenPeople={() => { onOpenPeople?.(); setPeoplePickerSide("self"); }} />
              <button className="chat-swap-button" type="button" onClick={swapSides}><ArrowsLeftRight size={20} /><span>互换</span></button>
              <IdentityField label="对方" identity={normalized.peer} onChange={(patch) => patchIdentity("peer", patch)} onOpenPeople={() => { onOpenPeople?.(); setPeoplePickerSide("peer"); }} />
            </div>
            <div className="chat-time-fields">
              <label>月日<input type="date" value={startDate} onChange={(event) => updateStartAt(event.target.value, startClock)} /></label>
              <label>开始时间<input type="time" value={startClock} onChange={(event) => updateStartAt(startDate, event.target.value)} /></label>
              <label>模拟时长<div><input type="number" min=".1" max="24" step=".5" value={normalized.durationMinutes / 60} onChange={(event) => patchChat({ durationMinutes: Math.max(1, Number(event.target.value) * 60) })} /><span>小时</span></div></label>
              <div className="chat-time-end"><span>结束时间</span><div className="chat-time-result"><strong>{Number.isNaN(endTime.getTime()) ? "--:--" : formatMessageTime(endTime)}</strong></div></div>
            </div>
          </section>

          <section className="chat-layer chat-input-layer">
            <div className="chat-layer-title">
              <span>02</span><strong>输入层</strong>
              <div className="chat-layer-heading-actions">
                <small>输入即预览，发送后正式写入</small>
                <button className={`chat-continuous-switch ${normalized.continuousMode ? "is-active" : ""}`} type="button" role="switch" aria-checked={normalized.continuousMode} onClick={toggleContinuousMode}>
                  <span>连续</span><i />
                </button>
              </div>
            </div>
            <SenderInput
              side="self"
              label="我方"
              identity={normalized.self}
              draft={drafts.self}
              onDraftChange={(patch) => updateSenderDraft("self", patch)}
              onToggleVoice={() => toggleSenderVoice("self")}
              onClear={() => clearSender("self")}
              onSend={() => sendSender("self")}
            />
            <SenderInput
              side="peer"
              label="对方"
              identity={normalized.peer}
              draft={drafts.peer}
              onDraftChange={(patch) => updateSenderDraft("peer", patch)}
              onToggleVoice={() => toggleSenderVoice("peer")}
              onClear={() => clearSender("peer")}
              onSend={() => sendSender("peer")}
            />
          </section>

          <section className="chat-layer">
            <div className="chat-layer-title"><span>03</span><strong>历史消息修改层</strong></div>
            <HistoryEditor
              state={editState}
              onChange={changeEdit}
              onToggleVoice={toggleEditVoice}
              onPickFile={pickEditFile}
              onInsert={insertMessage}
              onSave={saveEdit}
              onDelete={deleteEdit}
              onCancel={() => setEditState(null)}
              onCollectTransfer={collectTransfer}
            />
          </section>
        </div>
      </aside>

      <section className="chat-preview-column">
        <div className="preview-heading chat-preview-heading">
          <div><span>微信聊天预览</span></div>
          <div className="chat-preview-actions">
            <button className={privacyEditing ? "is-active" : ""} type="button" onClick={togglePrivacyEditor}><Selection size={16} />隐私打码</button>
            {TEXT_ANNOTATION_AVAILABLE && (
              <button className={textEditing ? "is-active" : ""} type="button" onClick={toggleTextEditor}><TextT size={16} />文字标注</button>
            )}
            <button type="button" onClick={() => exportPreview("current")} disabled={exporting}><DownloadSimple size={16} />{exporting ? "导出中…" : "导出当前"}</button>
            <button type="button" onClick={() => exportPreview("full")} disabled={exporting}><DownloadSimple size={16} />完整长图</button>
          </div>
        </div>
        <div className={`chat-preview-body ${privacyEditing || textEditing ? "has-privacy-panel" : ""}`}>
          <div className="chat-preview-stage">
            <FittedChatPreview
              chat={normalized}
              theme={theme}
              messages={previewMessages}
              exportRef={exportRef}
              captureRef={captureRef}
              selectedMessageId={selectedPreviewMessageId}
              scrollAnchorMessageId={editState?.kind === "insert" ? editState.anchorMessageId : null}
              onSelectMessage={selectMessage}
              onBlankClick={() => {
                if (editState?.kind === "insert") setEditState(null);
                if (textEditing) setSelectedTextAnnotationId("");
              }}
              onToggleTranscript={toggleTranscript}
              onTranscriptChange={updateTranscript}
              onTranscriptBlur={closeEmptyTranscript}
              onCollectTransfer={collectTransfer}
              onReorderMessage={reorderMessage}
              onMessageTimeChange={updateMessageTime}
              onComposerModeChange={(composerMode) => patchChat({ composerMode })}
              onBackCountChange={editBackCount}
              timeNotice={timeNotice}
              privacyLayer={normalized.privacyLayer}
              highlightLayer={normalized.highlightLayer}
              privacyEditing={privacyEditing}
              privacyTool={privacyTool}
              selectedPrivacyId={selectedPrivacyId}
              onSelectPrivacy={selectPrivacyItem}
              onAddPrivacy={addPrivacyItem}
              onUpdatePrivacy={updatePrivacyItem}
              highlightEditing={highlightEditing}
              selectedHighlightId={selectedHighlightId}
              onSelectHighlight={(itemId) => { setSelectedHighlightId(itemId); setSelectedPrivacyId(""); }}
              onAddHighlight={addHighlightItem}
              onUpdateHighlight={updateHighlightItem}
              privacyCanvasRef={privacyCanvasRef}
              privacyExportRef={privacyExportRef}
              textAnnotationLayer={normalized.textAnnotationLayer}
              textEditing={textEditing}
              selectedTextAnnotationId={selectedTextAnnotationId}
              onSelectTextAnnotation={(itemId) => {
                pendingTextSelectionRef.current = "";
                setSelectedTextAnnotationId(itemId);
                setSelectedPrivacyId("");
              }}
              onUpdateTextAnnotation={updateTextAnnotation}
              applyTextFontPreview={textFonts.applyPreview}
            />
          </div>
          <aside
            className={`chat-privacy-panel ${privacyEditing || textEditing ? "is-open" : ""}`}
            aria-hidden={!(privacyEditing || textEditing)}
            inert={privacyEditing || textEditing ? undefined : true}
          >
            {privacyEditing && (
              <>
              <PrivacyControlPanel
                layer={normalized.privacyLayer}
                tool={privacyTool}
                selectedId={selectedPrivacyId}
                classNames={CHAT_PRIVACY_PANEL_CLASSES}
                smartOptions={[
                  { key: "selfAvatars", label: "我方头像" },
                  { key: "peerAvatars", label: "对方头像" },
                  { key: "title", label: "聊天名称" },
                ]}
                onClose={togglePrivacyEditor}
                onToolChange={(nextTool) => {
                  const manualEnabled = nextTool === "draw";
                  patchPrivacyLayer({ manualEnabled });
                  if (!manualEnabled) setSelectedPrivacyId("");
                }}
                onEffectChange={changePrivacyType}
                onIntensityChange={changePrivacyIntensity}
                onSmartToggle={toggleSmartMask}
                onPreviewToggle={togglePrivacyPreview}
                onDeleteSelected={() => updatePrivacyItem(selectedPrivacyId, null)}
                onClear={() => {
                  patchPrivacyLayer({
                    items: [],
                    smartMasks: { selfAvatars: false, peerAvatars: false, title: false },
                  });
                  setSelectedPrivacyId("");
                }}
              />
              <HighlightControlPanel
                layer={normalized.highlightLayer}
                selectedId={selectedHighlightId}
                onToggle={toggleHighlight}
                onDarknessChange={(darkness) => patchHighlightLayer({ darkness })}
                onBorderWidthChange={(borderWidth) => patchHighlightLayer({ borderWidth })}
                onBorderColorChange={(borderColor) => patchHighlightLayer({ borderColor })}
                onDeleteSelected={() => updateHighlightItem(selectedHighlightId, null)}
                onClear={() => { patchHighlightLayer({ items: [] }); setSelectedHighlightId(""); }}
              />
              </>
            )}
            {textEditing && (
              <div className="chat-text-panel-inner">
                <button className="chat-text-panel-close" type="button" aria-label="关闭文字标注面板" onClick={toggleTextEditor}><X size={15} /></button>
                <TextAnnotationControlPanel
                  layer={normalized.textAnnotationLayer}
                  selectedId={selectedTextAnnotationId}
                  width={CHAT_TEXT_OPTIONS.width}
                  fontGroups={textFonts.fontGroups}
                  favoriteFonts={textFonts.favoriteFonts}
                  recentColors={textFonts.recentColors}
                  textPresets={textFonts.textPresets}
                  applyFontPreview={textFonts.applyPreview}
                  fontFaces={textFonts.facesFor(
                    normalized.textAnnotationLayer.items.find((item) => item.id === selectedTextAnnotationId)?.fontFamily,
                  )}
                  onAdd={addTextAnnotation}
                  onUpdate={updateTextAnnotation}
                  onDelete={deleteTextAnnotation}
                  onClear={() => {
                    patchTextAnnotationLayer({ items: [] });
                    pendingTextSelectionRef.current = "";
                    setSelectedTextAnnotationId("");
                  }}
                  onPreviewToggle={() => patchTextAnnotationLayer({ previewVisible: !normalized.textAnnotationLayer.previewVisible })}
                  onToggleFontFavorite={textFonts.toggleFavorite}
                  onRememberColor={textFonts.rememberColor}
                  onApplyPreset={(itemId, presetId) => updateTextAnnotation(itemId, textFonts.patchForPreset(presetId))}
                  onCreatePreset={(itemId, name) => {
                    const annotation = normalized.textAnnotationLayer.items.find((item) => item.id === itemId);
                    if (!annotation) return;
                    const preset = textFonts.saveAsPreset(annotation, name);
                    if (preset) updateTextAnnotation(itemId, { presetId: preset.id });
                  }}
                  onUpdatePreset={(itemId, presetId) => {
                    const annotation = normalized.textAnnotationLayer.items.find((item) => item.id === itemId);
                    if (annotation) textFonts.savePreset(presetId, annotation);
                  }}
                  onRenamePreset={(_itemId, presetId, name) => textFonts.renamePreset(presetId, name)}
                  onDeletePreset={(itemId, presetId) => {
                    textFonts.removePreset(presetId);
                    updateTextAnnotation(itemId, { presetId: "" });
                  }}
                  onFontFamilyChange={(itemId, fontFamily) => updateTextAnnotation(itemId, textFonts.patchForFamily(fontFamily))}
                  onFontFaceChange={(itemId, fontFace) => {
                    const annotation = normalized.textAnnotationLayer.items.find((item) => item.id === itemId);
                    updateTextAnnotation(itemId, textFonts.patchForFace(annotation?.fontFamily, fontFace));
                  }}
                />
              </div>
            )}
          </aside>
        </div>
      </section>
      {peoplePickerSide && (
        <PeopleLibraryPicker
          label={peoplePickerSide === "self" ? "我方" : "对方"}
          people={people}
          onSelect={(person) => {
            patchIdentity(peoplePickerSide, {
              name: person.name,
              avatar: person.avatar,
              avatarSource: person.sourceIdentity || null,
              avatarSourceStatus: person.sourceStatus || "",
              avatarSourceSnapshot: false,
            });
            setPeoplePickerSide(null);
          }}
          onClose={() => setPeoplePickerSide(null)}
        />
      )}
      {backCountEditor && (
        <div className="library-overlay chat-back-count-overlay" role="dialog" aria-modal="true" aria-label="修改返回气泡数字" onPointerDown={(event) => { if (event.target === event.currentTarget) setBackCountEditor(null); }}>
          <div className="chat-back-count-dialog">
            <header>
              <div><ChatCircleText size={19} /><strong>返回气泡数字</strong></div>
              <button type="button" aria-label="关闭" onClick={() => setBackCountEditor(null)}><X size={16} /></button>
            </header>
            <div className="chat-back-count-copy">
              <label htmlFor="chat-back-count-input">消息数字</label>
              <input
                id="chat-back-count-input"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoFocus
                value={backCountEditor.value}
                onChange={(event) => setBackCountEditor({ value: event.target.value, error: "" })}
                onKeyDown={(event) => { if (event.key === "Enter") saveBackCount(); }}
              />
              <small className={backCountEditor.error ? "is-error" : ""}>{backCountEditor.error || "每个新聊天会自动生成 1–99 的数字，手动修改不设上限。"}</small>
            </div>
            <footer>
              <button className="danger" type="button" onClick={() => { patchChat({ backCount: null }); setBackCountEditor(null); }}>删除气泡</button>
              <span />
              <button type="button" onClick={() => setBackCountEditor(null)}>取消</button>
              <button className="primary" type="button" onClick={saveBackCount}>保存</button>
            </footer>
          </div>
        </div>
      )}
    </main>
  );
}
