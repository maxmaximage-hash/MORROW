import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { PrivacyCanvas } from "../../src/modules/creation-studio/runtime/modules/shared/vendor/gravity-privacy-editor/1.2.0-rc.1/react.jsx";

const WIDTH = 430;
const HEIGHT = 932;
const region = { x: 96, y: 116, width: 180, height: 96 };
const source = document.createElement("canvas");
source.width = WIDTH;
source.height = HEIGHT;
const sourceContext = source.getContext("2d");
const sourcePixels = sourceContext.createImageData(WIDTH, HEIGHT);
for (let y = 0; y < HEIGHT; y += 1) {
  for (let x = 0; x < WIDTH; x += 1) {
    const offset = (y * WIDTH + x) * 4;
    sourcePixels.data[offset] = (x * 17 + y * 3) % 256;
    sourcePixels.data[offset + 1] = (x * 5 + y * 19) % 256;
    sourcePixels.data[offset + 2] = (x * 11 + y * 7) % 256;
    sourcePixels.data[offset + 3] = 255;
  }
}
sourceContext.putImageData(sourcePixels, 0, 0);

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

function regionSignature(canvas) {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const pixels = context.getImageData(region.x, region.y, region.width, region.height).data;
  let opaque = 0;
  const colors = new Set();
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3]) opaque += 1;
    colors.add(`${pixels[index]},${pixels[index + 1]},${pixels[index + 2]},${pixels[index + 3]}`);
  }
  return { opaque, colors: colors.size, checksum: [...pixels].reduce((sum, value, index) => (sum + value * (index + 1)) % 2147483647, 0) };
}

function Fixture() {
  const targetRef = useRef(null);
  const privacyRef = useRef(null);
  const [layer, setLayer] = useState({
    previewVisible: true,
    effectType: "blur",
    intensity: 12,
    smartMasks: { title: true },
    items: [],
  });

  const applyLayer = (patch) => {
    const nextLayer = { ...layer, ...patch };
    privacyRef.current.redraw(nextLayer);
    setLayer(nextLayer);
  };

  window.__runPrivacyReactRegression = async () => {
    const canvas = document.querySelector("canvas.privacy-output");
    for (let attempt = 0; attempt < 20 && regionSignature(canvas).opaque === 0; attempt += 1) {
      await nextFrame();
    }
    const firstBlur = regionSignature(canvas);
    applyLayer({ effectType: "pixelate" });
    const pixelateImmediately = regionSignature(canvas);
    await nextFrame();
    const pixelateCommitted = regionSignature(canvas);
    applyLayer({ effectType: "blur" });
    const secondBlurImmediately = regionSignature(canvas);
    applyLayer({ intensity: 8 });
    applyLayer({ intensity: 16 });
    applyLayer({ intensity: 22 });
    const sliderResult = regionSignature(canvas);
    applyLayer({ previewVisible: false });
    await nextFrame();
    const hidden = regionSignature(canvas);
    applyLayer({ previewVisible: true, effectType: "pixelate", intensity: 12 });
    for (let attempt = 0; attempt < 20 && regionSignature(canvas).opaque === 0; attempt += 1) {
      await nextFrame();
    }
    const reopened = regionSignature(canvas);
    return {
      area: region.width * region.height,
      firstBlur,
      pixelateImmediately,
      pixelateCommitted,
      secondBlurImmediately,
      sliderResult,
      hidden,
      reopened,
    };
  };

  return (
    <div ref={targetRef} style={{ position: "relative", width: WIDTH, height: HEIGHT }}>
      <PrivacyCanvas
        ref={privacyRef}
        targetRef={targetRef}
        layer={layer}
        contentKey="fixed-chat-frame"
        width={WIDTH}
        height={HEIGHT}
        className="privacy-output"
        captureSource={async () => ({ image: source })}
        resolveRegions={() => [{ id: "smart-title", kind: "title", rect: region }]}
      />
    </div>
  );
}

createRoot(document.getElementById("root")).render(<Fixture />);
