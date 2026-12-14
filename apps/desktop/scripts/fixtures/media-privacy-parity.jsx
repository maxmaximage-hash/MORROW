import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MediaAnnotationEditor } from "/src/modules/shared/media-annotation/index.jsx";
import { PrivacyPreviewImage } from "/src/modules/shared/media-annotation/preview.jsx";
import { normalizeMediaAnnotationRecipe } from "/src/modules/shared/media-annotation/index.mjs";
import "/src/styles.css";

const image = document.createElement("canvas");
image.width = 2400;
image.height = 3600;
const context = image.getContext("2d");
context.fillStyle = "#111111";
context.fillRect(0, 0, image.width, image.height);
for (let y = 0; y < image.height; y += 16) {
  for (let x = 0; x < image.width; x += 16) {
    context.fillStyle = `rgb(${Math.round(x / image.width * 220)},${Math.round(y / image.height * 220)},${(x + y) % 32 ? 220 : 30})`;
    context.fillRect(x, y, 16, 16);
  }
}
context.fillStyle = "white";
context.font = "bold 90px Arial";
context.fillText("PRIVATE 123456", 60, 190);
context.fillRect(5, 1200, 160, 240);
const original = image.toDataURL("image/png");
// Deliberately incorrect display derivative: privacy must sample the original.
const thumbnail = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="#ff00ff"/></svg>')}`;
const initialRecipe = normalizeMediaAnnotationRecipe({ mediaId: "privacy-parity", sourceRef: original, width: 1067, height: 1600, privacy: {
  enabled: true, effect: "blur", intensity: 24, regions: [
    { id: "thin", points: [{ x: .35, y: .05 }, { x: .7, y: .05 }, { x: .7, y: .08 }, { x: .35, y: .08 }] },
    { id: "edge", points: [{ x: 0, y: .3 }, { x: .16, y: .3 }, { x: .16, y: .88 }, { x: 0, y: .88 }] },
    { id: "skew", points: [{ x: .22, y: .17 }, { x: .8, y: .25 }, { x: .82, y: .84 }, { x: .18, y: .92 }] },
  ],
} });

function Fixture() {
  const [open, setOpen] = useState(true);
  const [recipe, setRecipe] = useState(initialRecipe);
  const [showPrivacy, setShowPrivacy] = useState(true);
  useEffect(() => { window.__privacyRecipe = recipe; }, [recipe]);
  useEffect(() => {
    window.__privacyFixture = { open: () => setOpen(true), close: () => setOpen(false), togglePrivacy: () => setShowPrivacy((value) => !value) };
  }, []);
  return <main style={{ height: "100vh", background: "#222" }}>
    <div id="parity-previews" style={{ display: "flex", gap: 20, padding: 20 }}>
      <PrivacyPreviewImage image={{ src: original, annotation: recipe }} src={original} fit="contain" className="parity-lightbox" style={{ width: 400, height: 600 }} />
      <PrivacyPreviewImage image={{ src: original, annotation: recipe }} src={thumbnail} fit="contain" className="parity-letterbox" style={{ width: 480, height: 300 }} />
      <PrivacyPreviewImage image={{ src: original, annotation: recipe }} src={thumbnail} fit="cover" className="parity-thumbnail" style={{ width: 240, height: 240 }} showPrivacy={showPrivacy} />
    </div>
    {open && <div className="image-preview-annotation-shell" style={{ inset: 20 }}><MediaAnnotationEditor src={original} recipe={recipe} onChange={setRecipe} onClose={() => setOpen(false)} /></div>}
  </main>;
}
createRoot(document.getElementById("root")).render(<Fixture />);
