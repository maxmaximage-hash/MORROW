const draft = `🔻久等了兄弟 精修照片已经全部为你打包好

♟️目前已全面支持 live 图交付，交付文件中配图部分大部分为 live 图

{套餐标准}

📌实际交付可发布{实际组数}组

人物图精修共计 {精修张数} 张，环境图 {环境张数} 张

超额交付的为免费赠送内容

📌发布排版看1号文件夹，每组有排版设计和配文设计，配文中的花体字可以下载花样文字实现

📌人物精修图快速浏览效果可以直接看 2 号文件夹里面有所有人像图精修照片汇总

📌发布模版有蒙太奇设计，建议按照模板方式发打乱也许不一定有这样的画面构成效果

📌环境图较多所以每一组需要发布的照片已经分别按顺序放在每个文件夹中，发布无需在环境图文件夹中找图

📌排版最低可发 {实际组数} 组

📌发布频率可1周1条，也可一周两条 快速起号一期线下内容可以在两个月内发完

🔗交付链接：{交付链接}

📌如何下载原画质照片

1️⃣打开对应组别文件夹

2️⃣点击右上角全选

3️⃣点击左下角下载至相册

📷后期照片有任何需要调整需求，或者社交软件账号搭建问题可随时联系我们

链接永久有效，未来拍摄的照片也会更新在这个链接上请大家妥善保存`;

export const DELIVERY_STANDARDS = {
  "3980": "",
  "6600": "📌交付标准可发布10组，5组人像精拍，5组不带人氛围环境\n\n每组 3 张人物共 15 张，10 张环境共 100 张",
  "私人订制": "",
};

// Keep the previous full templates intact on disk. Only carry forward their
// fixed package paragraphs when the old boundaries can be identified.
export function readStandards(saved, legacy) {
  const standards = { ...DELIVERY_STANDARDS };
  for (const name of Object.keys(standards)) {
    if (typeof saved?.[name] === "string") {
      standards[name] = saved[name];
      continue;
    }
    const old = legacy?.templates?.[name];
    if (typeof old !== "string") continue;
    const block = old.match(/配图部分大部分为 live 图\s*([\s\S]*?)\s*📌实际交付可发布/);
    const standard = block?.[1].trim();
    standards[name] = standard && !standard.includes("请填写套餐交付标准") ? standard : "";
  }
  return standards;
}

export function validateStandard(name, value, required = true) {
  if (typeof value !== "string" || value.length > 30000) throw new Error(`请检查 ${name} 的交付标准`);
  if (required && !value.trim()) throw new Error(`请先填写 ${name} 的交付标准`);
  if (/pan\.baidu\.com|\{(?:实际组数|精修张数|环境张数|交付链接|套餐标准)\}/i.test(value)) {
    throw new Error(`${name} 只需填写固定交付标准，实际数量和链接会自动生成`);
  }
}

export function deliveryPackage(categoryName) {
  const name = String(categoryName || "").normalize("NFKC").replace(/\s+/g, "");
  if (/^(私人[定订]制|1[wW万][定订]制)$/.test(name)) return "私人订制";
  return /^(3980|6600)(套餐)?$/.exec(name)?.[1] || "";
}

// Accept a full share message, but never copy promotional text, tracking
// parameters or an ambiguous second customer's link into the delivery.
export function extractDeliveryLink(message, separateCode = "") {
  const raw = String(message || "").trim();
  const urls = [...raw.matchAll(/https:\/\/pan\.baidu\.com\/s\/([a-zA-Z0-9_-]+)(?:\?([a-zA-Z0-9_=&%+.-]+))?/gi)];
  if (!urls.length || new Set(urls.map(match => match[1])).size !== 1) throw new Error("未能确认唯一的百度网盘分享链接");
  const codes = new Set([
    ...urls.flatMap(match => new URLSearchParams(match[2]).getAll("pwd")),
    ...[...raw.matchAll(/(?:提取码|访问码|密码)\s*[：:]?\s*([a-zA-Z0-9]+)/g)].map(match => match[1]),
    separateCode,
  ].filter(Boolean));
  const [code] = codes;
  if (codes.size !== 1 || !/^[a-zA-Z0-9]{4}$/.test(code)) throw new Error("未能核实百度网盘提取码");
  return { link: `https://pan.baidu.com/s/${urls[0][1]}?pwd=${code}`, code };
}

export function formatDeliveryCopy(standard, record) {
  const { groups, portraits, environments, link, code, packageName } = record;
  validateStandard(packageName, standard);
  if (![groups, portraits, environments].every(value => Number.isSafeInteger(value) && value > 0)) throw new Error("请核对分组、精修和环境图是否齐全");
  const share = extractDeliveryLink(link, code);
  const values = {
    套餐标准: standard.trim(), 实际组数: groups, 精修张数: portraits, 环境张数: environments,
    交付链接: `${share.link} 提取码：${share.code}`,
  };
  return draft.replace(/\{([^{}]+)\}/g, (_, key) => String(values[key]));
}
