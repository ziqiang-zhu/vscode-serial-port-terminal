# SerialPortAssist（串口助手）设计

> 状态：已实现（产品 1.6.0–1.6.17；Modbus 模式见 1.7.3–1.7.5）｜ 目录：`src/SerialPortConsumer/SerialPortAssist/` ｜ 规范：[SerialPortConsumer设计.md](SerialPortConsumer设计.md) ｜ 上位文档：[../总体架构.md](../总体架构.md) ｜ 关联：[SerialPortAgentBridge设计.md](SerialPortAgentBridge设计.md)、[SerialPortLogRecorder设计.md](SerialPortLogRecorder设计.md)、[SerialPortMacroSender设计.md](SerialPortMacroSender设计.md)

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
| 容量上限 5000 条（常量） | 超限丢弃最旧；截断条数由页内自维护并显示 |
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

暂停滚动、清屏、显示模式切换为页内行为。Modbus 模式下回显区固定为单栏 HEX，并按帧识别结果高亮、着色（§5.6）。

### 5.2 发送

| 项 | 契约 |
|---|---|
| 文本模式 | UTF-8 编码；字面转义解释 `\r` `\n` `\t` `\\`（对齐 MacroSender 先例）；行尾符可选 无 / CR / LF / CRLF（**默认 CR**，对齐终端输入现状），页内会话态 |
| HEX 模式 | 解析十六进制串（大小写不敏感、空白分隔）；奇数半字节拒绝并提示；**不加行尾符**（字节原文精确语义） |
| 发送顺序 | 先 `dataRecorder.recordTx(bytes)`，后 `host.send(bytes)`——TX 时间戳即发送时刻 |
| 发送历史 | 历史为页内会话态（点击回填）；循环发送由发送槽的循环开关、顺序发送与文件逐行发送承担，共用控制面板的发送间隔输入框 |
| 发送键 | 可选 Enter / Shift+Enter（选中组合发送、另一组合插入换行）；Ctrl+Enter 恒发送。页内会话态 |
| 错误提示 | HEX 输入非法时页内即时校验并标红（不与宿主往返）；宿主侧解析失败经 `sendError` 提示 |
| Modbus 模式 | 输入栏换成组帧输入，帧经 HEX 发送通路发出，帧自带 `CR LF` 结束符（§5.6） |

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
| 装载 | 选择文件（宿主对话框）→ 异步读取并按字节扫描切行（`\r\n` / `\n` / `\r` 三种行尾都识别，行尾字节保留在块尾，空行即只发行尾字节的块，不做任何解码），行块缓存；读取失败弹错误提示、不装载；断开与切换装载时释放旧文件缓存 |
| 一次性发送 | 分块写 + 背压（每块 4096 字节，写满内核缓冲等 drain 再续；停止按钮可中止，断开自动中止）——与逐行发送字节等价，二进制安全；播放/暂停/泵送中拒绝 |
| 逐行播放 | 按间隔逐块发送（块 = 含原行尾的行）；支持暂停（保留进度）、继续（从暂停块恢复）、停止（复位回首块）；EOF 停止或循环回首块 |
| 进度 | 页内显示 `当前块/总块数` 与文件名，随 `state` 更新 |
| 间隔 | 与发送槽共用同一输入框；播放/暂停中修改实时生效；循环勾选播放中禁用（启动时固化） |
| 播放守卫 | 播放/暂停/一次性泵送中「选择文件」与「一次性发送」禁用、逐块发送禁用（页面禁用 + 宿主拒绝双保险）；停止按钮可中止泵送 |

行块按序拼接即原文件字节——逐行发送与一次性发送的差异只在节奏。行尾符下拉只作用于发送栏文本发送，不影响文件发送。

### 5.5 面板布局

- 左右两块：左侧回显区与输入栏上下排列，中间为固定分隔条（纯视觉分界，不可拖拽——发送栏高度由内容决定，单行控件等高 29px、与右侧控制面板和工具栏按钮一致，仅随宽度横向换行）；右侧控制面板固定 300px 宽；
- 回显区、输入栏与控制面板三块圆角区域背景取侧边栏同色（`--vscode-sideBar-background`），与编辑器底色形成色差分界；
- 按钮风格：中性实底（次级按钮底色，不使用主题强调蓝）+ 6px 圆角呼应三块面板；全部按钮 1px 边框线（`--vscode-panel-border`）+ 顶部内高光（输入框质感），悬停边框转前景色、底色加深；层级靠字重——主操作（发送、三个文件按钮、顺序发送、Modbus 发送）字重加粗，工具栏四钮与面板按钮同一套；
- 右侧控制面板可收起：两列之间为 6px 热区（顶替列间距，布局宽度不变），窄条按钮（4px 宽、80px 高）平时透明，悬停或键盘聚焦时浮现，高亮取三块边框线同色（`--vscode-panel-border`）；点击收起后面板隐藏、左列扩满，热区贴右缘可再次展开；收起状态存 `globalState`，重开面板按记忆值应用；
- 工具栏一行：连接状态、显示模式选择、暂停滚动、清屏、记录开关、AgentBridge 开关（次级配色）、时间戳与 Modbus 模式勾选项，截断提示靠右；
- 输入栏：发送历史下拉、文本 / HEX 模式选择、多行输入框、行尾符、发送键、发送按钮、HEX 错误提示；Modbus 模式下整栏换成组帧输入栏（§5.6）；
- 控制面板：「文件发送」块（选择文件与文件名、三个等宽操作按钮、循环勾选与间隔输入框同行、进度）与 8 个发送槽，槽区下方为顺序发送行（循环勾选与二态按钮，间隔共用文件发送区的输入框）。

### 5.6 Modbus 模式

面向 Modbus ASCII 帧调试的**页内工作模式**：勾选工具栏「Modbus ASCII」后，输入栏换成按帧字段分栏的组帧输入，回显区按 ASCII 帧逐行显示并标注、着色；取消勾选即恢复原状。模式是页内的组帧与显示辅助，原样收发的数据通路不变，宿主与消息协议零改动——组帧结果以 ASCII 帧的字节文本经 `sendHex` 发出。LRC、ASCII 编解码、字段解析、分帧与色相计算集中在纯逻辑脚本 `webview/assistModbus.js`，页脚本与单元测试共用。协议选 ASCII 而非 RTU 的原因：ASCII 用 `:` 与结束符显式界定帧界，不依赖静默时间与长度推断，帧边界可以精确判定。

| 项 | 契约 |
|---|---|
| 入口 | 工具栏时间戳勾选项之后的勾选项「Modbus ASCII」；页内会话态，默认关，断开态保持可用 |
| 输入栏 | 开启后普通输入栏整体隐藏，改显示组帧输入栏；组帧栏内容驻留页面，退出再进入不丢失 |
| 回显区 | 开启后按 ASCII 帧一行一帧显示帧的原始字符；帧外字节各成一行；显示模式下拉置灰并保留原选择，退出后按原选择重绘 |
| 控制面板 | 文件发送、发送槽与顺序发送不变，仍按原样发送字节（不编码为 ASCII），其发出的字节按普通文本显示 |
| 实现 | 开关只切换 `#leftCol` 上的 `modbus` 类，输入栏的显隐由样式表决定 |

**组帧输入**：至少一栏、至多八栏，进入模式时尚无组帧栏则创建一栏空的。每栏自左至右为「+」、地址、功能码、数据、LRC、发送、删除，栏目名以占位文字显示在各自输入框内，与输入栏发送框的做法相同。栏内控件横向排列、宽度不足时换行，栏间距 6px；栏数不限高、不做内部滚动。

| 栏 | 必填 | 取值 | 说明 |
|---|---|---|---|
| 地址 | 是 | `00`–`F7` | 留空拒绝，避免成为地址 `00` 的广播；显式输入 `00` 允许 |
| 功能码 | 是 | `01`–`7F` | 留空与越界均拒绝 |
| 数据 | 否 | 0–252 字节的十六进制字符 | 只接受十六进制字符（键盘拦截、粘贴剥除），每两位自动插入分隔空格并统一转大写显示；发送时按十六进制解析，空白只作分隔，奇数个字符拒绝发送、不补零 |
| LRC | — | 只读，不可选中 | 其余三栏合法时实时显示 LRC 单字节（大写十六进制），否则留空并显示栏目名占位文字 |

- **帧格式**：`:` + 每字节两字符十六进制 + LRC，`CR LF` 结束；LRC 为地址到数据逐字节求和的两补码，单字节；十六进制收发都接受大小写，发送用大写，三栏输入统一显示为大写。数据上限 252 字节对应最长 513 字符（含 `:` 与 CRLF），与 RTU 的 ADU 上限一致；
- **「+」**：点击在该栏下方插入一栏空的。满八栏时各栏「+」置灰；第八行的「+」不显示但保留占位，使各栏输入框对齐。「删除」移除该栏，仅剩一栏时不可删；
- **发送**：点击「发送」或在地址、功能码、数据任一输入框按 Enter，与发送槽的输入框一致；校验通过后把 ASCII 帧的字符按字节转成十六进制文本（如 `3A 30 31 …`），经 `sendHex` 发出，走宿主既有的 HEX 发送通路。行尾统一用 `CR LF`；发送后不清栏，不进发送历史；
- **校验失败**：三栏只接受十六进制字符——键盘拦非十六进制单字符，粘贴带入的非法字符一并剥掉；发送时地址、功能码、数据按十六进制解析（数据栏空白只作分隔），非法输入框标红，栏下方提示按地址、功能码、数据的顺序取第一个非法栏的文案，数据栏再区分奇数个字符与超过 252 字节，奇数个字符不补零、不静默改数据；重新输入即清除标红与提示；
- **断开**：输入框与发送按钮随发送区一并禁用，「+」与删除保持可用。

**回显识别**：按 ASCII 帧分帧，一帧一行。

- **分帧**：在字节流里找 `:`，往后找第一个 `CR` 或 `LF`，两者之间即一帧（`CR`、`LF`、`CRLF` 三种结束符都接受）；帧外字节各成一个普通行，不标注；
- **跨块到达**：帧可能分多条到达。未等到结束符的片段先以一行「进行中」显示，收全后替换成完整的帧行，不丢字节也不产生半帧行；
- **判定**：帧内字符必须是十六进制且字节数为偶数，最少为地址 + 功能码 + LRC 三字节；LRC 为 0 即通过。功能码最高位为 1 判为异常响应；
- **大小写**：帧文本按规范以大写收发——三栏输入统一就地转换为大写显示，发送的帧总为大写；接收容忍小写，按原样显示、不强制改写；
- **长度上限**：帧内容（`:` + 十六进制 + LRC）超过 511 字符仍无结束符时不可能成帧，按帧外字节处理并继续向后找 `:`；
- **不推断**：不再按功能码推帧长，也不依赖静默时间——帧界完全由 `:` 与结束符给出。

| 条目 | 方向 | 结果 |
|---|---|---|
| `:010300000001FB` | TX | 有效帧：地址 `01`、功能码 `03` 做色块 |
| `:010300000001fb`（小写） | RX | 容忍小写：照常识别并做色块，按原样显示 |
| `:0183027A` | RX | 异常响应：色块并整行置红 |
| `:010300000001FA` | RX | LRC 不符：色块并整行置黄 |
| `:0103` 与 `00000001FB` 分两块到达 | RX | 先显示进行中的一行，收全后成为完整的帧行 |
| `boot ok` | RX | 帧外字节：不标注、不置色 |

**着色与配色**：正常收发保持现有方向色。异常响应的 RX 与校验失败的 RX 整行铺主题的校验提示底色、左缘方向色条加粗到 3px 并改为红、黄、方向标记加粗同色，行内文字颜色与位置不变；高对比度主题没有校验提示底色，只保留加粗的色条与方向标记。TX 从不着色。地址与功能码各占一个色块，色相按字节值以黄金角 137.508° 步进分布，功能码再偏移 180° 以区分两种角色；异常响应的功能码按低 7 位取色，与其请求同色。

| `body` 主题类名 | 色块样式 |
|---|---|
| `vscode-dark`，样式表缺省 | 底色 `hsl(色相, 55%, 30%)`，白字 |
| `vscode-light` | 底色 `hsl(色相, 55%, 84%)`，黑字 |
| `vscode-high-contrast` | 无底色，主题前景色文字，`hsl(色相, 90%, 55%)` 描边 |

色相由页脚本写入色块的自定义属性 `--chip-h`，底色与文字色由样式表按主题类名选择。`body` 的主题类名由 VS Code 的 webview 宿主在每次样式更新时设置，切换主题即时生效，页脚本不判断明暗。深色套对全部取值的最差对比度为 4.75:1，浅色套为 11.98:1。

**逻辑模块**：`webview/assistModbus.js` 为独立静态脚本，`buildHtml()` 在页脚本之前内联；页脚本经 `window.AssistModbus` 调用，单元测试经 `require` 载入。

| 成员 | 契约 |
|---|---|
| `MAX_ROWS` / `MAX_DATA_BYTES` | 组帧栏上限 8、数据栏字节上限 252 |
| `lrc(bytes)` | LRC：逐字节求和的两补码，返回 8 位无符号数 |
| `parseAddress(text)` / `parseFunctionCode(text)` / `parseData(text)` | 地址与功能码为一至两位十六进制：地址 `00`–`F7`、功能码 `01`–`7F`，非法返回 `null`；数据按十六进制解析，空白只作分隔，奇数个字符返回 reason `'odd-length'`、超过 252 字节返回 `'too-long'`，空串得空数组 |
| `groupHex(text)` | 数据栏输入框显示：去空白、统一大写、每两位一组单空格分隔 |
| `composeAsciiFrame(address, functionCode, data)` | ASCII 帧文本：`:` + 大写十六进制 + LRC + `CR LF` |
| `decodeAsciiFrame(text)` | `{ ok: true, address, functionCode, data }` 或 `{ ok: false, reason }`；LRC 不符时仍给出地址与功能码供标注 |
| `createAsciiSplitter()` | 分帧器：`push(text)` 返回 `{ rows, partial }`，`reset()` 丢弃未完成片段，`partial` 为当前进行中的片段 |
| `chipHue(value, role)` | 色相角度，`role` 为 `'addr'` 或 `'fc'` |

分帧器的核心循环如下。`rows` 里每段带 `kind`（`frame` 或 `garbage`），帧段还带判定结果与地址、功能码：

```js
while (index < buffer.length) {
  const start = buffer.indexOf(':', index);
  if (start === -1) {
    rows.push({ kind: 'garbage', text: buffer.slice(index) });
    break;
  }
  if (start > index) {
    rows.push({ kind: 'garbage', text: buffer.slice(index, start) });
  }
  let end = start + 1;
  while (end < buffer.length && !isTerminator(buffer.charCodeAt(end))) {
    end += 1;
  }
  if (end >= buffer.length) {
    const fragment = buffer.slice(start);
    if (fragment.length > FRAME_CHARS_MAX) {
      rows.push({ kind: 'garbage', text: fragment.slice(0, FRAME_CHARS_MAX) });
      index = start + FRAME_CHARS_MAX;
      continue;
    }
    carry = fragment;
    break;
  }
  rows.push(frameRow(buffer.slice(start, end)));
  index = end;
  while (index < buffer.length && isTerminator(buffer.charCodeAt(index))) {
    index += 1;
  }
}
```

页脚本只在 Modbus 模式下分帧：开启时把既有条目按序重新喂给分帧器，之后每条新条目喂一次；未完成的片段先显示为「进行中」的一行，收全后替换为完整的帧行；清屏时重置分帧器并丢弃进行中的行。

发送一帧：

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as 页脚本 assist.js
    participant M as assistModbus.js
    participant H as SerialPortAssist
    U->>P: 点击「发送」或在输入框按 Enter
    P->>M: parseAddress / parseFunctionCode / parseData
    M-->>P: 字段字节或 null
    alt 三栏均合法
        P->>M: composeAsciiFrame
        M-->>P: ASCII 帧文本（含 CR LF）
        P->>H: sendHex，text 为帧字符的十六进制
        H->>H: 既有 HEX 发送通路，记录 TX 并入缓冲
    else 存在非法栏
        P->>P: 标红并在栏下方提示
    end
```

回显分帧：

```mermaid
sequenceDiagram
    participant H as SerialPortAssist
    participant P as 页脚本 assist.js
    participant M as assistModbus.js
    H->>P: append，每 100ms 批刷
    loop 每条新条目
        P->>M: splitter.push(条目文本)
        M-->>P: rows（帧或帧外字节）、partial
    end
    P->>P: 帧行按地址与功能码做色块，异常与坏 LRC 加着色类；partial 显示为进行中的一行
```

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
- **公共工厂（已实现为 `AgentBridgeSession` 类）**：startBridge 流程（读 `agentBridge.*` 配置 → 选端口 → 构造 → 注册 → listen → 呈现）Terminal 与 Assist 双消费方共用——owner 回调（addConsumer/removeConsumer）+ presenter 三回调注入呈现差异：`onChange`（任意状态迁移，Terminal = 状态栏拉模型 refreshLogContext / Assist = 强制推送 state）、`onStarted`（Terminal toast / Assist 强制推送 state）、`onFailed`（双侧 host toast，复用既有文案键）；`bridgeStarting` 重入守卫随会话走（选端口窗口持锁、listen 窗口由 active 守卫自然拦截），防双开竞态；listen 返回后校验桥归属（未被 stop 介入才采纳地址并上报），拦截停止与 listening 竞态下迟到的成功上报；
- **桥客户端字节可见**：桥第 6 参 `onOutboundBytes` 由 Assist 接线为 `observeOutbound(bytes)` = `dataRecorder?.recordTx(bytes)` + `buffer.push(bytes,'tx')`——桥客户端操作以 TX 行实时入面板并入 `.dat`，与面板发送同权可见（桥已自行 send，回调不重复发送）；readonly 桥该回调天然不触发；
- 状态栏 `AgentBridge <host:port>` 常驻与 `· N` 计数为**全局桥指示，跟随最近交互面**——确定性两步解析，每次刷新从当前状态重算、与事件先后顺序无关（面板隐藏/终端切换双事件竞态天然收敛）：①活动串口终端有桥优先显示（`activeTerminal` 接线）；②否则最近可见的 Assist 面板有桥则显示（实例可见性标记 + `lastVisibleAssist`，`onDidChangeViewState` 维护；装配层注入 `collectVisibleAssistBridge` provider——避免 Terminal ↔ Assist 循环依赖；点击复制同源回退）；③都没有则隐藏。**对等性语义**：运行中的桥在焦点迁往无桥表面时同样从指示器消失（与终端切换行为一致）；Assist 桥状态迁移（开/停/计数）经 `refreshAgentBridgeStatus` 触发重算，与页内开关按钮的推送并行不悖。

## 8. WebviewPanel 与消息协议

- 每 Assist 连接一个 Panel；页面为独立静态文件（`webview/assist.css`、`assist.body.html`、页脚本 `assist.js` 与纯逻辑脚本 `assistModbus.js`），`buildHtml()` 运行时读取组装——CSP nonce + 内联样式机制不变；文案宿主侧 `l10n.t` 定值后经 JSON 岛（`window.__ASSIST__`）下发、`data-l` 元素由页脚本启动填充（webview 无 l10n 运行时——对齐 ConsoleView 先例）；
- 宿主 → 页：

| 消息 | 负载 | 时机 |
|---|---|---|
| `append` | `{entries: [{seq, ts, dir, bytes}]}` | 100ms 批刷 |
| `state` | `{connection, recording, file?, bridge: {active}, seq: {active}}` | 状态变化（变更检测后才推送） |
| `sendError` | `{reason: 'odd-length' \| 'invalid-char'}` | 发送校验失败（宿主侧 HEX 解析失败时下发，页内发送栏展示对应错误提示） |

`file` 为 `{name, total, index, active, paused, pumping}`，未装载文件时缺省。`seq.active` 表示顺序发送是否运行中。

- 页 → 宿主：`ready`（页就绪/重载握手，宿主整体重放缓冲现存量）、`sendText` / `sendHex`、`recordStart` / `recordStop`、`bridgeStart` / `bridgeStop`、`slotSend` / `slotIntervalStart` / `slotIntervalStop` / `seqSend` / `seqStop`、`pickSendFile` / `sendFileOnce` / `startFileSend` / `pauseFileSend` / `resumeFileSend` / `stopFileSend` / `updateFileSendInterval`；发送历史、发送槽内容与显示模式切换 / 清屏 / 暂停滚动同为**页内行为不经协议**（§5.1），Modbus 模式切换与组帧亦同（§5.6），组帧结果经 `sendHex` 发出；
- 断开后（`state.connection` 转入 `closed`）：页内横幅提示「已断开」，并禁用发送区（含 Modbus 组帧栏的输入框与发送按钮）、记录与桥开关、文件选择与三个操作按钮、间隔输入框、全部槽控件与顺序发送控件，槽循环按钮与顺序发送按钮文案复位；面板保留可回看。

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

**零新增设置项**。行尾符、显示模式、时间戳显示开关、发送键、发送历史、发送槽内容、间隔值、Modbus 模式开关与组帧栏内容均为页内会话态；渲染上限（5000 条）与批刷间隔（100ms）为模块常量；编码固定 UTF-8 + HEX。

## 12. 测试

| 层 | 用例面 |
|---|---|
| 单测（纯逻辑，零桩） | AssistBuffer：push / drain / seq 单调 / 上限截断与缺口计数 / 双向 dir；发送侧纯函数：行尾符应用矩阵、字面转义解释、HEX 解析（大小写与空白容忍、奇数半字节与非法字符拒绝）、文件字节分行（原行尾保留 / 空行 / 三种行尾 / 拼接等价）；AssistModbus：LRC 向量、字段解析与边界、组帧（含 CRLF）、解帧与失败原因、流式分帧（跨块 / 多帧 / 结束符 / 帧外字节）、输入分组显示、色相计算，配色对比度守卫直读 assist.css，深浅两套底色对全部取值不低于 4.5:1（§5.6） |
| 单测（vscode 模块桩） | DataRecorder：行格式、RX 广播与 TX 直调、懒建文件、空 chunk 跳过、按大小分割、写盘失败语义；页脚本守卫（直读 webview/assist.js 与 assistModbus.js 可解析、无插值残留）与 data-l 完整性守卫（data-l 键 ⊆ 宿主 L 表） |
| 集成 | `connect(mode='assist')` 生命周期与默认 mode 兼容、重连新缓冲、`.dat` 落盘、桥客户端字节入面板与记录、槽单发与槽循环、顺序发送（快照轮发 / 循环回首 / 幂等拒绝 / 空槽跳过）、文件一次性原发与逐行循环播放、逐行暂停继续与停止复位、记录开关消息经页面消息入口生效 |

面板 UI 交互（按钮 / 滚动 / 布局）归人工验证；用例清单与计数登记 [../Test/开发测试体系.md](../Test/开发测试体系.md) §4 与 §6.10。

## 13. 范围边界（不做）

- GBK 编解码（解码经 full-ICU `TextDecoder` 零依赖可行；编码需 iconv-lite 新运行时依赖）；
- 热切换（Terminal ⇄ Assist 不经断开直换）；
- 全局宏支持（Terminal 专属，语义与核查结论见 §3）；
- 面板跨窗口重载持久化（与 Terminal 一致）；
- DTR/RTS 手动控制入口——HAL 控制线能力见 [SerialPortHal设计.md](../Hal/SerialPortHal设计.md) §3.6，面板不提供操作入口；
- Modbus 主站语义（轮询、请求响应配对、寄存器表）——Modbus 模式只做帧的组帧与分帧标注；
- Modbus RTU 协议的收发与识别——面板按 ASCII 协议工作，RTU 的帧界依赖静默与长度推断，无法精确判定；
- 帧外字节的标注——只有 `:` 至结束符之间的内容按帧处理，其余按普通文本显示；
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
    class AssistModbus {
        <<WebviewScript>>
        LRC / 字段解析 / 组帧与解帧 / 分帧 / 色相
        +lrc(bytes)
        +parseAddress(text) / parseFunctionCode(text) / parseData(text)
        +composeAsciiFrame(address, functionCode, data)
        +decodeAsciiFrame(text)
        +createAsciiSplitter()
        +chipHue(value, role)
    }
    class AssistPanel {
        <<WebviewPanel>>
        三显示 / 发送区 / 发送槽 / 文件发送 / 页内记录与桥开关 / Modbus 模式
    }
    SerialPortAssist --|> SerialPortConsumer
    SerialPortDataRecorder --|> SerialPortConsumer
    SerialPortAgentBridge --|> SerialPortConsumer
    SerialPortConnectionService --> SerialPortAssist : mode='assist' 工厂注入
    SerialPortConnectionService --> SerialPortTerminal : mode='terminal' 工厂注入（默认）
    SerialPortAssist --> SerialPortAssistBuffer : 持有
    SerialPortAssist --> AssistPanel : 创建并推送
    AssistPanel --> AssistModbus : 页内调用
    SerialPortAssist --> SerialPortDataRecorder : 创建并托管（面板发送与桥出站回调直调 recordTx）
    SerialPortAssist --> AgentBridgeSession : 创建（透传模式）
    AgentBridgeSession --> SerialPortAgentBridge : 构造并注册到连接
```
