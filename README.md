# Serial Port Terminal

**本拓展是一个面向嵌入式系统调试（Debug）与自动化测试的 VS Code 串口调试插件**，在同一插件内集成两种交互形态：面向命令交互的**串口终端**，与面向原始字节流的**串口助手**，两种形态都提供了 **AgentBridge** 接入能力，让 AI Agent 可以直接访问串口终端，或收发串口数据流。

- 在侧边栏管理串口设备，一键连接为**串口终端**，提供与嵌入式系统终端交互的能力；
- 以**助手连接**打开**串口助手**面板，以原始字节流收发：HEX / ASCII / 混合三种显示、文本与 HEX 发送、Modbus 组帧、发送槽、文件发送与 `.dat` 数据记录，适合二进制协议与需要逐字节核对的场景；
- **AgentBridge** 提供一键把当前串口桥接为本机 TCP 端口的能力，可以让 AI Agent 像普通用户一样直接访问设备，用户与 AI 共享同一块屏幕：AI 的每一步操作实时可见、可保存日志、随时可人工接管。

<table width="100%"><tr><td>🇬🇧 <a href="https://github.com/ziqiang-zhu/vscode-serial-port-terminal/blob/master/README.en.md">English</a></td><td align="right"><a href="https://github.com/ziqiang-zhu/vscode-serial-port-terminal/blob/master/doc/总览.md">📚 文档总览</a></td></tr></table>

> **⚠️ 平台支持**：当前发布版本仅支持 **Windows x64**（serialport 原生模块在打包时仅保留 win32-x64 预编译二进制）。macOS / Linux / ARM 平台暂不受支持。

> **🚨 安全警告 —— AgentBridge 无任何安全校验**
>
> AgentBridge 是一条**无鉴权、无加密的明文 TCP 通道**：任何能够访问监听地址的程序或用户，都可以不经认证直接读写你的串口设备。
>
> - **设备完全暴露**：接入方可以像操作真实终端一样对设备执行**任意操作**——包括但不限于删除文件、改写配置、刷写固件、使设备变砖等破坏性动作，插件与设备端均无任何拦截或确认机制；
> - **数据完全暴露**：串口收发的全部数据（含凭据、密钥类内容）对接入方可见；
> - **风险随监听地址放大**：默认仅监听 `127.0.0.1`，风险限于本机进程；若在设置中把监听地址改为 `0.0.0.0` 等对外地址，局域网/网络内任何主机均可直接接入。
>
> 请仅在**可信的本机环境**中使用：用完即断开桥接，不要在生产设备或不可信网络上长期开启，谨慎修改监听地址。
>
>若只需**观察**设备输出（如让 AI Agent 阅读日志），建议开启设置中的**只读模式**（`agentBridge.readonly`，默认关闭）——开启后客户端将无法向设备发送任何数据。

## ✨ 功能

- 🔌 **设备管理** —— 活动栏入口，列出系统串口，可选检测 Windows 远程会话映射串口（如 Citrix 重定向端口，默认关闭），展示厂商信息、悬停详情与连接状态
- 🔄 **热插拔侦测** —— 周期性扫描，设备插入/拔除自动增删列表，轮询间隔可配置，可关闭侦测
- 🚦 **连接状态** —— 未连接 / 连接中 / 已连接三态，带视觉反馈，连接中可取消，打开失败自动回滚并提示原因（端口不存在、被占用或参数无效）
- 🖥️ **内置终端** —— 基于 VS Code Pseudoterminal，数据原样显示，键入回车即发送
- 📜 **断开保留日志** —— 断开后终端面板保留，可继续回看本次会话，重新连接启用新终端面板
- ⚙️ **快捷配置** —— 可保存快捷配置，全局命名配置，可跨设备复用，支持增/改/删/引用与悬停查看完整参数
- 🎯 **快速连接** —— 当前连接高亮、上次使用配置自动置顶、选中快捷配置子节点可直连
- 🧩 **手动配置** —— 连接时可直接按需配置参数（波特率/帧格式来自 settings 下拉）
- 🏷️ **终端标题带配置名** —— 显示设备路径 + 配置名（或波特率）
- 💾 **日志保存** —— 终端标题栏提供「保存/暂停/停止」按钮，有数据才建文件，文件名精确到秒，剥离 ANSI 转义序列（颜色码等）、可选每行时间戳，停止时提示保存路径；可选快捷键 `Ctrl+S`（开始/停止，默认关闭）
- 📂 **打开日志目录** —— 设备列表标题栏一键在系统文件管理器中打开日志目录
- 🤖 **AgentBridge（AI 交互）** —— 终端标题栏一键把串口桥接为本机 TCP 端口，让 AI Agent 读写嵌入式 Linux 终端（多客户端、去 ANSI 行缓冲转发、状态栏常驻端口、点击复制），详见下文
- 🧰 **串口助手** —— 设备树的「助手连接」以纯字节流打开独立面板：收发双向实时显示（HEX / ASCII / 双栏混合、毫秒时间戳、方向色条），支持文本 / HEX 发送（行尾符与转义）、8 个发送槽（单发 / 循环）、文件发送（一次性原发或逐行播放，可暂停 / 继续 / 停止 / 循环）与数据记录为 `.dat`（RX/TX 双向、毫秒时间戳），并可在面板工具栏内开启 AgentBridge（透传模式）；工具栏勾选「Modbus ASCII」后输入栏换成按地址 / 功能码 / 数据分栏的组帧输入，LRC 自动计算并随帧发送，回显区按 ASCII 帧一行一帧显示并标注地址与功能码（仅供参考），异常响应与校验失败的帧以红、黄整行标出
- 🧪 **虚拟设备（可选）** —— 设置开启「虚拟设备控制台」后（默认关闭，重启扩展宿主或 VS Code 生效），设备树出现 4 台 VCOM- 虚拟设备（Echo / Linux / U-Boot / 回放），侧边栏控制台可拔插设备、注入数据、调延迟与背压、回放日志文件
- 🌐 **本地化** —— 支持英文 / 简体中文

## 🤖 AgentBridge——与 AI 协同的调试通道

一键把当前串口终端桥接为本机 TCP 端口，AI Agent 经此像普通用户操作终端一样访问嵌入式设备。提供 Skill 与 MCP 服务器方便 Agent 接入：Skill 方便发送命令，单独去日志时需要按窗口缓冲，可能丢失日志，MCP 服务器提供日志环形缓冲机制，确保在缓存大小内日志不丢失。

**🔁 人机共享同一块终端，AI 操作实时可见**

- Agent 键入的命令经设备回显实时出现在串口终端面板上（需要嵌入式 shell 开启回显，一般默认开启），设备的每行应答你与 Agent 同步可见；
- 状态栏常驻当前客户端数，Agent 接入与否一目了然；
- AI 干了什么、设备回了什么，全程可见，用户可随时直接在终端接管键盘，把调试拉回手动。

**💾 像保存普通日志一样保存 AI 的操作**

- 桥接期间照常点击「保存日志」：AI 下发的命令经设备回显，与全部设备应答一并写入日志文件；
- 事后即可完整回溯 AI 的每一步操作，适合调试报告、问题复盘与操作审计。

**🧩 配套 Skill**

- 连接 / 嵌入式 Linux / U-Boot 三套开箱即用的技能让 Agent 快速上手；
- 启动 AgentBridge 后，复制以下提示词发送给 AI Agent，可以自行下载并安装技能、连接设备、执行命令：

```text
1. 从 https://github.com/ziqiang-zhu/agent-bridge-skills 获取三份 Skill，
   （agent-bridge-connection / agent-bridge-embedded-linux / agent-bridge-embedded-uboot），
   按其中"安装"小节把它们安装到你的技能目录；
2. 通过 TCP 连接 127.0.0.1:2000（这是本机串口终端的 AgentBridge 端口）；
3. 连接后先读取设备状态，等待我的进一步指令。
```

**🧩 MCP 服务器**

- 配套 MCP 服务器 [agent-bridge-mcp](https://github.com/ziqiang-zhu/agent-bridge-mcp)：把 AgentBridge 以 MCP 工具形态（`status` / `read_output` / `send_line`）提供给支持 MCP 的 AI 宿主（VS Code / Claude Desktop / Cursor 等）——持久订阅者 + 游标缓冲，Agent 断连后的设备日志按游标**无丢失**补收（普通 TCP 客户端断开期间的输出即丢失），支持 `--readonly` 只读声明；
- 启动 AgentBridge 后，复制以下提示词发送给 AI Agent，可以自行安装 MCP 服务器并完成接入验证：

```text
1. 从 https://github.com/ziqiang-zhu/agent-bridge-mcp 获取 README（面向 Agent 的操作手册），
   按其中"安装流程"小节把本 MCP 服务器安装进你的宿主（安装前先向我询问设备名与日志缓冲大小）；
2. 宿主重载后调用 status 工具验证，connected: true 即安装完成，失败时按手册第 3 步排查；
3. 等待我的进一步指令。
```

**使用方式**：

1. 连接设备后，点击终端面板标题栏右上角的 <img src="https://raw.githubusercontent.com/ziqiang-zhu/vscode-serial-port-terminal/master/images/broadcast.png" width="18" alt="broadcast 图标"> 按钮，即可在当前连接上开启 Agent Bridge，也可在串口助手面板的工具栏中开启，从串口助手开启的 AgentBridge 原样收发字节流，不经 ANSI 剥离；
2. 状态栏与通知显示监听地址（如 `127.0.0.1:2000`，点击状态栏可复制），把它交给 AI Agent；
3. Agent 通过 TCP 连接该地址，即可实时收发串口数据（可多客户端并发、已剥离 ANSI 转义序列）；
4. 停止桥接：点击同一位置的 <img src="https://raw.githubusercontent.com/ziqiang-zhu/vscode-serial-port-terminal/master/images/record.png" width="18" alt="record 图标"> 按钮即可关闭 Agent Bridge，断开串口连接也会自动关闭。

> 🔒 默认仅监听 `127.0.0.1`（本机），不暴露到局域网；端口与监听地址可在设置中配置。
> 📝 转发给 AI Agent 的字符流已剥离 ANSI 转义序列（颜色码等控制字符），客户端无需自行处理。
> 👁️ **只读监听**：设置 `serialPortTerminal.agentBridge.readonly` 可禁止客户端向设备发送数据（发送的字节被丢弃），修改后重新开启 Agent Bridge 生效——适合仅需观察设备输出的安全场景。

## 🚀 使用方法

1. 点击活动栏的串口管理器图标，打开设备列表
2. 点击设备上的「连接」，在弹出的选择器中选择「保存的配置」或「手动配置参数」，可使用临时配置连接
3. 右键点击设备，可保存快捷配置，先选中某个快捷配置子节点，再点连接，可直接用该配置连接
4. 自动弹出终端面板 —— 设备数据实时显示，键入内容后回车发送
5. 串口助手：在同一设备上点行内「助手连接」按钮，以纯字节流打开助手面板，适合二进制协议、需要查看发送内容或按格式记录的场景
6. 断开：点击设备条目上的「断开」，或直接关闭终端面板
7. 日志：在终端面板标题栏点击「保存」开始记录，可暂停 / 继续 / 停止，可配置使用快捷键开始与停止
8. Agent 协同：一键桥接后把监听地址交给 AI Agent 即可，详见上文「AgentBridge」章节

### 连接参数说明

连接设备时要选一组串口参数，必须与设备固件一致才能通信。嵌入式开发最常用的是 **115200 8-N-1、无流控**。

| 参数 | 含义 | 怎么选 |
|---|---|---|
| 波特率 | 每秒传输的位数 | 与设备固件的波特率一致，常用 9600、115200、921600 |
| 帧格式 | 一个字符的组成，记作「数据位-校验位-停止位」，如 8-N-1 | 数据位几乎总是 8；校验位一般选无（N），设备要求时选奇（O）或偶（E）；停止位一般选 1 |
| 流控 | 数据流量的控制方式：无 / RTS/CTS | 只接 TX / RX / GND 的开发板选「无」，见下文 |

手动配置时，波特率与帧格式的候选列表来自设置 `serialPortTerminal.baudRates` 与 `serialPortTerminal.frameFormats`，可按需要增删。

**RTS/CTS 硬件流控**：开启后本端的 RTS 由驱动按接收缓冲区自动控制，发送前检查对端的 CTS，对端发得太快时本端不会丢字节。它要求两端都接好流控线（本端 RTS 接对端 CTS，本端 CTS 接对端 RTS），并且对端也开启流控。线没接却开启时 CTS 始终无效，本端将发不出任何数据。

**DTR**：打开端口时 DTR 自动置有效，关闭时失效。带自动复位电路的开发板（如 Arduino）会因此在连接时复位一次，属正常现象。

### Modbus ASCII 模式

在串口助手面板勾选工具栏的「Modbus ASCII」后可用：输入栏换成按地址 / 功能码 / 数据分栏的组帧输入（数据栏为帧数据域的十六进制字符，每两位自动分组显示），LRC 自动计算并随帧发送，回显区按 ASCII 帧一行一帧原样显示；发送的帧总为大写，接收容忍小写。

**帧格式**：`:` 起始、`CR` 或 `LF` 结束、每字节两个十六进制字符、末字节为 LRC；发送的帧统一以 `CR LF` 结束。帧界由起始符与结束符给出，不依赖帧间静默，所以帧边界可以精确判定。

**色块标注**：帧内的地址与功能码各做成一个色块，颜色按字节值生成，仅用于在连续收发中快速定位，**不作为协议合规判定**。发送的帧总为大写，接收容忍小写、按原样显示。帧外字节（没有 `:` 或没有结束符的内容）按普通文本显示，不标注，也不置色。

**已知限制**：

| 限制 | 说明 |
|---|---|
| 只支持 ASCII 协议 | 设备必须按 Modbus ASCII 收发；RTU 设备的二进制帧会显示成乱码且不被标注 |
| 吞吐约为 RTU 的一半 | 每字节编码成两个字符，同等波特率下有效数据量减半 |
| LRC 是 8 位校验 | 非标准数据有约 1/256 的概率恰好通过并被标注为帧 |
| 进行中的帧先显示 | 未收到结束符的片段先以一行显示，收全后替换为完整的帧行；超过 511 字符仍无结束符时按帧外字节处理 |
| 组帧输入不做语义校验 | 数据栏只做十六进制与长度校验，不检查功能码与数据的长度关系，可以发出协议外的帧 |
| 文件发送与发送槽不编码 | 这两处仍按原样发送原始字节，不会自动转成 ASCII 帧 |

## ⌨️ 命令

### 命令面板可用

以下命令可通过命令面板（`Ctrl+Shift+P`）直接执行，均带 `Serial Port Terminal:` 前缀：

| 命令 ID | 名称 | 说明 |
|---|---|---|
| `serialPortDeviceList.refresh` | 刷新 | 手动扫描串口设备 |
| `serialPortLog.start` | 保存日志 | 开始记录日志 |
| `serialPortLog.pause` | 暂停 | 暂停记录日志 |
| `serialPortLog.resume` | 继续 | 继续记录日志 |
| `serialPortLog.stop` | 停止 | 停止记录日志 |
| `serialPortLog.openDirectory` | 打开日志目录 | 在系统文件管理器中打开日志目录 |
| `serialPortAgentBridge.start` | 开启 Agent Bridge | 把当前串口桥接到本机 TCP 端口 |
| `serialPortAgentBridge.stop` | 停止 Agent Bridge | 停止当前串口的 Agent Bridge 桥接 |
| `serialPortAgentBridge.toggleReadonly` | 切换 Agent Bridge 只读模式 | 切换 `agentBridge.readonly` 设置（重新开启 Agent Bridge 后生效） |

### 设备 / 配置上下文命令

以下命令需先在设备列表中选中设备或快捷配置节点，经右键菜单或行内按钮触发：

| 命令 ID | 名称 | 说明 |
|---|---|---|
| `serialPortDevice.connect` | 连接 | 连接选中的设备 |
| `serialPortDevice.connectAssist` | 助手连接 | 以助手（纯字节流）模式连接选中的设备 |
| `serialPortDevice.disconnect` | 断开连接 | 断开选中的设备 |
| `serialPortDevice.cancelConnect` | 取消连接 | 取消选中设备进行中的连接 |
| `serialPortQuickConfig.add` | 添加快捷配置 | 为选中的设备添加命名连接配置 |
| `serialPortQuickConfig.rename` | 重命名 | 重命名选中的快捷配置 |
| `serialPortQuickConfig.remove` | 删除 | 删除选中的快捷配置 |

### 宏命令（侧边栏「命令/宏」视图）

以下命令在「命令/宏」视图中操作，经标题栏按钮、行内按钮或右键菜单触发：

| 命令 ID | 名称 | 说明 |
|---|---|---|
| `serialPortMacro.add` | 新增宏 | 在「命令/宏」视图标题栏新增一个宏 |
| `serialPortMacro.send` | 发送宏 | 将选中的宏发送到当前活动串口设备 |
| `serialPortMacro.remove` | 删除宏 | 删除选中的宏 |

## ⚙️ 配置

> ⚠️ **关于 `Ctrl+S` 快捷键**：`serialPortTerminal.logShortcutsEnabled` 默认关闭。开启后，在串口终端内按 `Ctrl+S` 会被扩展拦截用于开始/停止记录，**不会发送给设备**（设备端收不到该按键）。

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `serialPortTerminal.hotPlugEnabled` | `true` | 是否启用热插拔侦测 |
| `serialPortTerminal.sessionPortEnabled` | `false` | 检测 Windows 会话串口（如 Citrix 重定向端口）并列入设备列表；扩展启动、点击刷新按钮与打开本开关时检测，立即生效 |
| `serialPortTerminal.pollingInterval` | `2` | 轮询间隔（秒），范围 1–15 |
| `serialPortTerminal.baudRates` | 8 个常用波特率 | 手动配置时可选的波特率列表 |
| `serialPortTerminal.frameFormats` | 10 个常用组合 | 手动配置时可选的帧格式（数据位-校验-停止位）列表 |
| `serialPortTerminal.logDirectory` | 空 | 日志保存目录，留空使用默认（`Documents/SerialPortTerminal/Log`） |
| `serialPortTerminal.logFilenameTemplate` | `{device}_{YYYY}{MM}{DD}_{HH}{mm}{ss}.log` | 日志文件名模板（占位符：设备名 / 年月日时分秒） |
| `serialPortTerminal.logMaxFileSize` | `0` | 单个日志文件最大大小（KB），`0` = 不分割；≥1 时超限自动分割为带编号文件 |
| `serialPortTerminal.logTimestampEnabled` | `false` | 是否在每行日志前加时间戳（下次开始记录时生效） |
| `serialPortTerminal.logTimestampFormat` | `[{HH}:{mm}:{ss}.{SSS}] ` | 时间戳格式（占位符：年月日时分秒毫秒） |
| `serialPortTerminal.logShortcutsEnabled` | `false` | 启用终端内 `Ctrl+S` 快捷键开始/停止记录（⚠️ 启用后 `Ctrl+S` 被拦截，不发送给设备） |
| `serialPortTerminal.agentBridge.host` | `127.0.0.1` | Agent Bridge 监听地址（默认仅本机） |
| `serialPortTerminal.agentBridge.ports` | `[2000]` | Agent Bridge 候选端口列表（启动时下拉选择，单值直接使用） |
| `serialPortTerminal.agentBridge.readonly` | `false` | 只读模式：禁止客户端通过 Agent Bridge 向设备发送数据（发送的字节被丢弃）；修改后重新开启 Agent Bridge 生效 |
| `serialPortTerminal.virtualConsole` | `false` | 启用虚拟设备控制台与 VCOM- 虚拟设备；修改后重启扩展宿主或重启 VS Code 生效 |

> 📝 串口助手的 `.dat` 数据记录复用上表中的 `logDirectory`、`logFilenameTemplate`（扩展名替换为 `.dat`）与 `logMaxFileSize`（按大小分割）。

## 📦 安装

1. 在 VS Code Marketplace 搜索 **Serial Port Terminal** 安装；或
2. 下载 `.vsix` 后，通过「扩展 → ... → 从 VSIX 安装」安装。

## 🛠️ 开发

```bash
npm install
npm run compile     # 原子构建（编译到 .tmp-build，成功后整体替换 dist）
npm run watch       # 监听编译（原地增量，适合长时间开发会话）
npm run clean       # 清空 dist 与 .tmp-build
```

按 `F5` 启动扩展开发主机调试：每次 F5 自动执行原子构建 `compile`——编译失败或被中断时中止启动，宿主不会加载半成品或旧产物；调试控制台首行输出构建指纹（时间 + commit），可核对加载的版本。

## 📄 许可证

[MIT](LICENSE)
