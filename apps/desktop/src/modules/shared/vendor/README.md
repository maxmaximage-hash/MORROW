# MORROW 内部版本化共享模块

这里保存 MORROW 运行时使用的跨产品共享能力副本。MORROW 不会在运行时读取 Eagle 项目目录。

## Gravity Watermark Editor（当前）

- 模块：`@gravity/watermark-editor`
- MORROW 路径：`gravity-watermark-editor/1.1.2`
- 上游路径：`/Users/max/引力环球/软件开发中台/共享模块/packages/gravity-watermark-editor/1.1.2`
- 上游版本：`1.1.2`
- 复制日期：`2026-07-26`
- 依赖：模块自己的 `sharp@0.32.6` 与 `fontkit@2.0.4`
- 升级原因：按文件大小导出必须对 PNG 与 JPEG/WebP 执行相同的最终字节硬上限。

## Gravity Quick Export（当前）

- MORROW 路径：`gravity-quick-export/1.0.1`
- 上游路径：`/Users/max/引力环球/软件开发中台/共享模块/packages/gravity-quick-export/1.0.1`
- 上游版本：`1.0.1`
- 复制日期：`2026-07-26`
- 升级原因：导出模式严格互斥、体积模式不读取隐藏质量值、逐张进度允许宿主异步等待浏览器绘制。

## Gravity Font Manager（当前）

- 模块：`@gravity/font-manager`
- MORROW 路径：`gravity-font-manager/1.1.2`
- 上游路径：`/Users/max/引力环球/朋友圈模拟器/Eagle线上展示/eagle-plugin/modules/font-manager`
- 上游版本：`1.1.2`
- 复制日期：`2026-07-13`
- 升级原因：从 1.1.0 接入验收时发现 Arial、Times New Roman 等多语种拉丁字体被错误排除；修复先进入 Eagle 上游并升级为 1.1.1。继续验收时发现系统真实字面与无路径兜底字面冲突，再由 Eagle 上游升级为 1.1.2 后同步到 MORROW。

水印编辑器 `1.1.0`、`1.1.1` 与快速导出 `1.0.0` 仅保留为历史版本快照，不参与 MORROW 构建或运行。

## 后续升级方式

1. 共享能力的修复先进入 `/Users/max/引力环球/软件开发中台/共享模块` 并发布新版本。
2. 在 MORROW 中新增对应版本目录，不覆盖旧版本目录。
3. 对新副本与上游运行 `diff -qr`，确认功能源码逐文件一致。
4. 更新 MORROW 根 `package.json` 的本地 `file:` 依赖版本路径。
5. 重新运行水印对照测试、`npm run build`、`npm run check:independence` 和 4177 实际验收。

这里不保存 Eagle Library、选图、配置、预设、用户数据、运行状态或导出记录。
