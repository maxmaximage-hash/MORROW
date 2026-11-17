import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle,
  ArrowClockwise,
  GenderFemale,
  GenderMale,
  MagnifyingGlass,
  Prohibit,
  WarningCircle,
  WifiSlash,
  UsersThree,
  X,
} from "@phosphor-icons/react";
import {
  assertPeopleLibraryAdapter,
  filterPeople,
  mergePeople,
  normalizePeopleLibrary,
  peopleFromAvatarFiles,
  peopleLibraryStats,
  removePersonFromLibrary,
  uniquePeople,
  updatePersonInLibrary,
} from "./core.js";

const DEFAULT_MESSAGES = Object.freeze({
  refreshed: "人物库已刷新",
  refreshFailed: "人物库暂时无法刷新",
  importFailed: "头像导入失败，请检查文件权限",
  revealUnavailable: "当前宿主不能直接打开共享头像源",
  revealFailed: "共享头像源暂时无法打开",
  importedFemale: "已导入女性头像",
  importedMale: "已导入男性头像",
  movedFemale: "已接收女性头像",
  movedMale: "已接收男性头像",
});

export function usePeopleLibrary({
  adapter,
  initialPeople = [],
  onDeletePerson,
  onNotify,
  autosaveDelay = 260,
  loadOnMount = true,
  messages = {},
} = {}) {
  const stableAdapter = useMemo(() => assertPeopleLibraryAdapter(adapter), [adapter]);
  const copy = useMemo(() => ({ ...DEFAULT_MESSAGES, ...messages }), [messages]);
  const callbacksRef = useRef({ onDeletePerson, onNotify });
  const [people, setPeople] = useState(() => uniquePeople(initialPeople));
  const [directory, setDirectory] = useState("");
  const [avatarDirectories, setAvatarDirectories] = useState({});
  const [sharedAvatarSource, setSharedAvatarSource] = useState(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    callbacksRef.current = { onDeletePerson, onNotify };
  }, [onDeletePerson, onNotify]);

  const notify = useCallback((message) => {
    callbacksRef.current.onNotify?.(message);
  }, []);

  const applyLibrary = useCallback((library) => {
    const normalized = normalizePeopleLibrary(library);
    setPeople(normalized.people);
    setDirectory(normalized.directory);
    setAvatarDirectories(normalized.avatarDirectories);
    setSharedAvatarSource(normalized.sharedAvatarSource || null);
    return normalized;
  }, []);

  const refresh = useCallback(async (showMessage = true) => {
    setBusy(true);
    try {
      const library = await stableAdapter.loadLibrary();
      const normalized = applyLibrary(library);
      if (showMessage) notify(copy.refreshed);
      return normalized;
    } catch {
      if (showMessage) notify(copy.refreshFailed);
      return null;
    } finally {
      setBusy(false);
    }
  }, [applyLibrary, copy.refreshFailed, copy.refreshed, notify, stableAdapter]);

  useEffect(() => {
    if (!loadOnMount) {
      setReady(true);
      return undefined;
    }
    let active = true;
    stableAdapter.loadLibrary()
      .then((library) => {
        if (active && library) applyLibrary(library);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setReady(true);
      });
    return () => { active = false; };
  }, [applyLibrary, loadOnMount, stableAdapter]);

  useEffect(() => {
    if (!ready) return undefined;
    if (stableAdapter.writeMode === "readonly-shared-source") return undefined;
    const timer = window.setTimeout(() => {
      stableAdapter.saveLibrary({ people }).catch(() => {});
    }, autosaveDelay);
    return () => window.clearTimeout(timer);
  }, [autosaveDelay, people, ready, stableAdapter]);

  const importPeople = useCallback(async (files, gender) => {
    setBusy(true);
    try {
      const library = await stableAdapter.importAvatars({ gender, files });
      if (library) {
        const normalized = applyLibrary(library);
        const moved = stableAdapter.importMode === "move";
        notify(gender === "female"
          ? (moved ? copy.movedFemale : copy.importedFemale)
          : (moved ? copy.movedMale : copy.importedMale));
        return normalized;
      }
      return null;
    } catch {
      if (files?.length) {
        try {
          const imported = await peopleFromAvatarFiles(files, gender);
          setPeople((current) => mergePeople(current, imported));
          notify(gender === "female" ? copy.importedFemale : copy.importedMale);
          return { people: imported };
        } catch {
          // The common failure message below covers unreadable browser files.
        }
      }
      notify(copy.importFailed);
      return null;
    } finally {
      setBusy(false);
    }
  }, [applyLibrary, copy, notify, stableAdapter]);

  const reveal = useCallback(async () => {
    try {
      const result = await stableAdapter.revealLibrary();
      if (result?.library) applyLibrary(result.library);
      if (result?.directory) setDirectory(String(result.directory));
      if (result?.opened === false) notify(copy.revealUnavailable);
      return result;
    } catch {
      notify(copy.revealFailed);
      return null;
    }
  }, [applyLibrary, copy.revealFailed, copy.revealUnavailable, notify, stableAdapter]);

  const updatePerson = useCallback((personId, patch) => {
    setPeople((current) => updatePersonInLibrary(current, personId, patch));
  }, []);

  const deletePerson = useCallback((personId) => {
    setPeople((current) => removePersonFromLibrary(current, personId));
    callbacksRef.current.onDeletePerson?.(personId);
  }, []);

  return {
    people,
    directory,
    avatarDirectories,
    sharedAvatarSource,
    ready,
    busy,
    accessMode: stableAdapter.accessMode,
    importMode: stableAdapter.importMode === "move" ? "move" : "upload",
    writeMode: stableAdapter.writeMode || "local",
    refresh,
    reveal,
    importPeople,
    updatePerson,
    deletePerson,
  };
}

export function PeopleLibraryDialog({
  people = [],
  busy = false,
  onClose,
  sharedAvatarSource = null,
  onRefresh,
  writebackMode = "readonly",
  title = "社交人物库",
  subtitle = "来自团队共享头像源；MORROW 当前只读使用",
}) {
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const visiblePeople = filterPeople(people, { gender: filter, query });
  const stats = peopleLibraryStats(people);
  const sourceState = sharedAvatarSource?.state || "source-unavailable";
  const counts = sharedAvatarSource?.counts || {};
  const sourceIcon = sourceState === "active"
    ? <CheckCircle size={19} weight="fill" />
    : sourceState === "stale"
      ? <WifiSlash size={19} weight="fill" />
      : <WarningCircle size={19} weight="fill" />;
  const sourceTitle = sourceState === "active"
    ? "已同步"
    : sourceState === "stale"
      ? "离线使用上次可信版本"
      : "来源不可用";
  const sourceDetail = sourceState === "active"
    ? `Manifest v${sharedAvatarSource?.manifestVersion || "-"} · 可用 ${counts.active ?? people.length} · 警告 ${counts.warnings ?? 0} · 异常 ${counts.invalid ?? 0} · 移出 ${counts.removed ?? 0}`
    : sourceState === "stale"
      ? `当前 NAS 或清单不可达，保留 v${sharedAvatarSource?.manifestVersion || "-"} 的只读索引`
      : "未发现可验证的共享头像源，不能新增或改动人物";
  const writebackAvailable = writebackMode === "writeback";

  return (
    <div className="gravity-people-library-overlay" role="dialog" aria-modal="true" aria-label={title}>
      <div className="gravity-people-library-dialog">
        <header className="gravity-people-library-header">
          <div><strong>{title}</strong><span>{subtitle}</span></div>
          <button type="button" onClick={onClose} aria-label="关闭人物库"><X size={18} /></button>
        </header>
        <div className={`gravity-people-library-source is-${sourceState}`}>
          {sourceIcon}
          <div>
            <strong>{sourceTitle}</strong>
            <span>{sourceDetail}</span>
          </div>
        </div>
        <div className="gravity-people-library-readonly">
          <Prohibit size={16} weight="bold" />
          <span>{writebackAvailable ? "已接入可恢复写回协议" : "昵称、性别和删除由 Eagle 头像源管理；当前 MORROW 没有已登记写回协议，因此这里不提供假编辑或假删除。"}</span>
        </div>
        <button className="gravity-people-library-refresh" type="button" onClick={onRefresh} disabled={busy}>
          <ArrowClockwise size={16} weight="bold" />{busy ? "正在读取头像源..." : "刷新共享头像源"}
        </button>
        <label className="gravity-people-library-search"><MagnifyingGlass size={16} /><input value={query} placeholder="搜索昵称" onChange={(event) => setQuery(event.target.value)} /></label>
        <div className="gravity-people-library-filters">
          <button type="button" className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>全部 {stats.total}</button>
          <button type="button" className={filter === "female" ? "active" : ""} onClick={() => setFilter("female")}><GenderFemale size={13} weight="bold" />女性 {stats.female}</button>
          <button type="button" className={filter === "male" ? "active" : ""} onClick={() => setFilter("male")}><GenderMale size={13} weight="bold" />男性 {stats.male}</button>
        </div>
        <div className="gravity-people-library-list">
          {visiblePeople.map((person) => (
            <div className={`gravity-people-library-row is-${person.sourceStatus || sourceState}`} key={person.id}>
              {person.avatar ? <img src={person.avatar} alt="人物头像" /> : <div className="gravity-people-library-avatar-missing" />}
              <div className="gravity-people-library-person">
                <strong>{person.name}</strong>
                <span>{person.gender === "male" ? "男性" : "女性"} · {person.sourceStatus === "stale" ? "离线索引" : person.sourceStatus === "source-unavailable" ? "来源不可用" : "共享源"}</span>
              </div>
              <button className="gravity-people-library-readonly-action" type="button" disabled title={writebackAvailable ? "等待写回实现" : "MORROW 当前没有安全写回 Eagle 的协议"}>只读</button>
            </div>
          ))}
          {!visiblePeople.length && <div className="gravity-people-library-empty">还没有这个分类的人物</div>}
        </div>
      </div>
    </div>
  );
}

export function PeopleLibraryPicker({
  label = "",
  people = [],
  onSelect,
  onClose,
  title = label ? `选择${label}` : "选择人物",
}) {
  const [query, setQuery] = useState("");
  const [gender, setGender] = useState("all");
  const visiblePeople = filterPeople(people, { gender, query });
  return (
    <div className="gravity-people-library-overlay gravity-people-library-picker-overlay" role="dialog" aria-modal="true" aria-label={`${title}人物库选择`} onPointerDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <div className="gravity-people-library-picker">
        <header>
          <div><UsersThree size={19} /><strong>{title}</strong></div>
          <button type="button" onClick={onClose} aria-label="关闭人物选择"><X size={18} /></button>
        </header>
        <label className="gravity-people-library-search"><MagnifyingGlass size={16} /><input autoFocus value={query} placeholder="搜索昵称" onChange={(event) => setQuery(event.target.value)} /></label>
        <div className="gravity-people-library-picker-filters">
          <button type="button" className={gender === "all" ? "active" : ""} onClick={() => setGender("all")}>全部</button>
          <button type="button" className={gender === "female" ? "active" : ""} onClick={() => setGender("female")}>女性</button>
          <button type="button" className={gender === "male" ? "active" : ""} onClick={() => setGender("male")}>男性</button>
        </div>
        <div className="gravity-people-library-grid">
          {visiblePeople.map((person) => (
            <button type="button" key={person.id} onClick={() => onSelect?.(person)}>
              <img src={person.avatar} alt="" />
              <span>{person.name}</span>
            </button>
          ))}
          {!visiblePeople.length && <div className="gravity-people-library-empty">没有匹配人物</div>}
        </div>
      </div>
    </div>
  );
}
