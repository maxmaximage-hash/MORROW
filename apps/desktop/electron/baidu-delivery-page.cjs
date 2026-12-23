"use strict";

// Serialised into an isolated world. This reads only the rendered directory
// listing and share form. It never inspects network traffic or account storage.
function visibleAction(action, args) {
  const all = (root, css) => Array.from(root.querySelectorAll(css));
  const shown = n => n && n.getClientRects().length && getComputedStyle(n).visibility !== "hidden";
  const label = n => (n?.innerText || "").trim();
  const text = n => label(n).replace(/\s+/gu, "");
  const simple = n => (n?.getAttribute("title") || n?.getAttribute("aria-label") || label(n)).trim();
  const one = list => list.length === 1 ? list[0] : null;
  const controls = (root, pattern) => {
    const matches = all(root, 'a,button,label,span,li,div,[role="button"],[role="radio"],[role="option"]').filter(
      n => shown(n) && (pattern.test(text(n)) || pattern.test(simple(n))));
    return matches.filter(n => !matches.some(child => n !== child && n.contains(child)));
  };
  function click(target) {
    if (!target || !shown(target) || target.closest('[disabled],[aria-disabled="true"],.is-disabled,.disabled')) return false;
    target.scrollIntoView({ block: "nearest" });
    const rect = target.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    if (!hit || (!target.contains(hit) && !hit.contains(target))) return false;
    target.click();
    return true;
  }
  const dialog = () => {
    const dialogs = all(document, '[role="dialog"],.dialog,.el-dialog,.u-dialog,.wp-dialog,.share-dialog,[class*="share-dialog__body"]').filter(shown);
    return one(dialogs.filter(node => !dialogs.some(other => node !== other && other.contains(node))));
  };
  const normal = value => value.normalize("NFC");
  if (action === "access") {
    // Detect a visible first-party sign-in or challenge, never read its
    // values or try to operate it. The user completes it in the official UI.
    const prompts = all(document, 'iframe[src*="passport.baidu.com"],iframe[src*="wappass.baidu.com"],iframe[src*="captcha"],[class*="captcha"],[class*="verify-dialog"],[class*="login-dialog"],.login-box,.login-container');
    const needsUser = prompts.some(shown) ||
      all(document,'[role="dialog"],.dialog,.el-dialog,.u-dialog,.wp-dialog,button,a').some(n=>shown(n) &&
        /^(?:登录|登录百度网盘|扫码登录|立即登录)$|请(?:先)?登录|扫码验证|安全验证|请完成验证|请拖动滑块/.test(text(n)));
    return needsUser ? "verify" : "disk";
  }
  const pathIs = () => {
    if (location.origin !== "https://pan.baidu.com" || !/^\/disk\/(?:main|home)\/?$/.test(location.pathname)) return false;
    const route = new URLSearchParams(location.hash.split("?").pop()).get("path");
    if (!route || normal(route) !== args.path) return false;
    const pieces = args.path.split("/").filter(Boolean);
    const crumbs = all(document, '[class*="breadcrumb"],[class*="bread-crumb"],[class*="path-nav"],[class*="file-path"],.module-history-list,.history-list,[aria-label="面包屑"]');
    return crumbs.some(node => {
      if (!shown(node)) return false;
      const parts = all(node, 'a,span,li,div,[title]').filter(shown).map(n => normal(simple(n))).filter(Boolean);
      let index = 0;
      for (const part of parts) if (part === pieces[index]) index++;
      return index === pieces.length && parts.at(-1) === pieces.at(-1);
    });
  };
  const gridSelector = '.wp-s-grid-view__item,.grid-view-item,.grid-view,.wp-s-grid-view,[class*="file-grid"],[class*="grid-view__item"]';
  const rowSelector = 'tr,[role="row"],.wp-s-table__row,.wp-s-file-list__item,.wp-s-grid-view__item,.grid-view-item,.list-view-item,.file-item,.file-list-item,[class*="file-list-item__wrapper"]';
  function rows() {
    const candidates = all(document, rowSelector).filter(n => shown(n) && !n.closest('[role="dialog"],.dialog,[class*="transfer-list"],[class*="transfer-panel"],thead'));
    return candidates.filter(n => !candidates.some(other => other !== n && n.contains(other))).map(node => {
      const titles = all(node, '[class*="file-name"],[class*="filename"],[class*="file-title"],[class*="text-name"],[class*="fileName"],[data-name],.name,a[title],span[title],.name-text,.text-overflow').filter(shown);
      const title = titles.find(n => n.getAttribute("title") && !/^分享|下载|移动|删除$/.test(simple(n))) || titles.find(n => label(n));
      const name = normal(title ? (title.getAttribute("title") || title.getAttribute("data-name") || label(title)).trim() : label(node).split("\n")[0].trim());
      const size = all(node,'[class*="size"],span,td').filter(shown)
        .map(n => label(n).match(/^([\d.]+)\s*(B|KB|MB|GB|TB|字节)$/i)).find(Boolean)
        || label(node).match(/(?:^|\s)([\d.]+)\s*(B|KB|MB|GB|TB|字节)(?:$|\s)/i);
      return { node, name, size: size ? [size[1],size[2]] : null };
    }).filter(row => row.name && row.name !== "文件名" && !row.node.querySelector('th,[role="columnheader"]'));
  }
  const ready = () => {
    if (!pathIs()) return false;
    const count = label(document.body).replace(/[\s,，]/g,"").match(/(?:已全部加载[·、]?共|已加载全部[·、]?共|共)(\d+)个(?:文件)?/);
    return count ? { count: Number(count[1]) } : /暂无文件|此文件夹为空|文件夹是空的/.test(text(document.body)) ? { count: 0 } : null;
  };
  function scrollerFor(items) {
    let node = items[0]?.node.parentElement;
    while (node && !(node.scrollHeight > node.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(node).overflowY))) node = node.parentElement;
    return node;
  }
  if (action === "ready") return ready();
  if (action === "view") {
    const state = ready();
    if (!state || dialog()) return null;
    if (!state.count) return "list";
    const grid = all(document,gridSelector).some(shown);
    const items = rows();
    if (items.length && (!args.sizes || items.every(row=>row.size)) && !grid) return "list";
    if (!args.switch || (!grid && !items.length)) return null;
    // Require an explicit list-view command. Do not guess from a generic
    // icon or click an unrelated file/transfer-list command.
    const buttons = all(document,'button,[role="button"],a,[title],[aria-label],[data-original-title]').filter(n => {
      if (!shown(n) || n.closest(rowSelector + ',[role="dialog"],[class*="transfer"]')) return false;
      return ["title","aria-label","data-original-title"].map(a=>n.getAttribute(a)).concat(text(n))
        .some(s=>s && /^(?:切换(?:为|至|到)?)?(?:文件)?列表(?:模式|视图|显示|样式)?$/.test(s.trim()));
    });
    const button = one(buttons.filter(n=>!buttons.some(other=>other!==n && n.contains(other))));
    return click(button) ? "changed" : "unknown";
  }
  if (action === "list") {
    const state = ready();
    if (!state) return null;
    const items = rows();
    const scroller = scrollerFor(items);
    const offset = scroller?.scrollTop ?? 0;
    const more = scroller && scroller.scrollTop + scroller.clientHeight + 1 < scroller.scrollHeight;
    if (args.rewind && scroller?.scrollTop) { scroller.scrollTop = 0; return { reset: true }; }
    if (more) scroller.scrollTop += Math.max(1, scroller.clientHeight * 0.75);
    return { ...state, entries: items.map(({name,size}) => ({name,size})), more: Boolean(more), offset };
  }
  if (action === "upload") {
    const state = ready();
    if (all(document,'[class*="transfer-panel"],[class*="upload-dialog"]').some(n => shown(n) && /正在上传|上传中|传输完成|上传完成/.test(text(n)))) return false;
    if (!state || state.count !== args.count || dialog() || rows().some(row => row.name === args.customer)) return false;
    const input = one(all(document, 'input[type="file"][webkitdirectory]:not(:disabled)'));
    if (input) {
      input.setAttribute("data-morrow-folder",args.marker);
      return true;
    }
    const button = one(controls(document,/^上传$/));
    if (button) for (const evt of ["mouseover","mouseenter"]) button.dispatchEvent(new MouseEvent(evt,{bubbles:true}));
    return false;
  }
  if (action === "transfer") {
    const d = dialog();
    if (d && /存在同名|重名|覆盖文件|覆盖原|替换文件|已存在/.test(text(d))) return "conflict";
    const panels = all(document,'[class*="transfer"],[class*="upload-list"],[class*="upload-dialog"],.dialog,[role="dialog"]').filter(shown);
    if (panels.some(n => /上传失败|传输失败|上传出错|容量不足|空间不足|超出.*限制/.test(text(n)))) return "failed";
    if (panels.some(n => /正在上传|正在传输|上传中|等待上传|正在扫描|准备上传/.test(text(n)))) return "busy";
    if (panels.some(n => /上传完成|全部上传成功|上传成功|传输完成/.test(text(n)))) return "done";
    return "unknown";
  }
  if (action === "share") {
    if (ready()?.count !== args.count || dialog()) return false;
    const items = rows();
    const customer = one(items.filter(row=>row.name === args.customer));
    if (!customer) {
      // Virtual lists discard earlier rows as we verify the rest of the
      // directory. Scroll back, wait for a fresh DOM and re-match by name.
      const scroller = scrollerFor(items);
      if (scroller && Number.isFinite(args.offset)) scroller.scrollTop = args.offset;
      return false;
    }
    customer.node.scrollIntoView({block:"center"});
    for (const evt of ["mouseover","mouseenter"]) customer.node.dispatchEvent(new MouseEvent(evt,{bubbles:true}));
    if (one(rows().filter(row=>row.name === args.customer))?.node !== customer.node) return false;
    const share = one(controls(customer.node,/^分享$/)) || one(all(customer.node,'[title="分享"],[aria-label="分享"],[data-button-id="share"],[class~="icon-share"]').filter(shown));
    return click(share);
  }
  const form = dialog();
  if (!form || !pathIs()) return null;
  if (action === "result") {
    const values=all(form,'input:not([type="password"]),textarea,a[href]').filter(shown).map(n=>n.href || n.value || "");
    return [label(form), ...values].join("\n").slice(0,4096);
  }
  if (action !== "configure" && action !== "submit") return null;
  const heading = label(form).split("\n").map(s=>normal(s.trim()));
  if (!heading.some(t=>t===args.customer || t.replace(/^分享(?:文件夹)?[：:]\s*/,"")===args.customer)) return "wrong";
  function selected(control) {
    if (!control) return undefined;
    for(let n=control;n && n!==form;n=n.parentElement){
      if (n!==control && text(n)!==text(control)) break;
      if (n.querySelector("input:checked") || n.matches('[aria-checked="true"],[aria-selected="true"],[aria-pressed="true"]') ||
        /(?:^|[-_\s])(checked|selected|active|current)(?:$|\s)/i.test(n.className)) return true;
    }
    return false;
  }
  for(const pattern of [/^永久有效$/, /^随机生成$/]){
    const control = one(controls(form,pattern));
    if (!control) return "unsupported";
    if (!selected(control)) return action === "configure" && click(control) ? "changed" : "unsupported";
  }
  for(const [pattern,required] of [[/分享文件夹支持被订阅和回答|^以知识库分享[：:]?$/,false],[/分享链接自动填充提取码|^提取码自动填充[：:]?$/,true],[/允许对方订阅并自动转存|^自动转存[：:]?$/,true]]) {
    const targets = controls(form,pattern);
    let box;
    for(const target of targets) {
      for(let n=target;n && n!==form;n=n.parentElement) {
        const inputs=all(n,'input[type="checkbox"],[role="checkbox"]');
        if(inputs.length===1){ box=inputs[0];break; }
      }
      if(box) break;
    }
    if (!box) return "unsupported";
    if ((box.checked===true || box.getAttribute("aria-checked")==="true") !== required)
      return action === "configure" && click(box.closest("label") || box) ? "changed" : "unsupported";
  }
  const limit = all(form,'input,[role="combobox"],select').find(n=>shown(n) && (n.value==="不限制" || text(n)==="不限制"));
  if (!limit && !one(controls(form,/^不限制$/).filter(selected))) return "unsupported";
  const submit = one(controls(form,/^(?:创建链接|创建分享链接)$/));
  if (!submit) return "unsupported";
  if (action === "configure") return "configured";
  return click(submit) ? "created" : "unsupported";
}
module.exports = { visibleAction };
