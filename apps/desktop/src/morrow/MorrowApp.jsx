import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Archive, ArrowClockwise, Books, FolderOpen, House, Key, Moon, PaperPlaneTilt, PencilSimple, Plus, Stamp, Sun, User, UsersThree, X } from "@phosphor-icons/react";
import { applyUiTheme, readUiTheme, UI_THEME_STORAGE_KEY } from "./ui-theme.js";
import { libraryEditorContentMatches } from "./library-content-equality.mjs";
import packageMetadata from "../../package.json";
import { CaptionLibraryDialog } from "../modules/shared/caption-library/index.jsx";
import { LicenseAdminDialog, LicenseGate, LicenseStatusDialog, LicenseStatusButton, LicenseCloseConfirmation } from "../modules/private-domain/license/index.jsx";
import { useLicenseSession } from "../modules/private-domain/license/use-license-session.js";
import { cropProfileImage, ProfileCropModal, readProfileImage } from "../modules/shared/account-profile/index.jsx";
import { WatermarkSettingsDialog } from "../modules/private-domain/watermark/index.jsx";
import { DEFAULT_WATERMARK_STATE, normalizeWatermarkState } from "../modules/private-domain/watermark/state.js";
import { PlannerDemo } from "../planner/PlannerDemo.jsx";
import { CreationStudio } from "../modules/creation-studio/index.jsx";
import { createSimulatorPeopleLibraryAdapter } from "../modules/creation-studio/runtime/apps/simulator/people-library-adapter.js";
import { PeopleLibraryDialog, usePeopleLibrary } from "../modules/creation-studio/runtime/modules/shared/people-library/index.jsx";
import { normalizeMediaAnnotationMap, pruneMediaAnnotationMap } from "../modules/shared/media-annotation/index.mjs";
import "../modules/creation-studio/runtime/modules/shared/vendor/gravity-people-library/1.0.0/people-library.css";

const DEFAULT_PROFILE = {
  nickname: "MAX",
  avatar: "",
  avatarOriginal: "",
  cover: "",
  coverOriginal: "",
  signature: "在这里写下个性签名",
};

function MorrowBrand() {
  const displayVersion = packageMetadata.version.replace(/\.0$/, "");
  return (
    <div className="brand morrow-brand" aria-label={`MORROW ${displayVersion}`}>
      <div className="morrow-brand-title"><strong>MORROW</strong><span>{displayVersion}</span></div>
    </div>
  );
}

function MorrowGlobalNavigation({ area, page, creationWorkspace, onNavigate }) {
  const active = area === "home"
    ? "home"
    : area === "create"
      ? `${creationWorkspace}-simulator`
      : page;
  return (
    <nav className="morrow-page-switcher morrow-global-navigation" aria-label="MORROW 工作区">
      <button type="button" className={active === "home" ? "active" : ""} onClick={() => onNavigate("home")}><House size={14} />首页</button>
      <button type="button" className={active === "workbench" ? "active" : ""} onClick={() => onNavigate("workbench")}><PaperPlaneTilt size={14} />发布工作台</button>
      <button type="button" className={active === "library" ? "active" : ""} onClick={() => onNavigate("library")}><Books size={14} />朋友圈内容库</button>
      <button type="button" className={active === "moments-simulator" ? "active" : ""} onClick={() => onNavigate("moments-simulator")}><PencilSimple size={14} />朋友圈模拟器</button>
      <button type="button" className={active === "chat-simulator" ? "active" : ""} onClick={() => onNavigate("chat-simulator")}><PencilSimple size={14} />聊天模拟器</button>
    </nav>
  );
}

function MorrowGlobalTools({ onOpenLibrary, onOpenPeople, onOpenCaptions, libraryReady }) {
  return (
    <div className="header-actions morrow-global-tools" aria-label="MORROW 全局工具">
      <button type="button" onClick={onOpenLibrary}><Books size={17} />资源库</button>
      <button type="button" disabled={!libraryReady} onClick={onOpenPeople}><UsersThree size={17} />人物库</button>
      <button type="button" disabled={!libraryReady} onClick={onOpenCaptions}><PencilSimple size={17} />文案库</button>
    </div>
  );
}

function UiThemeToggle({ theme, onToggle }) {
  const dark = theme === "dark";
  const label = dark ? "切换明亮模式" : "切换黑金模式";
  return (
    <button type="button" className="morrow-ui-theme-toggle" aria-label={label} aria-pressed={dark} title={label} onClick={onToggle}>
      {dark ? <Sun size={17} /> : <Moon size={17} />}
      <span>{dark ? "明亮模式" : "黑金模式"}</span>
    </button>
  );
}

function MorrowLaunchScreen({ onPublish, onOpenMoments, onOpenChat }) {
  return (
    <main className="morrow-launch-screen">
      <div className="morrow-launch-brand"><MorrowBrand /></div>
      <section className="morrow-launch-actions" aria-label="选择工作流">
        <button type="button" className="publish" onClick={onPublish}>
          <span><PaperPlaneTilt size={26} weight="fill" /></span>
          <strong>发布</strong>
          <small>进入内容库、排期时间轴与发布工作台</small>
        </button>
        <button type="button" className="create" onClick={onOpenMoments}>
          <span><PencilSimple size={26} weight="bold" /></span>
          <strong>朋友圈模拟器</strong>
          <small>独立编辑朋友圈、发布页与个人主页预览</small>
        </button>
        <button type="button" className="create" onClick={onOpenChat}>
          <span><PencilSimple size={26} weight="bold" /></span>
          <strong>聊天模拟器</strong>
          <small>独立编辑聊天、隐私打码、预览与导出</small>
        </button>
      </section>
    </main>
  );
}

function LibraryConflictCloseConfirmation({ onDecision }) {
  return <div className="library-conflict-close-backdrop" role="alertdialog" aria-modal="true" aria-label="同步冲突退出确认">
    <section className="library-conflict-close-dialog">
      <strong>Library 同步冲突</strong>
      <p>另一台电脑已经更新了这个 Library。本机未同步的修改不会覆盖对方内容；如果现在退出，本机未同步修改将丢失。</p>
      <div>
        <button type="button" autoFocus onClick={() => onDecision(false)}>取消退出</button>
        <button type="button" onClick={() => onDecision(true)}>放弃本机修改并退出</button>
      </div>
    </section>
  </div>;
}

async function morrowRequest(path, options = {}) {
  const response = await fetch(`/api/morrow/${path}`, {
    ...options,
    headers: options.body ? { "Content-Type": "application/json", ...(options.headers || {}) } : options.headers,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "MORROW 本地服务失败");
  return result;
}

async function requestLicenseStatus() {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 5_000);
  try { return await morrowRequest("license-status", { signal: controller.signal }); }
  finally { window.clearTimeout(timer); }
}

async function creationRequest(path, options = {}) {
  const response = await fetch(`/api/morrow/creation/${path}`, {
    ...options,
    headers: options.body ? { "Content-Type": "application/json", ...(options.headers || {}) } : options.headers,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "MORROW 人物库服务失败");
  return result;
}

function cloneLibraryState(value) {
  if (value === undefined || value === null) return value;
  try { return structuredClone(value); } catch { return JSON.parse(JSON.stringify(value)); }
}

function assertChangedEcho(baseValue, expectedValue, actualValue, label) {
  if (JSON.stringify(expectedValue) === JSON.stringify(baseValue)) return;
  if (Array.isArray(expectedValue)) {
    if (JSON.stringify(expectedValue) !== JSON.stringify(actualValue)) throw new Error(`Library 同步响应与内容 ${label} 不一致`);
    return;
  }
  if (expectedValue && typeof expectedValue === "object") {
    if (!actualValue || typeof actualValue !== "object" || Array.isArray(actualValue)) throw new Error(`Library 同步响应与内容 ${label} 不一致`);
    for (const key of Object.keys(expectedValue)) assertChangedEcho(baseValue?.[key], expectedValue[key], actualValue[key], `${label}.${key}`);
    return;
  }
  if (JSON.stringify(expectedValue) !== JSON.stringify(actualValue)) throw new Error(`Library 同步响应与内容 ${label} 不一致`);
}

function assertPlannerCommitEcho(expectedPlanner, result, basePlanner = null) {
  const persisted = result?.state?.planner;
  if (!persisted) throw new Error("Library 保存响应缺少已提交的数据");
  const persistedPosts = new Map((persisted.posts || []).map((post) => [post.id, post]));
  const persistedAssets = new Map((persisted.assets || []).map((asset) => [asset.id, asset]));
  const basePosts = new Map((basePlanner?.posts || []).map((post) => [post.id, post]));
  const baseAssets = new Map((basePlanner?.assets || []).map((asset) => [asset.id, asset]));
  for (const expected of expectedPlanner?.posts || []) {
    const actual = persistedPosts.get(expected.id);
    const base = basePosts.get(expected.id);
    if (!actual) {
      if (base && JSON.stringify(expected) === JSON.stringify(base)) continue;
      throw new Error(`Library 同步响应与内容 ${expected.id} 不一致`);
    }
    assertChangedEcho(base, expected, actual, expected.id);
  }
  for (const expected of expectedPlanner?.assets || []) {
    const actual = persistedAssets.get(expected.id);
    const base = baseAssets.get(expected.id);
    if (!actual) {
      if (base && JSON.stringify(expected) === JSON.stringify(base)) continue;
      throw new Error(`Library 同步响应与内容 ${expected.id} 不一致`);
    }
    assertChangedEcho(base, expected, actual, expected.id);
  }
}

function LibraryManager({ directory, libraries, listing, busy, switching, message, newName, onNewNameChange, onCreate, onOpen, onReveal, onPickOpen, onBackup, onRefresh, onClose }) {
  const [createOpen, setCreateOpen] = useState(false);

  async function confirmCreate() {
    const result = await onCreate();
    if (result) setCreateOpen(false);
  }

  return (
    <div className="library-manager-backdrop" onClick={onClose}>
      <section className="library-manager-dialog" role="dialog" aria-modal="true" aria-label="MORROW Library 管理" onClick={(event) => event.stopPropagation()}>
        <header>
          <div><span>MORROW LIBRARY</span><strong>资源库管理</strong><small title={directory}>{directory ? `已打开 · ${directory}` : "尚未打开资源库"}</small></div>
          <div className="library-manager-head-actions">
            <button className="create" type="button" onClick={() => setCreateOpen(true)} disabled={busy}><Plus size={15} />新建资源库</button>
            <button type="button" onClick={onClose} aria-label="关闭资源库管理"><X size={17} /></button>
          </div>
        </header>
        <div className="library-manager-body">
          <section className="library-manager-section">
            <div className="library-manager-section-head">
              <div><strong>我的资源库</strong><span>点击右侧按钮直接打开。列表中没有的资源库可以从访达选择。</span></div>
              <button type="button" onClick={onRefresh} disabled={busy || listing}><ArrowClockwise size={14} />{listing ? "刷新中…" : "刷新"}</button>
            </div>
            <div className="library-manager-list">
              {libraries.map((library) => {
                const current = Boolean(directory && directory === library.directory);
                return <article className={current ? "active" : ""} key={library.directory}>
                  <div><Books size={18} /><span>
                    <strong>{library.name}{library.external ? " · 外部资源库" : ""}{current ? " · 已打开" : ""}</strong>
                    <small title={library.directory}>{library.directory}</small>
                  </span></div>
                  <span className="library-manager-row-actions">
                    <button type="button" disabled={busy} onClick={() => onReveal(library.directory)} title="在访达中显示这个资源库"><FolderOpen size={14} />访达</button>
                    <button type="button" disabled={busy} onClick={() => onOpen(library.directory)}>{current ? "重新打开" : "打开"}</button>
                  </span>
                </article>;
              })}
              {!libraries.length && <div className="library-manager-empty">{listing ? "正在读取资源库列表…" : "列表中暂无资源库"}</div>}
            </div>
            <button className="library-manager-open-existing" type="button" onClick={onPickOpen} disabled={busy}><FolderOpen size={15} />从访达选择其他资源库…</button>
            {directory && <button className="library-manager-backup" type="button" onClick={onBackup} disabled={busy}><Archive size={15} />完整备份当前资源库</button>}
          </section>
        </div>
        <footer role="status"><span className={message?.type || ""}>{busy ? (switching ? "正在打开资源库…" : "正在处理…") : message?.text || "支持 .library 和旧版 .morrow 资源库"}</span></footer>
        {createOpen && <div className="library-create-dialog-backdrop" onClick={() => !busy && setCreateOpen(false)}>
          <section className="library-create-dialog" role="dialog" aria-modal="true" aria-label="新建 MORROW Library" onClick={(event) => event.stopPropagation()}>
            <header><div><span>NEW LIBRARY</span><strong>新建资源库</strong></div><button type="button" aria-label="关闭新建资源库" onClick={() => setCreateOpen(false)} disabled={busy}><X size={16} /></button></header>
            <label>资源库名称<input autoFocus value={newName} onChange={(event) => onNewNameChange(event.target.value)} placeholder="例如：MAX 朋友圈内容库" onKeyDown={(event) => { if (event.key === "Enter" && newName.trim() && !busy) void confirmCreate(); }} /></label>
            <p>系统会自动添加 .library 后缀。</p>
            <footer><button type="button" onClick={() => setCreateOpen(false)} disabled={busy}>取消</button><button className="primary" type="button" onClick={confirmCreate} disabled={busy || !newName.trim()}>{busy ? "正在创建…" : "创建并打开"}</button></footer>
          </section>
        </div>}
      </section>
    </div>
  );
}

export function MorrowApp() {
  const [uiTheme, setUiTheme] = useState(readUiTheme);
  useLayoutEffect(() => {
    applyUiTheme(uiTheme);
    try {
      window.localStorage.setItem(UI_THEME_STORAGE_KEY, uiTheme);
    } catch {
      // The current session remains switchable when storage is unavailable.
    }
  }, [uiTheme]);
  const [profile, setProfile] = useState(DEFAULT_PROFILE);
  const [theme, setTheme] = useState("light");
  const [page, setPage] = useState("workbench");
  const [area, setArea] = useState("home");
  const [creationWorkspace, setCreationWorkspace] = useState("moments");
  const [creationAssetRequest, setCreationAssetRequest] = useState(null);
  const [canonicalCreationAssetId, setCanonicalCreationAssetId] = useState("");
  const [plannerData, setPlannerData] = useState(null);
  const [libraryLoadError, setLibraryLoadError] = useState("");
  const startupRequest = useRef(null);
  const listRequest = useRef(null);
  const [listing, setListing] = useState(false);
  const [libraryDirectory, setLibraryDirectory] = useState("");
  const [librarySessionId, setLibrarySessionId] = useState("");
  const libraryReady = Boolean(libraryDirectory && librarySessionId && plannerData);
  const [saveStatus, setSaveStatus] = useState("loading");
  const [saveError, setSaveError] = useState("");
  const [librarySessionKey, setLibrarySessionKey] = useState(0);
  const [libraryManagerOpen, setLibraryManagerOpen] = useState(false);
  const [libraries, setLibraries] = useState([]);
  const [libraryOperation, setLibraryOperation] = useState("");
  const libraryBusy = Boolean(libraryOperation);
  const switchingLibrary = libraryOperation === "open";
  const [libraryMessage, setLibraryMessage] = useState(null);
  const [libraryConflictCloseOpen, setLibraryConflictCloseOpen] = useState(false);
  const libraryConflictCloseResolverRef = useRef(null);
  const [newLibraryName, setNewLibraryName] = useState("");
  const [watermark, setWatermark] = useState(DEFAULT_WATERMARK_STATE);
  const [watermarkOpen, setWatermarkOpen] = useState(false);
  const { licenseStatus, licenseChecking, everAuthorized, acceptLicense } = useLicenseSession(requestLicenseStatus);
  const [licenseAdminOpen, setLicenseAdminOpen] = useState(false);
  const [licenseDetailsOpen, setLicenseDetailsOpen] = useState(false);
  const [licenseCloseOpen, setLicenseCloseOpen] = useState(false);
  const licenseCloseResolverRef = useRef(null);
  const licenseStatusRef = useRef(licenseStatus);
  licenseStatusRef.current = licenseStatus;
  const [cropper, setCropper] = useState(null);
  const [cropBusy, setCropBusy] = useState(false);
  const [peopleLibraryOpen, setPeopleLibraryOpen] = useState(false);
  const [captionLibraryOpen, setCaptionLibraryOpen] = useState(false);
  const peopleLibraryAdapter = useMemo(() => createSimulatorPeopleLibraryAdapter({ request: creationRequest }), []);
  const {
    people: globalPeople,
    busy: peopleLibraryBusy,
    sharedAvatarSource,
    refresh: refreshPeopleLibrary,
  } = usePeopleLibrary({ adapter: peopleLibraryAdapter, initialPeople: [], loadOnMount: false });
  const hydratedRef = useRef(false);
  const saveTimerRef = useRef(0);
  const saveRetryTimerRef = useRef(0);
  const saveRetryAttemptRef = useRef(0);
  const savePromiseRef = useRef(Promise.resolve());
  const saveDirtyRef = useRef(false);
  const saveConflictRef = useRef(false);
  const saveRevisionRef = useRef(0);
  const libraryVersionRef = useRef(0);
  const baseLibraryStateRef = useRef(null);
  const latestStateRef = useRef(null);
  const librarySessionRef = useRef("");
  const suppressHydrationMetadataSaveRef = useRef(false);
  const suppressHydrationPlannerSaveRef = useRef(false);

  function navigateWorkspace(destination) {
    const openingSimulator = destination === "moments-simulator" || destination === "chat-simulator";
    const leavingPublishView = area === "publish" && destination !== page;
    const leavingCreationView = area === "create" && !openingSimulator;
    if (destination === "home") {
      setArea("home");
    } else if (openingSimulator) {
      setCreationWorkspace(destination === "chat-simulator" ? "chat" : "moments");
      setArea("create");
    } else {
      setPage(destination);
      setArea("publish");
    }
    // Navigation must acknowledge the click in the current render turn. The
    // save queue still drains before the app can close, but it must not hold
    // the active state or the next workspace hostage to filesystem latency.
    if (leavingPublishView || leavingCreationView) void flushPendingSave();
  }

  function openGlobalPeopleLibrary() {
    setPeopleLibraryOpen(true);
    void refreshPeopleLibrary(false);
  }

  function hydrateLibrary(result) {
    const saved = result?.state;
    if (!result?.directory || !result.sessionId || !saved || typeof saved !== "object" || !saved.planner || typeof saved.planner !== "object"
      || !Array.isArray(saved.planner.posts) || !Array.isArray(saved.planner.assets)) {
      throw new Error("当前 Library 未返回有效内容，原有内容未被替换。请检查 Library 路径后重试。");
    }
    hydratedRef.current = false;
    suppressHydrationMetadataSaveRef.current = true;
    suppressHydrationPlannerSaveRef.current = true;
    setProfile({ ...DEFAULT_PROFILE, ...(saved.profile || {}) });
    setTheme(saved.theme || "light");
    setWatermark(normalizeWatermarkState(saved.watermark));
    setPlannerData(saved.planner || null);
    setCanonicalCreationAssetId("");
    setLibraryDirectory(result.directory || "");
    setLibrarySessionId(result.sessionId || "");
    librarySessionRef.current = result.sessionId || "";
    latestStateRef.current = { profile: { ...DEFAULT_PROFILE, ...(saved.profile || {}) }, theme: saved.theme || "light", watermark: normalizeWatermarkState(saved.watermark), planner: saved.planner || null };
    baseLibraryStateRef.current = cloneLibraryState(latestStateRef.current);
    saveDirtyRef.current = false;
    saveRevisionRef.current = 0;
    libraryVersionRef.current = Number(result.revision || 0);
    window.clearTimeout(saveTimerRef.current);
    window.clearTimeout(saveRetryTimerRef.current);
    saveTimerRef.current = 0;
    saveRetryTimerRef.current = 0;
    saveRetryAttemptRef.current = 0;
    saveConflictRef.current = false;
    setLibraryLoadError("");
    setSaveStatus("saved");
    setSaveError("");
    setLibrarySessionKey((current) => current + 1);
    setCaptionLibraryOpen(false);
    queueMicrotask(() => { hydratedRef.current = true; });
  }

  async function saveCurrentLibrary({ keepalive = false } = {}) {
    if (!licenseStatusRef.current?.valid) throw new Error("授权已失效，当前草稿仍保留，请续期后同步。");
    const sessionId = librarySessionRef.current;
    const state = latestStateRef.current;
    const baseState = cloneLibraryState(baseLibraryStateRef.current);
    const revision = saveRevisionRef.current;
    if (!sessionId || !state?.planner) return null;
    const request = async () => {
      if (!licenseStatusRef.current?.valid) throw new Error("授权已失效，当前草稿仍保留，请续期后同步。");
      const expectedRevision = libraryVersionRef.current;
      const send = async (includeBaseState) => {
        const body = { sessionId, state, expectedRevision };
        if (includeBaseState) body.baseState = baseState;
        const response = await fetch("/api/morrow/library-save", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          keepalive,
        });
        const result = await response.json().catch(() => ({}));
        return { response, result };
      };
      let { response, result } = await send(false);
      // Normal saves only send the current state. If another computer wins
      // the revision race, retry once with the opening baseline so Host can
      // perform the three-way merge without doubling every autosave payload.
      if (!response.ok && response.status === 409 && !keepalive) ({ response, result } = await send(true));
      if (!response.ok) throw new Error(result.error || "同步失败");
      if (result.sessionId !== sessionId) throw new Error("Library 同步会话不一致");
      const committedRevision = Number(result.revision || 0);
      if (!Number.isFinite(committedRevision) || committedRevision <= expectedRevision) throw new Error("Library 保存响应没有推进 revision");
      assertPlannerCommitEcho(state.planner, result, baseState?.planner);
      libraryVersionRef.current = committedRevision;
      const mergedState = result.state || state;
      if (result.directory) setLibraryDirectory(result.directory);
      setSaveError("");
      saveRetryAttemptRef.current = 0;
      saveConflictRef.current = false;
      window.clearTimeout(saveRetryTimerRef.current);
      saveRetryTimerRef.current = 0;
      if (saveRevisionRef.current === revision) {
        baseLibraryStateRef.current = cloneLibraryState(mergedState);
        // A normal save echoes the same content. Remounting the workspace here
        // destroys open editors/pickers and can interrupt a click mid-gesture.
        // Apply a new workspace only when Host merged or normalized real data.
        if (result.state && !libraryEditorContentMatches(state, result.state)) hydrateLibrary(result);
        setSaveStatus("saved");
        saveDirtyRef.current = false;
      }
      return result;
    };
    setSaveStatus("saving");
    const queued = savePromiseRef.current.then(request);
    savePromiseRef.current = queued.catch(() => {});
    try {
      return await queued;
    } catch (error) {
      const message = error?.message || "当前 Library 尚未安全同步";
      const conflict = /另一台电脑更新|revision|版本冲突/i.test(message);
      saveDirtyRef.current = true;
      saveConflictRef.current = conflict;
      setSaveStatus(conflict ? "conflict" : "error");
      setSaveError(message);
      if (!conflict) scheduleSyncRetry();
      throw error;
    }
  }

  function scheduleSyncRetry() {
    if (!licenseStatusRef.current?.valid || !saveDirtyRef.current || saveConflictRef.current || saveRetryTimerRef.current) return;
    const delay = Math.min(5000, 500 * (2 ** Math.min(4, saveRetryAttemptRef.current)));
    saveRetryAttemptRef.current += 1;
    saveRetryTimerRef.current = window.setTimeout(() => {
      saveRetryTimerRef.current = 0;
      if (!saveDirtyRef.current || saveConflictRef.current) return;
      void saveCurrentLibrary().catch(() => {});
    }, delay);
  }

  async function flushCreation(switching = false) {
    const detail = { promises: [], switching };
    window.dispatchEvent(new CustomEvent("morrow:flush-creation", { detail }));
    const results = await Promise.all(detail.promises);
    if (results.some((saved) => saved !== true)) throw new Error(detail.error || "创作项目同步失败，请重试");
  }

  async function flushPendingSave() {
    window.clearTimeout(saveTimerRef.current);
    window.clearTimeout(saveRetryTimerRef.current);
    saveRetryTimerRef.current = 0;
    // An in-flight save may fail and mark the state dirty. Inspect that result
    // before declaring success (caption selection also uses this commit gate).
    await savePromiseRef.current;
    if (saveConflictRef.current) {
      setLibraryMessage({ type: "error", text: "Library 存在 revision 冲突，请重新打开后继续编辑。" });
      return false;
    }
    if (!saveDirtyRef.current) {
      return true;
    }
    if (!libraryReady || !hydratedRef.current || !librarySessionRef.current || !latestStateRef.current?.planner) return false;
    try {
      const result = await saveCurrentLibrary();
      return Boolean(result && !saveDirtyRef.current && !saveConflictRef.current);
    } catch (error) {
      setLibraryMessage({ type: "error", text: `当前 Library 尚未安全同步：${error.message}` });
      return false;
    }
  }

  useEffect(() => window.morrowDesktop?.onBeforeClose?.(async () => {
    if (!licenseStatusRef.current?.valid) {
      // CreationStudio stays mounted when users leave its workspace. Its
      // independent in-memory draft cannot be inferred from the root save flag.
      const mayHaveDraft = everAuthorized;
      const canClose = !mayHaveDraft || await new Promise((resolve) => {
        if (licenseCloseResolverRef.current) { resolve(false); return; }
        licenseCloseResolverRef.current = resolve;
        setLicenseCloseOpen(true);
      });
      window.morrowDesktop?.finishCloseSave?.(canClose, canClose ? "" : "请续期后同步当前草稿，或明确确认放弃未同步内容后退出。");
      return;
    }
    if (saveConflictRef.current) {
      const canClose = await new Promise((resolve) => {
        if (libraryConflictCloseResolverRef.current) { resolve(false); return; }
        libraryConflictCloseResolverRef.current = resolve;
        setLibraryConflictCloseOpen(true);
      });
      window.morrowDesktop?.finishCloseSave?.(canClose, canClose ? "" : "请重新加载最新 Library，或明确确认放弃本机未同步修改后退出。");
      return;
    }
    try {
      await flushCreation();
    } catch (error) {
      setSaveStatus("error");
      setSaveError(error.message);
      window.morrowDesktop?.finishCloseSave?.(false, error.message);
      return;
    }
    const saved = await flushPendingSave();
    window.morrowDesktop?.finishCloseSave?.(saved, saved ? "" : "当前 Library 尚未安全同步");
  }), [libraryReady, librarySessionId, area, everAuthorized]);

  useEffect(() => {
    if (!licenseStatus?.valid) {
      window.clearTimeout(saveTimerRef.current);
      window.clearTimeout(saveRetryTimerRef.current);
      saveRetryTimerRef.current = 0;
    } else if (hydratedRef.current && saveDirtyRef.current) scheduleSyncRetry();
  }, [licenseStatus?.valid]);

  useEffect(() => {
    if (!licenseStatus?.valid || hydratedRef.current) return undefined;
    const controller = new AbortController();
    startupRequest.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
    morrowRequest("library", { signal })
      .then((result) => {
        if (!controller.signal.aborted) hydrateLibrary(result);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        const reason = signal.aborted ? "读取超时，请检查资源库所在的磁盘或网络连接。" : error.message;
        setLibraryLoadError(reason || "请先打开资源库");
        void openLibraryManager(reason);
      });
    return () => controller.abort();
  }, [licenseStatus?.valid]);

  useEffect(() => {
    latestStateRef.current = {
      ...(latestStateRef.current || {}),
      profile,
      theme,
      watermark,
    };
    if (suppressHydrationMetadataSaveRef.current) {
      suppressHydrationMetadataSaveRef.current = false;
      return undefined;
    }
    if (!libraryReady || !hydratedRef.current || !latestStateRef.current?.planner || !librarySessionId) return undefined;
    saveRevisionRef.current += 1;
    saveDirtyRef.current = true;
    if (!saveConflictRef.current) setSaveStatus("saving");
    window.clearTimeout(saveTimerRef.current);
    window.clearTimeout(saveRetryTimerRef.current);
    saveRetryTimerRef.current = 0;
    if (saveConflictRef.current) return undefined;
    saveTimerRef.current = window.setTimeout(() => {
      void saveCurrentLibrary().catch(() => {});
    }, 700);
    return () => window.clearTimeout(saveTimerRef.current);
  }, [profile, theme, watermark, libraryReady, librarySessionId]);

  useEffect(() => {
    function flushOnPageExit() {
      if (!licenseStatusRef.current?.valid) return;
      if (!saveDirtyRef.current || !latestStateRef.current?.planner || !librarySessionRef.current) return;
      void fetch("/api/morrow/library-save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId: librarySessionRef.current, state: latestStateRef.current, expectedRevision: libraryVersionRef.current }),
        keepalive: true,
      });
    }
    window.addEventListener("pagehide", flushOnPageExit);
    window.addEventListener("beforeunload", flushOnPageExit);
    return () => {
      window.removeEventListener("pagehide", flushOnPageExit);
      window.removeEventListener("beforeunload", flushOnPageExit);
    };
  }, []);

  const updatePlannerData = useCallback((value, { immediate = false, force = false } = {}) => {
    // Keep the latest planner snapshot synchronously available to the save
    // queue and page-exit handler. React state effects are intentionally
    // asynchronous, so relying on the debounce effect here could lose a just
    // edited asset when the window is closed immediately after saving.
    latestStateRef.current = {
      ...(latestStateRef.current || {}),
      planner: value,
    };
    setPlannerData(value);
    if (suppressHydrationPlannerSaveRef.current) {
      suppressHydrationPlannerSaveRef.current = false;
      if (!force) return;
    }
    if (!libraryReady || !hydratedRef.current || !librarySessionRef.current) return;
    saveRevisionRef.current += 1;
    saveDirtyRef.current = true;
    if (!saveConflictRef.current) setSaveStatus("saving");
    window.clearTimeout(saveTimerRef.current);
    window.clearTimeout(saveRetryTimerRef.current);
    saveRetryTimerRef.current = 0;
    if (saveConflictRef.current) return;
    if (immediate) void saveCurrentLibrary().catch(() => {});
    else saveTimerRef.current = window.setTimeout(() => {
      void saveCurrentLibrary().catch(() => {});
    }, 400);
  }, [libraryReady]);

  const commitPlannerData = useCallback(async (value) => {
    latestStateRef.current = {
      ...(latestStateRef.current || {}),
      planner: value,
    };
    setPlannerData(value);
    if (!libraryReady || !hydratedRef.current || !librarySessionRef.current) throw new Error("Library 尚未完成加载");
    window.clearTimeout(saveTimerRef.current);
    saveRevisionRef.current += 1;
    saveDirtyRef.current = true;
    const basePlanner = cloneLibraryState(baseLibraryStateRef.current?.planner);
    const result = await saveCurrentLibrary();
    try {
      assertPlannerCommitEcho(value, result, basePlanner);
      return result;
    } catch (error) {
      saveDirtyRef.current = true;
      setSaveStatus("error");
      setSaveError(error?.message || "Library 同步响应校验失败");
      throw error;
    }
  }, [libraryReady]);

  const openCreatedAsset = useCallback(async (request) => {
    if (!request?.requestId || (!request.images?.length && !String(request.text || "").trim())) return;
    const imported = await morrowRequest("creation-asset-import", {
      method: "POST",
      body: JSON.stringify({ images: request.images || [] }),
    });
    setCreationAssetRequest({ ...request, images: imported.images || [] });
    setPage("library");
    setArea("publish");
  }, []);

  const consumeCreatedAsset = useCallback((requestId) => {
    setCreationAssetRequest((current) => current?.requestId === requestId ? null : current);
  }, []);

  async function refreshLibraryManager(initialError = "") {
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    setListing(true);
    setLibraryMessage(initialError ? { type: "error", text: initialError } : null);
    try {
      // The configured path is a candidate, never evidence of a loaded session.
      const result = await morrowRequest("libraries", {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      });
      if (controller.signal.aborted) return;
      setLibraries(result.libraries || []);
      if (result.sessionId && result.sessionId === librarySessionRef.current && result.active) {
        setLibraryDirectory(result.active);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const reason = error.name === "TimeoutError" ? "列表读取超时，请重试或从访达选择资源库。" : error.message;
      setLibraryMessage({ type: "error", text: initialError || reason });
    } finally {
      if (listRequest.current === controller) setListing(false);
    }
  }

  function openLibraryManager(reason = "") {
    setLibraryManagerOpen(true);
    if (!libraryBusy) void refreshLibraryManager(reason || libraryLoadError);
  }

  async function reloadLatestLibraryAfterConflict() {
    if (!saveConflictRef.current || libraryBusy) return null;
    setLibraryOperation("reload");
    setLibraryMessage({ type: "info", text: "正在重新加载另一台电脑的最新版本…" });
    try {
      const result = await morrowRequest("library");
      hydrateLibrary(result);
      setLibraryMessage({ type: "success", text: "已重新加载最新 Library，本机未同步修改已放弃。" });
      return result;
    } catch (error) {
      setLibraryMessage({ type: "error", text: error.message || "重新加载 Library 失败" });
      return null;
    } finally {
      setLibraryOperation("");
    }
  }

  async function runLibraryAction(action, switching = false) {
    if (libraryBusy) return null;
    listRequest.current?.abort();
    setLibraryOperation(switching ? "open" : "other");
    setLibraryMessage(null);
    try {
      return await action();
    } catch (error) {
      setLibraryMessage({ type: "error", text: error.message });
      if (switching) setLibraryManagerOpen(true);
      return null;
    } finally {
      setLibraryOperation("");
    }
  }

  function switchLibrary(endpoint, payload) {
    return runLibraryAction(async () => {
      if (!await flushPendingSave()) return null;
      await flushCreation(true);
      const result = await morrowRequest(endpoint, { method: "POST", body: JSON.stringify(payload) });
      if (result.cancelled) return null;
      // A successful open is complete by itself. Never wait for a second NAS
      // scan or allow a late startup response to replace the selected Library.
      hydrateLibrary(result);
      startupRequest.current?.abort();
      setLibraryManagerOpen(false);
      setLibraries((previous) => previous.some((entry) => entry.directory === result.directory)
        ? previous
        : [{ directory: result.directory, name: result.directory.split("/").pop().replace(/\.(library|morrow)$/, "") }, ...previous]);
      setNewLibraryName("");
      setCreationAssetRequest(null);
      if (area === "home") navigateWorkspace("workbench");
      return result;
    }, true);
  }

  function revealLibrary(directory) {
    return runLibraryAction(async () => {
      await morrowRequest("library-reveal", { method: "POST", body: JSON.stringify({ directory }) });
      setLibraryMessage({ type: "success", text: "已在访达中定位这个资源库。" });
    });
  }

  function backupLibrary() {
    return runLibraryAction(async () => {
      if (!libraryReady || !await flushPendingSave()) return;
      const result = await morrowRequest("library-backup", { method: "POST" });
      if (result?.directory) setLibraryMessage({ type: "success", text: `完整备份已创建：${result.directory}` });
    });
  }

  function updateProfile(key, value) {
    setProfile((current) => ({ ...current, [key]: value }));
  }

  async function uploadProfileImage(key, files) {
    try {
      const source = await readProfileImage(files);
      if (source?.src) {
        const { src, thumbSrc, ...sourceMeta } = source;
        setCropper({ key, src: source.src, sourceMeta, x: 50, y: 50, zoom: 1 });
      }
    } catch (error) { window.alert(error?.message || "图片导入失败"); }
  }

  function recropProfileImage(key) {
    const src = profile[`${key}Original`] || profile[key];
    if (src) setCropper({ key, src, sourceMeta: profile[`${key}OriginalSource`] || null, x: 50, y: 50, zoom: 1 });
  }

  async function confirmCrop() {
    if (!cropper) return;
    setCropBusy(true);
    try {
      const cropped = await cropProfileImage(cropper);
      setProfile((current) => ({ ...current, [cropper.key]: cropped, [`${cropper.key}Original`]: cropper.src, [`${cropper.key}OriginalSource`]: cropper.sourceMeta || null }));
      setCropper(null);
    } finally {
      setCropBusy(false);
    }
  }

  const canonicalCreationAsset = useMemo(() => {
    const posts = Array.isArray(plannerData?.posts) ? plannerData.posts : [];
    const assets = Array.isArray(plannerData?.assets) ? plannerData.assets : [];
    const preferredAssetId = page === "library" ? canonicalCreationAssetId : "";
    const selectedPost = (preferredAssetId ? posts.find((post) => post.assetId === preferredAssetId) : null)
      || posts.find((post) => post.id === plannerData?.selectedId);
    if (!selectedPost?.assetId) return null;
    const asset = assets.find((item) => item.id === selectedPost.assetId && !item.deletedAt);
    if (!asset) return null;
    const tagOptionsByType = { ad: [], work: [], case: [], share: [] };
    (plannerData?.tags || []).forEach((tag) => {
      const name = typeof tag === "string" ? tag.trim() : String(tag?.name || tag?.label || "").trim();
      const rawType = typeof tag === "object" ? tag?.type || tag?.contentType : "share";
      const type = rawType === "state" ? "share" : rawType;
      if (name && tagOptionsByType[type] && !tagOptionsByType[type].includes(name)) tagOptionsByType[type].push(name);
    });
    const locked = Boolean(asset.lockedAt || posts.some((post) => post.assetId === asset.id && post.scheduleSnapshot?.status === "published"));
    return {
      assetId: asset.id,
      postId: selectedPost.id,
      sourcePostId: asset.sourcePostId || selectedPost.id,
      contentType: asset.contentType === "state" ? "share" : asset.contentType || "share",
      text: asset.text || "",
      images: Array.isArray(asset.images) ? asset.images : [],
      mediaAnnotations: normalizeMediaAnnotationMap(asset.mediaAnnotations, asset.images || [], asset.id),
      location: asset.location || "",
      visibility: asset.visibility || "公开",
      tags: Array.isArray(asset.tags) ? asset.tags : [],
      date: selectedPost.date,
      slot: selectedPost.slot,
      locked,
      profile,
      theme,
      tagOptionsByType,
      syncStatus: saveStatus,
      syncError: saveError,
      revision: libraryVersionRef.current,
      onFlush: flushPendingSave,
    };
  }, [plannerData, profile, theme, saveStatus, saveError, page, canonicalCreationAssetId]);

  const updateCanonicalCreationAsset = useCallback(async (patch, { commit = false, immediate = true } = {}) => {
    if (saveConflictRef.current) throw new Error("Library 存在 revision conflict，已停止继续编辑和自动覆盖");
    const assetId = canonicalCreationAsset?.assetId;
    const postId = canonicalCreationAsset?.postId;
    const currentPlanner = latestStateRef.current?.planner;
    if (!assetId || !postId || !currentPlanner) throw new Error("当前 canonical asset 已失效，请返回内容库重新选择");
    const posts = Array.isArray(currentPlanner.posts) ? currentPlanner.posts : [];
    const assets = Array.isArray(currentPlanner.assets) ? currentPlanner.assets : [];
    const post = posts.find((item) => item.id === postId);
    const asset = assets.find((item) => item.id === assetId);
    if (!post || !asset || post.assetId !== assetId) throw new Error("canonical content identity 不一致，已停止自动覆盖");
    const locked = Boolean(asset.lockedAt || posts.some((item) => item.assetId === assetId && item.scheduleSnapshot?.status === "published"));
    const protectedFields = ["text", "images", "location", "visibility", "date", "slot"];
    if (locked && protectedFields.some((field) => Object.prototype.hasOwnProperty.call(patch, field))) {
      throw new Error("已发布内容的正文、素材和排期已锁定；分类与标签仍可编辑");
    }
    const nextContentType = Object.prototype.hasOwnProperty.call(patch, "contentType")
      ? (patch.contentType === "state" ? "share" : patch.contentType)
      : (asset.contentType === "state" ? "share" : asset.contentType || "share");
    const nextTags = Object.prototype.hasOwnProperty.call(patch, "tags")
      ? [...new Set((patch.tags || []).map((tag) => String(tag || "").trim()).filter(Boolean))]
      : [...(asset.tags || [])];
    const nextImages = Object.prototype.hasOwnProperty.call(patch, "images")
      ? (patch.images || []).slice(0, 9)
      : [...(asset.images || [])];
    const nextMediaAnnotations = Object.prototype.hasOwnProperty.call(patch, "mediaAnnotations")
      ? pruneMediaAnnotationMap(patch.mediaAnnotations, nextImages, asset.id)
      : pruneMediaAnnotationMap(asset.mediaAnnotations, nextImages, asset.id);
    if (nextImages.some((media) => {
      const source = typeof media === "string" ? media : media?.src;
      return typeof source === "string" && source.startsWith("data:");
    })) throw new Error("Library 不接受内存 Data URL，请重新导入该媒体");
    const now = new Date().toISOString();
    const previousContentType = asset.contentType === "state" ? "share" : asset.contentType || "share";
    let adFields = {};
    if (nextContentType === "ad") {
      const existingVariants = Array.isArray(asset.copyVariants) ? asset.copyVariants : [];
      const text = Object.prototype.hasOwnProperty.call(patch, "text") ? String(patch.text || "") : asset.text || "";
      const copyVariants = existingVariants.length
        ? existingVariants.map((variant, index) => index === 0 && Object.prototype.hasOwnProperty.call(patch, "text") ? { ...variant, text, updatedAt: now } : variant)
        : [{ id: `copy-${asset.id}-${Date.now()}`, label: "文案 1", text, createdAt: now, updatedAt: now }];
      adFields = {
        assetModel: asset.assetModel || "content-scheme-v2",
        imageSetId: asset.imageSetId || `image-set-${asset.id}`,
        adStatus: asset.adStatus || "active",
        copyVariants,
      };
    } else if (previousContentType === "ad") {
      adFields = { assetModel: undefined, imageSetId: undefined, adStatus: undefined, copyVariants: undefined };
    }
    const nextAsset = {
      ...asset,
      ...adFields,
      ...(Object.prototype.hasOwnProperty.call(patch, "contentType") ? { contentType: nextContentType } : {}),
      ...(Object.prototype.hasOwnProperty.call(patch, "text") ? { text: String(patch.text || "") } : {}),
      ...(Object.prototype.hasOwnProperty.call(patch, "images") ? { images: nextImages } : {}),
      mediaAnnotations: nextMediaAnnotations,
      ...(Object.prototype.hasOwnProperty.call(patch, "location") ? { location: String(patch.location || "") } : {}),
      ...(Object.prototype.hasOwnProperty.call(patch, "visibility") ? { visibility: String(patch.visibility || "公开") } : {}),
      ...(Object.prototype.hasOwnProperty.call(patch, "tags") ? { tags: nextTags } : {}),
      updatedAt: now,
    };
    const nextPost = {
      ...post,
      ...(Object.prototype.hasOwnProperty.call(patch, "date") ? { date: patch.date } : {}),
      ...(Object.prototype.hasOwnProperty.call(patch, "slot") ? { slot: patch.slot } : {}),
      draftRevision: Number(post.draftRevision || 0) + 1,
    };
    const typedTags = [...(currentPlanner.tags || [])];
    nextTags.forEach((name) => {
      const exists = typedTags.some((tag) => typeof tag === "object" && tag?.name === name && (tag.type === nextContentType || tag.contentType === nextContentType));
      if (!exists) typedTags.push({ name, type: nextContentType });
    });
    const nextPlanner = {
      ...currentPlanner,
      posts: posts.map((item) => item.id === postId ? nextPost : item),
      assets: assets.map((item) => item.id === assetId ? nextAsset : item),
      tags: typedTags,
      selectedId: postId,
    };
    if (commit) return commitPlannerData(nextPlanner);
    updatePlannerData(nextPlanner, { immediate });
    return null;
  }, [canonicalCreationAsset?.assetId, canonicalCreationAsset?.postId, commitPlannerData, updatePlannerData]);

  const watermarkPreviewImages = (() => {
    const posts = Array.isArray(plannerData?.posts) ? plannerData.posts : [];
    const assets = Array.isArray(plannerData?.assets) ? plannerData.assets : [];
    const selectedPost = posts.find((post) => post.id === plannerData?.selectedId) || posts[0];
    const selectedAsset = selectedPost?.assetId ? assets.find((asset) => asset.id === selectedPost.assetId) : null;
    const images = selectedAsset?.images?.length ? selectedAsset.images : selectedPost?.images;
    return Array.isArray(images) ? images.slice(0, 9) : [];
  })();
  const saveErrorBanner = (saveStatus === "error" || saveStatus === "conflict") && saveError
    ? <div className="morrow-save-error" role="alert"><span>{saveStatus === "conflict" ? "Library 同步冲突" : "Library 同步失败"}：{saveError}</span>{saveStatus === "conflict" ? <button type="button" disabled={libraryBusy} onClick={() => void reloadLatestLibraryAfterConflict()}>{libraryBusy ? "正在重新加载…" : "重新加载最新版本"}</button> : <button type="button" onClick={() => void flushPendingSave()}>重试同步</button>}</div>
    : null;

  const licenseLocked = !licenseStatus?.valid;
  const licenseGate = <LicenseGate status={licenseStatus} checking={licenseChecking} preservedDraft={everAuthorized} onActivated={acceptLicense} />;
  const lockOverlay = licenseLocked ? <div className="morrow-license-lock-overlay" role="dialog" aria-modal="true" aria-label="MORROW 授权验证">{licenseGate}</div> : null;
  const licenseDetails = licenseDetailsOpen && !licenseLocked
    ? <LicenseStatusDialog status={licenseStatus} onActivated={(result) => { acceptLicense(result); if (result.valid && !result.controlApplied) setLicenseDetailsOpen(false); }} onClose={() => setLicenseDetailsOpen(false)} />
    : null;
  const closeConfirmation = licenseCloseOpen ? <LicenseCloseConfirmation onDecision={(allowed) => { setLicenseCloseOpen(false); const resolve = licenseCloseResolverRef.current; licenseCloseResolverRef.current = null; resolve?.(allowed); }} /> : null;
  const libraryConflictCloseConfirmation = libraryConflictCloseOpen ? <LibraryConflictCloseConfirmation onDecision={(allowed) => { setLibraryConflictCloseOpen(false); const resolve = libraryConflictCloseResolverRef.current; libraryConflictCloseResolverRef.current = null; resolve?.(allowed); }} /> : null;
  if (!everAuthorized) return licenseGate;

  const libraryManager = libraryManagerOpen && <LibraryManager
    directory={libraryReady ? libraryDirectory : ""} libraries={libraries} listing={listing}
    busy={libraryBusy} message={libraryMessage} switching={switchingLibrary} newName={newLibraryName} onNewNameChange={setNewLibraryName}
    onCreate={() => switchLibrary("library-create", { name: newLibraryName })}
    onOpen={(directory) => switchLibrary("library-open", { directory })}
    onPickOpen={() => switchLibrary("library-pick-open")}
    onReveal={revealLibrary} onBackup={backupLibrary} onRefresh={() => refreshLibraryManager()}
    onClose={() => setLibraryManagerOpen(false)}
  />;

  if (area === "home") {
    return (
      <><div className="app-shell morrow-app-shell morrow-launch-shell" inert={licenseLocked ? true : undefined} aria-hidden={licenseLocked || undefined}>
        <div className="morrow-launch-theme"><UiThemeToggle theme={uiTheme} onToggle={() => setUiTheme(uiTheme === "dark" ? "light" : "dark")} /></div>
        <MorrowLaunchScreen onPublish={() => setArea("publish")} onOpenMoments={() => navigateWorkspace("moments-simulator")} onOpenChat={() => navigateWorkspace("chat-simulator")} />
        <div className="morrow-launch-license"><LicenseStatusButton status={licenseStatus} onClick={() => setLicenseDetailsOpen(true)} />{licenseStatus?.adminAvailable && <button type="button" onClick={() => setLicenseAdminOpen(true)}>用户授权管理</button>}</div>
        {saveErrorBanner}
        {libraryManager}
        {licenseAdminOpen && <LicenseAdminDialog currentDeviceCode={licenseStatus?.deviceCode} onClose={() => setLicenseAdminOpen(false)} />}
      </div>{lockOverlay}{licenseDetails}{closeConfirmation}{libraryConflictCloseConfirmation}</>
    );
  }

  return (
    <><div className={`app-shell morrow-app-shell${area === "create" ? " morrow-creation-shell" : ""}`} inert={licenseLocked ? true : undefined} aria-hidden={licenseLocked || undefined}>
      <div style={{ display: "contents" }} inert={switchingLibrary || libraryManagerOpen || undefined}>
        <header className="app-header morrow-app-header">
          <button className="morrow-header-brand-button" type="button" onClick={() => void navigateWorkspace("home")} aria-label="返回 MORROW 首页"><MorrowBrand /></button>
          <MorrowGlobalNavigation area={area} page={page} creationWorkspace={creationWorkspace} onNavigate={navigateWorkspace} />
          <div className="morrow-header-actions">
            <UiThemeToggle theme={uiTheme} onToggle={() => setUiTheme(uiTheme === "dark" ? "light" : "dark")} />
            <MorrowGlobalTools libraryReady={libraryReady} onOpenLibrary={() => openLibraryManager()} onOpenPeople={openGlobalPeopleLibrary} onOpenCaptions={() => setCaptionLibraryOpen(true)} />
            <LicenseStatusButton status={licenseStatus} onClick={() => setLicenseDetailsOpen(true)} />
          </div>
        </header>
        {!libraryReady && <main className="morrow-loading" role="status">
          <strong>{libraryLoadError ? "尚未打开资源库" : "正在打开资源库…"}</strong>
          {libraryLoadError && <span>{libraryLoadError}</span>}
          <button type="button" onClick={() => openLibraryManager()}><Books size={16} />选择资源库</button>
        </main>}
        {libraryReady && <div className="morrow-creation-persistent" style={{ display: area === "create" ? "contents" : "none" }} aria-hidden={area !== "create"}>
          <CreationStudio key={librarySessionId} uiTheme={uiTheme} onCreateAsset={openCreatedAsset} canonicalAsset={canonicalCreationAsset} onCanonicalChange={updateCanonicalCreationAsset} entryWorkspace={creationWorkspace} lockWorkspace />
        </div>}
        {saveErrorBanner}
        {libraryReady && area !== "create" && page === "workbench" && <div className="morrow-section-toolbar" aria-label="发布工作台工具">
          <span>发布工作台</span>
          <div>
            <button className={watermarkOpen ? "is-active" : ""} onClick={() => setWatermarkOpen(true)}><Stamp size={16} />水印</button>
            <button onClick={() => window.dispatchEvent(new CustomEvent("planner:open-account-settings"))}><User size={16} />账号设置</button>
            {licenseStatus?.adminAvailable && <button onClick={() => setLicenseAdminOpen(true)}><Key size={16} />用户授权</button>}
          </div>
        </div>}
        {libraryReady && area !== "create" && (
          <PlannerDemo key={`planner-${librarySessionKey}`} initialData={plannerData} onDataChange={updatePlannerData} onCommitDataChange={commitPlannerData} onFlushDataChange={flushPendingSave} syncStatus={saveStatus} syncError={saveError} page={page} onPageChange={setPage} onCanonicalAssetSelect={setCanonicalCreationAssetId} profile={profile} theme={theme} watermark={watermark} onWatermarkChange={setWatermark} onUpdateProfile={updateProfile} onUploadProfileImage={uploadProfileImage} onRecropProfileImage={recropProfileImage} creationAssetRequest={creationAssetRequest} onCreationAssetRequestConsumed={consumeCreatedAsset} />
        )}
      </div>
      {switchingLibrary && !libraryManagerOpen && <div className="library-manager-backdrop" role="status"><button type="button" className="library-manager-progress" onClick={() => setLibraryManagerOpen(true)}>正在打开资源库… 查看进度</button></div>}
      {libraryManager}
      {peopleLibraryOpen && <PeopleLibraryDialog title="人物库" people={globalPeople} busy={peopleLibraryBusy} sharedAvatarSource={sharedAvatarSource} writebackMode="readonly" onRefresh={() => void refreshPeopleLibrary()} onClose={() => setPeopleLibraryOpen(false)} />}
      {captionLibraryOpen && <CaptionLibraryDialog key={`captions-${librarySessionKey}`} onClose={() => setCaptionLibraryOpen(false)} />}
      {licenseAdminOpen && <LicenseAdminDialog currentDeviceCode={licenseStatus?.deviceCode} onClose={() => setLicenseAdminOpen(false)} />}
      {watermarkOpen && <WatermarkSettingsDialog value={watermark} onChange={setWatermark} previewImages={watermarkPreviewImages} onClose={() => setWatermarkOpen(false)} />}
      {cropper && <ProfileCropModal cropper={cropper} setCropper={setCropper} onCancel={() => setCropper(null)} onConfirm={confirmCrop} busy={cropBusy} />}
    </div>{lockOverlay}{licenseDetails}{closeConfirmation}{libraryConflictCloseConfirmation}</>
  );
}
