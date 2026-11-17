import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

function FontOption({
  font,
  active,
  favorite,
  copyType,
  applyPreview,
  onChoose,
  onToggleFavorite,
}) {
  const previewRef = useRef(null);

  useEffect(() => {
    applyPreview?.(previewRef.current, { fontFamily: font });
  }, [applyPreview, font]);

  return (
    <div className={`gravity-font-option-row${active ? " active" : ""}`} data-font-copy={copyType}>
      <button
        ref={previewRef}
        className="gravity-font-option"
        type="button"
        data-font-value={font}
        data-font-copy={copyType}
        onClick={() => onChoose(font)}
      >
        {font}
      </button>
      <button
        className={`gravity-font-favorite-toggle${favorite ? " is-favorite" : ""}`}
        type="button"
        aria-label={`${favorite ? "取消收藏" : "收藏"}${font}`}
        aria-pressed={favorite}
        title={favorite ? "取消收藏" : "收藏"}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onToggleFavorite(font);
        }}
      >
        {favorite ? "★" : "☆"}
      </button>
    </div>
  );
}

export function GravityFontPicker({
  value,
  groups = [],
  favorites = [],
  applyPreview,
  onChange,
  onToggleFavorite,
}) {
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const scrollRestoreRef = useRef(null);
  const [open, setOpen] = useState(false);
  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);
  const flatFonts = useMemo(() => [...new Set(groups.flatMap((group) => group.fonts || []))], [groups]);

  useEffect(() => {
    applyPreview?.(buttonRef.current, { fontFamily: value });
  }, [applyPreview, value]);

  useEffect(() => {
    if (!open) return undefined;
    const closeOnOutsidePointer = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => document.removeEventListener("pointerdown", closeOnOutsidePointer);
  }, [open]);

  useLayoutEffect(() => {
    const restore = scrollRestoreRef.current;
    if (!restore || !menuRef.current) return;
    menuRef.current.scrollTop = Math.max(0, restore.scrollTop + menuRef.current.scrollHeight - restore.scrollHeight);
    scrollRestoreRef.current = null;
  }, [favorites]);

  const openMenu = () => {
    setOpen(true);
    window.requestAnimationFrame(() => {
      const menu = menuRef.current;
      const active = menu?.querySelector('[data-font-copy="original"].active');
      if (!menu || !active) return;
      menu.scrollTop = Math.max(0, active.offsetTop - Math.max(0, (menu.clientHeight - active.offsetHeight) / 2));
    });
  };

  const toggleMenu = () => {
    if (open) setOpen(false);
    else openMenu();
  };

  const chooseFont = (font) => {
    onChange?.(font);
    setOpen(false);
    window.requestAnimationFrame(() => buttonRef.current?.focus());
  };

  const toggleFavorite = (font) => {
    const menu = menuRef.current;
    if (menu) scrollRestoreRef.current = { scrollTop: menu.scrollTop, scrollHeight: menu.scrollHeight };
    onToggleFavorite?.(font);
  };

  const handleKeyDown = (event) => {
    if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) event.preventDefault();
    if (event.key === "Escape") {
      setOpen(false);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      toggleMenu();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const currentIndex = Math.max(0, flatFonts.indexOf(value));
    const nextIndex = event.key === "ArrowDown"
      ? Math.min(flatFonts.length - 1, currentIndex + 1)
      : Math.max(0, currentIndex - 1);
    const next = flatFonts[nextIndex];
    if (next) onChange?.(next);
  };

  const renderGroup = (label, fonts, copyType) => {
    if (!fonts?.length) return null;
    return (
      <div className="gravity-font-group" key={`${copyType}-${label}`}>
        <div className={`gravity-font-group-label${copyType === "favorite" ? " gravity-font-favorite-group-label" : ""}`}>{label}</div>
        {fonts.map((font) => (
          <FontOption
            key={`${copyType}-${font}`}
            font={font}
            active={font === value}
            favorite={favoriteSet.has(font)}
            copyType={copyType}
            applyPreview={applyPreview}
            onChoose={chooseFont}
            onToggleFavorite={toggleFavorite}
          />
        ))}
      </div>
    );
  };

  return (
    <div ref={rootRef} className={`gravity-font-picker${open ? " open" : ""}`}>
      <div className="gravity-font-picker-control">
        <button
          ref={buttonRef}
          className="gravity-font-picker-button"
          type="button"
          aria-label={`当前字体：${value}`}
          aria-expanded={open}
          onClick={toggleMenu}
          onKeyDown={handleKeyDown}
        >
          <span>{value}</span>
        </button>
        <button
          className="gravity-font-picker-arrow"
          type="button"
          aria-label={open ? "收起字体列表" : "展开字体列表"}
          aria-expanded={open}
          onClick={toggleMenu}
        >
          ⌄
        </button>
      </div>
      <div ref={menuRef} className="gravity-font-picker-menu">
        {renderGroup("收藏", favorites, "favorite")}
        {groups.map((group) => renderGroup(group.label, group.fonts, "original"))}
      </div>
    </div>
  );
}
