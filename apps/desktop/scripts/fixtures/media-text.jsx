import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { MediaAnnotationEditor } from "/src/modules/shared/media-annotation/index.jsx";
import { PrivacyPreviewImage } from "/src/modules/shared/media-annotation/preview.jsx";
import { normalizeMediaAnnotationRecipe } from "/src/modules/shared/media-annotation/index.mjs";
import "/src/styles.css";
import "/src/modules/creation-studio/runtime/modules/shared/vendor/gravity-text-annotation/1.0.0-rc.1/text-annotation.css";
import "/src/modules/creation-studio/runtime/modules/shared/vendor/gravity-font-manager/1.2.0-rc.1/font-picker.css";
import "/src/modules/creation-studio/runtime/modules/shared/text-annotation/styles.css";

const source = (width, height) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 2 3"><rect width="2" height="3" fill="#24425b"/><path d="M0 1H2M0 2H2M1 0V3" stroke="#9db6c9" stroke-width=".01"/></svg>`)}`;
const original = source(2400, 3600);
const thumbnail = source(400, 600);

function Fixture() {
  const [open, setOpen] = useState(true);
  const [recipe, setRecipe] = useState(() => normalizeMediaAnnotationRecipe({ mediaId: "media-text-fixture", sourceRef: original }));
  useEffect(() => {
    window.__mediaTextRecipe = recipe;
  }, [recipe]);
  useEffect(() => {
    window.__mediaTextFixture = {
      setRecipe: (next) => setRecipe(normalizeMediaAnnotationRecipe(next)),
      open: () => setOpen(true),
    };
  }, []);
  return <main style={{ width: "100vw", height: "100vh", background: "#17191e", padding: 20 }}>
    <button id="reopen-editor" type="button" onClick={() => setOpen(true)}>重新打开</button>
    <div id="preview-pair" style={{ position: "fixed", left: 20, bottom: 20, display: "flex", gap: 20, zIndex: 0 }}>
      <PrivacyPreviewImage image={{ annotation: recipe }} src={original} alt="原图文字预览" fit="contain" className="fixture-original-preview" style={{ width: 200, height: 300 }} />
      <PrivacyPreviewImage image={{ annotation: recipe }} src={thumbnail} alt="缩略图文字预览" fit="contain" className="fixture-thumbnail-preview" style={{ width: 200, height: 300 }} />
    </div>
    {open && <div className="image-preview-annotation-shell" style={{ inset: 20 }}>
      <MediaAnnotationEditor src={original} recipe={recipe} onChange={setRecipe} onClose={() => setOpen(false)} />
    </div>}
  </main>;
}

createRoot(document.getElementById("root")).render(<Fixture />);
