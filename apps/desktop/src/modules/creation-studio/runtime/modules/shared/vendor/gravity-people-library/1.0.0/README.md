# Gravity People Library 1.0.0

这是可移植的人物数字资产管理模块。共享的是人物资料数据结构、数据规范、去重、头像文件读取、完整管理弹窗、人物选择器和 React 状态控制器；不绑定任何具体产品。

## 包含范围

- 头像、昵称、性别与宿主扩展字段的数据规范。
- 女性 / 男性分类、筛选、昵称编辑、性别修改、删除与空状态。
- 女性 / 男性头像批量导入入口。
- 刷新人物资料与打开人物库目录。
- 按昵称搜索和按性别筛选的人物选择器。
- 文件名提取昵称、人物去重、合并、更新、删除和统计。
- 可保存未知扩展字段的数据兼容策略，避免宿主新增字段在共享模块保存时丢失。
- `usePeopleLibrary()` 控制器，统一负责首次载入、延迟保存、导入、刷新、打开目录、更新和删除。

## 不包含范围

- 任何网站头像采集、浏览器扩展或网页自动化。
- 任何特定网站的账号字段、选择器、接口或采集任务状态。
- 朋友圈项目路径、MORROW 路径或其他产品数据目录。
- Electron、Vite、Finder 或 HTTP 的具体实现。
- 点赞、评论、聊天等业务引用的清理规则。

## 长期人物资产

人物头像和资料是独立于代码版本的长期数字资产，不应打进源码包或随应用重复复制。宿主通过适配器连接已有数据目录；升级共享模块时只替换代码，不重建人物库。

内部软件统一使用 `internal-shared`：所有内部软件连接同一个私人共享人物库，从任意内部软件新增、编辑或删除人物，都会作用于同一套长期人物档案。

对外分发的软件必须使用 `external-isolated`：只复用人物库代码、功能、交互和 UI，不能读取私人共享人物库；首次打开为空库，最终用户新增的人物只进入该用户自己的本地隔离目录。

共享模块默认策略是 `external-isolated`，并且永远不内置种子人物。`sanitizePeopleLibraryForDistribution()` 可在分发构建或导出配置时清空人物、真实目录和头像目录。

共享模块会保留人物对象上的未知扩展字段。宿主可以在标准字段之外维护自己的来源、文件索引或审计信息，但这些字段不属于共享模块的公开业务能力。

标准人物字段：

```js
{
  id: "稳定人物 ID",
  name: "昵称",
  gender: "female | male",
  avatar: "可显示的图片 URL 或 data URL",
  sourcePath: "可选的宿主本地文件路径",
  sourceFileName: "可选的原始文件名"
}
```

## 宿主适配契约

```js
{
  accessMode: "internal-shared | external-isolated",
  importMode: "move" | "upload",
  loadLibrary(),
  saveLibrary(library),
  importAvatars({ gender, files }),
  revealLibrary()
}
```

- `loadLibrary()` 返回 `{ people, directory, avatarDirectories, ...extensions }`。
- `saveLibrary()` 必须保存人物资料，同时保留宿主需要的扩展数据。
- `importAvatars()` 在桌面宿主中可以移动文件，在浏览器宿主中可以上传或保存文件内容。
- `revealLibrary()` 由宿主决定如何打开 Finder、资源管理器或应用内目录。
- `accessMode` 是强制字段。内部工具声明 `internal-shared`；任何分发产品声明 `external-isolated`。

删除人物时，宿主通过 `usePeopleLibrary({ onDeletePerson })` 清理自己产品里的引用；共享模块不会认识朋友圈、聊天或其他业务文档。

## React 入口

```jsx
import {
  PeopleLibraryDialog,
  PeopleLibraryPicker,
  usePeopleLibrary,
} from "@gravity/people-library";
```

样式由 `PeopleLibrary.jsx` 自动引入，所有 class 均使用 `gravity-people-library-` 前缀，避免污染宿主界面。
