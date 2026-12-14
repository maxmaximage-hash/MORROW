import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  dataTransferHasImage,
  eventOccurredWithin,
  firstDroppedImage,
} from "../src/modules/creation-studio/runtime/modules/simulator/chat/chat-input.js";

const desktopDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = await readFile(
  path.join(desktopDirectory, "src/modules/creation-studio/runtime/modules/simulator/chat/index.jsx"),
  "utf8",
);
const styles = await readFile(
  path.join(desktopDirectory, "src/modules/creation-studio/runtime/modules/simulator/chat/chat.css"),
  "utf8",
);

const photo = { name: "photo.jpg", type: "image/jpeg" };
const documentFile = { name: "brief.pdf", type: "application/pdf" };
assert.equal(firstDroppedImage([documentFile, photo]), photo, "外部拖入应选择首张图片");
assert.equal(firstDroppedImage([documentFile]), null, "非图片拖入不得误生成图片消息");
assert.equal(dataTransferHasImage([{ kind: "string", type: "text/plain" }, { kind: "file", type: "image/png" }]), true);
assert.equal(dataTransferHasImage([{ kind: "file", type: "application/pdf" }]), true, "Protected drag phase is permissive; firstDroppedImage rejects documents on drop");
assert.equal(dataTransferHasImage([], ["Files"]), true);
assert.equal(dataTransferHasImage([{ kind: "file", type: "application/x-max-live-photo" }]), true);
assert.equal(dataTransferHasImage([{ kind: "file", type: "application/x-other-photo-package" }]), true);
assert.equal(dataTransferHasImage([{ kind: "string", type: "text/plain" }]), false);
const livePhoto = { name: "photo.livp", type: "application/x-max-live-photo" };
assert.equal(firstDroppedImage([documentFile, livePhoto]), livePhoto);

const shadowMenu = { contains: () => false };
const retargetedEvent = { target: {}, composedPath: () => [{}, shadowMenu, {}] };
assert.equal(eventOccurredWithin(retargetedEvent, shadowMenu), true, "Shadow DOM 内菜单点击不得被误判为外部点击");
assert.equal(eventOccurredWithin({ target: {}, composedPath: () => [{}] }, shadowMenu), false);

const senderSource = source.slice(source.indexOf("function SenderInput"), source.indexOf("function HistoryEditor"));
const historySource = source.slice(source.indexOf("function HistoryEditor"), source.indexOf("function hasDraftContent"));
for (const scopedSource of [senderSource, historySource]) {
  assert.match(scopedSource, /<span>图片<\/span>/, "输入与编辑菜单必须保留图片入口");
  assert.match(scopedSource, /<span>转账<\/span>/, "输入与编辑菜单必须保留转账入口");
  for (const unauthorizedLabel of ["文件", "引用", "撤回"]) {
    assert.doesNotMatch(scopedSource, new RegExp(`<span>${unauthorizedLabel}</span>`), `菜单不得擅自增加“${unauthorizedLabel}”入口`);
  }
}
assert.match(source, /eventOccurredWithin\(event, attachmentRef\.current\)/, "菜单外部点击判断必须兼容 Shadow DOM 事件路径");
assert.match(source, /onDragEnter=\{handleDragEnter\}/, "双方输入层必须接入外部图片拖入");
assert.match(source, /onDrop=\{handleDrop\}/, "双方输入层必须把拖入图片转换为草稿");
assert.match(source, /fileToData\(image, onDraftChange\)/, "拖入图片必须复用图片消息数据通道");
assert.match(source, /message\.type === "transfer"/, "转账消息必须拥有预览与发送校验");
assert.match(styles, /\.chat-sender-input\.is-image-dragging/, "拖入图片时必须显示明确落点反馈");

console.log("聊天输入验证通过：图片、转账、外部图片拖入及 Shadow DOM 菜单点击均已接通，未增加其他入口。");
