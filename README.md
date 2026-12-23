# MORROW

MORROW 是一款 macOS 朋友圈内容工作工具，集成发布工作台、内容库、朋友圈模拟器和聊天模拟器。

## 5.55 版

- 朋友圈模拟器可逐张选择交付 Live 原包或静态 JPG，大图悬停播放原声。已发布列表支持右键复制到其他项目，新配文自动去重收录。
- 发布工作台保留原始照片与 Live 包。开启水印时，普通照片和 Live 封面使用预览中的水印，动态视频保留原件。支持向 iPhone 隔空投送实况照片。
- 资源库列表区分上次使用和已成功打开的资源库，支持直接打开与重试。

### 交付前请留意

**点击「交付输出」会在本地整理文件，随后自动上传到百度网盘，并为客户文件夹创建永久分享链接。** 请先核对项目归属、网盘账号和照片的分享权限。只想调整固定文案时，点击「交付文案」即可，保存模板不会触发上传。

1. 让项目名称与客户文件夹同名，按项目分类选择 3980、6600 或私人订制。6600 已有示例标准，其余套餐首次使用需补填。
2. 打开 Eagle 中存有素材的库，按「交付文件夹 / 套餐 / 客户姓名 / 人物图、环境图」分类。MORROW 通过本地只读接口获取原件。人物原片按「日期 + 客户姓名 + 人物图」分目录。原片根目录由 [ORIGINALS_ROOT](apps/desktop/src/modules/creation-studio/host/auto-delivery.mjs) 固定指定，使用不同磁盘布局时需调整该常量并重新构建。
3. 在百度网盘根目录准备「新版交付文件夹」。首次登录或安全验证时，按官方窗口提示操作。

输出目录为系统「下载 / 客户姓名」。其中包括排版与文案汇总、人像精修、环境图、头像背景图、人物原片，以及每组照片、预览和 `文案.txt`。完成后可编辑并复制含实际组数、图片统计和分享链接的交付文案。MORROW 不会自动向客户发送消息。

## 下载与安装

- [下载最新版安装包（Apple 芯片 Mac）](https://github.com/maxmaximage-hash/MORROW/releases/download/v5.55/MORROW-5.55-macOS-arm64.dmg)
- [查看全部版本与校验文件](https://github.com/maxmaximage-hash/MORROW/releases)
- [公开源码](https://github.com/maxmaximage-hash/MORROW)

打开 DMG，将 MORROW 拖入 Applications，然后从“应用程序”启动。可以用同一版本的 [SHA256SUMS.txt](https://github.com/maxmaximage-hash/MORROW/releases/download/v5.55/SHA256SUMS.txt) 核对下载文件。

```sh
shasum -a 256 -c SHA256SUMS.txt
```

使用旧版内嵌照片的项目时，请先完整备份资源库。本版可以打开、编辑和保存这类项目，普通保存流程不会额外保留旧版项目的原始 JSON。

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
npm run test:caption-library
npm run test:publish-collection
npm run test:auto-delivery
```

## 结构

- `apps/desktop/src/morrow/` 提供产品入口。
- `apps/desktop/src/planner/` 提供内容库和发布工作台。
- `apps/desktop/src/modules/creation-studio/` 提供朋友圈与聊天模拟器。
- `apps/desktop/src/modules/shared/` 提供产品内共享模块。
- `apps/desktop/src/host/` 与 `apps/desktop/electron/` 提供本地服务与桌面能力。

## 许可证

MAX BRAIN 原创源码采用 [MIT License](LICENSE)。第三方依赖保留各自的许可证和版权声明，见 [第三方组件说明](THIRD_PARTY_NOTICES.md)。
