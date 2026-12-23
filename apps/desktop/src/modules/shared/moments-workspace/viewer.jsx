import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ImageLightbox } from "../moments-preview/index.jsx";

function imageSource(image) {
  return typeof image === "string" ? image : image?.src || image?.url || "";
}

function resolveImageIndex(sourceOrIndex, items) {
  if (typeof sourceOrIndex === "number") {
    return Math.max(0, Math.min(items.length - 1, Number.isFinite(sourceOrIndex) ? Math.trunc(sourceOrIndex) : 0));
  }
  const mediaId = sourceOrIndex && typeof sourceOrIndex === "object" ? sourceOrIndex.mediaId : null;
  const source = imageSource(sourceOrIndex);
  const index = items.findIndex((item) => mediaId ? item?.mediaId === mediaId : imageSource(item) === source);
  return Math.max(0, index);
}

/**
 * One gallery session for every editor and preview entry. Hosts provide media
 * and persistence callbacks; index navigation and temporary recipe state stay
 * here so individual entry points cannot forget either behavior.
 */
export function useMomentsImageViewer(defaults = {}) {
  const [state, setState] = useState(null);
  const defaultsRef = useRef(defaults);
  defaultsRef.current = defaults;
  const sessionRef = useRef(null);
  const nextSessionId = useRef(0);

  const commitSession = useCallback((next) => {
    sessionRef.current = next;
    setState(next);
  }, []);

  const close = useCallback(() => commitSession(null), [commitSession]);

  const open = useCallback((sourceOrIndex, mediaItems = [], options = {}) => {
    const items = (Array.isArray(mediaItems) ? mediaItems : []).filter((item) => imageSource(item));
    if (!items.length) {
      commitSession(null);
      return;
    }
    commitSession({
      id: ++nextSessionId.current,
      items,
      index: resolveImageIndex(sourceOrIndex, items),
      options,
    });
  }, [commitSession]);

  const changeIndex = useCallback((sessionId, index) => {
    const session = sessionRef.current;
    if (!session || session.id !== sessionId) return;
    commitSession({ ...session, index: resolveImageIndex(index, session.items) });
  }, [commitSession]);

  const changeAnnotation = useCallback((sessionId, image, index, recipe) => {
    const session = sessionRef.current;
    if (!session || session.id !== sessionId || !session.options.editable || !session.items[index]) return;
    const target = session.items[index];
    const updated = typeof target === "string"
      ? { src: target, annotation: recipe }
      : { ...target, annotation: recipe };
    commitSession({ ...session, items: session.items.map((item, itemIndex) => itemIndex === index ? updated : item) });
    const onAnnotationChange = session.options.onAnnotationChange || defaultsRef.current.onAnnotationChange;
    onAnnotationChange?.(target, index, recipe, session.options);
  }, [commitSession]);

  const changeLivePhoto = useCallback((sessionId, index, enabled) => {
    const session = sessionRef.current;
    if (!session || session.id !== sessionId || session.index !== index) return;
    const target = session.items[index];
    if (!target || !defaultsRef.current.onLivePhotoChange?.(target, enabled, session.options)) return;
    const items = session.items.slice();
    items[index] = { ...target, livePhotoEnabled: enabled };
    commitSession({ ...session, items });
  }, [commitSession]);

  const contextMenu = useCallback((sessionId, event, image, index) => {
    const session = sessionRef.current;
    if (session?.id !== sessionId) return;
    const onContextMenu = session.options.onContextMenu || defaultsRef.current.onContextMenu;
    onContextMenu?.(event, image, index, session.options);
  }, []);

  const element = state ? createPortal(<ImageLightbox
    key={state.id}
    images={state.items}
    index={state.index}
    editable={Boolean(state.options.editable)}
    onClose={close}
    onIndexChange={(index) => changeIndex(state.id, index)}
    onAnnotationChange={(image, index, recipe) => changeAnnotation(state.id, image, index, recipe)}
    onLivePhotoChange={defaults.onLivePhotoChange ? (index, enabled) => changeLivePhoto(state.id, index, enabled) : undefined}
    onContextMenu={(event, image, index) => contextMenu(state.id, event, image, index)}
  />, document.body) : null;

  return { open, close, element, state };
}
