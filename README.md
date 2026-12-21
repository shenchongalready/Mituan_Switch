<div align="center">

# Mituan Switch

### Claude Code、Claude Desktop、Codex、Gemini、Antigravity、Grok Build、ZCode、Qoder CLI、DeepSeek Harness、MiniMax Code、Kimi Code、WorkBuddy、OpenCode

**登录米团账号后，自动为已安装的 AI 工具配置可用号池，集中管理模型切换和用量。**

[![版本](https://img.shields.io/badge/version-1.0.0-blue)](https://github.com/shenchongalready/Mituan_Switch/releases)
[![平台](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey)](https://github.com/shenchongalready/Mituan_Switch/releases)
[![Tauri 2](https://img.shields.io/badge/Tauri-2-orange)](https://github.com/shenchongalready/Mituan_Switch/tree/main/src-tauri)
[![下载量](https://img.shields.io/github/downloads/shenchongalready/Mituan_Switch/total)](https://github.com/shenchongalready/Mituan_Switch/releases)

### [米团网页端](https://token.ai6xer.cc) · [使用文档](https://docs.ai6xer.cc)

**[下载安装](#下载安装) · [快速开始](#快速开始) · [功能特性](#功能特性) · [常见问题](#常见问题)**

</div>

Mituan Switch 基于 [CC Switch](https://github.com/farion1231/cc-switch) 二次开发。感谢原作者 Jason Young 和所有贡献者。我们保留了工具配置、切换和本地路由能力，加入米团账号、号池卡片同步、米团账本和雷达。**使用本应用需要米团账号。**

## 为什么选择 Mituan Switch？

同一个号池，在不同工具里要填的地址、接口格式和模型名可能都不同。Mituan Switch 根据账号权限和本机安装情况，为每款工具生成对应的供应商卡片。卡片上能看到号池、默认模型和适用模式。

- **第一次接入有结果可查**。登录后能看到哪些工具已经启用、哪些需要手动选择以及跳过的原因。
- **换模型和换号池分开操作**。平时可以直连。需要转换接口时开启路由，想在同一份模型列表中选用不同号池时开启聚合。
- **配置变动后可一次同步**。号池模型或设备令牌有变化时，点「同步全部卡片」，保留当前卡片和接入模式。
- **用量有两种看法**。在本机统计里找出哪款工具用了多少 Token，在米团账本里核对实际扣费。

## 界面预览

<table>
<tr>
<td align="center" width="50%"><img src="assets/mituan/login.png" alt="使用米团账号登录" width="400"><br>登录</td>
<td align="center" width="50%"><img src="assets/mituan/account.png" alt="查看可用号池并同步全部卡片" width="400"><br>米团账号</td>
</tr>
<tr>
<td align="center"><img src="assets/mituan/tool-cards.png" alt="Codex 工具页中的号池卡片和模式选择" width="400"><br>工具卡片</td>
<td align="center"><img src="assets/mituan/radar.png" alt="雷达中的模型评测、速度和重置预告" width="400"><br>雷达</td>
</tr>
<tr>
<td align="center"><img src="assets/mituan/usage-stats.png" alt="本机用量趋势与请求日志" width="400"><br>用量统计</td>
<td align="center"><img src="assets/mituan/session-reader.png" alt="按轮次查看会话与工具调用" width="400"><br>会话阅读</td>
</tr>
</table>

截图均使用演示数据。实际号池、模型和额度以登录后的账号页为准。

## 下载安装

无法访问 GitHub 时，可以从米团文档站直接下载 Mituan Switch **v1.0.0**。

- [macOS 通用版（DMG）](https://docs.ai6xer.cc/codex/mituan-switch/v1.0.0/Mituan-Switch-v1.0.0-macOS-universal.dmg)
- [Windows x64（MSI）](https://docs.ai6xer.cc/codex/mituan-switch/v1.0.0/Mituan-Switch-v1.0.0-Windows-x64.msi)

也可以前往 [GitHub Releases](https://github.com/shenchongalready/Mituan_Switch/releases)，选择标有 **Latest** 的版本。

### 系统要求

- **macOS** 12 及以上，支持 Apple 芯片与 Intel 处理器。
- **Windows** 10 及以上，x64。

### Windows 用户

下载名称含 `Windows-x64` 的 `.msi`，双击运行安装向导。Windows 安装包没有代码签名，系统会提示「未知发布者」。请先确认文件来自上面的发布页。

### macOS 用户

macOS 版本已通过 Apple 签名和公证。

下载通用版 `.dmg`，打开磁盘映像，将 **Mituan Switch** 拖入「应用程序」，再从「应用程序」打开。更新时也请使用同一安装位置。

## 快速开始

### 第一次使用

1. **登录米团账号**。如果以前用其他工具管理配置，先备份现有配置，并停止用其他工具切换同一款应用。
2. **查看自动配置结果**。Mituan Switch 会为已安装且有权限的工具生成卡片。部分工具会自动切换，部分需要手动选卡或选模型。遇到冲突时，先按结果页提示处理。
3. **重开工具**。按结果页列出的清单重开对应工具。需要在工具内选模型的，再打开它的模型菜单，选择米团供应商下的模型。
4. **切换卡片**。从侧栏选择工具，查看卡片备注。能直连时可直接切换。标有「需要路由」的卡片，请先在工具页选择支持的模式。
5. **按需开启路由或聚合**。这两种模式都需要 Mituan Switch 在后台运行，建议在「设置 → 通用」开启开机自启。首次登录不会代你开启。
6. **以后同步卡片**。安装新工具、号池模型变化或设备令牌更新后，到「米团账号」点「同步全部卡片」。同步完成后按提示重开工具。

### 管理工具和会话

- 在「应用」查看安装情况、版本和可用的安装或升级操作。
- 在「MCP」和「Skills」选择要启用的工具，在「提示词」按工具管理常用指令。
- 在「会话」按时间或项目浏览，搜索历史对话，进入阅读页查看工具调用和改动。

## 功能特性

### 各工具支持的功能

表中列出**米团卡片**的接入方式。工具本身能使用的其他供应商可能支持更多模式。号池需要相应的账号权限，厂商自身的登录要求仍然适用。

| 工具 | 卡片方式 | GPT 池 | MiniMax 池 | 首次接入 | MCP / Skills / 提示词 | 会话 |
| --- | --- | --- | --- | --- | :---: | :---: |
| Claude Code | 切换 | 直连、路由、聚合 | 直连、路由、聚合 | 优先 MiniMax，没有时选 GPT | ✓ | ✓ |
| Claude Desktop | 切换 | 路由、聚合 | 路由、聚合 | 手动开路由或聚合，重开后选模型别名 | — | — |
| Codex | 切换 | 直连、路由、聚合 | 路由、聚合 | 有 GPT 时自动直连 | ✓ | ✓ |
| Gemini | 切换 | 直连 | 暂不支持 | 手动切到 GPT 卡片 | ✓ | ✓ |
| Antigravity | 切换 | 直连 | 直连 | 手动切卡，重开后选模型 | ✓ | ✓ |
| Grok Build | 切换 | 直连 | 路由 | 有 GPT 时自动直连 | ✓ | ✓ |
| ZCode | 共存 | 直连 | 直连 | 登录厂商账号后选模型 | ✓ | ✓ |
| Qoder CLI | 共存 | 直连 | 直连 | 登录厂商账号后选模型 | ✓ | ✓ |
| DeepSeek Harness | 共存 | 直连 | 直连 | 在工具内选供应商和模型 | ✓ | ✓ |
| MiniMax Code | 共存 | 直连 | 直连 | 在工具内选模型 | ✓ | ✓ |
| Kimi Code | 共存 | 直连 | 直连 | 在工具内选模型 | ✓ | ✓ |
| WorkBuddy | 共存 | 直连 | 直连 | 登录厂商账号后选模型 | ✓ | ✓ |
| OpenCode | 共存 | 直连 | 直连 | 在工具内选模型 | ✓ | ✓ |

- **切换**类工具通过卡片选择当前供应商。自动切换仅在原配置可恢复且没有模式冲突时进行。需要手动接入时，生成卡片不会替你切走现有配置。
- **共存**类工具允许多个供应商一起保存在工具配置中。添加卡片后，仍需在工具里选用对应模型。
- **✓** 表示有独立入口。Claude Desktop 没有单独的 MCP、Skills、提示词和会话来源。Claude Desktop 与 Antigravity 桌面版的实际对话兼容性仍待验证。

### 米团账号与号池

- 「米团账号」列出可用号池、模型和额度。「启用默认配置」可以补做首次跳过的切换，会重新检查当前配置。
- 「同步全部卡片」逐个处理工具。正在使用的卡片有变化时会尝试一并更新工具配置。遇到本地改动或暂时无法安全更新的情况，结果页会说明原因。
- 「雷达」提供模型评测、响应速度、推理档位和重置预告。评测和预告来自社区，重置概率仅供参考。

### 供应商管理

从工具页切换供应商、添加自定义供应商或查看卡片备注。米团卡片由账号管理，不能直接编辑。若需要独立配置，请另加自己的供应商。在「设置 → 通用」开启「显示项目切换」后，支持项目的工具页会出现项目入口。

### 本地路由与故障转移

本地路由把工具请求转发到选中的供应商，并按需转换接口格式。「设置 → 本地路由」中可查看相关配置。**请保留本机监听地址 `127.0.0.1`，不要改成 `0.0.0.0`。**

在支持故障转移的工具上开启此功能后，当前供应商不可用时可尝试队列中的其他供应商。**如果队列跨号池，重试可能切换模型并消耗另一个池的额度。**

### 聚合模式

为支持聚合的工具选定默认卡片，再追加其他卡片的模型。以 Codex 为例，重开后在 `/model` 里选择模型。带 `ccs-` 前缀的是追加卡片的模型，可能来自另一个池。Claude Desktop 使用模型别名。

### MCP、提示词与 Skills

通过侧栏管理 MCP 服务和 Skills，选择同步到哪些工具。提示词按工具分别维护。支持插件的工具还可从「插件」页管理扩展。

### 用量统计与米团账本

「本机统计」可按时间、工具、供应商或模型查看用量和请求日志。其中「按官方标价估算」取决于本地价格与倍率。核对号池实际消费请看「米团账本」。

### 会话管理

查看支持的工具留在本机的会话，按项目或时间筛选，展开执行步骤、工具调用和文件改动。能否继续原会话取决于工具和记录是否完整。

### 系统与更新

在设置里可以调整主题、界面语言和启动方式，在「设置 → 数据」查看本地备份。在「米团账号」或「设置 → 关于」打开「近期更新」可查看版本公告。安装版默认自动下载更新，安装前会请你确认。

## 常见问题

<details>
<summary><strong>没有米团账号能用吗？</strong></summary>

需要先登录米团账号。个别工具还会要求登录厂商账号，米团账号不能替代这一步。
</details>

<details>
<summary><strong>可以和 CC Switch 同时安装吗？</strong></summary>

可以。两款应用使用独立的数据目录，但会操作同一套工具配置。请只用其中一个管理同一款工具，避免互相覆盖。使用本地路由时也要留意端口占用。
</details>

<details>
<summary><strong>切换后是否要重启工具？Codex 看不到聚合模型怎么办？</strong></summary>

先保存当前工作，按提示完整退出并重开对应工具。Codex 桌面版只关闭窗口可能仍在后台运行。若模型列表没有更新，确认已经在聚合页添加模型，并检查是否仍有旧会话在运行。
</details>

<details>
<summary><strong>能切回自己的配置吗？</strong></summary>

可以在工具页选择原来的卡片。切换前建议备份。工具在运行期间也可能写入设置，切回后仍可能保留这些内容。当前正在使用的卡片若无法删除，请先切换到其他卡片。
</details>

<details>
<summary><strong>开路由后，工具里的地址为什么变成了 127.0.0.1？</strong></summary>

这是本机转发地址。要完全退出 Mituan Switch，请先把使用路由或聚合的工具切回可直连的卡片并重开工具。
</details>

<details>
<summary><strong>数据保存在什么地方？</strong></summary>

默认保存在 `~/.mituan-switch`。首次启动会把支持的工具已有配置导入本机数据库，其中可能包含密钥。备份与导出文件也可能保留明文密钥，请勿公开分享。
</details>

<details>
<summary><strong>退出米团账号后，卡片和设备令牌怎么处理？</strong></summary>

在「米团账号」点击「退出米团账号」。正常退出会移除本账号生成的米团卡片、恢复原配置，并默认停用本机设备令牌。若遇到冲突或远端未确认停用，请按提示处理。单纯退出应用不会退出账号。
</details>

<details>
<summary><strong>怎么检查和安装更新？</strong></summary>

到「设置 → 关于」点击「检查更新」。可以在这里切换「自动下载更新」，也可以打开「更新日志」查看对应版本的发布说明。安装前先等正在转发的请求完成。自动安装失败时，可从本仓库的发布页手动下载安装包。
</details>

<details>
<summary><strong>Windows 提示未知发布者怎么办？</strong></summary>

当前 MSI 没有代码签名。请从本仓库的发布页核对来源、版本和文件名。无法确认来源时请停止安装，无需关闭系统防护。
</details>

## 参与贡献

欢迎在 [Issues](https://github.com/shenchongalready/Mituan_Switch/issues) 反馈米团登录、号池、同步或雷达的问题。请附上系统版本、应用版本和复现步骤，提交前移除个人信息与密钥。与米团无关、在原版也能复现的通用问题，建议提交到 [CC Switch 上游](https://github.com/farion1231/cc-switch/issues)。

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=shenchongalready/Mituan_Switch&type=Date)](https://www.star-history.com/#shenchongalready/Mituan_Switch&Date)

## 许可

沿用 [MIT 许可](LICENSE)。原项目版权归 Jason Young，Mituan Switch 修改部分版权归 ai6xer。
