
# SerialPortHalImpl 实现

> 目录：`src/hal/SerialPortHalImpl.ts`、`src/hal/sessionPorts.ts`、`src/hal/SerialPortOpenError.ts`、`src/hal/serialPortSignals.ts` ｜ 契约：[SerialPortHal设计.md](SerialPortHal设计.md)

## 1. 定位

SerialPortHal 接口的 serialport 实现。全项目**唯一** import 'serialport' 的文件：底层包的适配、规避与妥协全部发生在此，不得外溢。

## 2. 依赖与风险

- 依赖 `serialport` ^13（原生模块，C++ binding，bindings-cpp）；
- 原生模块在 VS Code 扩展宿主中的风险：`NODE_MODULE_VERSION` 不匹配、平台加载失败、构造/打开失败。上述风险的处理与将来替换后端，均收口在本文件。
- 会话端口枚举依赖 Windows PowerShell（`powershell.exe`）及其内置的 C# 编译器：查询脚本经 `Add-Type` 声明并调用系统接口 `QueryDosDeviceW`。系统工具 `chgport.exe` 在无控制台的进程里调用时不返回，不能作为数据源。派生进程的开销与 PowerShell 被策略阻止的风险在 3.5 收口。

## 3. 实现要点

### 3.1 枚举：listDevices

```ts
async listDevices(options?: { freshSessionPorts?: boolean }): Promise<SerialPortInfo[]> {
  const listed = await SerialPort.list();
  if (options?.freshSessionPorts) {
    await this.sessionPorts.refresh();
  }
  return mergeSessionPorts(listed, this.sessionPorts.drop(listed.map(info => info.path)));
}
```

底层 `SerialPort.list()` 只覆盖 Ports 设备类下的即插即用设备，会话端口由 `SessionPortProvider` 提供，两者合并后返回，契约见 SerialPortHal设计.md 3.5。轮询不带参数，只读缓存；扩展启动扫描、手动刷新与开关打开时传入 `freshSessionPorts`，等待一次新的查询。`drop` 剔除与当前即插即用端口同名的会话条目，返回其余缓存。serialport 的 `PortInfo` 与 HAL 的 `SerialPortInfo` 字段一一对应，无需转换；`exactOptionalPropertyTypes` 下的兼容性由接口的可选字段声明方式保证（见 SerialPortHal设计.md 3.1）。

### 3.2 打开：openPort

```ts
port = new SerialPort({ ...options, autoOpen: false } as ConstructorParameters<typeof SerialPort>[0]);
port.open(error => {
  if (error) { /* 兜底 error 监听 + 尽力关闭 + reject(wrapOpenError(error)) */ }
  else { resolve(new SerialPortHandleImpl(port, options.rtscts)); }
});
```

四项设计决策及其依据：

1. **`autoOpen: false` + 手动 `open(cb)`**：serialport 默认在下一 tick 自动打开，打开失败以 'error' 事件形式发出；手动 open 将打开错误交付给回调，从而在"打开失败"与"运行期错误"之间划出清晰边界 —— 前者 reject，后者归句柄的 `onError` 订阅者；
2. **构造包裹 try/catch**：serialport 对非法参数（空路径、参数越界）会同步抛出异常，**必须**转换为 reject，不得让异常逃逸出 Promise 构造器；
3. **打开失败后的兜底与清理**：失败的端口对象仍可能发出迟到的 'error' 事件，挂 error 监听器兜底防止 Node EventEmitter 的进程异常（对应契约 3.3 的"任何时点存在 error 监听"要求）；随后尽力执行 `port.close()` 清理并忽略关闭错误，最后 reject。
4. **打开失败的类别归一化**：serialport 的 Windows 绑定不带错误码，失败原因只出现在消息文本里（`Opening <端口>: File not found` / `Access denied` / `The parameter is incorrect`），参数校验在构造期以 `TypeError` 同步抛出。`src/hal/SerialPortOpenError.ts` 的 `wrapOpenError` 按这三类特征把错误包装为 `SerialPortOpenError`（保留原始错误），其余错误原样透传；连接服务据类别给出本地化提示。

### 3.3 类型适配点

`as ConstructorParameters<typeof SerialPort>[0]` 是本文件唯一的类型适配：

- HAL 的 `SerialPortOpenOptions` 为上层友好而类型较宽（如 `dataBits?: number`、`parity?: string`；流控直接采用 serialport 的原生字段名 `rtscts?: boolean`）；
- serialport 的选项声明为字面量联合（`dataBits?: 5 | 6 | 7 | 8` 等）；
- 适配发生在 HAL 边界：上层不感知底层约束，非法取值由 serialport 自行抛错并经 3.2 的路径归一为 reject。

### 3.4 句柄：SerialPortHandleImpl

```ts
class SerialPortHandleImpl implements SerialPortHandle {
  constructor(private readonly port: SerialPort) {
    // 兜底监听：防止订阅者未挂载时 error 事件触发进程异常，同时保留错误可观测性
    port.on('error', (error) => { console.error('[serial-port] port error:', error); });
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      this.port.close(() => resolve());
    });
  }

  write(data: Buffer): boolean { return this.port.write(data); }
  onData(listener) { this.port.on('data', listener); }
  onError(listener) { this.port.on('error', listener); }
  onDrain(listener) { this.port.on('drain', listener); }
}
```

- **构造时挂兜底 error 监听**：句柄创建与上层订阅 `onError`（Connection 构造时）之间存在窗口，该监听器保证任何时点 error 事件均有订阅者；监听器带 `console.error` 输出（保留错误可观测性），永不移除；
- **close 的 Promise 化**：底层 close 为回调式，Promise 化后销毁流程可 `await` 清理完成。关闭错误有意忽略（尽力而为语义：销毁路径不值得为关闭失败报错）；
- **write 直通并返回背压信号**：`write` 返回底层 `write` 的背压布尔值（`false` = 缓冲满）；`onDrain` 透传 drain 事件；发送错误仍以 'error' 事件浮现，经 `onError` 订阅者处理。

**控制线**（契约见 SerialPortHal设计.md 3.6）。句柄构造时接收打开参数 `rtscts`，用于确定初态：

```ts
private current: SerialPortSignals; // 构造时取 initialSignals(process.platform, rtscts)

get signals(): SerialPortSignals {
  return this.current;
}

async setSignals(patch: SerialPortSignalPatch): Promise<void> {
  const next = mergeSignals(this.current, patch);
  await new Promise<void>((resolve, reject) => {
    this.port.set({ dtr: next.dtr, rts: next.rts ?? false, brk: false }, error => (error ? reject(error) : resolve()));
  });
  this.current = next;
}
```

- **整态提交**：`@serialport/stream` 的 `set()` 以缺省标志（`dtr: true`、`rts: true`、`brk: false`）补齐未给出的字段，只提交单根线会连带翻转另一根，因此总是提交两线的完整目标态，`brk` 显式为 `false` 以对齐缺省；流控开启时 `mergeSignals` 已拒绝任何 `patch`，不会走到提交；
- **影子状态**：输出线电平读不回来（`get()` 只返回 CTS / DSR / DCD），`current` 是实现维护的状态，只在底层调用成功后更新；
- **逻辑外置**：句柄类依赖原生库不可单测，判定逻辑放在纯函数模块 `src/hal/serialPortSignals.ts`（只依赖 Node 内建类型，不 import `vscode` 与 serialport）：

| 函数 | 职责 |
|---|---|
| `initialSignals(platform, rtscts)` | 打开后的缺省电平：流控打开时 RTS 归驱动管理（`rts: undefined`）；否则 Windows 为 DTR 有效、RTS 无效（绑定打开时置 `DTR_CONTROL_ENABLE`，不开流控时 `RTS_CONTROL_DISABLE`），其他平台底层不显式置位，按驱动缺省两线均有效 |
| `mergeSignals(current, patch)` | 合并目标态：只替换 `patch` 给出的线；流控开启（`rts` 为 `undefined`）时给出任一线即抛 `SerialPortSignalError`（`reason: 'flowControlEnabled'`） |

### 3.5 会话端口枚举：sessionPorts.ts

`src/hal/sessionPorts.ts` 集中会话端口的查询脚本、解析、识别、合并与缓存。它只依赖 Node 内建模块，不 import `vscode` 与第三方包，可直接单测。

**数据源**：会话的设备名映射只能经系统接口 `QueryDosDeviceW` 读取，Node 没有对应 API，因此启动 PowerShell，用 `Add-Type` 声明该接口并调用。查询脚本固定为下面这段，以 `-NoProfile -ExecutionPolicy Bypass -Command` 传入：

```powershell
Add-Type -Name N -Namespace P -MemberDefinition '[DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern uint QueryDosDeviceW(string n, [Out] char[] b, int s);'
$b = New-Object char[] 65536
$n = [P.N]::QueryDosDeviceW([NullString]::Value, $b, $b.Length)
$names = (-join $b).Split([char]0) | Where-Object { $_ -match "^COM\d+$" } | Sort-Object
foreach ($name in $names) { $t = New-Object char[] 1024; [void][P.N]::QueryDosDeviceW($name, $t, $t.Length); $name + " = " + ((-join $t).Split([char]0))[0] }
```

脚本里有两处写法由接口的语义决定：枚举全部设备名须传空指针，而 PowerShell 把 `$null` 传给字符串参数时会变成空字符串，所以用 `[NullString]::Value`；返回值是以空字符分隔的字符串列表，`StringBuilder` 封送时在第一个空字符处截断，所以缓冲用 `char[]`。

输出每行一条映射，形如 `COM11 = \DEVICE\PICASERIALREDIRECTOR\COM11\1\CLIENTPORT:COM11:`，左侧是会话内的 COM 名，右侧是 NT 设备名。

| 函数 | 职责 |
|---|---|
| `buildSessionPortScript()` | 返回上面的查询脚本，是脚本文本的唯一出处 |
| `parseSessionPorts(output)` | 逐行解析 `名称 = 目标`，只保留 `COM` 加数字的名称并统一为大写；无法解析的行忽略 |
| `sessionPortManufacturer(target)` | 映射目标含 `PICASERIALREDIRECTOR` 时返回 `Citrix`，否则返回 `undefined` |
| `mergeSessionPorts(listed, sessionPorts)` | 即插即用设备在前，会话端口按序追加在后；追加条目含 `path`、`sessionTarget`（映射目标）与可识别时的 `manufacturer` |
| `SessionPortProvider.get()` | 同步返回缓存的会话端口（`SessionPort[]`，每项含 `path` 与映射目标 `target`），永不发起查询 |
| `SessionPortProvider.refresh()` | 发起查询并等待结果，返回当前有效的缓存；唯一的查询入口 |
| `SessionPortProvider.drop(paths)` | 从缓存剔除与给定端口名（大小写不敏感）同名的条目，返回其余缓存 |
| `SessionPortProvider.setEnabled(enabled)` | 运行期开关：关闭时清空缓存，之后发起的查询结果不再写入 |

`SessionPortProvider` 的查询与降级规则，常量 `SESSION_PORT_QUERY_TIMEOUT_MS = 10000`。缓存只在查询成功时整体替换：

| 情形 | 行为 |
|---|---|
| 开关关闭、非 Windows 平台，或已因 `ENOENT` 停用 | 功能关闭，`get()` 与 `refresh()` 恒返回空数组，不发起查询 |
| 读取 `get()` | 只返回缓存，永不查询；轮询因此不会改变会话端口 |
| 查询 `refresh()` | 同一时刻至多一个查询在途，重复调用复用在途查询；成功后替换缓存 |
| 查询失败且错误码为 `ENOENT` | PowerShell 不存在，停用至下次扩展激活 |
| 其他查询失败（超时、非零退出） | 保留上一次成功的结果，下次查询再试 |
| 任一查询失败 | 记一条 `console.warn`，同一错误信息只记一次 |
| 同名 | `drop(paths)` 剔除与当前即插即用端口同名的会话条目，每次 `listDevices` 都执行 |

构造参数 `enabled`、`query`（返回命令输出的 Promise）、`platform`、`warn` 全部可注入：单测注入替身，不派生真实进程。工厂 `createSessionPortProvider(enabled)` 组装默认实现，用 `node:child_process` 的 `execFile` 执行 `powershell.exe`，隐藏窗口。

装配：`extension.ts` 创建 `SessionPortProvider` 并经 `halSelection` 传入 `SerialPortHalImpl`。激活时读取设置 `serialPortTerminal.sessionPortEnabled`（缺省关闭）调用 `setEnabled`；开关为开时在视图的初始扫描之后调用 `listDevices({ freshSessionPorts: true })`，即插即用设备先出现，会话端口在查询完成后追加。`workspace.onDidChangeConfiguration` 监听该设置：打开时 `setEnabled(true)` 并立即查询一次，关闭时 `setEnabled(false)` 并扫描一次以移除会话端口，均不需要重启扩展宿主。设备列表的刷新命令调用 `listDevices({ freshSessionPorts: true })`，Detector 轮询调用 `listDevices()`。

## 4. 组件结构

```mermaid
classDiagram
    class SerialPortHalImpl {
        +listDevices()
        +openPort(options)
    }
    class SessionPortProvider {
        +get(): SessionPort[]
        +refresh(): Promise~SessionPort[]~
        +drop(paths): SessionPort[]
        +setEnabled(enabled)
        -cache: SessionPort[]
    }
    class SerialPortHandleImpl {
        +close()
        +write(data): boolean
        +onDrain(listener)
        +onData(listener)
        +onError(listener)
        +signals
        +setSignals(patch)
        -port: SerialPort
    }
    class SerialPortOpenError {
        +failure
        +cause
    }
    SerialPortHalImpl ..> SerialPortHandleImpl : 创建
    SerialPortHandleImpl --> SerialPort : 包装
    SerialPortHalImpl --> SessionPortProvider : 持有
    SerialPortHalImpl ..|> SerialPortHal : 实现
    SerialPortHandleImpl ..|> SerialPortHandle : 实现
    SerialPortHalImpl ..> SerialPortOpenError : wrapOpenError 归一化打开失败
```

## 5. 已知限制

| 限制 | 现状 | 处理方向 |
|---|---|---|
| 打开失败分类依赖底层消息文本 | serialport 的 Windows 绑定不提供错误码，分类按其固定文案匹配（见 3.2） | 绑定升级若改动文案，类别退化为原样透传，不影响可用性；升级 serialport 时复核 `ErrorCodeToString` |
| write 背压信号未消费 | 句柄已暴露 `write(): boolean` 与 `onDrain`，但当前 Consumer 未使用 | 数据泵送类 Consumer 落地时实现「缓冲 + 等 drain」的完整背压处理 |
| close 错误不可见 | 销毁路径有意忽略 | 可加 debug 级日志，避免"关闭失败导致端口泄漏"不可观测 |
| 每次查询启动 PowerShell | 实测一次查询约 0.7 秒，含一次 C# 编译；只在扩展启动、手动刷新与开关打开时发生 | 不需要时关闭设置 `sessionPortEnabled` |
| 会话端口不随客户端设备变化 | 客户端设备移除后会话端口条目保留到下次查询；重新接入的设备须会话侧重新建立映射后才可见 | 点击刷新重新查询；映射由远程会话软件在登录时建立，扩展无法触发 |
| 依赖 PowerShell 执行策略 | 受限制的语言模式或应用控制策略会阻止 `Add-Type`，此时得到空结果并记一条告警 | 按现场策略放宽，或用设置关闭该功能 |
| 控制线初态按平台约定 | `signals` 是影子状态，初态取自平台约定而非读回；Windows 的约定取自绑定源码，其他平台取驱动缺省（未实测） | 首次切换时另一根线的目标态基于记账值；非 Windows 平台使用前实测 |
| 流控开启时不可手动控制 DTR / RTS | 以 `rtscts` 打开后 `setSignals` 一律 reject：RTS 归驱动管理；Windows 标准串口驱动在该模式下拒绝清除 DTR（`ERROR_INVALID_PARAMETER`），而底层库不检查该返回值（COM1 实测，其他驱动未验证） | 需要手动控制时不要开启 RTS/CTS 流控 |
