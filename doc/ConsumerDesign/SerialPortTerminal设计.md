
# SerialPortTerminal 设计

> 目录：`src/SerialPortConsumer/SerialPortTerminal/` ｜ 规范：[SerialPortConsumer设计.md](SerialPortConsumer设计.md)

## 1. 定位

SerialPortTerminal 是连接模式 `terminal`（缺省）下的默认 Consumer，提供基础的终端交互能力：**连接成功后启动一块 VS Code 终端面板**，串口数据实时显示其中，用户在终端内键入、回车发送。它是连接建立后第一个注册的 Consumer（主 Consumer 按连接模式选型，`assist` 模式挂 SerialPortAssist，见 [SerialPortAssist设计.md](SerialPortAssist设计.md) §3）。此外，它托管 SerialPortLogRecorder（日志记录）与 SerialPortAgentBridge（串口↔TCP 桥）两个依附型 Consumer 的生命周期。

终端基于 VS Code 的 `Pseudoterminal` 接口实现：扩展充当伪终端，将串口数据写入终端面板，将用户输入转发到串口。

当前不做 Parser 与字符转义，接收数据以原字符串形式直接显示。

## 2. 设计目标

- **原生终端体验**：输入行、回车、滚动、复制粘贴、ANSI 颜色渲染均由 VS Code 终端原生提供，扩展不实现任何 UI；
- **原样透传**：串口数据以原字符串写入终端，分帧、转义等语义全部留待 Parser 阶段；
- **终端即会话**：终端面板的关闭即断开连接的入口；连接断开时面板保留（日志可回看），见 4.2。

## 3. 功能设计

### 3.1 显示（串口 → 终端）

- attach 时创建终端并 `show()`；标题为 `<path> · <配置名>`（快捷配置连接）或 `<path> · <波特率>`（手动配置连接）；
- `onData(data)` → `pty.writeText(data.toString('utf-8'))`；
- `writeText` 执行换行归一化：`\n` → `\r\n`，保证设备只发 LF 时显示不跑偏。

### 3.2 输入（终端 → 串口）

`Pseudoterminal.handleInput(data)` 收到的是键盘输入字节流，`SerialPortPseudoTerminal` **原样透传**给串口设备，不做缓冲、不做本地行编辑、不丢弃任何控制序列——唯一例外是 `logShortcutsEnabled` 开启时拦截 `Ctrl+S`（0x13）触发开始/停止日志记录（该按键不发送给设备，见 [SerialPortLogRecorder设计.md](SerialPortLogRecorder设计.md) §7.4）：

| 输入 | 处理 |
|---|---|
| 普通字符 | 原样 `send` 到设备 |
| `\r`（回车） | 原样 `send`（行尾符为 `\r`） |
| `\x7f`（退格） | 原样 `send` |
| `\x1b…`（方向键等 ANSI 序列） | 原样 `send` |

行编辑、命令历史与回滚由**终端面板与设备端**负责，扩展只充当「键盘 → 串口」的透明管道。扩展不做本地回显：输入的可视化依赖设备 echo（连 shell/CLI 类设备时由设备回显；连不回显的哑设备时键入内容不可见，属透传模式的既定取舍）。

### 3.3 冻结态与关闭

`SerialPortPseudoTerminal` 维护两个互斥的阶段标志：

| 标志 | 置位时机 | 语义 |
|---|---|---|
| `disconnected` | 连接销毁（`onClosed`） | 面板保留，写入 `[已断开] <path>` 提示；数据与输入均失效 |
| `closed` | 用户关闭面板 | 释放 pty 资源；此后一切回调短路 |

两标志保证"断开"与"关面板"两条路径互不干扰：断开后关面板仅清理资源（不重复触发断开）；面板先关时断开通告自动跳过（不触碰已释放的 emitter）。

### 3.4 日志记录

SerialPortTerminal 托管 SerialPortLogRecorder 的生命周期，详见 [SerialPortLogRecorder设计.md](SerialPortLogRecorder设计.md)：

- 终端面板标题栏提供「保存 / 暂停 / 继续 / 停止」按钮（`view/title` + `when: view == terminal`，context key 驱动显隐）；
- 命令 `serialPortLog.start / pause / resume / stop` 经 `activeTerminal` 定位到本 Terminal 实例，调用 `startLog() / pauseLog() / resumeLog() / stopLog()`；
- `startLog()` 创建 LogRecorder 并经 `host.addConsumer` 注册；`stopLog()` 注销并销毁；断开时随 Connection 自动收尾。

### 3.5 Agent 桥接（AgentBridge）

SerialPortTerminal 托管 SerialPortAgentBridge 的生命周期，详见 [SerialPortAgentBridge设计.md](SerialPortAgentBridge设计.md)：

- 终端面板标题栏提供「开启 / 停止 Agent Bridge」按钮（`view/title` + `when: view == terminal`，图标 `$(broadcast)` / `$(record)`，context key 驱动显隐）；
- 命令 `serialPortAgentBridge.start / stop` 经 `activeTerminal` 定位到本 Terminal 实例，调用 `startBridge() / stopBridge()`；
- `startBridge()` 读取 `agentBridge.ports` 配置（QuickPick 选端口，单值跳过）、创建 AgentBridge 并经 `host.addConsumer` 注册、回显 `host:port`；选端口窗口带重入守卫（`bridgeStarting`，QuickPick 挂起期间二次调用静默返回，防双桥竞态；listen 窗口由 `agentBridge` 置位后的空守卫拦截）；listen 挂起被取消（启动期间点了停止 / 断开收尾，`AgentBridgeCancelledError`）时静默返回——清理已由取消方完成；其余失败回滚注册并提示；`stopBridge()` 注销并销毁；断开时随 Connection 自动收尾。
- 状态栏提供全局的 `(record) AgentBridge <host:port>` 指示，**跟随最近交互面**：①活动串口终端的桥优先；②否则最近可见的串口助手面板的桥；③都没有则隐藏。权威描述见 [SerialPortAssist设计.md](SerialPortAssist设计.md) §7。

## 4. 生命周期

```
connect 成功 → attach → 创建终端面板并显示
数据到达 → onData → 写入终端
终端内回车 → handleInput → send
连接断开（侧边栏/拔除/关闭面板）→ onClosed → 面板保留，写入"[已断开] <path>"，进入冻结态
用户此后关闭面板 → pty.close() → 仅资源清理
```

- **断开不销毁视图**：面板与日志保留，用户可继续回看（可见类型关闭行为约定，见 SerialPortConsumer设计.md 4.1）；
- **关闭面板仍触发断开**：面板存活期间用户点关闭 → `requestDisconnect()` → Service 断开 → `onClosed` 写入提示（面板已关则跳过）；
- Service 侧 `disconnectByPath` 在设备已消失时自然短路，无递归风险。

## 5. 组件结构

```mermaid
classDiagram
    class SerialPortConsumer {
        <<abstract>>
        +onData(data)
        +onClosed()
        +attach(host)
        #send(data)
        #requestDisconnect()
        #addConsumer(consumer)
        #removeConsumer(id)
    }
    class SerialPortTerminal {
        +id / displayName
        +onData(data)
        +onClosed()
        +startLog()
        +pauseLog()
        +stopLog()
        +startBridge()
        +stopBridge()
        -terminal: vscode.Terminal
        -pty: SerialPortPseudoTerminal
        -logRecorder: SerialPortLogRecorder
        -agentBridge: SerialPortAgentBridge
    }
    class SerialPortPseudoTerminal {
        +open / close / setDimensions
        +handleInput(data)
        +writeText(text)
        -closed / disconnected 标志
    }
    SerialPortTerminal --|> SerialPortConsumer
    SerialPortTerminal --> SerialPortPseudoTerminal : 持有
    SerialPortTerminal --> SerialPortLogRecorder : 创建并托管
    SerialPortTerminal --> SerialPortAgentBridge : 创建并托管
    SerialPortPseudoTerminal ..|> Pseudoterminal : 实现
```

## 6. 文件布局

```
src/SerialPortConsumer/
├── SerialPortTerminal/
│   ├── SerialPortTerminal.ts        ← Consumer 实现 + 伪终端
│   ├── parser/                      ← 后续：Parser、字符转义
│   └── view/                        ← 预留（若未来需要 Webview 增强界面）
├── SerialPortLogRecorder/
│   ├── SerialPortLogRecorder.ts          ← 日志记录 Consumer（见 SerialPortLogRecorder设计.md）
│   └── SerialPortLineTimestampBuffer.ts  ← 行时间戳缓冲（见 SerialPortLogRecorder设计.md）
└── SerialPortAgentBridge/
    └── SerialPortAgentBridge.ts     ← 串口↔TCP 桥（见 SerialPortAgentBridge设计.md）
```

## 7. 范围边界

- 命令历史由设备端负责，扩展不实现；
- 换行归一化已在 `writeText` 完成（`\r?\n → \r\n`）；
- ANSI 颜色由终端原生渲染，无需实现；
- 不可见字符可视化属显式增强而非默认行为。
