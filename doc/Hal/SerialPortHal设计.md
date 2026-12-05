
# SerialPortHal 设计

> 目录：`src/hal/` ｜ 实现文档：[SerialPortHalImpl实现.md](SerialPortHalImpl实现.md)

## 1. 定位

HAL（Hardware Abstraction Layer，硬件抽象层）封装串口底层库，向服务层提供两个最小能力：**枚举串口设备**与**打开并读写串口**。服务层只依赖本模块定义的接口，不得触碰任何第三方包。

本文档定义 HAL 的**设计契约**；基于 serialport 包的具体实现见 SerialPortHalImpl实现.md。

## 2. 设计目标

- **最小面**：只回答"当前有哪些串口"与"打开/读写某个串口"，不承载业务语义；
- **隔离底层风险**：原生模块的加载失败、ABI 不匹配、平台差异的处理**必须**收口在实现层，不得泄漏到服务层；
- **可替换、可测试**：服务层只依赖接口；测试可注入替身实现；替换后端（如 web serial）不得触碰业务代码。

## 3. 接口契约

### 3.1 SerialPortInfo —— 设备信息值对象

一次枚举返回的**只读快照**，描述一台物理串口设备。它不承载任何状态（连接状态属于设备域模型）。

| 字段 | 必填 | 语义 |
|---|---|---|
| `path` | 是 | 设备路径（COM3、/dev/ttyUSB0）。打开端口的目标，亦为设备域的状态键 |
| `vendorId` | 否 | 厂商 ID，型号识别与身份退化链的第二级来源 |
| `productId` | 否 | 产品 ID，与 vendorId 组合标识型号 |
| `serialNumber` | 否 | 序列号，身份退化链的首选来源；廉价转接器可能为空或全 0，**必须**由消费方判空判零 |
| `locationId` | 否 | USB 物理位置，无序列号时区分同型号多台设备的次优来源 |
| `manufacturer` | 否 | 厂商名，仅用于展示；会话端口取可识别的供应商标签，见 3.5 |
| `pnpId` | 否 | 即插即用 ID，仅即插即用设备有值。不参与任何逻辑 |
| `sessionTarget` | 否 | 会话端口的设备名映射目标（NT 设备名），仅会话端口有值，是视图识别来源的依据，见 3.5。不参与设备身份计算 |

可选字段统一声明为 `?: string | undefined`：项目开启 `exactOptionalPropertyTypes`，底层库声明文件中的可选字段被解释为 `string | undefined`，显式联合声明保证赋值兼容；消费方一律以 `|| 'Unknown'` 兜底（"Unknown 为空标记"原则，见 SerialPortDeviceDetector设计.md）。

### 3.2 SerialPortOpenOptions —— 打开参数

| 字段 | 必填 | 语义 |
|---|---|---|
| `path` | 是 | 要打开的设备路径 |
| `baudRate` | 是 | 波特率，来自设备配置 |
| `dataBits` | 否 | 数据位（5/6/7/8） |
| `parity` | 否 | 校验方式（none/even/odd/mark/space） |
| `stopBits` | 否 | 停止位（1/1.5/2） |
| `rtscts` | 否 | RTS/CTS 硬件流控。字段名与 serialport 原生选项一致；对应 SerialConfig 的 `flowControl='rtscts'`（none 映射为 false） |

- 与 SerialConfig（见 [SerialPortConnection设计.md](../SerialPortConnection设计.md)）的关系：连接服务把持久化的设备配置**映射**为本结构后调用 `openPort`；
- 刻意不包含 `autoOpen`：打开时机属 HAL 内部事务，上层契约只要求"返回一个已打开的句柄"。

### 3.3 SerialPortHandle —— 已打开端口的句柄

`openPort` 成功后的返回值，是"已建立连接的能力"的载体。上层**不得**接触底层端口对象，一切收发与关闭均经句柄进行。

| 成员 | 契约 |
|---|---|
| `close(): Promise<void>` | 关闭端口，销毁 Connection 前调用；Promise 化，调用方可 `await` 清理完成。实现应当容忍重复调用 |
| `write(data: Buffer): boolean` | 发送数据，返回背压信号（`false` = 内部缓冲已满，调用方应暂停写入、等待 `onDrain`）；运行期错误经 `onError` 通道送达 |
| `onDrain(listener)` | 订阅缓冲区排空事件（背压恢复：`write` 返回 `false` 后，收到 `drain` 再继续写入） |
| `onData(listener)` | 订阅接收数据流；回调顺序**必须**与端口到达顺序一致 |
| `onError(listener)` | 订阅运行期错误（意外断开等）；实现**必须**保证任何时点存在至少一个 error 监听，避免事件无订阅者导致进程异常 |
| `signals` | 控制线当前态，只读：`{ dtr, rts }`。`rts` 为 `undefined` 表示 RTS 由硬件流控占用、不可手动控制。打开后按平台缺省初始化，见 3.6 |
| `setSignals(patch)` | 切换控制线：`patch` 只给出需要改变的线（`dtr?` / `rts?`），未给出的保持不变；失败 reject（流控开启时一律 reject）。见 3.6 |

### 3.4 SerialPortHal —— HAL 门面

服务层唯一入口：

| 成员 | 契约 |
|---|---|
| `listDevices(options?): Promise<SerialPortInfo[]>` | 枚举当前在线设备，返回快照，结果为即插即用设备与会话端口的合并，见 3.5。`options.freshSessionPorts` 为 true 时查询一次会话端口并等待完成，供扩展启动扫描、手动刷新与开关打开时使用；缺省直接返回缓存，轮询使用 |
| `openPort(options): Promise<SerialPortHandle>` | 打开串口。成功 resolve 句柄；失败 reject。可识别的失败以 `SerialPortOpenError` 携带类别（`notFound` 不存在 / `unavailable` 被占用或无权限 / `invalid` 参数无效）与原始错误，由连接服务本地化后提示；不可识别的失败原样 reject |

### 3.5 枚举来源与会话端口

`listDevices()` 的结果由两类来源合并而成：

- **即插即用设备**：底层串口库枚举的 Ports 设备类设备，带 USB 厂商、产品与序列号信息；
- **会话端口**：以会话级设备名映射形式存在的 COM 端口。远程会话把客户端串口重定向进当前登录会话时，端口以这种形式出现，不是即插即用设备节点，底层串口库的枚举看不到它们。

合并契约：

| 规则 | 约定 |
|---|---|
| 去重 | 按 `path` 比较，大小写不敏感；与即插即用端口同名的会话条目不保留在缓存中。一个端口名只对应一个可打开的端口，同名条目是同一端口的两次曝光，不是两台设备 |
| 顺序 | 即插即用设备在前，会话端口按映射表顺序在后 |
| 会话端口条目 | `path` 为 COM 名；`sessionTarget` 为设备名映射目标；`manufacturer` 在映射目标可识别时取供应商标签，否则缺省；其余字段缺省。身份因此落在 `path:` 级，见 [SerialPortDeviceDetector设计.md](../SerialPortDeviceDetector设计.md) §4.1 |
| 查询时机 | 会话端口只在三个时刻查询：扩展启动（开关为开）、设备列表手动刷新、开关从关变开。其余时间只读缓存。轮询只负责即插即用设备，不会新增或移除会话端口；客户端设备移除后会话端口条目保留到下次查询 |
| 查询失败 | 保留上一次成功的结果，不使 `listDevices()` 失败 |
| 可用性 | 会话端口由设置 `serialPortTerminal.sessionPortEnabled` 开关，缺省关闭，仅 Windows 生效，运行期立即生效：打开即查询一次并合并进列表，关闭即从列表移除会话端口（其上的连接随之断开）。查询经 PowerShell 调用系统接口完成，PowerShell 不可用或被策略阻止时降级为无会话端口，既不影响即插即用设备的枚举，也不使 `listDevices()` 失败 |
| 打开 | 与其他 COM 端口相同，经 `openPort({ path })` 打开，没有单独的路径 |

来源合并属于平台细节，收口在实现层：服务层只看到一份 `SerialPortInfo[]`，设备身份链不感知端口来自哪一类来源；视图经 `sessionTarget` 识别会话端口并加来源标记。

### 3.6 控制线（DTR / RTS）

句柄提供 DTR / RTS 两根输出线的运行期控制。这是 HAL 的预留能力：当前没有调用方，供后续功能（手动控制入口、烧录流程）使用。

| 约定 | 说明 |
|---|---|
| 语义 | `setSignals({ dtr?, rts? })` 只改变给出的线。实现保存两线的当前态，每次向底层提交完整目标态：serialport 的 `set()` 以缺省标志（`dtr: true`、`rts: true`、`brk: false`）补齐未给出的字段，只提交单根线会连带翻转另一根 |
| 当前态 | 输出线电平读不回来（底层 `get()` 只返回 CTS / DSR / DCD），`signals` 是实现维护的影子状态 |
| 初态 | 打开后按平台约定初始化：Windows 为 DTR 有效、RTS 无效（绑定在打开时置 `DTR_CONTROL_ENABLE`，不开流控时 `RTS_CONTROL_DISABLE`）；其他平台底层不显式置位，按驱动缺省。见 [SerialPortHalImpl实现.md](SerialPortHalImpl实现.md) §5 |
| 硬件流控 | 以 `rtscts` 打开时不提供手动控制：`signals.rts` 为 `undefined`（RTS 归驱动管理），`setSignals` 给出任一线即 reject `SerialPortSignalError`（`reason: 'flowControlEnabled'`）。RTS 是流控信号本身；DTR 的清除在该模式下被 Windows 串口驱动拒绝而底层库不报错，放行会使影子状态与线路脱节。需要手动控制时不要开启 RTS/CTS 流控；将来的手动控制入口在该模式下置灰禁用 |
| 范围 | 不含 break：底层每次 `set()` 都会清除 break，语义纠缠且使用场景少 |

## 4. 边界

- **不包含**：设备身份计算（设备域）、配置读写（连接域）、状态机（设备域）；
- **错误归一化**：打开失败归一化为带明确原因的 Error，由连接服务提示与回滚；
- 实现类（SerialPortHalImpl）是唯一允许 import 底层包的文件；
- **枚举来源**：即插即用设备与会话端口的合并是实现层职责，服务层不区分来源，见 3.5。

## 5. 组件结构

```mermaid
classDiagram
    class SerialPortHal {
        <<interface>>
        +listDevices()
        +openPort(options)
    }
    class SerialPortInfo {
        +path
        +vendorId / productId / serialNumber
        +locationId / manufacturer / pnpId
        +sessionTarget
    }
    class SerialPortOpenOptions {
        +path / baudRate
        +dataBits / parity / stopBits / rtscts
    }
    class SerialPortHandle {
        <<interface>>
        +close()
        +write(data)
        +onData(listener)
        +onError(listener)
        +onDrain(listener)
        +signals
        +setSignals(patch)
    }
    class SerialPortSignals {
        +dtr: boolean
        +rts: boolean | undefined
    }
    class SerialPortOpenError {
        +failure: notFound / unavailable / invalid
        +cause: Error
    }
    SerialPortHal ..> SerialPortInfo : 返回
    SerialPortHal ..> SerialPortOpenOptions : 入参
    SerialPortHal ..> SerialPortHandle : 返回
    SerialPortHal ..> SerialPortOpenError : openPort 失败 reject
    SerialPortHandle ..> SerialPortSignals : 暴露
```

## 6. 使用方

| 使用方 | 使用的能力 |
|---|---|
| SerialPortDeviceDetector | `listDevices()` —— 轮询枚举 |
| SerialPortConnectionService | `openPort()` —— 建立连接 |
| SerialPortConnection | 持有 `SerialPortHandle` —— 数据收发、关闭端口 |
