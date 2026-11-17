const collectButton = document.getElementById("collect");
const resumeButton = document.getElementById("resume");
const cancelButton = document.getElementById("cancel");
const statusNode = document.getElementById("status");
const progressNode = document.getElementById("progress");
const summaryNode = document.getElementById("summary");

let refreshTimer = null;

function setStatus(message) {
  statusNode.textContent = message;
}

function setSummary(summary = {}) {
  summaryNode.hidden = false;
  document.getElementById("found").textContent = summary.found ?? 0;
  document.getElementById("female").textContent = summary.importedFemale ?? 0;
  document.getElementById("male").textContent = summary.importedMale ?? 0;
  document.getElementById("unknown").textContent = summary.skippedUnknownGender ?? 0;
  document.getElementById("duplicate").textContent = summary.skippedDuplicate ?? 0;
  document.getElementById("failed").textContent = summary.failed ?? 0;
}

function renderJob(job) {
  if (!job) {
    collectButton.disabled = false;
    collectButton.textContent = "采集当前页可见头像";
    resumeButton.hidden = true;
    cancelButton.hidden = true;
    progressNode.hidden = true;
    summaryNode.hidden = true;
    setStatus("请先打开小红书发现页、搜索页或笔记流页面。");
    return;
  }

  const active = ["running", "verification", "importing", "import-error"].includes(job.status);
  collectButton.disabled = active;
  collectButton.textContent = job.status === "complete" ? "重新采集当前页" : "采集当前页可见头像";
  resumeButton.hidden = !["verification", "import-error"].includes(job.status);
  resumeButton.textContent = job.status === "verification" ? "已完成验证，继续采集" : "重新连接人物库";
  cancelButton.hidden = !active;
  progressNode.hidden = false;
  progressNode.textContent = `进度 ${Math.min(job.index || 0, job.total || 0)} / ${job.total || 0}`;
  setStatus(job.message || "正在处理…");
  setSummary(job.summary);
}

async function send(type) {
  const result = await chrome.runtime.sendMessage({ type });
  if (!result?.ok) throw new Error(result?.error || "操作失败");
  renderJob(result.job);
  return result.job;
}

async function refreshState() {
  try {
    await send("get-xhs-collector-state");
  } catch {
    // The next refresh can recover after the service worker wakes.
  }
}

collectButton.addEventListener("click", async () => {
  collectButton.disabled = true;
  setStatus("正在扫描当前页面并建立采集队列…");
  try {
    await send("start-xhs-collector");
  } catch (error) {
    collectButton.disabled = false;
    setStatus(error.message || "采集失败，请确认当前页面是小红书。");
  }
});

resumeButton.addEventListener("click", async () => {
  resumeButton.disabled = true;
  setStatus("正在检查安全验证是否已经完成…");
  try {
    await send("resume-xhs-collector");
  } catch (error) {
    setStatus(error.message || "恢复失败，请保留小红书验证页面后重试。");
  } finally {
    resumeButton.disabled = false;
  }
});

cancelButton.addEventListener("click", async () => {
  cancelButton.disabled = true;
  try {
    await send("cancel-xhs-collector");
  } finally {
    cancelButton.disabled = false;
  }
});

refreshState();
refreshTimer = window.setInterval(refreshState, 900);
window.addEventListener("unload", () => window.clearInterval(refreshTimer));
