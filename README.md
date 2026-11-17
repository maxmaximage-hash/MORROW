# MORROW

MORROW 是一款 macOS 朋友圈内容工作工具，集成发布工作台、内容库、朋友圈模拟器和聊天模拟器。

## 下载与安装

- [下载最新版安装包（Apple 芯片 Mac）](https://github.com/maxmaximage-hash/MORROW-public/releases/latest/download/MORROW-5.23-macOS-arm64.dmg)
- [查看全部版本与校验文件](https://github.com/maxmaximage-hash/MORROW-public/releases)
- [公开源码](https://github.com/maxmaximage-hash/MORROW-public)

打开 DMG，将 MORROW 拖入 Applications，然后从“应用程序”启动。

当前安装包适用于 macOS 12 及以上的 Apple 芯片 Mac。安装包采用 ad-hoc 签名，尚未进行 Apple 公证，首次启动可能触发系统安全提示。下载后需使用管理员提供的授权码激活。人物库中的用户头像及个人 Library 由使用者自行配置。

公开版本提供中性示例素材。用户项目、聊天记录、图片、私钥和授权凭据保存在各自电脑的本地数据目录。

## 功能

- 发布工作台支持内容编辑、排期、预览和发布归集。
- 朋友圈模拟器支持项目分类、拖动排序、跨项目复制、单图与批量导出。
- 图片支持独立打码、四边形选区、模糊、马赛克和文字标注。
- 聊天模拟器支持聊天预览、隐私编辑和导出。
- 完整 Emoji 选择器在模拟器和发布工作台共用。

## 本地开发

需要 Node.js 22 或更新版本、npm 和 macOS 原生构建工具。

```sh
git clone https://github.com/maxmaximage-hash/MORROW-public.git
cd MORROW-public/apps/desktop
npm ci
npm run dev
```

开发预览位于 `http://127.0.0.1:4177/`。

启动桌面应用和构建安装包

```sh
npm run desktop
npm run package:internal:arm64
npm run package:verify
./scripts/create-internal-dmg.sh
```

自包含应用在 `apps/desktop/release/mac-arm64/MORROW.app`，DMG 在同级 `release/` 目录。

## 验证

```sh
npm run test:profile
npm run test:license
npm run test:watermark
npm run test:preview-navigation
npm run test:media-annotation-persistence
npm run test:planner-editor-persistence
npm run build
```

## 结构

- `apps/desktop/src/morrow/` 提供产品入口。
- `apps/desktop/src/planner/` 提供内容库和发布工作台。
- `apps/desktop/src/modules/creation-studio/` 提供朋友圈与聊天模拟器。
- `apps/desktop/src/modules/shared/` 提供产品内共享模块。
- `apps/desktop/src/host/` 与 `apps/desktop/electron/` 提供本地服务与桌面能力。

## 许可证

MAX BRAIN 原创源码采用 [MIT License](LICENSE)。第三方依赖保留各自的许可证和版权声明，见 [第三方组件说明](THIRD_PARTY_NOTICES.md)。
