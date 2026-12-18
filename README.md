# Google Antigravity 汉化 / 反重力零改包简体中文启动器（CDP 纯源码版）

**Google Antigravity（反重力）桌面端无损中文汉化方案（Zero-patch Chinese Localization）**：让官方原版 Antigravity 在**不修改安装包（不改 `app.asar`）、不破坏官方签名、不影响后续官方自动更新、不驻留系统后台**的前提下，将主界面一键切换为简体中文。

> **快速下载**：
> - **GitHub Releases（推荐，Mac 建议下 `.tar.gz` 保留执行权限，Win 下 `.zip`）**：[Releases 下载页](https://github.com/jackgao008-code/antigravity-zh-cdp/releases/latest)
> - **国内网盘直连（夸克网盘，免提取码、Mac/Win 通用单文件包）**：https://pan.quark.cn/s/542a04baad0c

---

## 目录一览（傻瓜式入口）

```text
antigravity-zh-cdp/
├── 点我启动中文版-Mac.command      # 苹果电脑唯一入口（生成图标 + 启动一步到位）
├── 点我启动中文版-Windows.bat      # Windows 唯一入口（生成图标 + 启动一步到位）
├── 使用说明.txt                    # 面向普通用户的纯文本操作指南
├── README.md
├── LICENSE
├── THIRD_PARTY_LICENSES.md
└── core/                           # 内部注入脚本、DOM 引擎、词库与测试
```

---

## 核心特性

- **点一次就够，以后不用再管下载目录**
  - **macOS**：双击 `点我启动中文版-Mac.command`，自动在「应用程序」生成自包含的 **`Antigravity 中文版.app`**（复用原版图标、本机生成无网络隔离标记、无黑框）并立刻启动中文版；之后直接从「应用程序」或 Dock 点击即可，原文件夹放着或删掉都不影响。
  - **Windows**：双击 `点我启动中文版-Windows.bat`，自动在桌面和开始菜单生成自包含的 **`Antigravity 中文版` 快捷方式**并立刻启动中文版；之后直接双击桌面图标即可。
- **零安装环境（开箱即用）**
  - **Windows**：直接使用系统自带 PowerShell 5.1 原生 WebSocket 客户端，**无需安装 Node.js 或 Python**。
  - **macOS**：优先使用本机 Node.js（兼容 v14~v22+）；若未装 Node，自动切换到系统自带 Perl 引擎，同样**无需额外装环境**。
- **完全原生，零影响更新与测试**
  - 不修改官方 `app.asar` 或安装包内任何文件，保留原厂数字签名与完整性校验，官方推送升级后直接正常更新。
  - 想用回 100% 纯净原版时，直接点系统原本的 `Antigravity` 图标打开即可。
- **严格隔离保护，绝不误伤内容**
  - 仅挂载带有官方宿主标识（`window.electronNative && window.nativeStorage`）的 Antigravity 主界面窗口，**绝不触碰内置浏览器里的外部网页或本地开发预览服务器**。
  - 自动跳过代码编辑器（Monaco）、终端（xterm）、`<pre>/<code>`、输入框、AI 回复 Markdown 正文与思考链，只翻译界面按钮、侧边栏、设置项与弹窗文案。

---

## 兼容版本说明

| 项目 | 兼容范围 | 说明 |
| :--- | :--- | :--- |
| **Antigravity 版本** | **Antigravity Desktop App 2.0 及以上**（特别是 `2.33.0+` 及当前已实测适配的 `2.41.x`） | 仅适用于官方独立桌面端；**不支持**独立版 `Antigravity IDE` 或 VS Code 扩展版（VS Code 系编辑器请直接装官方中文语言包）。 |
| **macOS** | **macOS 13 (Ventura) 及以上**（Apple Silicon M 系列 & Intel 64 位） | 官方桌面端最低系统要求为 macOS 13.0。 |
| **Windows** | **Windows 10 (64位) / Windows 11**（x64 & ARM64） | 需使用系统自带 PowerShell 5.1+（Windows 10/11 均默认内置）。 |

> 注：macOS 顶部系统原生菜单栏（如 `File` / `Edit` / `View`）由系统底层菜单托管，CDP 模式无法修改这部分菜单，主窗口内 90%+ 的功能界面均可正常汉化。

---

## 使用方法

1. **退出当前正在运行的原生 Antigravity**（macOS 按 `Cmd + Q`，Windows 从托盘退出；若忘了退直接启动，也会弹窗提供“安全退出并重启”）。
2. **按你的电脑系统双击对应入口**：
   - **macOS**：双击 `点我启动中文版-Mac.command`
   - **Windows**：双击 `点我启动中文版-Windows.bat`
3. 以后每天直接从「应用程序」（Mac）或桌面图标（Windows）点击 **`Antigravity 中文版`** 即可，本仓库文件夹不用再管。

---

## 常见问题（FAQ）

### 1. macOS 下载 ZIP 解压后双击 `.command` 提示“没有权限”或“无法打开”？
在“终端”里进入本目录执行一次即可：
```bash
chmod +x 点我启动中文版-Mac.command core/cdp-injector.js core/scripts/cdp-injector.pl core/scripts/launch-mac-gui.sh
./点我启动中文版-Mac.command
```
生成好「Antigravity 中文版.app」之后，日常双击就不会再有任何权限提示。

### 2. Windows 弹出 SmartScreen 提示怎么办？
安装脚本是纯文本 `.bat` / `.ps1`，未购买商业签名证书。首次点击「更多信息」→「仍要运行」生成快捷方式后，后续日常使用桌面快捷方式不会再拦截。

### 3. Antigravity 后续自动升级后，还能用吗？
可以。升级过程完全走官方正常流程，升级后依然直接点击 **`Antigravity 中文版`** 启动即可。如果新版多了个别英文按钮，可用收集命令补录到 `core/dict.json`（需本机有 Node）：
```bash
node core/cdp-injector.js --collect
```
未翻译的界面英文会导出到 `core/untranslated.json`，按需挑出后加进 `core/dict.json` 的 `exact` 里，重新运行一次入口脚本同步即可。

### 4. 如何彻底卸载？
- **macOS**：把 `/Applications/Antigravity 中文版.app` 拖入废纸篓并删掉本目录即可。
- **Windows**：删除桌面和开始菜单里的 `Antigravity 中文版` 快捷方式，并删除 `%LOCALAPPDATA%\antigravity-zh-cdp` 目录即可。

---

## 开源许可与致谢

- 本项目代码采用 **MIT License** 开源（见 [LICENSE](./LICENSE)）。
- 本项目词库（`core/dict.json`，包含 16,277 条静态词条与 2,413 条动态模板）整合、清洗自以下 MIT 开源项目，特此致谢（完整声明见 [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md)）：
  - `antigravity-cn-community/Antigravity-Chinese-Localization`
  - `Ace2025001/antigravity-desktop-zhcn`

---

## 反馈与支持

使用过程中如遇到新版本界面出现未翻译词条、兼容性问题或改进建议，欢迎通过以下方式反馈：

- 提交 [GitHub Issue](https://github.com/jackgao008-code/antigravity-zh-cdp/issues)
- 发送邮件至：`jackgao008@gmail.com`
