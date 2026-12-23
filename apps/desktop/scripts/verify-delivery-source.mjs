// All metadata, thumbnails and originals live in a disposable MORROW QA
// directory. The only transport is an in-memory implementation of GET.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { readDeliverySource } from "../src/modules/creation-studio/host/delivery-source.mjs";

const qa = fileURLToPath(new URL("../../../data/qa/20261223-oneclick-5.55/", import.meta.url));
await fs.mkdir(qa, { recursive: true });
const root = await fs.mkdtemp(path.join(qa, "delivery-source-"));
const library = path.join(root, "sample.library", "images");
const customer = "客户甲", packageName = "6600";
const portraitId = "PORT000000001", environmentId = "ENVI000000001";
const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#124810" } }).jpeg().toBuffer();
const small = await sharp(photo).resize(8).png().toBuffer();
const files = new Map();
const itemId = n => "ITEM" + String(n).padStart(9, "0");
const makeItem = (n, folder) => ({
  id: itemId(n), name: "原图 " + n, ext: "jpg", size: photo.length, isDeleted: false, folders: [folder],
});
async function createFiles(item) {
  const dir = path.join(library, item.id + ".info");
  const original = path.join(dir, item.name + "." + item.ext);
  const thumbnail = path.join(dir, item.name + "_thumbnail.png");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(original, photo);
  await fs.writeFile(thumbnail, small);
  await fs.writeFile(path.join(dir, "metadata.json"), "{}");
  files.set(item.id, { original, thumbnail });
}

const folder = (id, name, children = [], imageCount = 0) => ({ id, name, children, imageCount });
function fixture() {
  const people = [makeItem(0, portraitId), makeItem(1, portraitId)];
  const scenes = Array.from({ length: 215 }, (_, i) => makeItem(2 + i, environmentId));
  const portraits = folder(portraitId, "人物图", [], people.length);
  const environments = folder(environmentId, "环境图", [], scenes.length);
  const subject = folder("NAME000000001", customer, [portraits, environments]);
  const plan = folder("PLAN000000001", packageName, [
    folder("NAME000000003", customer + "甲", [folder("PORT000000002", "人物图", [], 1)]), subject,
  ]);
  const handoff = folder("ROOT000000001", "交付文件夹", [
    folder("PLAN000000002", "3980", [folder("NAME000000002", customer, [folder("ENVI000000002", "环境图", [], 1)])]), plan,
  ]);
  const tree = [folder("OTHER00000001", "其他", [folder("NAME000000004", customer)]), handoff];
  const calls = [], violations = [], progress = [];
  let cancelled = false;
  const allowed = new Set([...people, ...scenes].map(item => item.id));
  async function fetchImpl(url, options = {}) {
    try {
      const { origin, pathname, searchParams } = new URL(url);
      assert.equal(origin, "http://127.0.0.1:41595");
      assert.equal(options.method ?? "GET", "GET");
      assert.equal(options.redirect, "error");
      assert.equal(options.credentials, "omit");
      assert.equal(options.body, undefined);
      assert.equal(cancelled, false, "should not access the media adapter after cancellation");
      calls.push({ pathname, params: Object.fromEntries(searchParams) });
      let data;
      if (pathname === "/api/folder/list") data = tree;
      else if (pathname === "/api/item/list") {
        const id = searchParams.get("folders");
        assert.ok([portraits.id, environments.id].includes(id), "must not inspect another customer's folder");
        const offset = Number(searchParams.get("offset")), limit = Number(searchParams.get("limit"));
        assert.ok(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit > 0);
        data = (id === portraits.id ? people : scenes).slice(offset, offset + limit);
      } else if (pathname === "/api/item/thumbnail") {
        const id = searchParams.get("id");
        assert.ok(allowed.has(id), "must not read an unrelated asset");
        data = files.get(id).thumbnail;
      } else assert.fail("unexpected operation " + pathname);
      return new Response(JSON.stringify({ status: "success", data }), {
        status: 200, headers: { "Content-Type": "application/json" },
      });
    } catch (err) {
      violations.push(err);
      throw err;
    }
  }
  const read = (planName = packageName) => readDeliverySource({
    customer, packageName: planName, fetchImpl, shouldCancel: () => cancelled, onProgress: event => progress.push(event),
  });
  return { read, people, scenes, portraits, environments, subject, plan, handoff, calls, violations, progress, cancel: () => { cancelled = true; } };
}

const previousFetch = globalThis.fetch;
let realAttempts = 0;
globalThis.fetch = () => { realAttempts++; throw new Error("本测试禁止联网"); };
try {
  const base = fixture();
  for (const item of [...base.people, ...base.scenes]) await createFiles(item);
  const result = await base.read();
  assert.equal(result.customer, customer);
  assert.equal(result.packageName, packageName);
  assert.deepEqual(result.portraits.slice().sort(), base.people.map(item => files.get(item.id).original).sort());
  assert.deepEqual(result.environments.slice().sort(), base.scenes.map(item => files.get(item.id).original).sort());
  assert.deepEqual(await fs.readFile(result.portraits[0]), photo);
  assert.equal(base.progress.at(-1)?.current, base.people.length + base.scenes.length);
  assert.equal(base.progress.at(-1)?.total, base.people.length + base.scenes.length);
  assert.ok(base.calls.some(({ params }) => params.folders === environmentId && Number(params.offset) > 0), "必须翻页获取全部环境图");
  assert.deepEqual(base.violations, []);
  await result.verify();
  assert.deepEqual(base.violations, []);
  console.log("PASS 只读分类和精准客户匹配，215 张环境图跨页，全部使用原图");
  for (const [input, category, canonical] of [["私人订制", "私人定制", "私人订制"], ["3980", "3980套餐", "3980"]]) {
    const sample = fixture();
    sample.handoff.children.shift();
    sample.plan.name = category;
    const found = await sample.read(input);
    assert.equal(found.packageName, canonical);
    assert.deepEqual(found.portraits, result.portraits);
    assert.deepEqual(found.environments, result.environments);
    assert.deepEqual(sample.violations, []);
    console.log("PASS", input, "匹配", category);
  }
  const rejects = async (label, change) => {
    const source = fixture();
    await change(source);
    await assert.rejects(source.read, label);
    assert.deepEqual(source.violations, [], label);
    console.log("PASS", label);
  };
  await rejects("同套餐存在同名客户", ({ plan }) => plan.children.push(folder("NAME000000005", customer)));
  await rejects("拒绝串用另一个套餐的同名客户", ({ plan }) => { plan.children.pop(); });
  await rejects("同一客户下存在同名素材分类", ({ subject }) => subject.children.push(folder("PORT000000003", "人物图")));
  await rejects("素材分类数量不全", ({ portraits }) => { portraits.imageCount += 1; });
  await rejects("返回了错误分类的原图", ({ people }) => { people[0].folders = ["PORT000000002"]; });
  await rejects("回收站原件不可用", ({ people }) => { people[0].isDeleted = true; });
  await rejects("同一页重复素材 ID", ({ people }) => { people[1] = people[0]; });
  await rejects("跨页重复素材 ID", ({ scenes }) => { scenes[214] = scenes[0]; });
  await rejects("人像和环境重复素材 ID", ({ people, scenes }) => { scenes[0].id = people[0].id; });
  await rejects("仅剩缩略图时拒绝交付", async ({ people }) => { await fs.unlink(files.get(people[0].id).original); });
  const target = files.get(itemId(0));
  await fs.writeFile(target.original, photo);
  await rejects("原件大小不同", ({ people }) => { people[0].size++; });
  const originalThumbnail = target.thumbnail;
  target.thumbnail = files.get(itemId(1)).thumbnail;
  await rejects("缩略图定位到错误项目文件夹", () => {});
  target.thumbnail = originalThumbnail;
  await rejects("操作取消后不再读取素材", source => source.cancel());
  const mutated = async (label, update) => {
    const source = fixture();
    const snapshot = await source.read();
    update(source);
    await assert.rejects(() => snapshot.verify(), label);
    assert.deepEqual(source.violations, [], label);
    console.log("PASS", label);
  };
  await mutated("输出中分类数量变化", ({ portraits }) => { portraits.imageCount++; });
  await mutated("输出中原图 ID 更换，数量不变", ({ scenes }) => { scenes[214].id = itemId(999); });
  await mutated("输出中分类 ID 更换，数量不变", ({ portraits, people }) => {
    portraits.id = "PORT000000007";
    for (const item of people) item.folders = [portraits.id];
  });
  assert.equal(realAttempts, 0);
} finally {
  globalThis.fetch = previousFetch;
  await fs.rm(root, { recursive: true, force: true });
}
