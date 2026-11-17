const LOCAL_IMPORT_ENDPOINTS = [
  "http://127.0.0.1:4178/api/morrow/creation/xhs-avatar-import",
  "http://127.0.0.1:4177/api/morrow/creation/xhs-avatar-import",
];
const JOB_STORAGE_KEY = "xhs-avatar-collector-job-v3";
const STEP_ALARM = "xhs-avatar-collector-step";
const MAX_CANDIDATES = 24;
const STEP_DELAY_MINUTES = 0.05;

let processingStep = false;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "xhs-verification-detected") {
    pauseForVerification(sender.tab?.id, message.reason)
      .then((result) => sendResponse({ ok: true, job: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || "暂停失败" }));
    return true;
  }
  const handlers = {
    "start-xhs-collector": startCollector,
    "get-xhs-collector-state": getPublicJob,
    "resume-xhs-collector": resumeCollector,
    "cancel-xhs-collector": cancelCollector,
  };
  const handler = handlers[message?.type];
  if (!handler) return false;
  handler()
    .then((result) => sendResponse({ ok: true, job: result }))
    .catch((error) => sendResponse({ ok: false, error: error.message || "采集失败" }));
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === STEP_ALARM) void processNextStep();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void clearMissingVerificationTab(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const value = `${changeInfo.url || ""} ${tab?.url || ""} ${tab?.title || ""}`;
  if (/captcha|verify|verification|安全验证|验证中心/i.test(value)) {
    void pauseForVerification(tabId, "检测到小红书安全验证页面。");
  }
});

async function startCollector() {
  const previous = await getJob();
  if (previous?.currentTabId) await chrome.tabs.remove(previous.currentTabId).catch(() => {});
  await chrome.alarms.clear(STEP_ALARM);

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab?.id || !/xiaohongshu\.com/.test(activeTab.url || "")) {
    throw new Error("请先在当前 Chrome 标签页打开小红书页面。");
  }

  const candidates = await runInTab(activeTab.id, collectVisibleAuthorCards);
  if (!candidates.length) throw new Error("当前页没有识别到可采集的作者头像。");

  const job = {
    id: `${Date.now()}`,
    status: "running",
    sourceTabId: activeTab.id,
    candidates: candidates.slice(0, MAX_CANDIDATES),
    index: 0,
    currentTabId: null,
    confirmedItems: [],
    message: "已建立采集队列，正在确认第 1 个账号的性别。",
    summary: {
      found: candidates.length,
      queued: Math.min(candidates.length, MAX_CANDIDATES),
      importedFemale: 0,
      importedMale: 0,
      skippedUnknownGender: 0,
      skippedDuplicate: 0,
      failed: 0,
    },
    updatedAt: Date.now(),
  };
  await saveJob(job);
  await scheduleNextStep(0.01);
  return publicJob(job);
}

async function processNextStep() {
  if (processingStep) return;
  processingStep = true;
  try {
    await chrome.alarms.clear(STEP_ALARM);
    const job = await getJob();
    if (!job || job.status !== "running") return;
    if (job.index >= job.candidates.length) {
      await finishCollector(job);
      return;
    }

    const candidate = job.candidates[job.index];
    job.message = `正在确认 ${candidate.name || "当前账号"} 的性别（${job.index + 1}/${job.candidates.length}）。`;
    job.updatedAt = Date.now();
    await saveJob(job);

    const profileTab = await chrome.tabs.create({ url: candidate.openUrl, active: false });
    job.currentTabId = profileTab.id;
    await saveJob(job);

    try {
      await waitForTabComplete(profileTab.id, 20_000);
      await runInTab(profileTab.id, installVerificationObserver);
      await pause(900);
      const profile = await readProfileWithStability(profileTab.id);
      const latestJob = await getJob();
      if (latestJob?.id === job.id && latestJob.status === "verification") return;

      if (profile.challenge || !profile.profileReady) {
        await pauseForVerification(
          profileTab.id,
          profile.challenge
            ? "小红书要求安全验证。"
            : "作者主页没有完成正常加载，可能仍停留在验证或拦截页面。",
        );
        return;
      }

      await acceptProfileResult(job, candidate, profile);
      const beforeCloseJob = await getJob();
      if (beforeCloseJob?.id === job.id && beforeCloseJob.status === "verification") return;
      await chrome.tabs.remove(profileTab.id).catch(() => {});
      job.currentTabId = null;
      job.index += 1;
      job.updatedAt = Date.now();
      await saveJob(job);
      await scheduleNextStep();
    } catch {
      const latestJob = await getJob();
      if (latestJob?.id === job.id && latestJob.status === "verification") return;
      await chrome.tabs.remove(profileTab.id).catch(() => {});
      job.currentTabId = null;
      job.summary.failed += 1;
      job.index += 1;
      job.message = `当前主页读取失败，已保留进度并继续下一个（${job.index}/${job.candidates.length}）。`;
      job.updatedAt = Date.now();
      await saveJob(job);
      await scheduleNextStep();
    }
  } finally {
    processingStep = false;
  }
}

async function resumeCollector() {
  const job = await getJob();
  if (!job) throw new Error("没有可恢复的采集任务。");
  if (job.status === "import-error") {
    await finishCollector(job);
    return publicJob(job);
  }
  if (job.status !== "verification") return publicJob(job);

  const candidate = job.candidates[job.index];
  let tabId = job.currentTabId;
  if (!tabId || !(await tabExists(tabId))) {
    const profileTab = await chrome.tabs.create({ url: candidate.openUrl, active: true });
    tabId = profileTab.id;
    job.currentTabId = tabId;
    await saveJob(job);
    await waitForTabComplete(tabId, 20_000);
  }

  await runInTab(tabId, installVerificationObserver);
  await pause(500);
  const profile = await readProfileWithStability(tabId);
  if (profile.challenge || !profile.profileReady) {
    return pauseForVerification(
      tabId,
      profile.challenge
        ? "安全验证还没有完成。"
        : "当前页面还没有恢复成正常作者主页。",
    );
  }

  await acceptProfileResult(job, candidate, profile);
  await chrome.tabs.remove(tabId).catch(() => {});
  job.currentTabId = null;
  job.index += 1;
  job.status = "running";
  job.message = `验证已通过，继续处理剩余账号（${job.index}/${job.candidates.length}）。`;
  job.updatedAt = Date.now();
  await saveJob(job);
  await scheduleNextStep(0.01);
  return publicJob(job);
}

async function acceptProfileResult(job, candidate, profile) {
  const gender = normalizeGender(profile.gender);
  if (!gender) {
    job.summary.skippedUnknownGender += 1;
    job.message = `${profile.name || candidate.name || "当前账号"}没有读到明确性别，已跳过。`;
    return;
  }
  job.confirmedItems.push({
    name: profile.name || candidate.name,
    gender,
    profileUrl: candidate.profileUrl,
    avatarUrl: profile.avatarUrl || candidate.avatarUrl,
  });
  job.message = `${profile.name || candidate.name || "当前账号"}已识别为${gender === "female" ? "女性" : "男性"}。`;
}

async function finishCollector(job) {
  job.status = "importing";
  job.message = "性别确认完成，正在写入朋友圈人物库。";
  job.updatedAt = Date.now();
  await saveJob(job);

  try {
    const response = await postToMorrowImportEndpoint(job.confirmedItems);
    const saved = await response.json();
    const imported = saved.importSummary || {};
    job.summary.importedFemale = imported.importedFemale || 0;
    job.summary.importedMale = imported.importedMale || 0;
    job.summary.skippedDuplicate = imported.skippedDuplicate || 0;
    job.summary.failed += imported.failed || 0;
    job.status = "complete";
    job.message = `采集完成，已入库 ${job.summary.importedFemale + job.summary.importedMale} 个头像。`;
  } catch {
    job.status = "import-error";
    job.message = "头像已经识别完成，但无法连接 MORROW 人物库。打开 MORROW 本地应用后点击“继续采集”重试入库。";
  }
  job.updatedAt = Date.now();
  await saveJob(job);
}

async function postToMorrowImportEndpoint(items) {
  let lastError = null;
  for (const endpoint of LOCAL_IMPORT_ENDPOINTS) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      if (!response.ok) throw new Error(`MORROW 人物库服务返回 ${response.status}`);
      return response;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("MORROW 本地人物库服务不可用");
}

async function cancelCollector() {
  const job = await getJob();
  await chrome.alarms.clear(STEP_ALARM);
  if (job?.currentTabId) await chrome.tabs.remove(job.currentTabId).catch(() => {});
  if (!job) return null;
  job.status = "cancelled";
  job.currentTabId = null;
  job.message = "采集任务已停止，已处理的进度不会继续运行。";
  job.updatedAt = Date.now();
  await saveJob(job);
  return publicJob(job);
}

async function clearMissingVerificationTab(tabId) {
  const job = await getJob();
  if (!job || job.currentTabId !== tabId) return;
  job.currentTabId = null;
  if (job.status === "verification") {
    job.message = "安全验证页面被关闭。点击“继续采集”会重新打开当前主页。";
  }
  job.updatedAt = Date.now();
  await saveJob(job);
}

async function pauseForVerification(tabId, reason = "") {
  const job = await getJob();
  if (!job || !tabId || job.currentTabId !== tabId) return publicJob(job);
  await chrome.alarms.clear(STEP_ALARM);
  job.status = "verification";
  job.message = `${reason || "小红书要求安全验证。"} 页面已保留；完成验证后打开扩展并点击“已完成验证，继续采集”。`;
  job.updatedAt = Date.now();
  await saveJob(job);
  await chrome.tabs.update(tabId, { active: true }).catch(() => {});
  return publicJob(job);
}

async function readProfileWithStability(tabId) {
  let latest = {};
  for (let attempt = 0; attempt < 7; attempt += 1) {
    latest = await runInTab(tabId, readProfileGenderAndAvatar, "MAIN");
    if (latest.challenge || latest.gender) return latest;
    const job = await getJob();
    if (job?.status === "verification") return { ...latest, challenge: true };
    await pause(1_100);
  }
  return latest;
}

async function scheduleNextStep(delayInMinutes = STEP_DELAY_MINUTES) {
  setTimeout(() => void processNextStep(), Math.max(500, delayInMinutes * 60_000));
  await chrome.alarms.create(STEP_ALARM, { delayInMinutes: 0.5 });
}

async function saveJob(job) {
  await chrome.storage.local.set({ [JOB_STORAGE_KEY]: job });
  if (job?.status === "verification") {
    await chrome.action.setBadgeBackgroundColor({ color: "#d64f45" });
    await chrome.action.setBadgeText({ text: "验证" });
  } else {
    await chrome.action.setBadgeText({ text: "" });
  }
}

async function getJob() {
  const saved = await chrome.storage.local.get(JOB_STORAGE_KEY);
  return saved[JOB_STORAGE_KEY] || null;
}

async function getPublicJob() {
  return publicJob(await getJob());
}

function publicJob(job, stripCandidates = true) {
  if (!job) return null;
  if (!stripCandidates) return job;
  const { candidates, confirmedItems, ...visible } = job;
  return { ...visible, total: candidates.length, confirmedCount: confirmedItems.length };
}

async function runInTab(tabId, func, world = "ISOLATED") {
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, func, world });
  return result?.result || {};
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      if (error) reject(error);
      else resolve();
    };
    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === "complete") finish();
    };
    const timer = setTimeout(() => finish(new Error("主页加载超时")), timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError) {
        finish(new Error("主页标签不存在"));
        return;
      }
      if (tab?.status === "complete") finish();
    });
  });
}

async function tabExists(tabId) {
  try {
    await chrome.tabs.get(tabId);
    return true;
  } catch {
    return false;
  }
}

function pause(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeGender(value) {
  const gender = String(value || "").toLowerCase();
  if (["female", "woman", "girl", "女", "女生", "女性", "2"].includes(gender)) return "female";
  if (["male", "man", "boy", "男", "男生", "男性", "1"].includes(gender)) return "male";
  return "";
}

function collectVisibleAuthorCards() {
  const cleanText = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const parseProfileLink = (href) => {
    try {
      const source = new URL(href, location.href);
      if (!/xiaohongshu\.com$/.test(source.hostname) || !/\/user\//.test(source.pathname)) return null;
      const canonical = `${source.origin}${source.pathname.replace(/\/+$/, "")}`;
      const openUrl = new URL(canonical);
      for (const key of ["xsec_token", "xsec_source"]) {
        const value = source.searchParams.get(key);
        if (value) openUrl.searchParams.set(key, value);
      }
      return { profileUrl: canonical, openUrl: openUrl.href };
    } catch {
      return null;
    }
  };

  const links = Array.from(document.querySelectorAll('a[href*="/user/profile"], a[href*="/user/"]'));
  const candidates = [];
  const seen = new Set();

  for (const link of links) {
    const parsed = parseProfileLink(link.href);
    if (!parsed || seen.has(parsed.profileUrl)) continue;
    const linkBox = link.getBoundingClientRect();
    if (linkBox.bottom < 0 || linkBox.top > innerHeight) continue;

    let container = link;
    for (let depth = 0; depth < 7 && container?.parentElement; depth += 1) {
      container = container.parentElement;
      const box = container.getBoundingClientRect();
      if (box.width > 180 && box.height > 80 && container.querySelectorAll("img").length >= 1) break;
    }
    const images = Array.from(container.querySelectorAll("img"));
    const avatarImage = link.querySelector("img") || images.find((image) => {
      const box = image.getBoundingClientRect();
      return box.width >= 16 && box.width <= 80 && box.height >= 16 && box.height <= 80;
    });
    const avatarUrl = avatarImage?.currentSrc || avatarImage?.src || "";
    const name = cleanText(link.textContent)
      || cleanText(link.getAttribute("title"))
      || cleanText(link.getAttribute("aria-label"))
      || cleanText(avatarImage?.alt)
      || "小红书用户";
    if (!avatarUrl || /^data:/i.test(avatarUrl)) continue;
    seen.add(parsed.profileUrl);
    candidates.push({ ...parsed, name, avatarUrl });
  }
  return candidates;
}

function installVerificationObserver() {
  if (globalThis.__xhsAvatarCollectorVerificationObserver) return { installed: true };

  const isVerificationVisible = () => {
    const text = String(document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 20_000);
    if (/安全验证|请完成验证|验证后继续|滑块验证|访问过于频繁|请进行验证|异常访问/i.test(text)) return true;
    return Boolean(document.querySelector([
      'iframe[src*="captcha"]',
      'iframe[src*="verify"]',
      'iframe[src*="security"]',
      '[class*="captcha"]',
      '[class*="geetest"]',
      '[class*="yidun"]',
      '[class*="security-check"]',
      '[id*="captcha"]',
      '[id*="geetest"]',
    ].join(",")));
  };

  let notified = false;
  const notify = () => {
    if (notified || !isVerificationVisible()) return;
    notified = true;
    chrome.runtime.sendMessage({
      type: "xhs-verification-detected",
      reason: "页面中检测到安全验证控件。",
    }).catch(() => {});
  };

  const observer = new MutationObserver(notify);
  observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  globalThis.__xhsAvatarCollectorVerificationObserver = observer;
  notify();
  setTimeout(notify, 800);
  setTimeout(notify, 2_000);
  setTimeout(notify, 5_000);
  return { installed: true };
}

function readProfileGenderAndAvatar() {
  const cleanText = (value) => String(value || "").replace(/\s+/g, " ").trim();
  const bodyText = cleanText(document.body?.innerText || "");
  const challengeElement = document.querySelector([
    'iframe[src*="captcha"]',
    'iframe[src*="verify"]',
    'iframe[src*="security"]',
    '[class*="captcha"]',
    '[class*="geetest"]',
    '[class*="yidun"]',
    '[class*="security-check"]',
    '[id*="captcha"]',
    '[id*="geetest"]',
  ].join(","));
  const challenge = /安全验证|请完成验证|验证后继续|滑块验证|访问过于频繁|请进行验证|异常访问|captcha|verification/i.test(`${location.href} ${document.title} ${bodyText}`) || Boolean(challengeElement);
  if (challenge) return { challenge: true, profileReady: false, gender: "", name: "", avatarUrl: "" };

  const normalizeValue = (value) => {
    const text = String(value ?? "").toLowerCase();
    if (["female", "woman", "girl", "女", "女生", "女性", "2"].includes(text)) return "female";
    if (["male", "man", "boy", "男", "男生", "男性", "1"].includes(text)) return "male";
    return "";
  };
  const currentUserId = location.pathname.split("/").filter(Boolean).pop() || "";
  const roots = [
    window.__INITIAL_STATE__,
    window.__INITIAL_SSR_STATE__,
    window.__NEXT_DATA__,
  ].filter(Boolean);

  let matchedProfile = null;
  const visited = new Set();
  const queue = roots.map((value) => ({ value, depth: 0 }));
  let inspected = 0;
  while (queue.length && inspected < 8_000) {
    const { value, depth } = queue.shift();
    if (!value || typeof value !== "object" || visited.has(value) || depth > 10) continue;
    visited.add(value);
    inspected += 1;
    const id = String(value.userId || value.user_id || value.id || value.redId || "");
    const genderValue = value.gender ?? value.sex ?? value.genderType;
    const gender = normalizeValue(genderValue);
    const avatar = value.avatar || value.avatarUrl || value.image || value.images;
    const name = value.nickname || value.nickName || value.name || value.userName;
    if (gender && (id === currentUserId || (avatar && name))) {
      matchedProfile = { gender, avatar, name };
      if (id === currentUserId) break;
    }
    for (const child of Object.values(value)) {
      if (child && typeof child === "object") queue.push({ value: child, depth: depth + 1 });
    }
  }

  let gender = matchedProfile?.gender || "";
  if (!gender) {
    const header = document.querySelector('[class*="user-info"], [class*="profile-info"], [class*="userPage"], header') || document.body;
    const markers = Array.from(header.querySelectorAll("[class], [aria-label], [title], [data-gender], svg, use"))
      .map((element) => [
        element.getAttribute("class"),
        element.getAttribute("aria-label"),
        element.getAttribute("title"),
        element.getAttribute("data-gender"),
        element.getAttribute("href"),
        element.getAttribute("xlink:href"),
      ].filter(Boolean).join(" "))
      .join(" ");
    if (/(^|[^a-z])female([^a-z]|$)|woman|girl|女性|女生/.test(markers)) gender = "female";
    else if (/(^|[^a-z])male([^a-z]|$)|(^|[^a-z])man([^a-z]|$)|boy|男性|男生/.test(markers)) gender = "male";
    else {
      const headerText = cleanText(header.innerText || "");
      if (/(?:性别|Gender)[:： ]*女/.test(headerText)) gender = "female";
      else if (/(?:性别|Gender)[:： ]*男/.test(headerText)) gender = "male";
    }
  }

  const profileImages = Array.from(document.querySelectorAll("img"));
  const avatarImage = profileImages.find((image) => {
    const box = image.getBoundingClientRect();
    const marker = `${image.className || ""} ${image.alt || ""}`.toLowerCase();
    return /avatar|头像/.test(marker) && box.width >= 40;
  }) || profileImages.find((image) => {
    const box = image.getBoundingClientRect();
    return box.width >= 48 && box.width <= 180 && box.height >= 48 && box.height <= 180;
  });
  const matchedAvatar = Array.isArray(matchedProfile?.avatar) ? matchedProfile.avatar[0] : matchedProfile?.avatar;
  const avatarUrl = typeof matchedAvatar === "string"
    ? matchedAvatar
    : matchedAvatar?.url || matchedAvatar?.urlDefault || avatarImage?.currentSrc || avatarImage?.src || "";
  const name = cleanText(matchedProfile?.name)
    || cleanText(document.querySelector("h1")?.textContent)
    || cleanText(document.querySelector('[class*="nickname"], [class*="user-name"]')?.textContent)
    || cleanText(document.title).replace(/- 小红书.*/, "");

  const profileReady = Boolean(
    matchedProfile
    || (
      avatarUrl
      && name
      && document.querySelector('[class*="user-info"], [class*="profile-info"], [class*="userPage"], [class*="user-page"]')
    )
  );

  return { challenge: false, profileReady, gender, name, avatarUrl };
}
