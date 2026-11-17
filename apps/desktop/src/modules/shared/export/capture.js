const PHONE_NATIVE_WIDTH = 430;
const PHONE_NATIVE_HEIGHT = 932;
const LONG_CAPTURE_SAFE_INSET = 48;
const MAX_LONG_CAPTURE_HEIGHT = 32_000;
export const EXPORT_JPEG_QUALITY = 100;
const EXPORT_EXCLUDE_SELECTOR = "[data-morrow-export-exclude]";
const TIMELINE_IMAGE_SELECTOR = ".morrow-deferred-image img";
const TIMELINE_READY_TIMEOUT_MS = 12_000;
const TIMELINE_PIXEL_CAPTURE_ATTEMPTS = 3;
const MOMENTS_STABLE_FRAME_COUNT = 2;
const CAPTURE_NODE_ATTRIBUTE = "data-morrow-capture-node";

function waitForTwoFrames() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function markCaptureNode(node) {
  const previous = node.getAttribute(CAPTURE_NODE_ATTRIBUTE);
  const token = `capture-${crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
  node.setAttribute(CAPTURE_NODE_ATTRIBUTE, token);
  return () => {
    if (previous == null) node.removeAttribute(CAPTURE_NODE_ATTRIBUTE);
    else node.setAttribute(CAPTURE_NODE_ATTRIBUTE, previous);
  };
}

async function ensureCaptureNodeInViewport(node, { restoreScrollableAncestors = true } = {}) {
  const originalWindowScroll = { x: window.scrollX, y: window.scrollY };
  const scrollableAncestors = [];
  for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor.scrollHeight > ancestor.clientHeight || ancestor.scrollWidth > ancestor.clientWidth) {
      scrollableAncestors.push({ element: ancestor, top: ancestor.scrollTop, left: ancestor.scrollLeft });
    }
  }
  const restore = () => {
    if (restoreScrollableAncestors) {
      for (const snapshot of scrollableAncestors) {
        snapshot.element.scrollTop = snapshot.top;
        snapshot.element.scrollLeft = snapshot.left;
      }
    }
    window.scrollTo(originalWindowScroll.x, originalWindowScroll.y);
  };
  const rect = node.getBoundingClientRect();
  const viewportHeight = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 1);
  if (rect.top >= 0 && rect.bottom <= viewportHeight) return restore;
  node.scrollIntoView({ block: "center", inline: "nearest" });
  await waitForTwoFrames();
  const settled = node.getBoundingClientRect();
  if (settled.top < 0 || settled.bottom > viewportHeight) {
    restore();
    throw new Error("导出失败：请先让预览完整显示在窗口内");
  }
  return restore;
}

function nodeImages(node, visibleOnly = true) {
  const nodeRect = node.getBoundingClientRect();
  return Array.from(node.querySelectorAll("img")).filter((image) => {
    if (!visibleOnly) return true;
    const rect = image.getBoundingClientRect();
    return rect.right > nodeRect.left
      && rect.left < nodeRect.right
      && rect.bottom > nodeRect.top
      && rect.top < nodeRect.bottom;
  });
}

function canonicalImageSource(value) {
  const source = String(value || "");
  if (!source) return "";
  try {
    return new URL(source, document.baseURI).href;
  } catch {
    return source;
  }
}

function imageSource(image) {
  return canonicalImageSource(image.currentSrc || image.getAttribute("src") || "");
}

function imageSnapshots(images) {
  return images
    .map((image) => ({
      image,
      src: image.getAttribute("src") || "",
      currentSrc: imageSource(image),
      resourceIdentity: imageSource(image),
      naturalWidth: image.naturalWidth,
      naturalHeight: image.naturalHeight,
    }))
    .filter(({ src }) => Boolean(src));
}

function assertImageSnapshots(snapshots, message) {
  const invalid = snapshots.filter(({ image, src, resourceIdentity, naturalWidth, naturalHeight }) => (
    image.getAttribute("src") !== src
    || imageSource(image) !== resourceIdentity
    || !image.complete
    || image.naturalWidth < 1
    || image.naturalHeight < 1
    || image.naturalWidth !== naturalWidth
    || image.naturalHeight !== naturalHeight
  ));
  if (invalid.length) throw new Error(`${message}：有 ${invalid.length} 张图片在截图前后换源或未完成绘制`);
}

async function waitForImage(image, expectedSource, message) {
  const expected = canonicalImageSource(expectedSource);
  if (!expected) return;
  const ready = () => image.complete
    && image.naturalWidth > 0
    && image.naturalHeight > 0
    && canonicalImageSource(image.getAttribute("src") || "") === expected
    && Boolean(imageSource(image));
  if (!ready()) {
    await new Promise((resolve, reject) => {
      let timeout = 0;
      const finish = (callback, value) => {
        image.removeEventListener("load", onLoad);
        image.removeEventListener("error", onError);
        window.clearTimeout(timeout);
        callback(value);
      };
      const onLoad = () => {
        if (ready()) finish(resolve);
        else finish(reject, new Error(message));
      };
      const onError = () => finish(reject, new Error(message));
      image.addEventListener("load", onLoad, { once: true });
      image.addEventListener("error", onError, { once: true });
      timeout = window.setTimeout(() => finish(reject, new Error(message)), TIMELINE_READY_TIMEOUT_MS);
      if (ready()) finish(resolve);
    });
  }
  try {
    await image.decode?.();
  } catch {
    throw new Error(message);
  }
  if (!ready()) throw new Error(message);
}

async function waitForImages(images, message = "导出失败：当前屏图片加载超时") {
  const expectedSources = imageSnapshots(images).map(({ image, src }) => ({ image, src }));
  await Promise.all(expectedSources.map(({ image, src }) => waitForImage(image, src, message)));
  const snapshots = imageSnapshots(images);
  assertImageSnapshots(snapshots, message);
  return snapshots;
}

async function waitForVisibleNodeImages(node) {
  const snapshots = await waitForImages(nodeImages(node));
  if (document.fonts?.ready) await document.fonts.ready;
  await waitForTwoFrames();
  assertImageSnapshots(snapshots, "导出已停止");
  return snapshots;
}

function timelineImages(node) {
  return Array.from(node.querySelectorAll(TIMELINE_IMAGE_SELECTOR));
}

function timelineImageState(image) {
  return image.closest(".morrow-deferred-image")?.dataset.morrowImageState || "";
}

function expectedMomentsImageSourcesMatch(images, expectedImageSources = []) {
  if (!expectedImageSources.length) return true;
  if (images.length !== expectedImageSources.length) return false;
  return images.every((image, index) => imageSource(image) === canonicalImageSource(expectedImageSources[index]));
}

function momentsPreviewFrameSignature(node, images) {
  const nodeRect = node.getBoundingClientRect();
  return JSON.stringify({
    node: [
      Math.round(nodeRect.left * 10) / 10,
      Math.round(nodeRect.top * 10) / 10,
      Math.round(nodeRect.width * 10) / 10,
      Math.round(nodeRect.height * 10) / 10,
      node.scrollWidth,
      node.scrollHeight,
    ],
    fonts: document.fonts?.status || "loaded",
    images: images.map((image) => {
      const rect = image.getBoundingClientRect();
      return [
        imageSource(image),
        timelineImageState(image),
        image.complete,
        image.naturalWidth,
        image.naturalHeight,
        Math.round(rect.left * 10) / 10,
        Math.round(rect.top * 10) / 10,
        Math.round(rect.width * 10) / 10,
        Math.round(rect.height * 10) / 10,
      ];
    }),
  });
}

async function waitForMomentsPreviewSettled(node, { expectedImageSources = [] } = {}) {
  const deadline = performance.now() + TIMELINE_READY_TIMEOUT_MS;
  if (document.fonts?.ready) await document.fonts.ready;
  let previousSignature = "";
  let stableFrames = 0;
  while (performance.now() < deadline) {
    const images = visibleTimelineImages(node);
    await waitForImages(images, "导出失败：朋友圈图片加载、解码或换源超时");
    const allLoaded = images.every((image) => {
      const state = timelineImageState(image);
      return !state || state === "loaded";
    });
    const expectedSourcesReady = expectedMomentsImageSourcesMatch(images, expectedImageSources);
    const signature = momentsPreviewFrameSignature(node, images);
    stableFrames = allLoaded && expectedSourcesReady && signature === previousSignature ? stableFrames + 1 : 0;
    if (stableFrames >= MOMENTS_STABLE_FRAME_COUNT) return { images, signature };
    previousSignature = signature;
    await waitForTwoFrames();
  }
  const expectedHint = expectedImageSources.length ? `，预期 ${expectedImageSources.length} 张图片` : "";
  throw new Error(`导出已停止：朋友圈资源、字体或布局未连续稳定${expectedHint}`);
}

async function freezeTimelineImageResources(node) {
  const snapshots = await waitForImages(timelineImages(node), "完整长图导出失败：图片资源预加载超时");
  if (!snapshots.length) return { count: 0, assertStable: () => {}, restore: () => {} };
  const assertStable = () => {
    assertImageSnapshots(snapshots, "完整长图导出已停止");
  };
  assertStable();
  await waitForTwoFrames();
  return {
    count: snapshots.length,
    assertStable,
    restore: () => {
      for (const { image, src } of snapshots) {
        if (image.getAttribute("src") !== src) image.setAttribute("src", src);
      }
    },
  };
}

function visibleTimelineImages(node) {
  const nodeRect = node.getBoundingClientRect();
  return timelineImages(node).filter((image) => isVisibleInsideNode(image, nodeRect));
}

function timelineFrameSignature(node, images) {
  return JSON.stringify({
    scrollTop: Math.round(node.scrollTop * 10) / 10,
    scrollHeight: node.scrollHeight,
    images: images.map((image) => {
      const rect = image.getBoundingClientRect();
      return [
        image.currentSrc || image.getAttribute("src") || "",
        timelineImageState(image),
        image.naturalWidth,
        Math.round(rect.left * 10) / 10,
        Math.round(rect.top * 10) / 10,
        Math.round(rect.width * 10) / 10,
        Math.round(rect.height * 10) / 10,
      ];
    }),
  });
}

async function waitForMomentsScrollSettled(node, frozenResources) {
  const deadline = performance.now() + TIMELINE_READY_TIMEOUT_MS;
  let previousSignature = "";
  let stableFrames = 0;
  while (performance.now() < deadline) {
    frozenResources?.assertStable();
    const images = visibleTimelineImages(node);
    await waitForImages(images, "完整长图导出失败：当前分段图片加载超时");
    const pending = images.filter((image) => {
      const state = timelineImageState(image);
      return state && state !== "loaded";
    });
    const signature = timelineFrameSignature(node, images);
    stableFrames = !pending.length && signature === previousSignature ? stableFrames + 1 : 0;
    if (stableFrames >= 2) return images;
    previousSignature = signature;
    await waitForTwoFrames();
  }
  throw new Error("完整长图导出已停止：当前分段的图片或布局未稳定");
}

function isVisibleInsideNode(image, nodeRect) {
  const rect = image.getBoundingClientRect();
  return rect.right > nodeRect.left
    && rect.left < nodeRect.right
    && rect.bottom > nodeRect.top
    && rect.top < nodeRect.bottom;
}

async function promoteVisiblePreviewImages(node) {
  const nodeRect = node.getBoundingClientRect();
  const snapshots = Array.from(node.querySelectorAll("img[data-morrow-full-src]"))
    .filter((image) => isVisibleInsideNode(image, nodeRect))
    .map((image) => ({ image, src: image.getAttribute("src") || "", fullSource: image.dataset.morrowFullSrc || "" }))
    .filter(({ image, src }) => image.dataset.morrowFullSrc && image.dataset.morrowFullSrc !== src);
  if (!snapshots.length) return { assertStable: () => {}, restore: () => {} };
  const restore = () => {
    for (const { image, src } of snapshots) {
      image.removeAttribute("data-morrow-export-promote");
      image.setAttribute("src", src);
    }
  };
  try {
    for (const { image, fullSource } of snapshots) {
      image.setAttribute("data-morrow-export-promote", "true");
      image.setAttribute("src", fullSource);
    }
    const promoted = await waitForImages(snapshots.map(({ image }) => image), "导出失败：原始图片加载、解码或绘制超时");
    await waitForTwoFrames();
    assertImageSnapshots(promoted, "导出失败：原始图片换源");
    return {
      assertStable: () => assertImageSnapshots(promoted, "导出已停止"),
      restore,
    };
  } catch (error) {
    restore();
    throw error;
  }
}

function captureRect(node) {
  const rect = node.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) throw new Error("导出失败：当前预览不在可见区域");
  if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= window.innerWidth || rect.top >= window.innerHeight) {
    throw new Error("导出失败：只能捕获当前正在显示的预览");
  }
  return {
    x: rect.left,
    y: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

function targetWidth(pixelRatio) {
  return Math.round(PHONE_NATIVE_WIDTH * pixelRatio);
}

function scaled(value, scale) {
  return Math.round(value * scale);
}

function assertDesktopCaptureBridge() {
  if (!window.desktop?.capturePreviewPixels) {
    throw new Error("所见即所得导出仅在 MORROW 桌面版 4178 中可用");
  }
}

async function captureVisibleFrame(node, pixelRatio, {
  promoteFullResolution = true,
  verifyTimelinePixels = false,
  onFrameNotPainted,
  restoreScrollableAncestors = true,
  captureNodeId,
} = {}) {
  const promotedResources = promoteFullResolution ? await promoteVisiblePreviewImages(node) : { assertStable: () => {}, restore: () => {} };
  try {
    const visibleSnapshots = await waitForVisibleNodeImages(node);
    promotedResources.assertStable();
    let lastError = null;
    const attempts = verifyTimelinePixels ? TIMELINE_PIXEL_CAPTURE_ATTEMPTS : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const restoreCaptureViewport = await ensureCaptureNodeInViewport(node, { restoreScrollableAncestors });
      let capture;
      try {
        capture = await window.desktop.capturePreviewPixels({
          rect: captureRect(node),
          captureNodeId,
          targetWidth: targetWidth(pixelRatio),
          targetHeight: Math.round(PHONE_NATIVE_HEIGHT * pixelRatio),
          jpegQuality: EXPORT_JPEG_QUALITY,
        });
      } finally {
        restoreCaptureViewport();
      }
      assertImageSnapshots(visibleSnapshots, "导出已停止");
      promotedResources.assertStable();
      if (!verifyTimelinePixels) return capture;
      try {
        await assertTimelinePixelsPainted(node, capture);
        return capture;
      } catch (error) {
        lastError = error;
        if (attempt + 1 < attempts) await onFrameNotPainted?.();
      }
    }
    throw new Error(`完整长图导出已停止：${lastError?.message || "当前分段未完成实际绘制"}`);
  } finally {
    promotedResources.restore();
  }
}

/** Hide fixed UI overlays that visually overlap a phone frame without changing its layout. */
export function suppressExportOverlays(node) {
  const root = node?.getRootNode?.() || document;
  const overlays = Array.from(root?.querySelectorAll?.(EXPORT_EXCLUDE_SELECTOR) || []);
  const snapshots = overlays.map((overlay) => ({
    overlay,
    value: overlay.style.getPropertyValue("visibility"),
    priority: overlay.style.getPropertyPriority("visibility"),
  }));
  for (const { overlay } of snapshots) overlay.style.setProperty("visibility", "hidden", "important");
  return () => {
    for (const { overlay, value, priority } of snapshots) {
      if (value) overlay.style.setProperty("visibility", value, priority);
      else overlay.style.removeProperty("visibility");
    }
  };
}

function appendSlice(segments, capture, {
  sourceTop,
  sourceHeight,
  destinationTop,
  width,
}) {
  if (sourceHeight <= 0) return;
  segments.push({
    dataUrl: capture.pngDataUrl,
    source: {
      x: 0,
      y: sourceTop,
      width,
      height: sourceHeight,
    },
    destination: {
      x: 0,
      y: destinationTop,
    },
  });
}

async function loadCaptureImage(dataUrl) {
  const image = new Image();
  image.decoding = "sync";
  image.src = dataUrl;
  await image.decode();
  return image;
}

function fullyVisibleTimelineRects(node) {
  const nodeRect = node.getBoundingClientRect();
  return visibleTimelineImages(node).map((image) => {
    const rect = image.getBoundingClientRect();
    const left = Math.max(nodeRect.left, rect.left);
    const top = Math.max(nodeRect.top, rect.top);
    const right = Math.min(nodeRect.right, rect.right);
    const bottom = Math.min(nodeRect.bottom, rect.bottom);
    const visibleWidth = Math.max(0, right - left);
    const visibleHeight = Math.max(0, bottom - top);
    if (visibleWidth < rect.width * 0.8 || visibleHeight < rect.height * 0.8) return null;
    return {
      left: left - nodeRect.left,
      top: top - nodeRect.top,
      width: visibleWidth,
      height: visibleHeight,
      placeholderColor: getComputedStyle(image.closest(".morrow-deferred-image") || image).backgroundColor,
    };
  }).filter(Boolean);
}

function cssRgb(value) {
  const parts = String(value || "").match(/[\d.]+/g)?.slice(0, 3).map(Number);
  return parts?.length === 3 && parts.every(Number.isFinite) ? parts : null;
}

function regionHasPaintedPixels(context, rect, scale, canvasWidth, canvasHeight) {
  const insetX = Math.max(2, rect.width * 0.18);
  const insetY = Math.max(2, rect.height * 0.18);
  const x = Math.max(0, Math.floor((rect.left + insetX) * scale));
  const y = Math.max(0, Math.floor((rect.top + insetY) * scale));
  const width = Math.min(canvasWidth - x, Math.max(1, Math.floor((rect.width - insetX * 2) * scale)));
  const height = Math.min(canvasHeight - y, Math.max(1, Math.floor((rect.height - insetY * 2) * scale)));
  if (width < 2 || height < 2) return true;
  const pixels = context.getImageData(x, y, width, height).data;
  const stride = Math.max(1, Math.floor(Math.sqrt((width * height) / 256)));
  let minimum = 255;
  let maximum = 0;
  let samples = 0;
  let sum = 0;
  let sumSquares = 0;
  let redSum = 0;
  let greenSum = 0;
  let blueSum = 0;
  for (let py = 0; py < height; py += stride) {
    for (let px = 0; px < width; px += stride) {
      const offset = (py * width + px) * 4;
      const luminance = pixels[offset] * 0.2126 + pixels[offset + 1] * 0.7152 + pixels[offset + 2] * 0.0722;
      minimum = Math.min(minimum, luminance);
      maximum = Math.max(maximum, luminance);
      sum += luminance;
      sumSquares += luminance * luminance;
      redSum += pixels[offset];
      greenSum += pixels[offset + 1];
      blueSum += pixels[offset + 2];
      samples += 1;
    }
  }
  const mean = sum / Math.max(1, samples);
  const deviation = Math.sqrt(Math.max(0, sumSquares / Math.max(1, samples) - mean * mean));
  if (maximum - minimum >= 14 || deviation >= 3) return true;
  const placeholder = cssRgb(rect.placeholderColor);
  if (!placeholder) return false;
  const average = [redSum, greenSum, blueSum].map((sumValue) => sumValue / Math.max(1, samples));
  const colorDistance = Math.hypot(...average.map((channel, index) => channel - placeholder[index]));
  return colorDistance >= 8;
}

async function assertTimelinePixelsPainted(node, capture) {
  const rects = fullyVisibleTimelineRects(node);
  if (!rects.length) return;
  const screenshot = await loadCaptureImage(capture.pngDataUrl);
  const canvas = document.createElement("canvas");
  canvas.width = capture.width;
  canvas.height = capture.height;
  const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!context) throw new Error("无法审核当前分段像素");
  context.drawImage(screenshot, 0, 0);
  const nodeRect = node.getBoundingClientRect();
  const scale = capture.width / Math.max(1, nodeRect.width);
  const blankCount = rects.filter((rect) => !regionHasPaintedPixels(context, rect, scale, canvas.width, canvas.height)).length;
  if (blankCount) throw new Error(`当前分段有 ${blankCount} 张图片未完成实际绘制`);
}

async function stitchPreviewPixels({ width, height, segments }) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("当前设备无法创建完整长图画布");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  for (const segment of segments) {
    const image = await loadCaptureImage(segment.dataUrl);
    context.drawImage(
      image,
      segment.source.x,
      segment.source.y,
      segment.source.width,
      segment.source.height,
      segment.destination.x,
      segment.destination.y,
      segment.source.width,
      segment.source.height,
    );
  }
  return {
    pngDataUrl: canvas.toDataURL("image/png"),
    jpegDataUrl: canvas.toDataURL("image/jpeg", EXPORT_JPEG_QUALITY / 100),
    width,
    height,
  };
}

async function captureScrollableFrame(node, {
  pixelRatio,
  onScrollSettled,
  frozenResources,
  captureNodeId,
}) {
  const viewportHeight = Math.max(1, node.clientHeight);
  const contentHeight = Math.max(viewportHeight, node.scrollHeight);
  if (contentHeight <= viewportHeight + 1) {
    await waitForMomentsScrollSettled(node, frozenResources);
    return captureVisibleFrame(node, pixelRatio, {
      promoteFullResolution: false,
      verifyTimelinePixels: true,
      onFrameNotPainted: () => waitForMomentsScrollSettled(node, frozenResources),
      restoreScrollableAncestors: false,
      captureNodeId,
    });
  }

  const outputWidth = targetWidth(pixelRatio);
  const outputScale = outputWidth / Math.max(1, node.clientWidth || PHONE_NATIVE_WIDTH);
  const outputHeight = scaled(contentHeight, outputScale);
  if (outputHeight > MAX_LONG_CAPTURE_HEIGHT) {
    throw new Error(`完整长图高度为 ${outputHeight}px，超过单张图片安全上限 ${MAX_LONG_CAPTURE_HEIGHT}px`);
  }

  const previousScrollTop = node.scrollTop;
  const maximumScrollTop = Math.max(0, contentHeight - viewportHeight);
  const segments = [];
  let coveredUntil = 0;
  let scrollTop = 0;

  try {
    while (coveredUntil < contentHeight) {
      node.scrollTop = scrollTop;
      await waitForTwoFrames();
      await onScrollSettled?.();
      const settleCurrentFrame = () => waitForMomentsScrollSettled(node, frozenResources);
      await settleCurrentFrame();
      const actualScrollTop = Math.round(node.scrollTop);
      const capture = await captureVisibleFrame(node, pixelRatio, {
        promoteFullResolution: false,
        verifyTimelinePixels: true,
        onFrameNotPainted: settleCurrentFrame,
        restoreScrollableAncestors: false,
        captureNodeId,
      });
      const isFirst = actualScrollTop <= 0;
      const isLast = actualScrollTop >= maximumScrollTop - 1;
      const sliceStart = coveredUntil;
      const sliceEnd = isLast
        ? contentHeight
        : Math.min(contentHeight, actualScrollTop + viewportHeight - LONG_CAPTURE_SAFE_INSET);
      const sourceTop = scaled(sliceStart - actualScrollTop, outputScale);
      const sourceBottom = scaled(sliceEnd - actualScrollTop, outputScale);
      appendSlice(segments, capture, {
        sourceTop,
        sourceHeight: sourceBottom - sourceTop,
        destinationTop: scaled(sliceStart, outputScale),
        width: outputWidth,
      });
      coveredUntil = sliceEnd;
      if (isLast) break;
      const nextScrollTop = Math.min(maximumScrollTop, Math.max(0, coveredUntil - LONG_CAPTURE_SAFE_INSET));
      if ((!isFirst && nextScrollTop <= actualScrollTop) || nextScrollTop === scrollTop) {
        throw new Error("完整长图滚动没有继续，已停止导出以避免重复画面");
      }
      scrollTop = nextScrollTop;
    }
  } finally {
    node.scrollTop = previousScrollTop;
    await waitForTwoFrames();
    await onScrollSettled?.();
    await waitForMomentsScrollSettled(node, frozenResources);
  }

  return stitchPreviewPixels({
    width: outputWidth,
    height: outputHeight,
    segments,
  });
}

async function captureChatLongFrame(node, {
  pixelRatio,
  onScrollSettled,
  captureNodeId,
}) {
  const screen = node.querySelector(".wechat-chat-screen");
  const messages = node.querySelector(".wechat-chat-messages");
  const composer = node.querySelector(".wechat-chat-composer");
  if (!screen || !messages || !composer) throw new Error("聊天完整长图导出失败：没有找到当前聊天预览");

  const viewportHeight = Math.max(1, messages.clientHeight);
  const contentHeight = Math.max(viewportHeight, messages.scrollHeight);
  if (contentHeight <= viewportHeight + 1) return captureVisibleFrame(node, pixelRatio, { captureNodeId });

  const outputWidth = targetWidth(pixelRatio);
  const outputScale = outputWidth / Math.max(1, screen.clientWidth || PHONE_NATIVE_WIDTH);
  const headerHeight = Math.max(0, messages.offsetTop);
  const footerTop = Math.max(headerHeight + viewportHeight, composer.offsetTop);
  const footerHeight = Math.max(0, screen.clientHeight - footerTop);
  const outputHeight = scaled(headerHeight + contentHeight + footerHeight, outputScale);
  if (outputHeight > MAX_LONG_CAPTURE_HEIGHT) {
    throw new Error(`聊天完整长图高度为 ${outputHeight}px，超过单张图片安全上限 ${MAX_LONG_CAPTURE_HEIGHT}px`);
  }

  const previousScrollTop = messages.scrollTop;
  const annotations = Array.from(screen.querySelectorAll(".wechat-text-annotation")).map((element) => {
    const originalTop = element.style.top;
    const top = Number.parseFloat(originalTop || getComputedStyle(element).top) || 0;
    const messageAnchored = top >= headerHeight && top < footerTop;
    return {
      element,
      originalTop,
      messageAnchored,
      contentTop: previousScrollTop + top - headerHeight,
    };
  });
  const alignAnnotations = (currentScrollTop) => {
    for (const annotation of annotations) {
      if (!annotation.messageAnchored) continue;
      annotation.element.style.top = `${headerHeight + annotation.contentTop - currentScrollTop}px`;
    }
  };
  const maximumScrollTop = Math.max(0, contentHeight - viewportHeight);
  const segments = [];
  let coveredUntil = 0;
  let scrollTop = 0;
  let finalCapture = null;

  try {
    while (coveredUntil < contentHeight) {
      messages.scrollTop = scrollTop;
      await waitForTwoFrames();
      alignAnnotations(messages.scrollTop);
      await onScrollSettled?.();
      await waitForTwoFrames();
      const actualScrollTop = Math.round(messages.scrollTop);
      const capture = await captureVisibleFrame(node, pixelRatio, { captureNodeId });
      if (actualScrollTop <= 0) {
        appendSlice(segments, capture, {
          sourceTop: 0,
          sourceHeight: scaled(headerHeight, outputScale),
          destinationTop: 0,
          width: outputWidth,
        });
      }
      const sliceStart = coveredUntil;
      const sliceEnd = Math.min(contentHeight, actualScrollTop + viewportHeight);
      const sourceTop = scaled(headerHeight + sliceStart - actualScrollTop, outputScale);
      const sourceBottom = scaled(headerHeight + sliceEnd - actualScrollTop, outputScale);
      appendSlice(segments, capture, {
        sourceTop,
        sourceHeight: sourceBottom - sourceTop,
        destinationTop: scaled(headerHeight + sliceStart, outputScale),
        width: outputWidth,
      });
      coveredUntil = sliceEnd;
      finalCapture = capture;
      if (actualScrollTop >= maximumScrollTop - 1) break;
      const nextScrollTop = Math.min(maximumScrollTop, coveredUntil);
      if (nextScrollTop <= actualScrollTop || nextScrollTop === scrollTop) {
        throw new Error("聊天完整长图滚动没有继续，已停止导出以避免消息重复");
      }
      scrollTop = nextScrollTop;
    }

    appendSlice(segments, finalCapture, {
      sourceTop: scaled(footerTop, outputScale),
      sourceHeight: scaled(footerHeight, outputScale),
      destinationTop: scaled(headerHeight + contentHeight, outputScale),
      width: outputWidth,
    });
  } finally {
    messages.scrollTop = previousScrollTop;
    for (const annotation of annotations) annotation.element.style.top = annotation.originalTop;
    await waitForTwoFrames();
    await onScrollSettled?.();
    await waitForTwoFrames();
  }

  return stitchPreviewPixels({
    width: outputWidth,
    height: outputHeight,
    segments,
  });
}

/**
 * Capture pixels already composited by Chromium for the visible phone preview.
 * No DOM is cloned and no export-only layout is created.
 */
export async function capturePreviewPixels(
  node,
  {
    scope = "current",
    pixelRatio = 2,
    kind = "moments",
    onScrollSettled,
    expectedImageSources = [],
  } = {},
) {
  if (!node) throw new Error("导出失败：预览画布尚未准备好");
  assertDesktopCaptureBridge();
  const hadExportCaptureClass = node.classList.contains("is-export-capture");
  node.classList.add("is-export-capture");
  const restoreCaptureNodeMark = markCaptureNode(node);
  const restoreExportOverlays = suppressExportOverlays(node);
  let restoreCaptureViewport = () => {};
  await waitForTwoFrames();
  try {
    if (kind === "moments") await waitForMomentsPreviewSettled(node, { expectedImageSources });
    else await waitForVisibleNodeImages(node);
    // Image decoding and layout settling can move the fitted phone after the
    // first frame.  Measure and scroll only after that work is complete so
    // the native capture receives the final compositor rectangle.
    restoreCaptureViewport = await ensureCaptureNodeInViewport(node);
    if (scope !== "full") {
      return await captureVisibleFrame(node, pixelRatio, {
        verifyTimelinePixels: kind === "moments",
        onFrameNotPainted: kind === "moments" ? () => waitForMomentsPreviewSettled(node) : undefined,
        captureNodeId: node.getAttribute(CAPTURE_NODE_ATTRIBUTE),
      });
    }
    const captureNodeId = node.getAttribute(CAPTURE_NODE_ATTRIBUTE);
    if (kind === "chat") return await captureChatLongFrame(node, { pixelRatio, onScrollSettled, captureNodeId });
    const frozenResources = await freezeTimelineImageResources(node);
    try {
      return await captureScrollableFrame(node, { pixelRatio, onScrollSettled, frozenResources, captureNodeId });
    } finally {
      frozenResources.restore();
    }
  } finally {
    restoreExportOverlays();
    restoreCaptureViewport();
    restoreCaptureNodeMark();
    if (!hadExportCaptureClass) node.classList.remove("is-export-capture");
    await waitForTwoFrames();
  }
}

export const capturePreviewJpg = capturePreviewPixels;

export const captureGeometryForTesting = Object.freeze({
  PHONE_NATIVE_WIDTH,
  PHONE_NATIVE_HEIGHT,
  LONG_CAPTURE_SAFE_INSET,
  MAX_LONG_CAPTURE_HEIGHT,
});
