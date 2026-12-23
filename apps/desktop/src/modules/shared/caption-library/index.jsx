import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpenText, MagnifyingGlass, PencilSimple, Plus, Trash, X } from "@phosphor-icons/react";
import { addCaption, addCaptionCategory, deleteCaption, deleteCaptionCategory, listCaptions, recordCaptionUsage, renameCaptionCategory, updateCaption } from "./client.js";
import { CAPTION_SORT_OPTIONS, captionSortStorageKey, captionUsageCount, readCaptionSortPreference, sortCaptions, writeCaptionSortPreference } from "./sort.mjs";
import "./styles.css";

export { addCaption } from "./client.js";

/** Entries are independent text copies; this dialog never writes project data. */
export function CaptionLibraryDialog({ onClose, onSelect, maxLength = 2000 }) {
  const titleId = useId();
  const dialogRef = useRef(null);
  const searchRef = useRef(null);
  const formRef = useRef(null);
  const categoryNameRef = useRef(null);
  const alive = useRef(true);
  const selectionInFlight = useRef(false);
  const pendingSelection = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const [entries, setEntries] = useState([]);
  const [categories, setCategories] = useState([]);
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [categoryForm, setCategoryForm] = useState(null);
  const [pendingCategoryDelete, setPendingCategoryDelete] = useState(null);
  const [libraryId, setLibraryId] = useState("");
  const [sortPreferences, setSortPreferences] = useState({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [form, setForm] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const sortPreferenceKey = captionSortStorageKey(libraryId, selectedCategory);
  const sortMode = useMemo(() => sortPreferences[sortPreferenceKey] || readCaptionSortPreference(libraryId, selectedCategory), [libraryId, selectedCategory, sortPreferenceKey, sortPreferences]);
  const activeCategory = categories.find((category) => category.id === selectedCategory);
  const categoryCounts = useMemo(() => {
    const counts = { "": 0 };
    for (const entry of entries) counts[entry.categoryId || ""] = (counts[entry.categoryId || ""] || 0) + 1;
    return counts;
  }, [entries]);
  const filtered = useMemo(() => {
    const search = query.trim().toLocaleLowerCase();
    const matches = entries.filter((entry) => (selectedCategory === "all" || (entry.categoryId || "") === (selectedCategory === "unclassified" ? "" : selectedCategory)) && (!search || entry.text.toLocaleLowerCase().includes(search)));
    return sortCaptions(matches, sortMode);
  }, [entries, query, selectedCategory, sortMode]);

  const reload = useCallback(async (resetEditing = false) => {
    setLoading(true);
    setError("");
    try {
      // A picker can open before the simulator's 400 ms autosave runs.
      // Wait for that save, but keep the library usable if the save fails.
      const detail = { promises: [] };
      window.dispatchEvent(new CustomEvent("morrow:flush-creation", { detail }));
      const saved = (await Promise.all(detail.promises)).every(Boolean);
      const result = await listCaptions();
      if (!alive.current) return;
      if (!saved) setNotice("项目尚未保存，本次只显示已收录的文案");
      if (result.collectionError) setError(`补录新配文未完成，重新打开时会重试。\n${result.collectionError}`);
      setEntries(result.entries || []);
      setCategories(result.categories || []);
      setSelectedCategory((current) => ["all", "unclassified"].includes(current) || result.categories?.some((category) => category.id === current) ? current : "all");
      setLibraryId(result.libraryId);
      if (result.usageSyncPending) setNotice("部分已选用文案的引用次数待同步，重新打开文案库会继续重试");
      if (resetEditing) {
        setForm(null);
        setPendingDelete(null);
        setCategoryForm(null);
        setPendingCategoryDelete(null);
        setNotice("已重新读取，请重新打开文案编辑");
      }
    } catch (cause) {
      if (alive.current) setError(cause.message);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    const previousFocus = document.activeElement?.shadowRoot?.activeElement || document.activeElement;
    const licenseOverlay = () => document.querySelector(".morrow-license-lock-overlay");
    let closeRequested = false;
    const closeForLicense = () => {
      if (!licenseOverlay() || closeRequested) return false;
      closeRequested = true;
      onCloseRef.current?.();
      return true;
    };
    if (closeForLicense()) return () => { alive.current = false; };
    void reload();
    searchRef.current?.focus();
    const keydown = (event) => {
      // The application owns license blocking. A body portal must yield its
      // focus trap as soon as that overlay mounts, even before cleanup runs.
      if (licenseOverlay()) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!selectionInFlight.current) onCloseRef.current?.();
      }
      if (event.key !== "Tab") return;
      const items = [...(dialogRef.current?.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]') || [])].filter((item) => item.getClientRects().length);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current?.contains(document.activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    const observer = new MutationObserver(closeForLicense);
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("keydown", keydown, true);
    return () => {
      alive.current = false;
      observer.disconnect();
      document.removeEventListener("keydown", keydown, true);
      if (!licenseOverlay() && previousFocus?.isConnected) previousFocus.focus?.();
    };
  }, [reload]);

  useEffect(() => {
    if (form) formRef.current?.focus();
  }, [form?.entry?.id, Boolean(form)]);

  useEffect(() => {
    if (categoryForm) categoryNameRef.current?.focus();
  }, [categoryForm?.category?.id, Boolean(categoryForm)]);

  function openForm(entry = null) {
    setForm({ entry, text: entry?.text || "", categoryId: entry?.categoryId || (entry ? "" : activeCategory?.id || "") });
    setPendingDelete(null);
    setError("");
    setNotice("");
  }

  async function save(event) {
    event.preventDefault();
    if (busy || !form) return;
    if (!form.text.trim()) { setError("请先填写文案"); return; }
    if (form.text.length > maxLength) { setError(`文案不能超过 ${maxLength} 字，请调整后保存`); return; }
    setBusy(true);
    setError("");
    try {
      const result = form.entry
        ? await updateCaption(form.entry, form.text, libraryId, form.categoryId)
        : await addCaption(form.text, libraryId, form.categoryId);
      if (!alive.current) return;
      setEntries((current) => current.some((entry) => entry.id === result.entry.id)
        ? current.map((entry) => entry.id === result.entry.id ? result.entry : entry)
        : [result.entry, ...current]);
      setForm(null);
      setQuery("");
      setSelectedCategory((current) => current === "all" ? current : result.entry.categoryId || "unclassified");
      setNotice(result.duplicate ? "这条文案已收录，无需重复添加" : "文案已保存");
    } catch (cause) {
      if (alive.current) setError(cause.message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  function selectCategory(categoryId) {
    setSelectedCategory(categoryId);
    setPendingCategoryDelete(null);
  }

  function changeSort(mode) {
    setSortPreferences((current) => ({ ...current, [sortPreferenceKey]: mode }));
    writeCaptionSortPreference(libraryId, selectedCategory, mode);
  }

  function openCategoryForm(category = null) {
    setCategoryForm({ category, name: category?.name || "" });
    setPendingCategoryDelete(null);
    setError("");
    setNotice("");
  }

  async function saveCategory(event) {
    event.preventDefault();
    if (busy || !categoryForm?.name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const { category } = categoryForm.category
        ? await renameCaptionCategory(categoryForm.category, categoryForm.name, libraryId)
        : await addCaptionCategory(categoryForm.name, libraryId);
      if (!alive.current) return;
      setCategories((current) => current.some((item) => item.id === category.id) ? current.map((item) => item.id === category.id ? category : item) : [...current, category]);
      setSelectedCategory(category.id);
      setCategoryForm(null);
      setNotice(categoryForm.category ? "分类已重命名" : "分类已创建，可在每条文案右侧选择分类");
    } catch (cause) {
      if (alive.current) setError(cause.message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function assignCategory(entry, categoryId) {
    if (busy || (entry.categoryId || "") === categoryId) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await updateCaption(entry, undefined, libraryId, categoryId);
      if (!alive.current) return;
      setEntries((current) => current.map((item) => item.id === result.entry.id ? result.entry : item));
      setForm((current) => current?.entry?.id === entry.id ? { ...current, entry: result.entry, categoryId } : current);
    } catch (cause) {
      if (alive.current) setError(cause.message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function removeCategory(category) {
    if (busy || form) return;
    setBusy(true);
    setError("");
    try {
      await deleteCaptionCategory(category, libraryId);
      const result = await listCaptions();
      if (!alive.current) return;
      setCategories(result.categories || []);
      setEntries(result.entries || []);
      setLibraryId(result.libraryId);
      setSelectedCategory("unclassified");
      setPendingCategoryDelete(null);
      setCategoryForm(null);
      setNotice("分类已删除，其中的文案已移到未分类");
    } catch (cause) {
      if (alive.current) setError(cause.message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function remove(entry) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await deleteCaption(entry, libraryId);
      if (!alive.current) return;
      setEntries((current) => current.filter((item) => item.id !== entry.id));
      setForm((current) => current?.entry?.id === entry.id ? null : current);
      setPendingDelete(null);
      setNotice("已从文案库删除，原项目内容保持不变");
    } catch (cause) {
      if (alive.current) setError(cause.message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  async function choose(entry) {
    if (!onSelect || busy || selectionInFlight.current) return;
    if (entry.text.length > maxLength) {
      setError(`这条文案超过编辑框的 ${maxLength} 字上限，请先编辑文案后再选用`);
      return;
    }
    selectionInFlight.current = true;
    setBusy(true);
    setError("");
    if (pendingSelection.current?.entryId !== entry.id || pendingSelection.current?.text !== entry.text) {
      pendingSelection.current = { entryId: entry.id, text: entry.text, eventId: crypto.randomUUID(), applied: false };
    }
    const selection = pendingSelection.current;
    try {
      if (!selection.applied) {
        if (await onSelect(entry.text) !== true) throw new Error("文案尚未保存，未计入引用次数，请重试");
        selection.applied = true;
      }
      await recordCaptionUsage(entry.id, libraryId, selection.eventId);
      if (alive.current) onCloseRef.current?.();
    } catch (cause) {
      if (alive.current) setError(selection.applied
        ? `文案已保存，引用次数尚未同步：${cause.message}。再次点击同一文案可重试，不会重复计数。`
        : cause.message);
    } finally {
      selectionInFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }

  const modal = <div className="caption-library-backdrop" onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
    <section ref={dialogRef} className="caption-library-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid="caption-library-dialog">
      <header className="caption-library-header">
        <div><h2 id={titleId}><BookOpenText size={24} />文案库</h2><p>{onSelect ? "点击文案，填入当前朋友圈配文" : "自动收录模拟器项目中已保存的新配文，重复文案只保留一条"}</p></div>
        <button type="button" className="caption-library-close" data-testid="caption-library-close" aria-label="关闭文案库" disabled={selectionInFlight.current} onClick={onClose}><X size={22} /></button>
      </header>
      <div className="caption-library-toolbar">
        <label className="caption-library-search"><MagnifyingGlass size={18} /><input ref={searchRef} data-testid="caption-library-search" aria-label="搜索文案" placeholder="搜索文案内容" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <select className="caption-library-sort-select" data-testid="caption-library-sort" aria-label="文案排序" title="排序方式会在当前分类中记住" value={sortMode} disabled={loading || !libraryId} onChange={(event) => changeSort(event.target.value)}>{CAPTION_SORT_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
        <button type="button" className="is-primary" data-testid="caption-library-add" onClick={() => openForm()} disabled={loading || busy || !libraryId}><Plus size={17} />新增文案</button>
      </div>
      <div className="caption-library-category-bar">
        <nav className="caption-library-category-tabs" aria-label="文案分类">
          {[{ id: "all", name: "全部", count: entries.length }, { id: "unclassified", name: "未分类", count: categoryCounts[""] || 0 }, ...categories.map((category) => ({ ...category, count: categoryCounts[category.id] || 0 }))].map((category) => <button type="button" key={category.id} data-testid="caption-library-category-tab" data-category-id={category.id} aria-pressed={selectedCategory === category.id} onClick={() => selectCategory(category.id)} title={category.name}>{category.name}<small>{category.count}</small></button>)}
        </nav>
        <button type="button" data-testid="caption-library-category-add" disabled={loading || busy || !libraryId} onClick={() => openCategoryForm()}><Plus size={14} />分类</button>
      </div>
      {activeCategory && <div className="caption-library-category-actions"><span title={activeCategory.name}>{activeCategory.name}</span><button type="button" data-testid="caption-library-category-rename" disabled={busy || loading} onClick={() => openCategoryForm(activeCategory)}><PencilSimple size={14} />重命名</button><button type="button" data-testid="caption-library-category-delete" disabled={busy || loading || Boolean(form)} title={form ? "请先保存或取消文案编辑" : "删除分类，保留文案"} onClick={() => setPendingCategoryDelete(activeCategory)}><Trash size={14} />删除分类</button></div>}
      {categoryForm && <form className="caption-library-category-form" onSubmit={saveCategory}><label htmlFor={`${titleId}-category`}>{categoryForm.category ? "重命名分类" : "新建分类"}</label><input ref={categoryNameRef} id={`${titleId}-category`} data-testid="caption-library-category-name" aria-label="分类名称" placeholder="例如：吃饭、运动" value={categoryForm.name} onChange={(event) => setCategoryForm((current) => ({ ...current, name: event.target.value }))} disabled={busy} /><button type="button" disabled={busy} onClick={() => setCategoryForm(null)}>取消</button><button type="submit" className="is-primary" data-testid="caption-library-category-save" disabled={busy || !categoryForm.name.trim()}>保存</button></form>}
      {pendingCategoryDelete && <div className="caption-library-category-confirm" role="alert"><span>删除“{pendingCategoryDelete.name}”？其中的文案会保留在未分类。</span><button type="button" disabled={busy} onClick={() => setPendingCategoryDelete(null)}>取消</button><button type="button" className="is-danger" data-testid="caption-library-category-confirm-delete" disabled={busy || Boolean(form)} title={form ? "请先保存或取消文案编辑" : undefined} onClick={() => void removeCategory(pendingCategoryDelete)}>确认删除分类</button></div>}
      {error && <div className="caption-library-message is-error" role="alert"><span>{error}</span><button type="button" disabled={loading || busy} onClick={() => void reload(true)}>{form || categoryForm ? "放弃本次编辑并重新读取" : "重新读取"}</button></div>}
      {notice && <div className="caption-library-message" role="status">{notice}</div>}
      {form && <form className="caption-library-form" onSubmit={save}>
        <label htmlFor={`${titleId}-text`}>{form.entry ? "编辑文案" : "新增文案"}</label>
        <textarea id={`${titleId}-text`} ref={formRef} data-testid="caption-library-form-text" value={form.text} onChange={(event) => setForm((current) => ({ ...current, text: event.target.value }))} placeholder="输入或粘贴要收藏的文案，保留换行和 emoji" disabled={busy} rows={4} />
        <div><label className="caption-library-form-category">分类<select data-testid="caption-library-form-category" value={form.categoryId} onChange={(event) => setForm((current) => ({ ...current, categoryId: event.target.value }))} disabled={busy}><option value="">未分类</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label><button type="button" disabled={busy} onClick={() => setForm(null)}>取消</button><button type="submit" className="is-primary" data-testid="caption-library-save" disabled={busy || !form.text.trim() || form.text.length > maxLength}>{busy ? "保存中…" : "保存文案"}</button></div>
      </form>}
      <div className="caption-library-list" aria-busy={loading}>
        {loading ? <div className="caption-library-empty" role="status">正在读取文案库，核对已保存的配文…</div> : !libraryId ? <div className="caption-library-empty">文案库尚未完成读取，请重新读取后查看</div> : filtered.length ? filtered.map((entry) => <article key={entry.id} className="caption-library-entry" data-testid="caption-library-entry" data-caption-id={entry.id}>
          {onSelect ? <button type="button" className="caption-library-select" data-testid="caption-library-select" title={entry.text} aria-label={`选用文案：${entry.text}`} disabled={busy} onClick={() => choose(entry)}><span data-testid="caption-library-text">{entry.text}</span></button> : <p className="caption-library-text" data-testid="caption-library-text" title={entry.text}>{entry.text}</p>}
          <span className="caption-library-usage-count" data-testid="caption-library-usage-count" title="首次按已保存项目中的实际出现次数统计，此后每次成功选用并保存继续累计">引用 {captionUsageCount(entry)} 次</span>
          <select className="caption-library-entry-category" data-testid="caption-library-category-select" aria-label="文案分类" title={categories.find((category) => category.id === entry.categoryId)?.name || "未分类"} value={entry.categoryId || ""} disabled={busy} onChange={(event) => void assignCategory(entry, event.target.value)}><option value="">未分类</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select>
          <div className="caption-library-entry-actions"><button type="button" data-testid="caption-library-edit" aria-label="编辑文案" disabled={busy} onClick={() => openForm(entry)}><PencilSimple size={15} /><span>编辑</span></button><button type="button" data-testid="caption-library-delete" aria-label="删除文案" disabled={busy} onClick={() => { setPendingDelete(entry.id); setNotice(""); }}><Trash size={15} /><span>删除</span></button></div>
          {pendingDelete === entry.id && <div className="caption-library-delete-confirm" role="alert"><span>只从文案库删除，原项目不受影响。</span><button type="button" disabled={busy} onClick={() => setPendingDelete(null)}>取消</button><button type="button" className="is-danger" data-testid="caption-library-confirm-delete" disabled={busy} onClick={() => void remove(entry)}>{busy ? "删除中…" : "确认删除"}</button></div>}
        </article>) : <div className="caption-library-empty">{query.trim() ? "没有找到匹配的文案" : selectedCategory !== "all" ? "此分类暂无文案，可切换全部后为文案选择分类" : "保存朋友圈项目后，新配文会自动收录到「未分类」"}</div>}
      </div>
      <footer className="caption-library-footer" data-testid="caption-library-footer"><span>{loading ? "正在读取…" : !libraryId ? "尚未读取" : <>{query.trim() || selectedCategory !== "all" ? `${filtered.length} 条匹配 · ` : ""}共 {entries.length} 条文案</>}</span><small>文案和分类的调整不影响原项目。</small></footer>
    </section>
  </div>;
  return typeof document === "undefined" ? modal : createPortal(modal, document.body);
}
