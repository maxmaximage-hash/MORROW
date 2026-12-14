import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { createPortal } from "react-dom";
import { MomentsTimelinePreview, createPreviewVariant } from "/src/modules/shared/moments-preview/index.jsx";
import { normalizeMediaAnnotationRecipe } from "/src/modules/shared/media-annotation/index.mjs";
import previewStyles from "/src/modules/shared/moments-preview/styles.css?inline";
import phoneStyles from "/src/modules/shared/moments-preview/phone-top.css?inline";

const source = document.createElement("canvas");
source.width = 800;
source.height = 600;
const ctx = source.getContext("2d");
for (let y = 0; y < 600; y += 24) for (let x = 0; x < 800; x += 24) {
  ctx.fillStyle = (x + y) % 48 ? "#f2dd22" : "#1028bc";
  ctx.fillRect(x, y, 24, 24);
}
const original = source.toDataURL("image/png");
const thumb = document.createElement("canvas");
thumb.width = 64;
thumb.height = 48;
thumb.getContext("2d").fillStyle = "#d51b80";
thumb.getContext("2d").fillRect(0, 0, 64, 48);
const thumbnail = thumb.toDataURL("image/png");
const recipe = normalizeMediaAnnotationRecipe({
  mediaId: "timeline-annotation",
  sourceRef: original,
  width: 800,
  height: 600,
  privacy: { enabled: true, effect: "blur", intensity: 32, regions: [{
    id: "face",
    points: [{ x: .2, y: .2 }, { x: .8, y: .2 }, { x: .8, y: .8 }, { x: .2, y: .8 }],
  }] },
});
const variant = createPreviewVariant({ capabilities: { timelineSeries: true } });
const profile = { nickname: "共享主页标注测试", avatar: "", cover: "", signature: "标准布局与连续单图" };

function Gallery({ enabled }) {
  const annotated = { id: "annotated", src: original, annotation: { ...recipe, privacy: { ...recipe.privacy, enabled } } };
  const plain = { id: "plain", src: original };
  const posts = [
    { id: "standard-annotated", datetime: "2026-11-19T12:00:00", text: "标准主页 / 含打码", images: [annotated] },
    { id: "standard-thumbnail", datetime: "2026-11-18T12:00:00", text: "无配方 / 必须使用缩略图", images: [plain] },
    { id: "series-annotated", datetime: "2026-11-17T12:00:00", layoutMode: "single-series", images: [annotated] },
    { id: "series-thumbnail", datetime: "2026-11-17T11:00:00", layoutMode: "single-series", images: [plain] },
  ];
  return <MomentsTimelinePreview profile={profile} posts={posts} variant={variant} getImageSrc={() => thumbnail} getImageFallbackSrc={(image) => image.src} status={{ time: "12:00", battery: 80 }} />;
}

function Fixture() {
  const [enabled, setEnabled] = useState(true);
  const [shadow, setShadow] = useState(null);
  useEffect(() => {
    const root = document.getElementById("shadow-preview").attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = phoneStyles + previewStyles;
    const mount = document.createElement("div");
    root.append(style, mount);
    setShadow(mount);
  }, []);
  return <>
    <button id="toggle-privacy" onClick={() => setEnabled((value) => !value)} style={{ position: "fixed", zIndex: 10, top: 8, left: 900 }}>{enabled ? "隐藏打码" : "显示打码"}</button>
    <main style={{ display: "flex", gap: 20, alignItems: "flex-start" }}>
      <section id="document-preview"><Gallery enabled={enabled} /></section>
      <section id="shadow-preview" />
      {shadow && createPortal(<Gallery enabled={enabled} />, shadow)}
    </main>
  </>;
}
createRoot(document.getElementById("root")).render(<Fixture />);
