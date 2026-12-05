
# SerialPortConnection 设计

> 目录：`src/SerialPortConnection/` ｜ 上位文档：[总体架构.md](总体架构.md)

## 1. 定位

本模块包含连接域的两个角色：

- **SerialPortConnectionService** —— 连接生命周期的协调者：载入设备配置、经 HAL 打开串口、创建/销毁 Connection、维护 Device↔Connection 映射、回写连接状态。它承担"建立连接"的全部职责；
- **SerialPortConnection** —— 与单个串口连接绑定的组件：由 Service 在**打开串口成功后**创建，接管已打开的端口句柄，负责数据收发中枢与 Consumer 注册。它承担"持有连接"的职责。

一个 Connection 实例对应一个已建立的连接：实例随打开成功而创建，随断开、拔除或扩展停用而销毁。

## 2. 设计目标

- **存在即连接已建立**：Connection 只构造于打开成功之后，不存在"未连上的 Connection"；
- **状态由 Service 写**：连接状态的唯一写者是 Service；Connection 只读设备信息，不触碰视图与状态；
- **数据中枢**：收发数据统一经过 Connection，Consumer 从 Connection 订阅；
- **自清理**：销毁时关闭端口、注销全部 Consumer，不遗留资源。

## 3. 设备契约

SerialPortDeviceInterface（定义于 Detector 模块）是本模块与设备域之间的契约：

- **只读信息**：`path` 与身份字段供 Connection 识别与展示，遵循"Unknown 为空标记"原则；
- **identity**：由 Detector 按退化链计算，Service 直接用它查询设备配置；
- **状态可写**：`setStatus()` 按约定只由 Service 调用，Connection 只读 `status` getter；
- 具体类对 Connection 不可见：Connection 依赖接口而非 TreeItem，可替换实现、可单测。

## 4. 生命周期

Connection 的存在前提是"有一个已打开且未断开的串口连接"：

```mermaid
stateDiagram-v2
    [*] --> 连接中 : 用户点击连接，Service 打开串口
    连接中 --> Connection存活 : 打开成功，Service 构造 Connection
    连接中 --> [*] : 打开失败，不构造 Connection
    Connection存活 --> [*] : 断开 / 拔除 / 扩展停用
```

| 事件 | 行为 |
|---|---|
| 点击连接且打开成功 | Service 构造 Connection，注入 device 与端口句柄与默认 Consumer（首 Consumer 在句柄订阅前挂载，确保 HAL 画像 onOpen 初始输出可达），置 connected |
| 打开成功但复核不通过 | 打开动作的 await 窗口内设备被拔（removed 链已触发 disconnect 并回写状态）：复核设备不在场或已非 connecting → 关闭句柄、静默放弃，不构造 Connection（防孤儿连接——设备模型消失后销毁请求经 `disconnectByPath` 永久短路，孤儿将持续整个会话且依附 Consumer 不收尾） |
| 打开挂起超时 | 打开动作挂起超过 5 秒（驱动假死等）视为失败：回滚 disconnected + 专属「连接超时」提示，用户可立即重试；迟到的打开成功由竞速兜底关闭（防幽灵句柄占用端口）。重试须等该次在途打开彻底结束（迟到句柄关闭完成）后才发起，见 5.1「同端口打开串行化」 |
| 连接中点击取消 | Service 令本次连接尝试作废（尝试令牌失效）并立即回滚 disconnected，用户可立即重试；迟到的打开结果因令牌失效被关闭，不构造 Connection，也不弹超时提示。在途的打开无法中止，重试等它彻底结束（迟到句柄关闭完成）后才发起，不会误报端口被占用，见 5.1「同端口打开串行化」 |
| 视图点击断开 | Service 销毁 Connection，连带销毁其全部 Consumer，端口在销毁时关闭 |
| 经 SerialPortTerminal 断开 | Terminal 是特殊 Consumer，经 `requestDisconnect` 发起，由 Service 间接销毁 |
| 连接失败 | 不构造 Connection —— 构造时机在打开成功之后，失败仅回滚状态，无销毁负担；提示文案按 HAL 归一化的失败类别本地化（见 5.1） |
| 设备拔除 | Service 订阅 Detector 的 removed 事件，销毁对应 Connection 并清理 |
| 扩展停用 | Service 自身实现 `Disposable` 并注册入 context.subscriptions：停用时框架调用 `dispose()`，逐个关闭端口句柄、注销全部 Consumer、清理连接映射，并把设备状态回写 disconnected；dispose 幂等，之后拒绝新连接 |

> **已知限制（平台行为）**：卸载 / 禁用扩展在扩展宿主重启前**不会执行清理**——宿主进程存活并持有串口句柄，串口持续占用至宿主重启；扩展代码无法拦截该路径（`deactivate` / dispose 为尽力而为，卸载即卸载的路径不同步调用）。窗口关闭 / 重载路径不受影响（进程退出释放全部句柄 + dispose 链优雅收尾）。

### 4.1 断开回传机制

连接创建必须经由 Service；Service 是 Connection 的创建者与持有者，维护 **Device ↔ Connection 映射**（以设备路径为键，与状态键一致）。断开存在两个入口：

- **视图入口**：TreeView 命令转发 → Service 按 device 经映射查找并销毁；
- **Connection 内部入口**（Terminal 发起）：Consumer 经 host 的 `requestDisconnect` 发起，由 Connection 转交 Service。

销毁动作收敛于 Service 单一入口（销毁 Connection → 注销映射 → 状态回写），两处入口不产生第二套销毁逻辑。设备已从 Detector 消失时，销毁请求自然短路，无递归风险；`close()` 的 await 窗口期内并发的断开请求会取到同一 Connection，由销毁与状态回写的幂等性保证结果一致。

## 5. 功能设计

### 5.1 连接流程

```mermaid
flowchart TD
    A[TreeView 命令转发 connect\n（携带 config 与 label，可为默认）] --> B[Service 校验 config 并映射打开参数]
    B --> C[Service 经 HAL 打开串口]
    C -->|成功| C2{复核：同路径仍为\n同一设备模型\n且仍处 connecting}
    C2 -->|通过| D[构造 SerialPortConnection\n注入 device、端口句柄、config、label、\n关闭回调与默认 Consumer\n——首 Consumer 在句柄订阅前挂载]
    C2 -->|窗口内被拔| I[关闭句柄、静默放弃\n不构造 Connection]
    C -->|挂起超过 5 秒| T[超时：提示「连接超时」\n回滚未连接（可重试）\n迟到的打开结果被兜底关闭]
    C -->|用户点击取消| X[令牌失效：回滚未连接\n迟到的打开结果被兜底关闭\n不弹提示]
    T --> W[同端口的下一次打开等在途打开结束\n（句柄关闭完成）后发起]
    X --> W
    D --> F[Service 置状态为已连接]
    C -->|失败| G[提示具体原因]
    G --> H[Service 回滚状态为未连接]
```

- 打开动作在 Service 侧：失败时 Connection 尚未产生，失败路径没有销毁负担；
- **拔除竞态防护**：打开动作为异步，await 窗口内设备可能被拔（removed 事件链触发 disconnect、状态回写 disconnected）。打开成功后复核同路径仍为同一设备模型且仍处 connecting，不满足则关闭句柄静默放弃——设备拔除不是连接失败，不弹错误提示。无此复核将产生孤儿连接：销毁请求经 `disconnectByPath` 永久短路，连接持续整个会话、依附 Consumer 不收尾、映射覆盖不执行旧连接收尾；
- **打开挂起超时**：驱动假死时 `openPort` 可能永不返回，设备将永久停在 connecting（该态不匹配任何连接 / 断开按钮，UI 无重试入口）。打开挂起超过 5 秒视为失败——回滚 disconnected 并弹专属「连接超时」提示，用户可立即重试；竞速中迟到的打开成功其句柄已无人持有，兜底关闭防幽灵句柄占用端口。超时时长为模块常量（5 秒），构造器可选参注入（测试用）。
- **失败原因归一化**：HAL 对可识别的打开失败 reject `SerialPortOpenError`（失败类别：不存在 / 被占用或无权限 / 参数无效，见 [SerialPortHal设计.md](Hal/SerialPortHal设计.md) §3.4），Service 按类别给出本地化文案后以「连接失败: …」提示；不可识别的错误原样展示原始信息；
- **连接尝试令牌**：每次 `connect` 为设备签发新令牌，`cancelConnect` 使当前令牌失效并立即回滚 disconnected。`await` 之后的成功与失败路径都先核对令牌，失效的尝试不改写设备状态、不弹提示，其迟到句柄直接关闭——取消后立即重连时，旧尝试的超时不会打断新尝试；
- **同端口打开串行化**：serialport 不提供取消在途打开的手段，被取代的尝试（取消 / 超时 / 设备移除 / 停用）其 `openPort` 仍在驱动里排队，迟到成功会先占住端口。每次打开尝试登记一个放行信号，句柄经一层包装交出，包装转发契约的全部成员（含控制线 `signals` / `setSignals`），关闭完成才放行；同一路径的下一次打开先等放行、再确认自己未作废，然后才发起——否则会撞上「端口被占用」。等待时间计入新尝试自己的超时：驱动假死使在途打开永不结束时，重试在 5 秒后提示「连接超时」。被取代的尝试若尚未发起打开，轮到它时直接作废，不再占用端口；
- 端口句柄所有权在构造时移交 Connection：此后数据的收发与关闭由 Connection 负责；
- 守卫规则：目标设备状态非 disconnected 时连接请求**必须**被拒绝（防止并发重复打开）。

### 5.2 断开流程

```
注销全部 Consumer → 关闭端口 → 销毁 Connection → Service 置为未连接 → 待轮询移除
```

- 断开后条目保持"未连接"，由 Detector 在下一次扫描中移除（或手动扫描）；
- Connection 销毁前**必须**关闭端口、注销全部订阅；
- 设备拔除由 Detector 事件驱动（§4.1）。

### 5.3 状态事件

Service 每次状态写入后发布 `onDidChangeDeviceStatus`，TreeView 订阅并重渲染；该事件是应用内**唯一**的连接状态词汇表。

## 6. 配置与持久化

连接参数以**命名配置集合**形态存在，完整的配置域设计（数据模型、存储、CRUD、交互向导）见 [SerialPortQuickConfig设计.md](SerialPortQuickConfig设计.md)。本节只定义连接服务的契约：

- `connect(device, config?, label?, mode?)`：连接参数由调用方随连接请求传入（UI 经参数选择器收集）；未传时使用默认值 115200-8-N-1；`label` 为可选的连接标签（随选择器配置名传入，用于终端标题）；`mode` 为可选的连接模式（`'terminal' | 'assist'`，缺省 `'terminal'`），是默认 Consumer 的选型依据，见 §7 与 [SerialPortAssist设计.md](ConsumerDesign/SerialPortAssist设计.md) §3；
- `getConnection(path)`：按设备路径查询当前 Connection（宏发送定位活动设备等场景使用）；
- `getConnectionConfig(path)`：当前连接配置的只读查询，供视图高亮，见 [SerialPortQuickConfig设计.md](SerialPortQuickConfig设计.md) §6.3.1「当前连接高亮」；
- Service 不查询配置存储：配置的选择与传递是视图层职责，扩展不做启动自动连接（避免连接非预期设备引发破坏性事件）；
- 持久化归 SerialPortConfigStore（键为设备身份，换口重插自动找回）。

| 数据 | 键 | 是否持久化 | 说明 |
|---|---|---|---|
| 设备列表 | —— | 否 | 硬件事实，每次启动重新枚举 |
| 命名配置集合（SerialPortQuickConfig[]） | 全局池 `serialPortQuickConfigPool` + 每设备引用 `serialPortDeviceConfigRefs`（引用键=设备身份） | 是 | 用户配置，全局池复用/引用计数，换口重插按身份找回，归 ConfigStore 管理 |
| 上次使用配置（SerialConfig） | 设备身份 | 是 | 选择器置顶「上次使用」 |
| 当前连接状态 | 路径 | 否 | 随进程结束而失效 |

## 7. Consumer 中枢

Consumer 的通用规范见 [SerialPortConsumer设计.md](ConsumerDesign/SerialPortConsumer设计.md)。Connection 对外的注册入口：

- `addConsumer(consumer)`：注册并 attach（注入 host）；同 id 重复注册时先对旧实例执行 `onClosed`；
- `removeConsumer(id)`：注销 Consumer，由其托管的主 Consumer 调用；
- **减为零规则**：某设备的 Consumer 全部移除时，Connection 通知 Service，关闭串口并销毁 Connection，等同于一次断开。

默认 Consumer：Service 在构造 Connection 时经工厂按连接模式注入（先于句柄订阅挂载，onOpen 欢迎输出不丢失）——`terminal`（缺省）注入 SerialPortTerminal，见 [SerialPortTerminal设计.md](ConsumerDesign/SerialPortTerminal设计.md)；`assist` 注入 SerialPortAssist，见 [SerialPortAssist设计.md](ConsumerDesign/SerialPortAssist设计.md) §4。依附型 Consumer（如 SerialPortLogRecorder）由主 Consumer 经 `addConsumer` 注册并托管生命周期，见 [SerialPortLogRecorder设计.md](ConsumerDesign/SerialPortLogRecorder设计.md)。

## 8. 组件结构

```mermaid
classDiagram
    class SerialPortConnectionService {
        +connect(device, config?, label?, mode?)
        +disconnect(device)
        +cancelConnect(device)
        +getConnection(path)
        +getConnectionConfig(path)
        +dispose()
        +onDidChangeDeviceStatus
        -Device↔Connection 映射
    }
    class SerialPortConnection {
        +constructor(device, handle, config, label, onCloseRequested, initialConsumer?)
        +config
        +close / 销毁清理
        +addConsumer(consumer)
        +removeConsumer(id)
    }
    class SerialPortDeviceInterface {
        <<interface>>
        +path
        +status
        +identity
        +身份字段
    }
    SerialPortConnectionService --> SerialPortConnection : new + 注入
    SerialPortConnectionService --> SerialPortDeviceInterface : 写状态
    SerialPortConnection --> SerialPortDeviceInterface : 只读信息
    SerialPortConnectionService --> SerialPortHal : openPort
    SerialPortConnection --> SerialPortHandle : 持有
```
