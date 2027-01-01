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
| 🪟 **Windows 64 位** | [SJTU.Canvas.Helper_3.0.16_x64_en-US.msi](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.16/SJTU.Canvas.Helper_3.0.16_x64_en-US.msi) | 首选，支持自动更新 |
| 🪟 **Windows 32 位** | [SJTU.Canvas.Helper_3.0.16_x86_en-US.msi](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.16/SJTU.Canvas.Helper_3.0.16_x86_en-US.msi) | 仅限老旧 32 位电脑 |
| 🍎 **macOS Apple Silicon** | [SJTU.Canvas.Helper_3.0.16_aarch64.dmg](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.16/SJTU.Canvas.Helper_3.0.16_aarch64.dmg) | M 系列芯片 |
| 🍎 **macOS Intel** | [SJTU.Canvas.Helper_x64.app.tar.gz](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.16/SJTU.Canvas.Helper_x64.app.tar.gz) | Intel 芯片 |
| 🐧 **Linux Debian/Ubuntu** | [SJTU.Canvas.Helper_3.0.16_amd64.deb](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.16/SJTU.Canvas.Helper_3.0.16_amd64.deb) | `dpkg` 安装 |
| 🐧 **Linux RedHat/Fedora** | [SJTU.Canvas.Helper-3.0.16-1.x86_64.rpm](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.16/SJTU.Canvas.Helper-3.0.16-1.x86_64.rpm) | `rpm` 安装 |
| 🐧 **Linux 通用** | [SJTU.Canvas.Helper_3.0.16_amd64.AppImage](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases/download/app-v3.0.16/SJTU.Canvas.Helper_3.0.16_amd64.AppImage) | 赋予权限后直接运行 |

1. 前往 [Release](https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/releases) 页面下载并安装一次即可，后续主版本更新将自动拉取，无需重复下载

2. **Windows 系统**：
   - 推荐下载 `.msi` 安装包，支持自动更新功能
   - 也可选择免安装便携版：`SJTU.Canvas.Helper_3.0.16_x64_portable.zip`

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

支持 OpenCode V1/V2、Codex CLI、Grok Build、Claude Code CLI 和 DeepSeek Harness（`dsh`）。安装所需的 CLI 或适配器并完成其登录或模型配置，确保应用能通过 `PATH` 找到命令，然后在 **系统设置 → AI 与模型 → 外部 Agent** 启用并保存。

Claude Code CLI 需安装 ACP 适配器（`npm install -g @agentclientprotocol/claude-agent-acp`）。在应用启动环境中配置 `ANTHROPIC_API_KEY`，或为兼容的 HTTPS API 配置 `ANTHROPIC_BASE_URL` 和 `ANTHROPIC_AUTH_TOKEN`。[Claude ACP 适配器](https://github.com/agentclientprotocol/claude-agent-acp)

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
      <td align="center" valign="top" width="14.28%"><a href="https://github.com/slx202"><img src="https://avatars.githubusercontent.com/u/214492298?v=4&size=100" width="100px" height="100px" alt="Linxiang Su"/><br /><sub><b>Linxiang Su</b></sub></a><br /><a href="https://github.com/Okabe-Rintarou-0/SJTU-Canvas-Helper/commits?author=slx202" title="Code">💻</a></td>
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

### 订阅 Canvas 日历

在 **日程管理 → 订阅到外部日历** 复制私密订阅链接，在外部日历中粘贴并确认。如果未能获取链接，请在浏览器中确认登录的是同一账号，再到 Canvas 日历侧栏查看「Calendar Feed」。

- **Apple 日历（Mac）** 选择「文件 → 新建日历订阅」，设置自动刷新频率。
- **Outlook 网页版** 选择「添加日历 → 从 Web 订阅」。
- **Google 日历网页版** 在「其他日历」旁点击「+ → 通过网址添加」。

订阅后由日历客户端定期读取 [Canvas 官方订阅源](https://community.instructure.com/en/instructure/kb/articles/662804-how-do-i-view-the-calendar-ical-feed-to-import-and-subscribe-to-an-external-calendar)，无需保持小帮手运行。导入下载的 `.ics` 文件只会复制一次。链接可用于查看个人日程，请勿分享、截图或粘贴到公开的 Issue。

订阅范围由 Canvas 决定。仅设关闭时间的作业、只在大纲正文或附件里写明的日期可能不会显示。小帮手不会将额外登录获取的个人课表和考试安排添加到订阅源。部分事项会显示为全天，更新可能延迟一天以上，重要截止时间请核对 Canvas。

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
