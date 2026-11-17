# 朋友圈模拟器内部版本化共享模块

这里保存朋友圈模拟器运行时使用的独立共享模块副本。应用运行时不得读取上游模块目录。

## Gravity People Library（当前）

- 模块：`@gravity/people-library`
- 本地路径：`gravity-people-library/1.0.0`
- 上游路径：`共享模块/gravity-people-library/1.0.0`
- 上游版本：`1.0.0`
- 接入日期：`2026-07-14`
- 当前宿主访问模式：`internal-shared`
- 私人人物资产：保持外置在 `/Users/max/引力环球/朋友圈模拟器/朋友圈项目库/人物库`

本地副本只包含代码、UI、数据结构和交互，不包含头像或 `social-library.json`。未来升级时新增版本目录，不覆盖历史版本；运行 `npm run test:people-library` 校验本地副本与上游逐字节一致。

任何对外分发产品必须使用 `external-isolated` 适配器，不能把私人人物目录、资料 JSON 或头像打入安装包。

## Gravity Privacy Editor（当前）

- 模块：`@gravity/privacy-editor`
- 本地路径：`gravity-privacy-editor/1.2.0-rc.1`
- 上游路径：`共享模块/gravity-privacy-editor/1.2.0-rc.1`
- 上游版本：`1.2.0-rc.1`
- 接入日期：`2026-07-14`
- 当前宿主：朋友圈模拟器微信聊天适配器

本地副本只包含通用隐私图层 Schema、模糊/马赛克渲染、画布、框选编辑器、控制面板和宿主适配契约，不包含微信 DOM 规则、聊天记录路径、Electron IPC 或 MORROW 逻辑。未来升级时新增版本目录，不覆盖历史版本；运行 `npm run test:privacy-editor` 校验本地副本与上游逐字节一致。

微信聊天和未来图片打码编辑器都必须通过各自适配器接入该模块，不得复制第二套 Schema、效果渲染器或通用编辑器。

## Gravity Text Annotation 与 Font Manager（当前）

- 文字模块：`gravity-text-annotation/1.0.0-rc.1`
- 字体模块：`gravity-font-manager/1.2.0-rc.1`
- 接入日期：`2026-07-17`
- 当前宿主：朋友圈模拟器微信聊天文字标注

两个目录都是根 `共享模块/` 对应版本的逐字节本地安装副本。正式应用只从本目录构建；字体收藏、常用颜色和文字预设保存在用户自己的应用数据中，不写入安装包，也不会传播到 Eagle 或其他产品。
