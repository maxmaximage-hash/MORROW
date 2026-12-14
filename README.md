# MORROW

MORROW 是一款 macOS 朋友圈内容工作工具，集成发布工作台、内容库、朋友圈模拟器和聊天模拟器。

## 5.42 版

- 朋友圈模拟器、发布工作台和内容库支持 LIVP / LIBP 动态照片。排版显示静态图，打开大图后悬停播放，移开鼠标恢复静态图。
- 交付输出按所选文件夹和排版顺序归集原件。Live 照片保留完整原包，普通照片保留原格式。预览图和主页长图单独生成。
- 文案库支持分类、搜索、累计引用次数和排序。项目内重复使用照片或配文时会提示已使用的组别。

## 下载与安装

- [下载最新版安装包（Apple 芯片 Mac）](https://github.com/maxmaximage-hash/MORROW/releases/latest/download/MORROW-5.42-macOS-arm64.dmg)
- [查看全部版本与校验文件](https://github.com/maxmaximage-hash/MORROW/releases)
- [公开源码](https://github.com/maxmaximage-hash/MORROW)

打开 DMG，将 MORROW 拖入 Applications，然后从“应用程序”启动。可以用同一版本的 [SHA256SUMS.txt](https://github.com/maxmaximage-hash/MORROW/releases/download/v5.42/SHA256SUMS.txt) 核对下载文件。

```sh
shasum -a 256 -c SHA256SUMS.txt
```

使用旧版内嵌照片的项目时，请先完整备份资源库。5.42 可以打开、编辑和保存这类项目，普通保存流程不会额外保留旧版项目的原始 JSON。

当前安装包适用于 macOS 12 及以上的 Apple 芯片 Mac。安装包采用 ad-hoc 签名，尚未进行 Apple 公证，首次启动可能触发系统安全提示。下载后需使用管理员提供的授权码激活。人物库中的用户头像及个人 Library 由使用者自行配置。

公开仓库提供完整应用源码、构建脚本、测试和中性示例素材。个人项目、联系人、聊天记录和授权私钥不随源码或安装包分发。MIT 许可证适用于项目原创源码，预编译应用沿用设备激活流程。

## 功能

- 发布工作台支持内容编辑、排期、预览和发布归集。
- 朋友圈模拟器支持项目分类、拖动排序、跨项目复制、单图与批量导出。
- 图片支持独立打码、四边形选区、模糊、马赛克和文字标注。
- 聊天模拟器支持聊天预览、隐私编辑和导出。
- 完整 Emoji 选择器在模拟器和发布工作台共用。

## 本地开发

需要 Node.js 22 或更新版本、npm 和 macOS 原生构建工具。

```sh
git clone https://github.com/maxmaximage-hash/MORROW.git
cd MORROW/apps/desktop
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
npm run build
npm run test:profile
npm run test:license
npm run test:watermark
npm run test:preview-navigation
npm run test:media-annotation-persistence
npm run test:planner-editor-persistence
npm run test:live-photo
npm run test:moments-delivery
npm run test:moments-duplicates
```

## 结构

- `apps/desktop/src/morrow/` 提供产品入口。
- `apps/desktop/src/planner/` 提供内容库和发布工作台。
- `apps/desktop/src/modules/creation-studio/` 提供朋友圈与聊天模拟器。
- `apps/desktop/src/modules/shared/` 提供产品内共享模块。
- `apps/desktop/src/host/` 与 `apps/desktop/electron/` 提供本地服务与桌面能力。

## 许可证

MAX BRAIN 原创源码采用 [MIT License](LICENSE)。第三方依赖保留各自的许可证和版权声明，见 [第三方组件说明](THIRD_PARTY_NOTICES.md)。
