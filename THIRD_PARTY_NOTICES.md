# 第三方组件说明

MORROW 通过 npm 使用 Electron、React、React DOM、Vite、dnd-kit、Phosphor Icons、Sharp、html-to-image 和 emoji.json 等组件。版本与依赖关系以 `apps/desktop/package-lock.json` 为准。

第三方依赖的许可证和版权声明以各自包中的 LICENSE、NOTICE 和 package.json 为准，MORROW 的 MIT 许可证不替代这些声明。安装包保留各依赖包随附的许可和版权声明。

`@gravity` 产品内共享模块作为 MORROW 源码的一部分提供，文件中已有的版权和许可声明继续适用。

- Sharp 采用 Apache-2.0 许可证，源码见 <https://github.com/lovell/sharp>。
- `@img/sharp-libvips-darwin-arm64` 采用 LGPL-3.0-or-later 许可证，构建源码见 <https://github.com/lovell/sharp-libvips>，libvips 源码见 <https://github.com/libvips/libvips>。该包包含的其他库及其许可证列在包内 README 的 Licensing 表格中。

公开示例素材使用项目生成的中性几何图形。应用图标的源文件位于 `apps/desktop/assets/branding/`。
