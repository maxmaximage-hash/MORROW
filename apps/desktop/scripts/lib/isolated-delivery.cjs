const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const sharp = require("sharp");

// Real MORROW project and delivery operations. Only the two external services
// are replaced, so no customer data or network share is ever involved.
async function isolatedDelivery(sandbox, request) {
  const downloads = path.resolve(sandbox, "deliveries");
  const originalsRoot = path.resolve(sandbox, "原片");
  await fs.mkdir(downloads);
  const clients = new Map(), uploads = [];
  let category;
  const prepare = async ({ projectName: customer, projectId }) => {
    assert.match(customer, /^[\u4e00-\u9fff]+$/);
    category ??= await request("creation/project-category-create", { name: "6600" });
    await request("creation/project-category-assign", { projectId, categoryId: category.id });
    const media = path.resolve(sandbox, "交付素材", customer);
    const originals = path.join(originalsRoot, "12.23" + customer + "人物图");
    await fs.mkdir(media, { recursive: true });
    await fs.mkdir(originals, { recursive: true });
    const photo = async (target, background) => {
      await sharp({ create: { width: 96, height: 128, channels: 3, background } }).jpeg().toFile(target);
      return target;
    };
    const portraits = [await photo(path.join(media, "人像.jpg"), "#414278")];
    const environments = [await photo(path.join(media, "环境.jpg"), "#092458")];
    await photo(path.join(originals, "原图.jpg"), "#345871");
    clients.set(customer, { portraits, environments });
  };
  const services = {
    downloads, originalsRoot,
    async readSource({ customer, packageName }) {
      assert.equal(packageName, "6600");
      assert.ok(clients.has(customer));
      return { customer, packageName, ...clients.get(customer), verify: async () => {} };
    },
    async uploadAndShare({ directory, customer, files, onUploaded }) {
      assert.ok(clients.has(customer));
      assert.ok(path.resolve(directory).startsWith(downloads + path.sep));
      assert.equal(path.basename(directory), customer);
      for (const prefix of ["1-", "2-", "3-", "4-", "5-", "6-"]) {
        assert.ok(files.some(file => file.relativePath.startsWith(prefix)), "Missing delivery section " + prefix);
      }
      uploads.push({ directory, customer, files });
      await onUploaded();
      return { url: "https://pan.baidu.com/s/1_test?pwd=Ab12", code: "Ab12" };
    },
  };
  async function deliver({ window, click, waitFor, evaluate, project }) {
    const index = uploads.length;
    await click(window, "[data-testid=delivery-export]");
    await waitFor(window, "scope.querySelector('[data-testid=delivery-copy-text],[data-testid=delivery-result],[data-testid=delivery-options]')", "Delivery did not finish", 180000);
    const state = await evaluate(window, "return {text:scope.querySelector('[data-testid=delivery-copy-text]')?.value, error:scope.querySelector('[data-testid=delivery-result],[data-testid=delivery-options]')?.innerText, canCopy:!!scope.querySelector('[data-testid=delivery-copy-confirm]:enabled')};");
    assert.ok(state.canCopy, state.error || "Finished delivery must show copyable text");
    assert.ok(state.text.includes("https://pan.baidu.com/s/1_test?pwd=Ab12"), state.text);
    assert.equal(uploads.length, index + 1);
    assert.equal(uploads[index].customer, project.projectName);
    return uploads[index];
  }
  return { services, uploads, prepare, deliver };
}
module.exports = { isolatedDelivery };
