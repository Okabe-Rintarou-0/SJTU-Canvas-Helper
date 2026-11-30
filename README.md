<div align="center">
  <img src="images/logo.png" width="300px"/>
  <h1>SJTU Canvas Helper</h1>
  <p><b>还在为下载学生上传的大量压缩包而苦恼吗？</b></p>
</div>

SJTU Canvas 小帮手基于 [Tauri](https://tauri.app/) 开发，助您更便捷地使用交大 Canvas。
参与讨论：[水源社区](https://shuiyuan.sjtu.edu.cn/t/topic/245275)，[官网](https://okabe-rintarou-0.github.io/SJTU-Canvas-Helper/)。


<div align="center">
  <img align="center" src="https://img.shields.io/badge/rust-1.75-blue" alt="">
  <img align="center" src="https://img.shields.io/github/stars/Okabe-Rintarou-0/SJTU-Canvas-Helper" /> 
  <img align="center" src="https://img.shields.io/github/v/release/Okabe-Rintarou-0/SJTU-Canvas-Helper?include_prereleases" /> 
  <img align="center" src="https://img.shields.io/github/downloads/Okabe-Rintarou-0/SJTU-Canvas-Helper/total" />
</div>

## 安装指南

| 操作系统类型 | 推荐下载（点击直接下载最新版） | 说明 |
| :--- | :--- | :--- |
| 🪟 **Windows 64 位** | [SJTU.Canvas.Helper_3.0.14_x64_en-US.msi](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.14/SJTU.Canvas.Helper_3.0.14_x64_en-US.msi) | 首选，支持自动更新 |
| 🪟 **Windows 32 位** | [SJTU.Canvas.Helper_3.0.14_x86_en-US.msi](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.14/SJTU.Canvas.Helper_3.0.14_x86_en-US.msi) | 仅限老旧 32 位电脑 |
| 🍎 **macOS Apple Silicon** | [SJTU.Canvas.Helper_3.0.14_aarch64.dmg](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.14/SJTU.Canvas.Helper_3.0.14_aarch64.dmg) | M 系列芯片 |
| 🍎 **macOS Intel** | [SJTU.Canvas.Helper_x64.app.tar.gz](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.14/SJTU.Canvas.Helper_x64.app.tar.gz) | Intel 芯片 |
| 🐧 **Linux Debian/Ubuntu** | [SJTU.Canvas.Helper_3.0.14_amd64.deb](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.14/SJTU.Canvas.Helper_3.0.14_amd64.deb) | `dpkg` 安装 |
| 🐧 **Linux RedHat/Fedora** | [SJTU.Canvas.Helper-3.0.14-1.x86_64.rpm](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.14/SJTU.Canvas.Helper-3.0.14-1.x86_64.rpm) | `rpm` 安装 |
| 🐧 **Linux 通用** | [SJTU.Canvas.Helper_3.0.14_amd64.AppImage](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.14/SJTU.Canvas.Helper_3.0.14_amd64.AppImage) | 赋予权限后直接运行 |

1. 前往 [Release](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases) 页面下载并安装一次即可，后续主版本更新将自动拉取，无需重复下载

2. **Windows 系统**：
   - 推荐下载 `.msi` 安装包，支持自动更新功能
   - 也可选择免安装便携版：`SJTU.Canvas.Helper_3.0.14_x64_portable.zip`

3. **MacOS 系统**：
   - 下载对应版本安装包 
   - 或打开终端（terminal）运行 `bash script/install_mac.sh` 自动下载安装（自动识别 Intel / Apple Silicon 芯片）
   - 若遇到打不开的问题，可参考 [在 Mac 上安全地打开 App](https://support.apple.com/zh-cn/102445)
   - 若显示已损坏，尝试执行以下命令：
     ```shell
     cd /Applications 
     sudo xattr -r -d com.apple.quarantine /Applications/SJTU\ Canvas\ Helper.app
     ```

4. **Arch Linux 系统**：
   通过 [yay](https://github.com/Jguer/yay) 从 AUR 安装：
   ```bash
   yay -S sjtu-canvas-helper
   ```

### 首次配置

安装完成后，前往 **系统设置 → 账号与连接**，选择账号类型，点击 **获取 Canvas Token** 查看创建步骤并打开对应的 Canvas 页面。将生成的 Token 填回输入框，设置下载保存目录，可点击 **测试 Canvas Token** 确认连接，完成后点击 **保存全部设置**。视频等功能所需的额外扫码登录也在此分类完成。

主题和主色调位于 **界面偏好**，模型服务与课堂总结配置位于 **AI 与模型**，MCP、Debug 和实验性功能位于 **高级与实验**。切换分类会保留当前修改，**保存全部设置** 会保存各分类的修改。

![系统设置中的账号与连接分类](./images/settings.png)

### Agents 外部接入

文件和课堂的 AI 总结会打开 Agents 会话，使用内置 Canvas Agent。会话列表按课程分组，点击课程名可展开或折叠。在文件管理和视频中心，可以将文件、课堂小节或整堂课拖到 Agents 侧栏，为新会话或已有会话添加引用。

首次设置时可选择要启用的外部 Agent，也可稍后前往 **系统设置 → AI 与模型 → 外部 Agent** 修改。应用会查找本机命令，启用时检查连接协议。请先安装对应 CLI，再配置模型与凭据。

| Agent | 本机启动命令 | 安装或登录说明 |
| :--- | :--- | :--- |
| OpenCode V1 / V2 | `opencode acp` | [OpenCode ACP](https://opencode.ai/docs/cli/acp/) |
| Codex CLI | `codex app-server` | [Codex CLI](https://developers.openai.com/codex/cli) |
| Pi | `openma-pi-acp` | [Pi ACP 适配器](https://github.com/openma-ai/pi-acp) |
| Grok Build | `grok agent stdio` | [Grok Build ACP](https://docs.x.ai/build/cli/headless-scripting#ACP) |
| Claude Agent | `claude-agent-acp` | [Claude Agent ACP 适配器](https://github.com/agentclientprotocol/claude-agent-acp) |

**Claude Agent** 通过本机安装的 ACP 适配器运行。安装 `npm install -g @agentclientprotocol/claude-agent-acp` 会带入 Claude Agent SDK，也可使用适配器项目提供的独立发行包。本接入仅使用 API 凭据。使用 Claude Console 时，在启动本应用的环境中设置 `ANTHROPIC_API_KEY`。使用兼容的 HTTPS API 时，设置 `ANTHROPIC_BASE_URL` 与其 `ANTHROPIC_AUTH_TOKEN`。DeepSeek 的地址为 `https://api.deepseek.com/anthropic`，可按其说明将模型和默认模型别名配置为 `deepseek-flash`，然后从同一环境启动应用。[Anthropic 凭据条款](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use) · [DeepSeek 接入说明](https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/)

**Pi** 通过 `@openma/pi-acp` 接入，安装适配器时 npm 会安装它依赖的 Pi SDK。需要在终端独立使用 Pi 或通过 `pi` 的 `/login` 登录时，可另装 `@earendil-works/pi-coding-agent` CLI。使用 DeepSeek 时设置 `DEEPSEEK_API_KEY`，然后在 Pi 或 Agents 页面上 Pi 的模型菜单中选择 DeepSeek 模型。Pi 的原生工具由 Pi 自行执行。若要关闭文件和命令行等内置工具，可在 Pi 的 `settings.json` 中设置 `"defaultTools": []`，Canvas MCP 仍可使用。[Pi 的模型凭据说明](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/providers.md) · [Pi 的工具设置](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/settings.md#tools)

若通过 npm 的自定义安装前缀安装 CLI，请把命令所在目录加入启动应用的环境的 `PATH`。Windows 上可在 PowerShell 中设置 `$env:Path = '<安装目录>;' + $env:Path` 后，从同一终端启动应用。

SJTU Canvas Helper 沿用本机 OpenCode 的模型登录和会话数据库。应用按账号划分 OpenCode 的工作目录，并在应用内启动时接入 Canvas MCP。旧独立数据库中的会话仍可在应用内查看已保存的消息，继续对话时请新建会话。[OpenCode 登录与存储说明](https://opencode.ai/docs/cli/providers#storage)

## 致谢

感谢以下用户为本仓库做出的贡献：

<!-- ALL-CONTRIBUTORS-LIST:START - Do not remove or modify this section -->
<!-- prettier-ignore-start -->
<!-- markdownlint-disable -->
<table>
  <tbody>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/xeonliu"><img src="https://avatars.githubusercontent.com/u/62530004?v=4&size=100" width="100px" height="100px" alt="xeonliu"/><br /><sub><b>xeonliu</b></sub></a><br /><a href="https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/commits?author=xeonliu" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/creeper12356"><img src="https://avatars.githubusercontent.com/u/138413915?v=4&size=100" width="100px" height="100px" alt="creeper12356"/><br /><sub><b>creeper12356</b></sub></a><br /><a href="https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/commits?author=creeper12356" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/pangbo13"><img src="https://avatars.githubusercontent.com/u/51732678?v=4&size=100" width="100px" height="100px" alt="PangBo"/><br /><sub><b>PangBo</b></sub></a><br /><a href="https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/commits?author=pangbo13" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/wytili"><img src="https://avatars.githubusercontent.com/u/61528682?v=4&size=100" width="100px" height="100px" alt="Yiting Wang"/><br /><sub><b>Yiting Wang</b></sub></a><br /><a href="https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/commits?author=wytili" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="http://blog.a-stable.com"><img src="https://avatars.githubusercontent.com/u/66514911?v=4&size=100" width="100px" height="100px" alt="Yuxuan Sun"/><br /><sub><b>Yuxuan Sun</b></sub></a><br /><a href="https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/commits?author=definfo" title="Code">💻</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/yingyx"><img src="https://avatars.githubusercontent.com/u/191231288?v=4&size=100" width="100px" height="100px" alt="Yuxuan Ying"/><br /><sub><b>Yuxuan Ying</b></sub></a><br /><a href="https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/commits?author=yingyx" title="Code">💻</a> <a href="#maintenance-yingyx" title="Maintenance">🚧</a></td>
      <td align="center" valign="top" width="14.28%"><a href="https://young-lord.github.io"><img src="https://avatars.githubusercontent.com/u/51789698?v=4&size=100" width="100px" height="100px" alt="LY"/><br /><sub><b>LY</b></sub></a><br /><a href="https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/commits?author=young-lord" title="Code">💻</a></td>
    </tr>
    <tr>
      <td align="center" valign="top" width="14.28%"><a href="http://arietids.net"><img src="https://avatars.githubusercontent.com/u/69024461?v=4&size=100" width="100px" height="100px" alt="Arietids"/><br /><sub><b>Arietids</b></sub></a><br /><a href="https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/commits?author=arietidsz" title="Code">💻</a></td>
    </tr>
  </tbody>
</table>

<!-- markdownlint-restore -->
<!-- prettier-ignore-end -->

<!-- ALL-CONTRIBUTORS-LIST:END -->

## Main Features
+ [x] 文件下载 / 预览(免下载) / PDF & PPTX 混合合并(免下载)
+ [x] 一键上传[交大云盘（新）](https://pan.sjtu.edu.cn/)
+ [x] DDL 日历 
+ [x] 人员名单导出
+ [x] 查看/提交作业
+ [x] 批改作业/修改作业 DDL
+ [x] 支持密院和本部 canvas 系统
+ [x] 视频下载/播放/字幕下载/截图抓取合成PDF
+ [x] 多 API Key 管理：支持添加多个 LLM 服务商 Key，自动识别提供商并拉取可用模型列表
+ [x] MCP Server：将 Canvas 数据能力通过标准 MCP 协议开放给 AI 客户端
+ [x] 自动更新 

### 文件下载/预览

采用类似 macOS Quick Look 的预览体验：
- 按下空格打开预览
- 再次按下空格关闭预览

https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/assets/58595459/7f05cabc-7bf9-4f58-91ea-f3efed151733

**支持预览主流压缩文件（7z, zip, rar...）**

![](./images/file.png)

#### 支持的文件预览格式

| 文件类型 | 格式                                                 | 支持状态 |
| -------- | ---------------------------------------------------- | -------- |
| 文档     | PDF                                                  | ✅        |
| 文档     | DOCX                                                 | ✅        |
| 文档     | Markdown                                             | ✅        |
| 表格     | XLSX                                                 | ✅        |
| 代码     | 多种编程语言代码（见说明）                           | ✅        |
| 图片     | PNG, JPG, JPEG, BMP, GIF, TIFF, SVG, ICO, WEBP, AVIF | ✅        |
| 笔记本   | IPYNB (Jupyter Notebook)                             | ✅        |
| 压缩包   | ZIP, RAR, 7Z 等主流格式                              | ✅        |

**代码文件支持说明：** 支持多种编程语言代码预览，包括但不限于：C/C++, Java, Python, JavaScript, TypeScript, Go, Rust, PHP, Ruby, Swift, Kotlin 等。详细支持列表请参考 [highlight.js 支持的语言](https://github.com/highlightjs/highlight.js/blob/main/SUPPORTED_LANGUAGES.md)。

### 文件一键上传交大云盘

![](./images/jbox.png)

### 课程录屏播放/下载

![](./images/video.png)

### 查看课程作业

![](./images/assignment.png)

### 学生提交作业查看/批改/修改 DDL
  
输入合法的分数，然后按下回车；如果想撤回分数，则清空输入框，再次按下回车。

![](./images/submission.png)

## 开发指南

![](images/arch.png)

配合 AI 理解项目框架：https://deepwiki.com/Okabe-Rintarou-0/SJTU-Canvas-Helper

### 开发环境搭建

1. 安装 [Rust](https://www.rust-lang.org/tools/install) 开发环境
   - Rust 快速学习资源：[Rust语言圣经(Rust Course)](https://course.rs/about-book.html)

2. 安装 [NodeJS](https://nodejs.org/en/download/current)
   - 安装后将自动包含 `npm` 和 `yarn` 包管理器

### 启动项目

```shell
yarn tauri dev

# 如果支持 make
make dev
```

### 调试说明

Tauri 基于 WebView 构建，可按以下方式打开开发者工具：
- **MacOS**: 按下 `⌘ + ⌥ + i` 打开控制台
- **Windows**: 按下 `Ctrl + Shift + i` 打开控制台

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=Okabe-Rintarou-0/SJTU-Canvas-Helper&type=Date)](https://star-history.com/#Okabe-Rintarou-0/SJTU-Canvas-Helper&Date)
