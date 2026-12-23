import { createReadOnlyCatalog } from "../../shared/catalog/v1/eagle-readonly.mjs";
import { deliveryPackage } from "../../shared/delivery-copy.js";

// The only MORROW-specific routing is the user's package/customer convention.
export async function readDeliverySource({ customer, packageName, onProgress, shouldCancel, fetchImpl }) {
  const plan = deliveryPackage(packageName);
  const name = customer?.trim().normalize("NFC");
  if (!name || !plan) throw new Error("请先确认客户姓名和交付套餐");
  const plans = plan === "私人订制" ? ["私人订制", "私人定制"] : [plan, plan + "套餐"];
  const catalog = createReadOnlyCatalog({ fetchImpl, shouldCancel });
  onProgress?.({ label: "正在读取 Eagle 交付分类", current: 0, total: 0 });
  const { files: [portraits, environments], verify } = await catalog.read({
    branch: [["交付文件夹"], plans, [name]], leaves: ["人物图", "环境图"],
    progress: (current, total) => onProgress?.({ label: "正在定位 Eagle 原件", current, total }),
  });
  return { customer: name, packageName: plan, portraits, environments, verify };
}
