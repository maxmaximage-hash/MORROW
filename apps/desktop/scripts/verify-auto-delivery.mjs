import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAutoDelivery, ORIGINALS_ROOT } from "../src/modules/creation-studio/host/auto-delivery.mjs";
import {
  abortMomentsDelivery, appendMomentsDelivery, beginMomentsDelivery, finishMomentsDelivery,
} from "../src/modules/creation-studio/host/moments-delivery.mjs";
import {
  DELIVERY_STANDARDS, deliveryPackage, extractDeliveryLink, readStandards, validateStandard,
} from "../src/modules/shared/delivery-copy.js";
import { readLivePhotoPackage } from "../src/modules/shared/media/live-photo-package.mjs";
import { createLivePhotoFixtures } from "./lib/live-photo-fixtures.cjs";

// Only the surrounding desktop services are simulated. Exercise real file collection,
// preview writing, session completion, copy formatting, and persisted project history.
const qa = fileURLToPath(new URL("../../../data/qa/20261223-oneclick-5.55/", import.meta.url));
await fs.mkdir(qa, { recursive: true });
const root = await fs.mkdtemp(path.join(qa, "auto-"));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const customer = "隔离客户";
const projectId = "synthetic-project";
const currentFilePath = path.join(root, "synthetic-project.json");
const link = "https://pan.baidu.com/s/1_test-link?pwd=Ab12";
const rawLink = "分享内容： https://pan.baidu.com/s/1_test-link?tracking=xyz 提取码：Ab12 --来自百度网盘超级会员";
const settingsRoots = {
  materialRoot: path.join(root, "交付文件夹"),
  originalsRoot: path.join(root, "原图"),
  outputRoot: path.join(root, "Downloads"),
};
try {
  for (const [name, expected] of [["3980套餐", "3980"], ["6600", "6600"], ["私人定制", "私人订制"],
    ["私人订制", "私人订制"], ["1w定制", "私人订制"], ["其他", ""]]) assert.equal(deliveryPackage(name), expected);
  assert.equal(ORIGINALS_ROOT, "/Volumes/max ssd 990 pro/客户待修汇总");
  const template = "📌隔离测试套餐交付标准";
  assert.throws(() => validateStandard("3980", ""), /请先填写/);
  assert.throws(() => validateStandard("3980", link), /固定交付标准/);
  assert.equal(readStandards(null, {templates: {"3980": "配图部分大部分为 live 图\n\n" + template + "\n\n📌实际交付可发布{实际组数}组"}})["3980"], template);
  assert.deepEqual(extractDeliveryLink(rawLink), { link, code: "Ab12" });
  assert.deepEqual(extractDeliveryLink(link, "Ab12"), { link, code: "Ab12" });
  assert.throws(() => extractDeliveryLink(link + " 提取码：1111"), /提取码/);
  assert.throws(() => extractDeliveryLink(link + " https://pan.baidu.com/s/other?pwd=Ab12"), /唯一/);
  assert.throws(() => extractDeliveryLink("https://example.com/s/file?pwd=Ab12"));
  console.log("PASS 套餐映射、固定标准、禁止固定链接、清理分享文字、拒绝歧义客户或提取码");

  const { jpeg, livp } = await createLivePhotoFixtures(path.join(root, "fixtures"), { audio: true });
  const mov = (await readLivePhotoPackage(livp.bytes)).videoBuffer;
  const jpegDataUrl = "data:image/jpeg;base64," + jpeg.bytes.toString("base64");
  const portraits = path.join(settingsRoots.materialRoot, "3980", customer, "人物图");
  const environments = path.join(settingsRoots.materialRoot, "3980", customer, "环境图");
  const originals = path.join(settingsRoots.originalsRoot, "12.12 " + customer + "人物图");
  for (const dir of [portraits, environments, originals, settingsRoots.outputRoot]) await fs.mkdir(dir, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(portraits, "人像.jpg"), jpeg.bytes),
    fs.writeFile(path.join(environments, "风景.jpg"), jpeg.bytes),
    fs.writeFile(path.join(environments, "风景二.jpg"), jpeg.bytes),
    fs.writeFile(path.join(environments, "风景三.livp"), livp.bytes),
    fs.writeFile(path.join(originals, "IMG001.jpg"), jpeg.bytes),
    fs.writeFile(path.join(originals, "IMG001.mov"), mov),
    fs.writeFile(path.join(originals, "IMG002.JPG"), jpeg.bytes),
  ]);
  const source = { filePath: jpeg.path, sha256: sha(jpeg.bytes), bytes: jpeg.bytes.length, extension: ".jpg" };
  const asset = { hash: source.sha256, assetId: "sha256:" + source.sha256 };
  const project = {
    projectId, projectName: customer,
    profile: { avatarAsset: asset, coverAsset: asset },
    posts: Array.from({ length: 7 }, (_, i) => ({
      id: "post-" + i, datetime: "2026-01-01", manualOrder: i, text: "组文案 " + (7 - i) + "🎵",
      images: [{ id: "image-" + i, ...asset }],
    })),
  };
  const context = { dataRoot: root, library: path.join(root, "模拟库"), customer, categoryName: "3980", projectId };
  const creationHost = {
    async deliveryContext(id, preferredPath, required) {
      if (required && (id !== context.projectId || (preferredPath && preferredPath !== currentFilePath))) {
        throw new Error("项目已切换");
      }
      return { ...context, projectId: id };
    },
    beginCreationDelivery: payload => beginMomentsDelivery({
      ...payload, resolveOriginal: async () => source, shouldCancel: payload.automatic.shouldCancel,
    }),
    finishCreationDelivery: finishMomentsDelivery,
    abortCreationDelivery: abortMomentsDelivery,
  };
  const progress = [];
  const taskIds = [], resumed = [];
  let uploads = 0, licenses = 0, attempt = "fail", service;
  const action = (action, options = {}) => service.control({ projectId, currentFilePath, action, ...options });
  const begin = (options = {}) => service.begin({ project, currentFilePath, requestId: randomUUID(), ...options });
  async function capture(options) {
    const session = await begin(options);
    assert.equal(session.groupCount, 7);
    assert.equal(session.previewNames.length, 8);
    for (const name of session.previewNames) await appendMomentsDelivery({ sessionId: session.sessionId, name, jpegDataUrl });
    return session.sessionId;
  }
  async function uploadAndShare({ directory, customer: recipient, files, shouldCancel, onProgress, taskId, onUploaded, resumeUploaded }) {
    uploads++;
    taskIds.push(taskId);
    resumed.push(resumeUploaded);
    assert.equal(recipient, customer);
    assert.equal(directory, path.join(settingsRoots.outputRoot, customer));
    assert.equal(shouldCancel(), false);
    const actualPaths = [];
    for (const folder of await fs.readdir(directory)) {
      for (const name of await fs.readdir(path.join(directory, folder))) actualPaths.push(path.join(folder, name));
    }
    assert.deepEqual(files.map(item => item.relativePath).sort(), actualPaths.sort());
    for (const file of files) {
      const bytes = await fs.readFile(path.join(directory, file.relativePath));
      assert.equal(bytes.length, file.bytes);
      assert.equal(sha(bytes), file.sha256);
    }
    onProgress({ label: "模拟上传", current: files.length, total: files.length });
    if (attempt === "fail") throw new Error("模拟上传失败");
    if (attempt === "cancel" || attempt === "late-cancel") {
      await action("cancel");
      assert.equal(shouldCancel(), true);
      if (attempt === "cancel") throw new Error("模拟取消");
    }
    if (!resumeUploaded) await onUploaded();
    if (attempt === "after-upload") throw new Error("模拟上传后校验中断");
    if (attempt === "switch") context.customer = "另一个客户";
    return { url: link, code: "Ab12" };
  }
  let materialReads = 0;
  const services = {
    creationHost, downloads: settingsRoots.outputRoot, originalsRoot: settingsRoots.originalsRoot, uploadAndShare,
    assertLicense: async () => { licenses++; }, onProgress: event => progress.push(event),
  };
  const restart = () => createAutoDelivery({
    ...services,
    async readSource({ customer, packageName }) {
      materialReads++;
      assert.equal(packageName, "3980");
      return { customer, packageName, portraits: [path.join(portraits, "人像.jpg")],
        environments: ["风景.jpg", "风景二.jpg", "风景三.livp"].map(file => path.join(environments, file)), verify: async () => {} };
    },
  });
  const base = path.join(root, ".delivery", sha(context.library));
  await fs.mkdir(base, { recursive: true });
  const legacy = JSON.stringify({ mode: "local", materialSource: "folder", outputRoot: root, originalsRoot: "/missing" });
  await fs.writeFile(path.join(base, "settings.json"), legacy);
  service = restart();
  const initial = await action("get");
  assert.deepEqual(initial, { customer, packageName: "3980", standards: DELIVERY_STANDARDS });
  await assert.rejects(begin(), /请先填写/);
  await assert.rejects(action("pick"), /不支持/);
  await assert.rejects(action("save", { standards: {...initial.standards, "3980": link} }), /固定交付标准/);
  const standards = { ...initial.standards, "3980": template, "私人订制": "独立标准" };
  await action("save", { standards });
  assert.equal(await fs.readFile(path.join(base, "settings.json"), "utf8"), legacy);
  service = restart();
  assert.deepEqual((await action("get")).standards, standards);
  assert.equal(materialReads, 0);
  assert.equal(uploads, 0);
  await assert.rejects(begin({ project: { ...project, projectName: "另一个客户" } }), /项目名称/);
  const waiting = await begin();
  await assert.rejects(begin(), /正在进行/);
  await assert.rejects(action("save", { standards }), /交付结束/);
  await service.abort(waiting.sessionId);
  assert.deepEqual(await fs.readdir(settingsRoots.outputRoot), []);
  const switching = await capture();
  context.customer = "另一个客户";
  await assert.rejects(service.finish(switching), /客户/);
  context.customer = customer;
  assert.deepEqual(await fs.readdir(settingsRoots.outputRoot), []);
  assert.equal(uploads, 0);
  console.log("PASS 忽略旧目录、只保存标准、重启恢复、任务互斥、取消清理、客户变更阻止提交和上传");

  const first = await service.finish(await capture({
    mode: "local", selectedFolders: ["1-发布排版"], baiduCompatible: false, destination: root,
  }));
  assert.equal(first.directory, path.join(settingsRoots.outputRoot, customer));
  assert.equal(first.manifest, undefined);
  assert.equal(first.deliveryCopy.files, undefined);
  assert.equal(first.deliveryCopy.cloudError, "模拟上传失败");
  assert.equal(first.deliveryCopy.link, "");
  assert.equal(first.deliveryCopy.copy, "");
  assert.equal(first.groupCount, 7);
  const folders = (await fs.readdir(first.directory)).sort((a, b) => parseInt(a) - parseInt(b));
  assert.deepEqual(folders.map(name => parseInt(name)), Array.from({ length: 12 }, (_, i) => i + 1));
  const read = (index, name) => fs.readFile(path.join(first.directory, folders[index - 1], name));
  assert.deepEqual(await read(2, "人像.jpg"), jpeg.bytes);
  assert.deepEqual(await read(3, "风景三.livp"), livp.bytes);
  assert.deepEqual(await read(4, "头像.jpg"), jpeg.bytes);
  assert.deepEqual(await read(4, "背景图.jpg"), jpeg.bytes);
  const live = await readLivePhotoPackage(await read(5, "IMG001.livp"));
  assert.deepEqual(live.posterBuffer, jpeg.bytes);
  assert.deepEqual(live.videoBuffer, mov);
  assert.deepEqual(await read(5, "IMG002.JPG"), jpeg.bytes);
  assert.deepEqual(await read(1, "0-朋友圈主页完整长图.jpg"), jpeg.bytes);
  const summary = (await read(1, "文案汇总.txt")).toString();
  for (let i = 1; i <= 7; i++) {
    const caption = "组文案 " + i + "🎵";
    assert.equal((await read(i + 5, "文案.txt")).toString(), caption);
    assert.ok(summary.includes(caption));
    const preview = (await fs.readdir(path.join(first.directory, folders[i + 4]))).find(name => name.startsWith(i + "-"));
    assert.ok(preview && !preview.includes("🎵"));
    assert.deepEqual(await read(i + 5, preview), await read(1, preview));
  }
  assert.ok(progress.some(event => event.label === "模拟上传"));
  console.log("PASS 一键直达下载，完整 12 个目录、各组预览与文案、无损配对、上传失败不输出半成品文案");
  service = restart();
  const retry = () => action("retry", { project });
  const other = { ...project, posts: project.posts.slice(1) };
  await assert.rejects(action("retry", { project: other }), /同名/);
  await assert.rejects(action("retry", { projectId: "other-project", project }), /确认/);
  context.categoryName = "6600";
  await assert.rejects(retry(), /同名/);
  context.categoryName = "3980";
  const added = path.join(first.directory, folders[1], "额外照片.jpg");
  await fs.writeFile(added, jpeg.bytes);
  await assert.rejects(retry(), /清单/);
  await fs.unlink(added);
  const newOriginal = path.join(originals, "新增原图.jpg");
  await fs.writeFile(newOriginal, jpeg.bytes);
  await assert.rejects(retry(), /原件已变化/);
  await fs.unlink(newOriginal);
  assert.equal(uploads, 1);
  attempt = "cancel";
  assert.equal((await retry()).cloudError, "模拟取消");
  attempt = "late-cancel";
  assert.match((await retry()).cloudError, /取消|停止/);
  attempt = "after-upload";
  assert.match((await retry()).cloudError, /模拟上传后校验中断/);
  attempt = "switch";
  const changed = await retry();
  assert.match(changed.cloudError, /客户/);
  assert.equal(changed.link, "");
  context.customer = customer;
  attempt = "ok";
  service = restart();
  const recovered = await begin();
  assert.equal(recovered.resumed, true);
  assert.equal(recovered.deliveryCopy.link, link);
  assert.match(recovered.deliveryCopy.copy, /实际交付可发布7组/);
  assert.match(recovered.deliveryCopy.copy, /排版最低可发 7 组/);
  assert.match(recovered.deliveryCopy.copy, /人物图精修共计 1 张，环境图 3 张/);
  assert.ok(recovered.deliveryCopy.copy.includes(template));
  assert.ok(recovered.deliveryCopy.copy.includes(link + " 提取码：Ab12"));
  assert.deepEqual(resumed, [false,false,false,true,true,true]);
  assert.equal(new Set(taskIds).size, 1);
  assert.ok(licenses >= uploads);
  assert.equal(uploads, 6);
  assert.deepEqual(await begin(), recovered);
  assert.equal(uploads, 6);
  assert.deepEqual(await fs.readdir(settingsRoots.outputRoot), [customer]);
  console.log("PASS 网络失败、取消、客户切换、原件变化、跨重启安全续传、同单复用和不重复分享");
  await fs.rename(first.directory, first.directory + "-已核验");
  context.categoryName = "6600";
  const media = path.join(root, "sample.library", "images");
  const catalog = [
    { id: "p1", name: "精修", ext: "jpg", size: jpeg.bytes.length, folders: ["portrait"] },
    { id: "e1", name: "环境", ext: "livp", size: livp.bytes.length, folders: ["environment"] },
  ];
  for (const item of catalog) {
    const dir = path.join(media, item.id + ".info");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, item.name + "." + item.ext), item.ext === "jpg" ? jpeg.bytes : livp.bytes);
    await fs.writeFile(path.join(dir, item.name + "_thumbnail.jpg"), "preview");
  }
  const leaves = [{ id: "portrait", name: "人物图", imageCount: 1 }, { id: "environment", name: "环境图", imageCount: 1 }];
  const tree = [{ id: "root", name: "交付文件夹", children: [
    { id: "plan", name: "6600", children: [{ id: "client", name: customer, children: leaves }] },
  ] }];
  let calls = 0;
  const fetchImpl = async (url, options) => {
    calls++;
    assert.equal(options.method, "GET");
    let data;
    if (url.pathname === "/api/folder/list") data = tree;
    else if (url.pathname === "/api/item/list") data = catalog.filter(file => file.folders.includes(url.searchParams.get("folders")));
    else if (url.pathname === "/api/item/thumbnail") data = path.join(media, "p1.info", "精修_thumbnail.jpg");
    else assert.fail("unexpected catalog request");
    return new Response(JSON.stringify({ status: "success", data }));
  };
  service = createAutoDelivery({ ...services, fetchImpl });
  await action("get");
  assert.equal(calls, 0);
  const changedSource = await capture();
  leaves[0].imageCount = 2;
  await assert.rejects(service.finish(changedSource), /数量不一致/);
  assert.equal(uploads, 6);
  leaves[0].imageCount = 1;
  const shared = await service.finish(await capture());
  assert.equal(uploads, 7);
  assert.equal(shared.deliveryCopy.link, link);
  assert.match(shared.deliveryCopy.copy, /交付标准可发布10组/);
  assert.match(shared.deliveryCopy.copy, /实际交付可发布7组/);
  assert.match(shared.deliveryCopy.copy, /排版最低可发 7 组/);
  assert.match(shared.deliveryCopy.copy, /人物图精修共计 1 张，环境图 1 张/);
  assert.deepEqual(await read(2, "精修.jpg"), jpeg.bytes);
  assert.deepEqual(await read(3, "环境.livp"), livp.bytes);
  console.log("PASS 6600 分类原件、原片、七组排版和分享文案串联，无后台读取，来源变化中止上传");
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
