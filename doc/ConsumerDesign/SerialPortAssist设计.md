# SerialPortAssist（串口助手）设计

> 状态：已实现（产品 1.6.0–1.6.17）｜ 目录：`src/SerialPortConsumer/SerialPortAssist/` ｜ 规范：[SerialPortConsumer设计.md](SerialPortConsumer设计.md) ｜ 上位文档：[../总体架构.md](../总体架构.md) ｜ 关联：[SerialPortAgentBridge设计.md](SerialPortAgentBridge设计.md)、[SerialPortLogRecorder设计.md](SerialPortLogRecorder设计.md)、[SerialPortMacroSender设计.md](SerialPortMacroSender设计.md)

## 1. 定位（需求来源：2026-11-07 用户需求；2026-11-23 设计定稿）

面向调试与测试的**纯字节流**串口工具：数据原样发送、原样接收、原样落盘，与面向终端交互的 SerialPortTerminal 并列的第二种**主 Consumer** 类型，由连接模式选择。

起因（Terminal 形态的三点不足）：①AgentBridge 面向终端，可纯字节发送但无法向用户展示发送的数据（不透明）；②接收链路带 ANSI 剥离，二进制协议可能被 UTF-8 往返损坏；③无数据保存能力。SerialPortAssist 以 WebviewPanel 承载，三者在页内闭环：收发双向可见、桥固定透传、DataRecorder 双向落盘。

## 2. 设计目标

- **原样收发**：不剥离、不加工、不加协议——接收即显示即落盘，发送即字节原文；
- **双向透明**：发送数据本地即时可见（TX）并落盘，接收广播照常（RX）——消除「发了什么」的不透明；
- **主 Consumer 互斥**：同设备同一时刻仅一种主 Consumer，由连接模式决定，无热切换；
- **依附复用**：DataRecorder 与 AgentBridge 以依附型 Consumer 挂在 Assist 下，生命周期模式复用 LogRecorder / Terminal 先例；
- **零新增设置**：行尾符、显示模式、渲染上限均为页内会话态或固定常量，不进 settings。

## 3. 主 Consumer 语义（本设计确立）

- **主 Consumer 由连接模式决定**：`connect(device, config?, label?, mode?)` 的 `mode` ∈ `'terminal' | 'assist'`（缺省 `'terminal'`，全部既有调用方零改动），Service 经工厂 `(mode) => SerialPortConsumer` 创建主 Consumer；主 Consumer 仍在构造 Connection 时注入（首 Consumer 先于句柄订阅，onOpen 横幅可达——既有时序不变）；
- **互斥**：每设备单连接 + `status 非 disconnected 拒绝`守卫天然保证；切换模式 = 断开 → 以另一模式重连（无热切换——会话迁移语义成本不成立）；
- **依附型挂主**：DataRecorder / AgentBridge 由 Assist 经 `host.addConsumer` 注册并托管，与 LogRecorder / AgentBridge 挂 Terminal 同构；
- **减为零规则不变**：主 Consumer 随断开销毁即关闭串口；
- **全局宏是 Terminal 专属发送能力，不是 Consumer**：MacroSender 维持全局组件（globalState + 树视图），目标解析经 `activeTerminal → 串口终端实例映射`，结构性只可达 Terminal 连接（WebviewPanel 不入 `activeTerminal`）；Assist 连接下宏发送提示「无活动串口连接」。2026-11-23 已核查双主 Consumer 形态无新增 bug：Assist 面板不进终端映射、冻结终端由 `getConnection` miss 兜底、映射表双路清理无泄漏。

## 4. Service 改造（唯一服务层改动）

| 项 | 契约 |
|---|---|
| `connect(device, config?, label?, mode?)` | 追加第 4 可选参，缺省 `'terminal'`；守卫、拔除复核、打开超时、竞速兜底全部不变 |
| `defaultConsumerFactory` | 签名 `() => SerialPortConsumer` → `(mode) => SerialPortConsumer`；extension.ts 装配按 mode 返回 Terminal 或 Assist 实例 |
| 其余 | `getConnection` / `getConnectionConfig` / 断开销毁链零改动 |

## 5. SerialPortAssist（主 Consumer）

```ts
class SerialPortAssist extends SerialPortConsumer {
  readonly id = 'serialPortAssist';
  readonly displayName = 'Serial Port Assist';
  attach(host: SerialPortConsumerHost): void;  // 创建 WebviewPanel（保留隐藏时的页面内容）
  onData(data: Buffer): void;                  // RX：入环形缓冲 → 100ms 批刷推送
  onClosed(): void;                            // 面板保留 + 「已断开」横幅 + 控件失效（面板已关则跳过）
}
```

| 用途 | 成员 |
|---|---|
| 生命周期 | `attach` / `onData` / `onClosed` / `isVisible` / `devicePath` |
| 数据记录 | `startDataRecording` / `stopDataRecording` / `isRecording` |
| 发送槽 | `sendSlot` / `startSlotInterval` / `stopSlotInterval` / `isSlotIntervalActive` |
| 顺序发送 | `startSeqSend` / `stopSeqSend` / `isSeqSendActive` |
| 文件发送 | `pickSendFile` / `loadSendFile` / `sendFileOnce` / `startFileSend` / `pauseFileSend` / `resumeFileSend` / `stopFileSend` / `isFileSendActive` / `isFileSendPaused` / `getSendFileProgress` |
| AgentBridge | `startBridge` / `stopBridge` / `isBridgeActive` / `getBridgeAddress` / `getBridgeReadonly` / `getBridgeClients` / `observeOutbound` |
| 诊断 | `snapshotEntries`（集成断言读取缓冲快照） |

- 面板标题 `<path> · <配置名|波特率>`（完整设备路径，对齐终端标题风格）；创建后随 `ViewColumn.Active` 显示；`retainContextWhenHidden` 开启——页内已渲染内容与显示模式等会话态不随标签页隐藏丢失（宿主缓冲始终是事实源，页重载经 `ready` 握手全量重放）；
- 面板关闭（用户关页）→ `requestDisconnect()`——对齐 Terminal「关闭面板即断开」；断开（树视图入口/拔除）→ 面板保留进入冻结态；
- 面板可见性经 `onDidChangeViewState` 维护：可见时登记为「最近可见面板」，隐藏或断开时清除。全局桥状态栏据此解析（§7）；
- 面板不序列化：窗口重载后面板消失，需重连（与 Terminal 一致）；
- TX 本地记录与设备回显并存：发送字节本地位（TX）与设备回显（RX）都会出现在显示与记录中——**如实记录、不抑制回显**（波形解析两方向各取所需）。

### 5.1 缓冲管线（纯逻辑类，无 vscode 依赖）

`SerialPortAssistBuffer`：

| 成员 | 契约 |
|---|---|
| `push(data: Buffer, dir: 'rx' \| 'tx')` | chunk 入缓冲：`{seq, ts, dir, bytes}`；`ts` 为入缓冲时刻 `Date.now()`（ms），seq 单调递增 |
| 容量上限 5000 条（常量） | 超限丢弃最旧并累计 `truncated`；累计值随 `state` 下发 |
| `drain(sinceSeq)` | 取增量供 100ms 定时批刷（seq 防乱序防丢失） |

显示格式三模式（页内渲染，宿主只发原始字节）。每条缓冲条目渲染为一行，依次为时间戳 `HH:mm:ss.SSS`、方向 `RX` / `TX`、内容；时间戳列可经工具栏开关隐藏（页内会话态，默认显示，断开态保持可用）：

| 模式 | 内容 |
|---|---|
| HEX | 单栏：小写十六进制，单空格分隔 |
| ASCII | 单栏：文本表示 |
| 混合 | 双栏网格：左栏 HEX、右栏文本表示，中缝竖线分隔；两栏等宽，跨条目对齐 |

- **文本表示**：可打印 ASCII 字符原样显示；LF 显示为换行、TAB 显示为制表，多行结构可见；CR 不显示；其余字节显示为 `.`。内容以换行结尾时显示去掉一个尾随换行，行结束符不产生空行。文本表示按字节逐个映射，多字节字符不解码。
- **折行**：内容超过栏宽时在空格处折行，HEX 字节对不在中间断开；无空格的长串在栏内折行。三种模式均不产生横向滚动。
- **条目分隔**：每条数据左缘一根 2px 方向色条，RX 绿、TX 橙，贯穿该条的全部显示行；相邻条目间距 3px。
- **窄宽退化**：回显区宽度小于 520px 时，混合模式的文本栏移至 HEX 栏下方，改为上下堆叠。

批刷与页内渲染：宿主每 100ms 取增量推送，无增量且状态未变时不推送；页内对 DOM 条目数同样设 5000 条上限，超出时裁剪最旧条目并提示「已隐藏 N 条」。

暂停滚动、清屏、显示模式切换为页内行为。

### 5.2 发送

| 项 | 契约 |
|---|---|
| 文本模式 | UTF-8 编码；字面转义解释 `\r` `\n` `\t` `\\`（对齐 MacroSender 先例）；行尾符可选 无 / CR / LF / CRLF（**默认 CR**，对齐终端输入现状），页内会话态 |
| HEX 模式 | 解析十六进制串（大小写不敏感、空白分隔）；奇数半字节拒绝并提示；**不加行尾符**（字节原文精确语义） |
| 发送顺序 | 先 `dataRecorder.recordTx(bytes)`，后 `host.send(bytes)`——TX 时间戳即发送时刻 |
| 发送历史 | 历史为页内会话态（点击回填）；循环发送由发送槽的循环开关、顺序发送与文件逐行发送承担，共用控制面板的发送间隔输入框 |
| 发送键 | 可选 Enter / Shift+Enter（选中组合发送、另一组合插入换行）；Ctrl+Enter 恒发送。页内会话态 |
| 错误提示 | HEX 输入非法时页内即时校验并标红（不与宿主往返）；宿主侧解析失败经 `sendError` 提示 |

### 5.3 发送槽

控制面板内的 8 个固定槽位，用于常驻命令的一键发送与循环发送：

| 项 | 契约 |
|---|---|
| 槽内容 | 每槽一个输入框 + HEX 勾选，内容驻留页面（会话态，刷新即失） |
| 单发 | 按槽构建字节立即发送，不改变槽内容 |
| 循环 | 每槽独立的循环开关，启动时捕获槽内容快照、按面板顶部间隔输入框的值循环该槽内容；同槽重复启动幂等拒绝 |
| 并发 | 多槽可同时循环，字节按各自定时器交错写入——如实呈现，不做排序或合并 |
| 间隔 | 与文件逐行发送共用同一输入框，下限 20ms |
| 顺序发送 | 槽区下方的二态按钮（顺序发送 ↔ 停止发送）：启动时捕获全部槽内容快照（含各槽 HEX 勾选与当时的行尾符），从 1 号槽起按槽序轮发非空槽；空槽跳过，全部为空拒绝启动，非空槽 HEX 非法时页内标红该槽并拒绝启动 |
| 顺序循环 | 循环勾选（默认关）= 发完最后一个非空槽后回首非空槽继续；关闭 = 发完即停、按钮回位；无暂停——停止即复位，重放成本低 |
| 顺序并发 | 与槽循环、文件逐行发送并行交织（发送源各自独立，如实呈现）；自身重复启动幂等拒绝；间隔下限 20ms 由宿主强制 |
| 顺序快照 | 启动时快照：运行中修改槽内容或行尾符不影响进行中的顺序发送（与槽循环快照语义一致） |

槽内容不进入发送历史；断开时全部循环与顺序发送停止、控件禁用、循环按钮与顺序发送按钮文案复位。

### 5.4 文件发送

| 项 | 契约 |
|---|---|
| 装载 | 选择文件（宿主对话框）→ 同步读取并按 UTF-8 解码、`\r?\n` 切分、过滤空行，每行按**装载时的**行尾符追加后缓存 |
| 一次性发送 | 发送文件原始字节（含文件自身换行，不补行尾符）——二进制安全 |
| 逐行播放 | 按间隔逐行发送；支持暂停（保留进度）、继续（从暂停行恢复）、停止（复位回首行）；EOF 停止或循环回首行 |
| 进度 | 页内显示 `当前行/总行数` 与文件名，随 `state` 更新 |
| 间隔 | 与发送槽共用同一输入框；暂停/继续沿用启动时的间隔 |

已知限制：行尾符在装载时固化，之后修改行尾符不影响已装载文件；播放中重新选择文件会重置进度；装载为同步读取，大文件会阻塞扩展宿主。

### 5.5 面板布局

- 左右两块：左侧回显区与输入栏上下排列，中间为固定分隔条（纯视觉分界，不可拖拽——发送栏高度由内容决定，单行控件等高 24px，仅随宽度横向换行）；右侧控制面板固定 300px 宽；
- 工具栏一行：连接状态、显示模式选择、暂停滚动、清屏、记录开关、AgentBridge 开关（次级配色），截断提示靠右；
- 输入栏：发送历史下拉、文本 / HEX 模式选择、多行输入框、行尾符、发送键、发送按钮、HEX 错误提示；
- 控制面板：「文件发送」块（选择文件与文件名、三个等宽操作按钮、循环勾选与间隔输入框同行、进度）与 8 个发送槽，槽区下方为顺序发送行（循环勾选与二态按钮，间隔共用文件发送区的输入框）。

## 6. SerialPortDataRecorder（依附型 Consumer）

```ts
class SerialPortDataRecorder extends SerialPortConsumer {
  readonly id = 'serialPortDataRecorder';
  readonly displayName = 'Serial Port Data Recorder';
  onData(data: Buffer): void;     // RX：Connection 广播直达
  recordTx(data: Buffer): void;   // TX：由 Assist 显式调用——Connection 只广播 RX，TX 必须经由此
                                  // 入口进入记录；两条来源汇聚：面板发送漏斗（transmit）与桥
                                  // 出站回调（onOutboundBytes 接线），这是与 LogRecorder 的本质差异
  onClosed(): void;               // 关流 + 「已保存」提示（复用 LogRecorder 模式）
}
```

- **行格式（固定，机器解析友好）**：`[YYYY-MM-DD HH:mm:ss.SSS] RX 55 85 11 94`——方向枚举 `RX` / `TX`，字节小写十六进制、单空格分隔，行尾 `\r\n`；时间戳固定毫秒全格式、**不接 `logTimestampFormat` 设置**（该设置面向人读；本文件面向未来的波形解析工具，格式稳定性优先）；
- 每 chunk 一条完整行，**无行缓冲**：chunk 边界即时序信息，不做跨 chunk 聚合；**空 chunk 跳过**（无内容不建文件不写行）；`onClosed` 仅关流（无半行 flush），此前若有数据写入则弹「已保存」；
- **已知限制（如实）**：`Date` 毫秒精度——高速率下相邻 chunk 间隔可能 <1ms，时序重建以 chunk 为粒度，字节级间隔不可分辨；
- **文件**：目录复用 `logDirectory`；文件名复用 `logFilenameTemplate`，扩展名替换规则 = 模板最后一个 `.` 之后替换为 `dat`（无扩展名则追加 `.dat`）；LogRecorder 维持 `.log` 不变；按大小分割复用 `logMaxFileSize`（编号段同规则）；
- **生命周期**（复用 LogRecorder 模式）：页内「记录」开关创建 / 注销；懒建文件（首数据建流，`open` 事件确认创建，「已保存」提示以确认为前提）；断开随 Connection 收尾；写盘失败语义照搬 A3（每次失败都提示、总是允许重试）；记录开关仅 start / stop（无暂停）。

## 7. AgentBridge 托管（透传模式）

- Assist 托管桥与 Terminal 同构：页内开关 → 构造 `new SerialPortAgentBridge(host, port, readonlyMode, /* stripAnsi */ false, 计数回调, /* onOutboundBytes */ 出站回调)` → `addConsumer` → `listen()` → `stopBridge()` 注销销毁；页内只呈现开关按钮（开 / 停两态），桥地址、只读标记与客户端数由全局状态栏统一呈现（见下条）；断开随 Connection 收尾（listen 取消路径 `AgentBridgeCancelledError` 静默——既有契约）；
- **透传模式语义**（1.4.8 既有）：不经剥离行缓冲、不挂 200ms 空闲刷出，数据即时到达，二进制协议不被 UTF-8 往返损坏——Assist 场景固定 `stripAnsi = false`，无页内开关；
- **公共工厂（已实现为 `AgentBridgeSession` 类）**：startBridge 流程（读 `agentBridge.*` 配置 → 选端口 → 构造 → 注册 → listen → 呈现）Terminal 与 Assist 双消费方共用——owner 回调（addConsumer/removeConsumer）+ presenter 三回调注入呈现差异：`onChange`（任意状态迁移，Terminal = 状态栏拉模型 refreshLogContext / Assist = 强制推送 state）、`onStarted`（Terminal toast / Assist 强制推送 state）、`onFailed`（双侧 host toast，复用既有文案键）；`bridgeStarting` 重入守卫随会话走（选端口窗口持锁、listen 窗口由 active 守卫自然拦截），防双开竞态；
- **桥客户端字节可见**：桥第 6 参 `onOutboundBytes` 由 Assist 接线为 `observeOutbound(bytes)` = `dataRecorder?.recordTx(bytes)` + `buffer.push(bytes,'tx')`——桥客户端操作以 TX 行实时入面板并入 `.dat`，与面板发送同权可见（桥已自行 send，回调不重复发送）；readonly 桥该回调天然不触发；
- 状态栏 `AgentBridge <host:port>` 常驻与 `· N` 计数为**全局桥指示，跟随最近交互面**——确定性两步解析，每次刷新从当前状态重算、与事件先后顺序无关（面板隐藏/终端切换双事件竞态天然收敛）：①活动串口终端有桥优先显示（`activeTerminal` 接线）；②否则最近可见的 Assist 面板有桥则显示（实例可见性标记 + `lastVisibleAssist`，`onDidChangeViewState` 维护；装配层注入 `collectVisibleAssistBridge` provider——避免 Terminal ↔ Assist 循环依赖；点击复制同源回退）；③都没有则隐藏。**对等性语义**：运行中的桥在焦点迁往无桥表面时同样从指示器消失（与终端切换行为一致）；Assist 桥状态迁移（开/停/计数）经 `refreshAgentBridgeStatus` 触发重算，与页内开关按钮的推送并行不悖。

## 8. WebviewPanel 与消息协议

- 每 Assist 连接一个 Panel；页面三件套为独立静态文件（`webview/assist.css`、`assist.js`、`assist.body.html`），`buildHtml()` 运行时读取组装——CSP nonce + 内联样式机制不变；文案宿主侧 `l10n.t` 定值后经 JSON 岛（`window.__ASSIST__`）下发、`data-l` 元素由页脚本启动填充（webview 无 l10n 运行时——对齐 ConsoleView 先例）；
- 宿主 → 页：

| 消息 | 负载 | 时机 |
|---|---|---|
| `init` | `{path}` | 页 `ready` 时一次（页重载后同样适用） |
| `append` | `{entries: [{seq, ts, dir, bytes}]}` | 100ms 批刷 |
| `state` | `{connection, truncated, recording, file?, bridge: {active}, seq: {active}}` | 状态变化（变更检测后才推送） |
| `sendError` | `{reason: 'odd-length' \| 'invalid-char'}` | 发送校验失败（宿主侧 HEX 解析失败时下发，页内发送栏展示对应错误提示） |

`file` 为 `{name, total, index, active, paused}`，未装载文件时缺省。`seq.active` 表示顺序发送是否运行中。当前版本宿主虽下发 `init` 与 `state.truncated`，但页脚本未消费（页内截断计数由页端自维护）。

- 页 → 宿主：`ready`（页就绪/重载握手，宿主回 `init` + 全量重放）、`sendText` / `sendHex`、`recordStart` / `recordStop`、`bridgeStart` / `bridgeStop`、`slotSend` / `slotIntervalStart` / `slotIntervalStop` / `seqSend` / `seqStop`、`pickSendFile` / `sendFileOnce` / `startFileSend` / `pauseFileSend` / `resumeFileSend` / `stopFileSend`；发送历史、发送槽内容与显示模式切换 / 清屏 / 暂停滚动同为**页内行为不经协议**（§5.1）；
- 断开后（`state.connection` 转入 `closed`）：页内横幅提示「已断开」，并禁用发送区、记录与桥开关、文件选择与三个操作按钮、间隔输入框、全部槽控件与顺序发送控件，槽循环按钮与顺序发送按钮文案复位；面板保留可回看。

## 9. 树视图双连接入口

- inline 按钮（未连接态 `serialPortDevice.disconnected`）：终端连接 `serialPortDevice.connect`（现状）+ **助手连接 `serialPortDevice.connectAssist`**（新命令，图标 `$(pulse)`）；已连接态断开按钮统一、不区分模式；connecting 态不匹配任何按钮（现状）；
- 连接流程完全复用参数选择器（手动配置 + 保存的配置 + 上次使用置顶 + 选中配置子节点直连），仅 `connect(..., 'assist')` 实参不同；快捷配置与上次使用记录按设备身份共享，与模式无关；
- contextValue 三态约定不变；`serialPortDevice.connectAssist` 对齐终端连接只做 inline 按钮、不入右键菜单。

## 10. 命令与本地化

| 命令 | 说明 |
|---|---|
| `serialPortDevice.connectAssist` | 以 Assist 模式连接选中的设备（inline 按钮） |

- 桥 / 记录 / 发送控制均走页内消息，**不新增命令面板命令**；
- 新增用户可见文案全部经 `%...%` / `l10n.t` 双语键（实现批次落 package.nls 与 bundle，键集对称守卫覆盖）。

## 11. 配置

**零新增设置项**。行尾符、显示模式、时间戳显示开关、发送键、发送历史、发送槽内容与间隔值均为页内会话态；渲染上限（5000 条）与批刷间隔（100ms）为模块常量；编码固定 UTF-8 + HEX。

## 12. 测试

| 层 | 用例面 |
|---|---|
| 单测（纯逻辑，零桩） | AssistBuffer：push / drain / seq 单调 / 上限截断与缺口计数 / 双向 dir；发送侧纯函数：行尾符应用矩阵、字面转义解释、HEX 解析（大小写与空白容忍、奇数半字节与非法字符拒绝） |
| 单测（vscode 模块桩） | DataRecorder：行格式、RX 广播与 TX 直调、懒建文件、空 chunk 跳过、按大小分割、写盘失败语义；页脚本守卫（直读 webview/assist.js 可解析、无插值残留）与 data-l 完整性守卫（data-l 键 ⊆ 宿主 L 表） |
| 集成 | `connect(mode='assist')` 生命周期与默认 mode 兼容、重连新缓冲、`.dat` 落盘、桥客户端字节入面板与记录、槽单发与槽循环、顺序发送（快照轮发 / 循环回首 / 幂等拒绝 / 空槽跳过）、文件一次性原发与逐行循环播放、逐行暂停继续与停止复位、记录开关消息经页面消息入口生效 |

面板 UI 交互（按钮 / 滚动 / 布局）归人工验证；用例清单与计数登记 [../Test/开发测试体系.md](../Test/开发测试体系.md) §4 与 §6.10。

## 13. 范围边界（不做）

- GBK 编解码（解码经 full-ICU `TextDecoder` 零依赖可行；编码需 iconv-lite 新运行时依赖）；
- 热切换（Terminal ⇄ Assist 不经断开直换）；
- 全局宏支持（Terminal 专属，语义与核查结论见 §3）；
- 面板跨窗口重载持久化（与 Terminal 一致）；
- DTR/RTS 控制线（需 HAL 契约扩展）；
- 设备枚举与连接生命周期管理（设备须先由用户连接——人在环上）。

## 14. 组件结构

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
    class SerialPortConnectionService {
        +connect(device, config?, label?, mode?)
        -defaultConsumerFactory(mode)
    }
    class SerialPortTerminal {
        主 Consumer（mode=terminal，缺省）
    }
    class SerialPortAssist {
        主 Consumer（mode=assist）
        +onData(data)
        +onClosed()
        +startDataRecording() / stopDataRecording()
        +sendSlot(i, opts) / startSlotInterval(i, opts) / stopSlotInterval(i)
        +startSeqSend(slots, ms, loop) / stopSeqSend()
        +loadSendFile(path, ending) / startFileSend(ms, loop) / pauseFileSend() / resumeFileSend() / stopFileSend()
        +startBridge() / stopBridge()
        -panel: WebviewPanel
        -buffer: SerialPortAssistBuffer
        -dataRecorder: SerialPortDataRecorder
        -bridgeSession: AgentBridgeSession
    }
    class SerialPortAssistBuffer {
        +push(data, dir)
        +drain(sinceSeq)
        -容量 5000 / 批刷 100ms
    }
    class SerialPortDataRecorder {
        +onData(data)
        +recordTx(data)
    }
    class SerialPortAgentBridge {
        stripAnsi = false（Assist 托管）
    }
    class AgentBridgeSession {
        公共工厂（Terminal 与 Assist 共用）
        +start() / stop() / detach()
    }
    class AssistPanel {
        <<WebviewPanel>>
        三显示 / 发送区 / 发送槽 / 文件发送 / 页内记录与桥开关
    }
    SerialPortAssist --|> SerialPortConsumer
    SerialPortDataRecorder --|> SerialPortConsumer
    SerialPortAgentBridge --|> SerialPortConsumer
    SerialPortConnectionService --> SerialPortAssist : mode='assist' 工厂注入
    SerialPortConnectionService --> SerialPortTerminal : mode='terminal' 工厂注入（默认）
    SerialPortAssist --> SerialPortAssistBuffer : 持有
    SerialPortAssist --> AssistPanel : 创建并推送
    SerialPortAssist --> SerialPortDataRecorder : 创建并托管（面板发送与桥出站回调直调 recordTx）
    SerialPortAssist --> AgentBridgeSession : 创建（透传模式）
    AgentBridgeSession --> SerialPortAgentBridge : 构造并注册到连接
```
