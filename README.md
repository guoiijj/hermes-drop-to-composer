# hermes-drop-to-composer

Hermes 桌面端插件：**把文件拖到窗口任意位置，直接落进输入框。**

从资源管理器 / Finder 拖一个（或多个）文件到 Hermes 窗口 —— 拖到侧边栏、标题栏、预览面板都算数，不用精确对准那个小输入框。松手后文件名以 `@file:` / `@folder:` 芯片出现在当前输入框里，你可以接着打字再发送。

```
拖文件 ──▶ 顶部提示「松开即可把 1 个文件加入输入框」 ──▶ 输入框里出现文件芯片
```

## 功能

- **整窗都是投放区**：不再要求精准拖到输入框上
- 多文件一次拖入
- 文件夹 → `@folder:`（模型会拿到目录列表）
- 从浏览器拖链接 → `@url:`（会抓取网页内容）
- 拖动过程有顶部提示条，文案跟随应用语言（英 / 简 / 繁）
- 落进来的引用和官方粘贴生成的芯片完全一致

## 安装

1. Hermes 桌面端 → **设置 → 插件 → 打开插件文件夹**
   （Windows 默认 `%LOCALAPPDATA%\hermes\desktop-plugins\`，macOS/Linux 是 `~/.hermes/desktop-plugins/`）
2. 新建文件夹 `drop-to-composer`，把本仓库的 `plugin.js` 放进去：

```
desktop-plugins/
└── drop-to-composer/
    └── plugin.js
```

3. 回应用里按 `Ctrl/⌘ + K` → **Reload desktop plugins**；或者直接重启 Hermes。

插件目录会被实时监听，之后改 `plugin.js` 存盘即热重载。

## 一个必须知道的坑：Windows 上别用管理员身份运行 Hermes

Windows 的 UIPI 会拦截「非管理员进程（资源管理器）→ 管理员窗口」的拖放：拖动时光标变成 🚫，窗口收不到任何 `dragover` / `drop`，任何插件都救不了。

检查 Hermes.exe 是否被打了 `RUNASADMIN` 兼容性标记：

```bat
reg query "HKCU\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers" | findstr /i hermes
```

看到 `~ RUNASADMIN` 就删掉再重启 Hermes：

```bat
reg delete "HKCU\Software\Microsoft\Windows NT\CurrentVersion\AppCompatFlags\Layers" /v "<Hermes.exe 完整路径>" /f
```

## 实现要点

- 在 `window` **捕获阶段**监听 `dragenter` / `dragover` / `dragleave` / `drop`，对「文件」类拖拽 `preventDefault()` + `stopPropagation()`，整次拖拽由插件接管 —— 一次拖拽只产生一份结果，也不会和应用自带的拖放浮层打架
- 应用内部的拖拽（项目树、行号）走 `application/x-hermes-paths`，不是 `Files`，插件直接放行，照旧交给核心
- 路径来自 `window.hermesDesktop.getPathForFile(file)`（新版 Electron 必须走 `webUtils`，老的 `file.path` 已移除）
- `dataTransfer` 和 `webkitGetAsEntry()` 在事件结束后失效，所以路径、目录标记都在第一个 `await` 之前同步读出来
- 插入走 `host.composer.insertText()`（芯片由核心的草稿渲染路径生成）；SDK 通道不可用时兜底用 DOM 插入
- 引用值的引号规则与核心 `formatRefValue` 保持一致（含空格 / 括号 / 引号时用反引号包裹），否则芯片解析不出来
- 不写死任何颜色，全部用应用的主题变量（`--ui-*`）

## 已知限制

- **只适合本地网关**：`@file:` 带的是本机绝对路径，远程网关读不到；图片同理，不会走应用的上传管线（进输入框的是文件引用，模型需要时用视觉工具读）
- 拖拽要求源进程和 Hermes 处于同一权限级别（见上）

## English

A Hermes desktop plugin: drop files anywhere on the app window and they land in the composer as `@file:` / `@folder:` chips (the same chips the built-in drop produces). It claims all OS file drags at the window capture phase and defers in-app drags (`application/x-hermes-paths`) to core. Works with multiple files, folders and browser link drags (`@url:`).

Install: copy `plugin.js` into `<hermes home>/desktop-plugins/drop-to-composer/`, then run **Reload desktop plugins** from the command palette.

On Windows, Hermes must **not** run elevated — UIPI blocks drag-and-drop from Explorer into an elevated window (the cursor turns into 🚫 and no `dragover` reaches the page).

## License

MIT
