import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { SerialPortConsumer, SerialPortConsumerHost } from '../../SerialPortConnection/SerialPortConsumer';
import { AgentBridgeSession } from '../SerialPortAgentBridge/AgentBridgeSession';
import { buildLogFilePath } from '../SerialPortLogFiles';
import { AssistBridgeStatusBarInfo, refreshAgentBridgeStatus } from '../SerialPortTerminal/SerialPortTerminal';
import { ASSIST_BUFFER_LIMIT, SerialPortAssistBuffer } from './SerialPortAssistBuffer';

// 最近可见的 Assist 面板（状态栏确定性解析的数据源——设计 §7）：面板可见性翻转
// 时更新（visible → 记录、hidden → 若指向自己则清除）。状态栏解析与事件顺序无关：
// 每次刷新都从「活动终端桥 → 最近可见面板桥 → 隐藏」重算，双事件竞态天然收敛。
let lastVisibleAssist: SerialPortAssist | undefined;
import { SerialPortDataRecorder } from './SerialPortDataRecorder';
import {
  AssistLineEnding,
  DEFAULT_LINE_ENDING,
  applyLineEnding,
  interpretEscapes,
  isLineEnding,
  parseHexInput,
  splitFileLines,
} from './assistFormat';

// 宿主 → 页下行消息（契约见 doc/ConsumerDesign/SerialPortAssist设计.md §8）。
interface AppendMessage {
  type: 'append';
  entries: { seq: number; ts: number; dir: 'rx' | 'tx'; bytes: number[] }[];
}

interface StateMessage {
  type: 'state';
  connection: 'connected' | 'closed';
  recording: boolean;
  file: { name: string; total: number; index: number; active: boolean; paused: boolean } | undefined;
  bridge: { active: boolean };
  seq: { active: boolean };
}

interface SendErrorMessage {
  type: 'sendError';
  reason: 'odd-length' | 'invalid-char';
}

// 页 → 宿主上行消息：发送 / 记录开关 / 桥控制 / 槽发送 / 文件发送（发送历史与
// 发送槽内容为页内行为，不经协议——设计 §5.1/§8；显示模式 / 清屏 / 暂停滚动
// 同为页内行为）。
interface ReadyMessage {
  type: 'ready';
}

interface SendTextMessage {
  type: 'sendText';
  text?: unknown;
  lineEnding?: unknown;
}

interface SendHexMessage {
  type: 'sendHex';
  text?: unknown;
}

interface RecordToggleMessage {
  type: 'recordStart' | 'recordStop';
}

interface BridgeMessage {
  type: 'bridgeStart' | 'bridgeStop';
}

// 文件发送：选文件（宿主对话框）→ 装载（字节切行缓存）→
// 一次性原发 / 逐行播放（暂停/继续/停止状态机；循环 = 文件周期发送）；
// 播放/暂停中不受理装载与一次性发送（页面同步禁用，宿主双保险）。
interface FileMessage {
  type: 'pickSendFile' | 'sendFileOnce' | 'startFileSend' | 'stopFileSend' | 'pauseFileSend' | 'resumeFileSend' | 'updateFileSendInterval';
  interval?: unknown;
  loop?: unknown;
}

// 槽发送面板：8 个输入槽各自独立——单发 / 循环开关；槽内容驻留页面，
// 宿主只收构建参数并按槽号管理循环定时器（多槽并发 = 字节交织，如实呈现）。
interface SlotMessage {
  type: 'slotSend' | 'slotIntervalStart' | 'slotIntervalStop';
  index?: unknown;
  mode?: unknown;
  text?: unknown;
  lineEnding?: unknown;
  interval?: unknown;
}

// 顺序发送：8 槽按序轮发——启动时一次捕获全部槽内容快照，运行中不重取；
// 空槽跳过；与槽循环 / 文件发送并行交织（互斥哲学：只守自身幂等与断开）。
interface SeqMessage {
  type: 'seqSend' | 'seqStop';
  interval?: unknown;
  loop?: unknown;
  slots?: unknown;
}

export interface SlotSendOptions {
  mode: 'text' | 'hex';
  text: string;
  lineEnding: AssistLineEnding;
}

const FLUSH_INTERVAL_MS = 100;

export interface AssistBridgeStatus {
  address: string;
  readonly: boolean;
  clients: number;
}

/** 最近可见面板的运行中桥（状态栏解析第 2 步的数据源；无则 undefined → 隐藏）。 */
export function collectVisibleAssistBridge(): AssistBridgeStatus | undefined {
  const assist = lastVisibleAssist;
  if (!assist || !assist.isVisible || !assist.isBridgeActive()) {
    return undefined;
  }
  const address = assist.getBridgeAddress();
  if (!address) {
    return undefined;
  }
  return { address, readonly: assist.getBridgeReadonly(), clients: assist.getBridgeClients() };
}

export class SerialPortAssist extends SerialPortConsumer {
  readonly id = 'serialPortAssist';
  readonly displayName = 'Serial Port Assist';

  // 右侧控制面板收起状态存 globalState：重开面板按记忆值应用（§5.5）
  private ctrlCollapsed: boolean;
  constructor(private readonly storage?: vscode.Memento) {
    super();
    this.ctrlCollapsed = this.storage?.get<boolean>('assistControlCollapsed', false) === true;
  }

  private panel: vscode.WebviewPanel | undefined;
  private readonly buffer = new SerialPortAssistBuffer();
  private dataRecorder: SerialPortDataRecorder | undefined;
  private bridgeSession: AgentBridgeSession | undefined;
  // 槽循环定时器表：槽号 → 循环定时器；多槽并发 = 字节交织如实呈现。
  private readonly slotTimers = new Map<number, ReturnType<typeof setInterval>>();
  private readonly slotBytes = new Map<number, Buffer>();
  // 文件发送：loadSendFile 时按字节切行并缓存（每块含自己的原行尾字节，空行
  // 只发行尾字节）——一次性发送与逐行发送同源，均为文件原样字节。
  // 播放状态机：playing（定时器在跑）/ paused（暂停——停表保留进度）/ 停止（复位
  // 重头）；断开自动停（复位）。
  private sendFileRaw: Buffer | undefined;
  private sendFileName = '';
  private sendFileLines: Buffer[] = [];
  private sendFileIndex = 0;
  private sendFileTimer: ReturnType<typeof setInterval> | undefined;
  private sendFileLoop = false;
  private sendFilePaused = false;
  // 一次性发送分块写泵运行中：写块→（写满内核缓冲等 drain）→续块，断开/停止中止。
  private sendFilePumping = false;
  // 暂停/继续沿用启动时的间隔（记忆于启动时刻）。
  private sendFileIntervalMs = 100;
  // 顺序发送：8 槽按序轮发状态机（对齐文件逐行发送模板）——启动时快照、
  // 无暂停（二态按钮）、EOF 停止或循环回首非空槽；断开自动停（复位）。
  private seqBytes: Buffer[] = [];
  private seqIndex = 0;
  private seqTimer: ReturnType<typeof setInterval> | undefined;
  private seqLoop = false;
  private seqIntervalMs = 100;
  private hostPath = '';
  // 面板可见性（onDidChangeViewState 维护）——状态栏确定性解析的第 2 步依据。
  private panelVisible = false;

  public get isVisible(): boolean {
    return this.panelVisible;
  }
  private disconnected = false;
  // 100ms 批刷：seq 已推送水位 + 变更检测（无增量且状态未变时零 postMessage）。
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private pushedSeq = 0;
  private lastConnection: 'connected' | 'closed' | undefined;
  private lastRecording = false;
  private lastFileIndex = -1;
  private lastSeqActive = false;

  public get devicePath(): string {
    return this.hostPath;
  }

  public attach(host: SerialPortConsumerHost): void {
    super.attach(host);
    this.hostPath = host.path;
    const title = `${host.path} · ${host.label ?? String(host.config.baudRate)}`;
    // retainContextWhenHidden：宿主缓冲是事实源，但页内已渲染内容与显示模式等
    // 会话态不应随标签页隐藏而丢失（对齐虚拟设备控制台先例）。
    const panel = vscode.window.createWebviewPanel('serialPortAssist', title, { viewColumn: vscode.ViewColumn.Active }, {
      enableScripts: true,
      retainContextWhenHidden: true
    });
    this.panel = panel;
    this.panelVisible = true;
    lastVisibleAssist = this;
    // 用户关页 = 断开（对齐 Terminal「关闭面板即断开」）；断开后的关页走下方
    // disconnected 守卫自然短路，不产生二次销毁请求。
    panel.onDidDispose(() => {
      this.panel = undefined;
      this.stopFlushTimer();
      if (!this.disconnected) {
        this.requestDisconnect();
      }
    });
    panel.webview.onDidReceiveMessage(message => this.onPageMessage(message));
    // 面板可见性翻转 = 焦点面信号：可见 → 记录为最近可见面板；隐藏 → 清除指向。
    // 两种翻转都触发状态栏重算（确定性解析，与事件先后顺序无关——设计 §7）。
    panel.onDidChangeViewState(({ webviewPanel }) => {
      this.panelVisible = webviewPanel.visible;
      if (webviewPanel.visible) {
        lastVisibleAssist = this;
      } else if (lastVisibleAssist === this) {
        lastVisibleAssist = undefined;
      }
      refreshAgentBridgeStatus();
    });
    panel.webview.html = this.buildHtml();
    // 页脚本就绪前 postMessage 会丢：页加载完成后经 ready 握手拉取全量
    // （onPageMessage 'ready'，页重载后同样适用）。
    this.startFlushTimer();
  }

  public onData(data: Buffer): void {
    if (this.disconnected) {
      return;
    }
    this.buffer.push(data, 'rx');
  }

  public onClosed(): void {
    this.disconnected = true;
    // 依附 Consumer（记录器/桥）随 Connection 收尾链拿到 onClosed，此处仅清
    // 引用；把缓冲内尚未推送的条目与「已断开」状态推完（面板保留可回看——
    // 对齐 Terminal 断开不销毁视图的关闭行为约定），随后停批刷。
    this.dataRecorder = undefined;
    this.bridgeSession?.detach();
    this.bridgeSession = undefined;
    this.stopAllSlotIntervals();
    this.stopSeqSend();
    this.stopFileSend();
    // 断开释放文件缓存（重连后需重新选择装载）
    this.sendFileRaw = undefined;
    this.sendFileLines = [];
    this.flush();
    this.postState(true);
    this.stopFlushTimer();
    // 最近可见面板清除 + 全局桥状态栏刷新（若状态栏正显示本会话的桥，随断开清除）。
    if (lastVisibleAssist === this) {
      lastVisibleAssist = undefined;
    }
    refreshAgentBridgeStatus();
  }

  /** 开始数据记录（页内「记录」开关 / 集成断言入口）：懒建文件由记录器自管。 */
  public startDataRecording(): void {
    if (this.dataRecorder) {
      return;
    }
    try {
      this.dataRecorder = new SerialPortDataRecorder(buildLogFilePath(this.hostPath, 'dat'));
      this.addConsumer(this.dataRecorder);
      this.postState(true);
    } catch (error) {
      vscode.window.showErrorMessage(vscode.l10n.t('Failed to start log: {0}', `${error}`));
    }
  }

  public stopDataRecording(): void {
    if (!this.dataRecorder) {
      return;
    }
    const recorder = this.dataRecorder;
    this.dataRecorder = undefined;
    // removeConsumer 触发记录器 onClosed（关流 + 「已保存」提示）。
    this.removeConsumer(recorder.id);
    this.postState(true);
  }

  public isRecording(): boolean {
    return this.dataRecorder !== undefined;
  }

  /** 槽单发：按槽构建字节立即发送（不清槽内容）；HEX 非法推送 sendError。 */
  public sendSlot(index: number, options: SlotSendOptions): boolean {
    if (this.disconnected) {
      return false;
    }
    const built = this.buildOutbound(options.mode, options.text, options.lineEnding);
    if ('error' in built) {
      if (built.error !== 'empty') {
        const error: SendErrorMessage = { type: 'sendError', reason: built.error };
        void this.panel?.webview.postMessage(error);
      }
      return false;
    }
    this.transmit(built.bytes);
    return true;
  }

  /** 槽循环启动：捕获槽字节按共享间隔循环 transmit；同槽重复启动幂等拒绝。 */
  public startSlotInterval(index: number, options: SlotSendOptions & { interval: number }): boolean {
    if (this.disconnected || this.slotTimers.has(index)) {
      return false;
    }
    const built = this.buildOutbound(options.mode, options.text, options.lineEnding);
    if ('error' in built) {
      if (built.error !== 'empty') {
        const error: SendErrorMessage = { type: 'sendError', reason: built.error };
        void this.panel?.webview.postMessage(error);
      }
      return false;
    }
    this.slotBytes.set(index, built.bytes);
    this.slotTimers.set(
      index,
      setInterval(() => {
        if (this.disconnected) {
          this.stopSlotInterval(index);
          return;
        }
        const bytes = this.slotBytes.get(index);
        if (bytes) {
          this.transmit(bytes);
        }
      }, Math.max(20, options.interval))
    );
    return true;
  }

  public stopSlotInterval(index: number): void {
    const timer = this.slotTimers.get(index);
    if (timer) {
      clearInterval(timer);
      this.slotTimers.delete(index);
      this.slotBytes.delete(index);
    }
  }

  private stopAllSlotIntervals(): void {
    for (const timer of this.slotTimers.values()) {
      clearInterval(timer);
    }
    this.slotTimers.clear();
    this.slotBytes.clear();
  }

  public isSlotIntervalActive(index: number): boolean {
    return this.slotTimers.has(index);
  }

  /** 顺序发送启动：捕获全部非空槽字节快照按序轮发；自身重复启动幂等拒绝。 */
  public startSeqSend(slots: (SlotSendOptions | undefined)[], interval: number, loop: boolean): boolean {
    if (this.disconnected || this.seqTimer) {
      return false;
    }
    const bytes: Buffer[] = [];
    for (const options of slots) {
      if (!options || typeof options.text !== 'string' || options.text.length === 0) {
        continue;
      }
      const built = this.buildOutbound(options.mode, options.text, options.lineEnding);
      if ('error' in built) {
        if (built.error !== 'empty') {
          const error: SendErrorMessage = { type: 'sendError', reason: built.error };
          void this.panel?.webview.postMessage(error);
        }
        return false;
      }
      bytes.push(built.bytes);
    }
    if (bytes.length === 0) {
      return false;
    }
    this.seqBytes = bytes;
    this.seqIndex = 0;
    this.seqLoop = loop;
    this.seqIntervalMs = Math.max(20, interval);
    this.seqTimer = setInterval(() => {
      if (this.disconnected) {
        this.stopSeqSend();
        return;
      }
      const chunk = this.seqBytes[this.seqIndex];
      if (!chunk) {
        // EOF：循环回首非空槽继续，否则防御性停止（正常路径被下面的末槽急停覆盖）
        if (this.seqLoop) {
          this.seqIndex = 0;
          return;
        }
        this.stopSeqSend();
        return;
      }
      this.transmit(chunk);
      this.seqIndex += 1;
      // 末槽急停（无循环）：发出最后一个非空槽即停止，指示与状态立即翻转
      if (this.seqIndex >= this.seqBytes.length && !this.seqLoop) {
        this.stopSeqSend();
      }
    }, this.seqIntervalMs);
    this.postState(true);
    return true;
  }

  /** 顺序发送停止：清定时器并复位（重新开始从首非空槽轮发）。 */
  public stopSeqSend(): void {
    if (this.seqTimer) {
      clearInterval(this.seqTimer);
    }
    this.seqTimer = undefined;
    this.seqBytes = [];
    this.seqIndex = 0;
    // 停止即推送状态（seq.active=false）——页面按钮文案随之翻转。
    this.postState(true);
  }

  public isSeqSendActive(): boolean {
    return this.seqTimer !== undefined;
  }

  /** 选择发送文件（宿主对话框，不经页面传内容）；返回路径或取消。 */
  public async pickSendFile(): Promise<string | undefined> {
    const picked = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: vscode.l10n.t('Select file')
    });
    return picked?.[0]?.fsPath;
  }

  /** 装载发送文件：异步读取后按字节切行（块含原行尾字节）；失败弹提示并返回 0。 */
  public async loadSendFile(filePath: string): Promise<number> {
    // 切换装载先释放旧缓存（读失败则旧文件不再保留——换文件即换装）
    this.sendFileRaw = undefined;
    this.sendFileLines = [];
    this.sendFileIndex = 0;
    let raw: Buffer;
    try {
      raw = await fs.promises.readFile(filePath);
    } catch {
      void vscode.window.showErrorMessage(vscode.l10n.t('Failed to read file: {0}', path.basename(filePath)));
      return 0;
    }
    this.sendFileRaw = raw;
    this.sendFileName = path.basename(filePath);
    this.sendFileLines = splitFileLines(raw);
    this.sendFileIndex = 0;
    return this.sendFileLines.length;
  }

  /** 文件一次性发送：分块写 + 背压等待（断开或停止即中止）；播放/暂停/泵送中拒绝。 */
  public async sendFileOnce(): Promise<boolean> {
    if (this.disconnected || this.sendFileTimer || this.sendFilePaused || this.sendFilePumping || !this.sendFileRaw || this.sendFileRaw.length === 0) {
      return false;
    }
    const chunkSize = 4096;
    this.sendFilePumping = true;
    this.postState(true);
    try {
      let offset = 0;
      while (offset < this.sendFileRaw.length) {
        if (this.disconnected || !this.sendFilePumping) {
          break; // 断开或用户停止：中止泵送
        }
        // write 返回 false = 数据已入内核待发队列：续写前等 drain 排空
        const accepted = this.transmit(this.sendFileRaw.subarray(offset, offset + chunkSize));
        offset += chunkSize;
        if (!accepted && offset < this.sendFileRaw.length) {
          await this.waitForDrain();
        }
      }
    } finally {
      this.sendFilePumping = false;
      this.postState(true);
    }
    return true;
  }

  /** 文件逐块发送（loop = EOF 后循环，即文件周期发送）；断开自动停。 */
  public startFileSend(interval: number, loop: boolean): boolean {
    if (this.disconnected || this.sendFileTimer || this.sendFilePumping || this.sendFileLines.length === 0) {
      return false;
    }
    this.sendFileIndex = 0;
    this.sendFileLoop = loop;
    this.sendFilePaused = false;
    this.sendFileIntervalMs = Math.max(20, interval);
    this.sendFileTimer = setInterval(() => this.runFileTick(), this.sendFileIntervalMs);
    this.postState(true);
    return true;
  }

  /** 逐块发送的单拍：断开自动停；EOF 停止或循环回首块。 */
  private runFileTick(): void {
    if (this.disconnected) {
      this.stopFileSend();
      this.postState(true);
      return;
    }
    const line = this.sendFileLines[this.sendFileIndex];
    if (!line) {
      // EOF（循环关闭时理论上已被上面的末块急停覆盖，防御性保留）：停止
      if (this.sendFileLoop) {
        this.sendFileIndex = 0;
        return;
      }
      this.stopFileSend();
      this.postState(true);
      return;
    }
    this.transmit(line);
    this.sendFileIndex += 1;
    // 末块急停（无循环）：发出最后一块即停止，指示与状态立即翻转
    if (this.sendFileIndex >= this.sendFileLines.length && !this.sendFileLoop) {
      this.stopFileSend();
      this.postState(true);
    }
  }

  /** 暂停逐块播放：停表保留进度（sendFileIndex 不变），继续时从当前块恢复。 */
  public pauseFileSend(): void {
    if (this.sendFileTimer) {
      clearInterval(this.sendFileTimer);
      this.sendFileTimer = undefined;
      this.sendFilePaused = true;
      this.postState(true);
    }
  }

  /** 继续逐块播放：从暂停位置恢复（进度保留，间隔沿用启动值）；无暂停/已发完则拒绝。 */
  public resumeFileSend(): boolean {
    if (this.disconnected || this.sendFileTimer || this.sendFilePumping || !this.sendFilePaused || this.sendFileLines.length === 0) {
      return false;
    }
    this.sendFilePaused = false;
    this.sendFileTimer = setInterval(() => this.runFileTick(), this.sendFileIntervalMs);
    this.postState(true);
    return true;
  }

  /** 播放/暂停中实时调整逐块间隔（空闲态调用无效果并返回 false）。 */
  public updateFileSendInterval(interval: number): boolean {
    if (!this.sendFileTimer && !this.sendFilePaused) {
      return false;
    }
    this.sendFileIntervalMs = Math.max(20, interval);
    if (this.sendFileTimer) {
      clearInterval(this.sendFileTimer);
      this.sendFileTimer = setInterval(() => this.runFileTick(), this.sendFileIntervalMs);
    }
    this.postState(true);
    return true;
  }

  /** 停止逐块播放：清定时器（真正停止发送）并复位进度（重新开始从首块播放）。 */
  public stopFileSend(): void {
    if (this.sendFileTimer) {
      clearInterval(this.sendFileTimer);
    }
    this.sendFileTimer = undefined;
    this.sendFilePaused = false;
    this.sendFilePumping = false; // 一次性泵送随停止中止（泵循环检测后退出）
    this.sendFileIndex = 0;
    // 停止即推送状态（file.active=false）——页面按钮文案与进度随之翻转；
    // 漏推会让页面停在「停止逐行」态。
    this.postState(true);
  }

  public isFileSendActive(): boolean {
    return this.sendFileTimer !== undefined;
  }

  public isFileSendPaused(): boolean {
    return this.sendFilePaused && !this.sendFileTimer;
  }

  public getSendFileProgress(): { name: string; total: number; index: number; active: boolean; paused: boolean; pumping: boolean } | undefined {
    if (!this.sendFileLines.length) {
      return undefined;
    }
    return {
      name: this.sendFileName,
      total: this.sendFileLines.length,
      index: Math.min(this.sendFileIndex, this.sendFileLines.length),
      active: this.sendFileTimer !== undefined,
      paused: this.sendFilePaused,
      pumping: this.sendFilePumping
    };
  }

  /** 开始桥（页内开关 / 集成入口）：透传模式，出站字节经 observeOutbound 记录回显。 */
  public async startBridge(): Promise<void> {
    if (this.disconnected) {
      return;
    }
    await this.ensureBridgeSession().start();
    this.postState(true);
  }

  public stopBridge(): void {
    this.bridgeSession?.stop();
    this.postState(true);
  }

  public isBridgeActive(): boolean {
    return this.bridgeSession?.active ?? false;
  }

  public getBridgeAddress(): string | undefined {
    return this.bridgeSession?.bridgeAddress;
  }

  public getBridgeReadonly(): boolean {
    return this.bridgeSession?.isReadonly ?? false;
  }

  public getBridgeClients(): number {
    return this.bridgeSession?.clients ?? 0;
  }

  /** 桥客户端字节（即将写入串口）：记录 + 面板回显——桥已自行 send，不再重复。 */
  public observeOutbound(bytes: Buffer): void {
    this.dataRecorder?.recordTx(bytes);
    this.buffer.push(bytes, 'tx');
  }

  // 桥会话懒建（公共工厂，AgentBridge设计 §4 / Assist设计 §7）：stripAnsi 恒
  // 透传 false；出站回调接线 observeOutbound（桥客户端字节 → 记录 + 面板回显）；
  // 页内推模型呈现——任意桥状态迁移即强制推送 state。
  private ensureBridgeSession(): AgentBridgeSession {
    if (!this.bridgeSession) {
      this.bridgeSession = new AgentBridgeSession(
        {
          addConsumer: consumer => this.addConsumer(consumer),
          removeConsumer: id => this.removeConsumer(id)
        },
        {
          // 页内推模型（postState）+ 全局状态栏刷新（状态栏解析为确定性重算，
          // 无需事件携带面板身份）。
          onChange: () => {
            this.postState(true);
            refreshAgentBridgeStatus();
          },
          onStarted: () => {
            this.postState(true);
            refreshAgentBridgeStatus();
          },
          onFailed: error => {
            refreshAgentBridgeStatus();
            void vscode.window.showErrorMessage(vscode.l10n.t('Failed to start Agent Bridge: {0}', `${error}`));
          }
        },
        false,
        bytes => this.observeOutbound(bytes)
      );
    }
    return this.bridgeSession;
  }

  /** 诊断/集成断言用：当前缓冲快照（含 rx/tx 双向条目）。 */
  public snapshotEntries() {
    return this.buffer.snapshot();
  }

  private startFlushTimer(): void {
    if (this.flushTimer) {
      return;
    }
    this.flushTimer = setInterval(() => this.flush(), FLUSH_INTERVAL_MS);
  }

  private stopFlushTimer(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = undefined;
    }
  }

  private flush(): void {
    const panel = this.panel;
    if (!panel) {
      return;
    }
    const entries = this.buffer.drain(this.pushedSeq);
    const last = entries.at(-1);
    if (last) {
      this.pushedSeq = last.seq;
      const message: AppendMessage = {
        type: 'append',
        entries: entries.map(entry => ({
          seq: entry.seq,
          ts: entry.ts,
          dir: entry.dir,
          bytes: Array.from(entry.bytes)
        }))
      };
      void panel.webview.postMessage(message);
    }
    this.postState(false);
  }

  private postState(force: boolean): void {
    const panel = this.panel;
    if (!panel) {
      return;
    }
    const connection = this.disconnected ? 'closed' : 'connected';
    const recording = this.dataRecorder !== undefined;
    const file = this.getSendFileProgress();
    const fileIndex = file?.index ?? -1;
    const seqActive = this.seqTimer !== undefined;
    const changed =
      force ||
      connection !== this.lastConnection ||
      recording !== this.lastRecording ||
      fileIndex !== this.lastFileIndex ||
      seqActive !== this.lastSeqActive;
    if (!changed) {
      return;
    }
    this.lastConnection = connection;
    this.lastRecording = recording;
    this.lastFileIndex = fileIndex;
    this.lastSeqActive = seqActive;
    const message: StateMessage = {
      type: 'state',
      connection,
      recording,
      file,
      bridge: {
        active: this.isBridgeActive()
      },
      seq: { active: seqActive }
    };
    void panel.webview.postMessage(message);
  }

  private onPageMessage(message: unknown): void {
    const msg = message as { type?: string };
    if (!msg || typeof msg.type !== 'string') {
      return;
    }
    if (msg.type === 'ready') {
      // 页（重）加载后重置推送水位：把宿主缓冲现存量整体重发，恢复回看内容。
      this.pushedSeq = 0;
      this.flush();
      this.postState(true);
      return;
    }
    // 冻结态（已断开）忽略一切发送；ready 握手不涉及发送不受此限。
    if (this.disconnected) {
      return;
    }
    if (msg.type === 'sendText' || msg.type === 'sendHex') {
      const { text, lineEnding } = msg as SendTextMessage;
      if (typeof text !== 'string' || text.length === 0) {
        return;
      }
      const ending: AssistLineEnding = isLineEnding(lineEnding) ? lineEnding : DEFAULT_LINE_ENDING;
      const mode = msg.type === 'sendHex' ? 'hex' : 'text';
      const built = this.buildOutbound(mode, text, ending);
      if ('error' in built) {
        if (built.error !== 'empty') {
          const error: SendErrorMessage = { type: 'sendError', reason: built.error };
          void this.panel?.webview.postMessage(error);
        }
        return;
      }
      this.transmit(built.bytes);
      return;
    }
    if (msg.type === 'recordStart') {
      this.startDataRecording();
      return;
    }
    if (msg.type === 'recordStop') {
      this.stopDataRecording();
      return;
    }
    if (msg.type === 'bridgeStart') {
      void this.startBridge();
      return;
    }
    if (msg.type === 'bridgeStop') {
      this.stopBridge();
      return;
    }
    if (msg.type === 'slotSend' || msg.type === 'slotIntervalStart' || msg.type === 'slotIntervalStop') {
      const m = msg as SlotMessage;
      const index = Number(m.index);
      if (!Number.isInteger(index) || index < 1 || index > 8) {
        return;
      }
      const mode = m.mode === 'hex' ? 'hex' : 'text';
      const text = typeof m.text === 'string' ? m.text : '';
      const lineEnding = isLineEnding(m.lineEnding) ? m.lineEnding : DEFAULT_LINE_ENDING;
      if (msg.type === 'slotSend') {
        this.sendSlot(index, { mode, text, lineEnding });
      } else if (msg.type === 'slotIntervalStart') {
        this.startSlotInterval(index, { mode, text, lineEnding, interval: Number(m.interval) || 0 });
      } else {
        this.stopSlotInterval(index);
      }
      return;
    }
    if (msg.type === 'seqSend' || msg.type === 'seqStop') {
      const m = msg as SeqMessage;
      if (msg.type === 'seqStop') {
        this.stopSeqSend();
        return;
      }
      const rawSlots = Array.isArray(m.slots) ? m.slots : [];
      const slots: (SlotSendOptions | undefined)[] = [];
      for (const raw of rawSlots.slice(0, 8)) {
        if (!raw || typeof raw !== 'object') {
          slots.push(undefined);
          continue;
        }
        const entry = raw as SlotMessage;
        slots.push({
          mode: entry.mode === 'hex' ? 'hex' : 'text',
          text: typeof entry.text === 'string' ? entry.text : '',
          lineEnding: isLineEnding(entry.lineEnding) ? entry.lineEnding : DEFAULT_LINE_ENDING
        });
      }
      this.startSeqSend(slots, Number(m.interval) || 0, m.loop === true);
      return;
    }
    if (msg.type === 'pickSendFile' || msg.type === 'sendFileOnce' || msg.type === 'startFileSend' || msg.type === 'stopFileSend' || msg.type === 'updateFileSendInterval') {
      if (msg.type === 'pickSendFile') {
        if (this.sendFileTimer || this.sendFilePaused || this.sendFilePumping) {
          return; // 播放/暂停/泵送中不受理装载（页面同步禁用，宿主双保险）
        }
        void (async () => {
          const picked = await this.pickSendFile();
          if (!picked) {
            return;
          }
          await this.loadSendFile(picked);
          this.postState(true);
        })();
      } else if (msg.type === 'sendFileOnce') {
        void this.sendFileOnce();
      } else if (msg.type === 'startFileSend') {
        const m = msg as FileMessage;
        this.startFileSend(Number(m.interval) || 0, m.loop === true);
      } else if (msg.type === 'stopFileSend') {
        this.stopFileSend();
      } else if (msg.type === 'updateFileSendInterval') {
        const m = msg as FileMessage;
        this.updateFileSendInterval(Number(m.interval) || 0);
      } else {
        this.stopFileSend();
      }
      return;
    }
    if (msg.type === 'pauseFileSend') {
      this.pauseFileSend();
      return;
    }
    if (msg.type === 'resumeFileSend') {
      this.resumeFileSend();
      return;
    }
    if (msg.type === 'setCtrlCollapsed') {
      // 收起状态持久化到 globalState：重开面板按记忆值应用（§5.5）
      this.ctrlCollapsed = (msg as { collapsed?: unknown }).collapsed === true;
      void this.storage?.update('assistControlCollapsed', this.ctrlCollapsed);
    }
  }

  /** 发送字节构建：文本模式 = 转义解释 + 行尾符 + UTF-8；HEX 模式 = 解析校验。 */
  private buildOutbound(
    mode: 'text' | 'hex',
    text: string,
    lineEnding: AssistLineEnding
  ): { bytes: Buffer } | { error: 'odd-length' | 'invalid-char' | 'empty' } {
    if (mode === 'hex') {
      const result = parseHexInput(text);
      if (!result.ok) {
        return { error: result.reason };
      }
      if (result.bytes.length === 0) {
        return { error: 'empty' };
      }
      return { bytes: result.bytes };
    }
    const prepared = applyLineEnding(interpretEscapes(text), lineEnding);
    if (prepared.length === 0) {
      return { error: 'empty' };
    }
    return { bytes: Buffer.from(prepared, 'utf-8') };
  }

  private transmit(bytes: Buffer): boolean {
    // 先记录后发送（TX 时间戳即发送时刻——设计 §5.2）；桥客户端字节经
    // 桥回调进入同一漏斗。返回 send 的背压信号（false = 写缓冲满，调用方等 drain）。
    this.dataRecorder?.recordTx(bytes);
    this.buffer.push(bytes, 'tx');
    return this.send(bytes);
  }

  private buildHtml(): string {
    const nonce = Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
    // 界面文案集中在宿主侧 l10n 定值后经 JSON 岛下发（webview 无 l10n 运行时——
    // 对齐虚拟设备控制台先例）。页面静态文件（webview/assist.css / assist.body.html /
    // assist.js / assistModbus.js）由构建链拷贝进 dist 与 out-test，纯逻辑脚本
    // assistModbus.js 在页脚本之前内联。
    const L = {
      connected: vscode.l10n.t('Connected'),
      disconnected: vscode.l10n.t('Disconnected: {0}', this.hostPath),
      displayMode: vscode.l10n.t('Display'),
      modeHex: vscode.l10n.t('HEX'),
      modeAscii: vscode.l10n.t('ASCII'),
      modeMixed: vscode.l10n.t('Mixed'),
      timestamp: vscode.l10n.t('Timestamp'),
      pauseScroll: vscode.l10n.t('Pause scroll'),
      resumeScroll: vscode.l10n.t('Resume scroll'),
      clear: vscode.l10n.t('Clear'),
      startRecording: vscode.l10n.t('Start recording'),
      stopRecording: vscode.l10n.t('Stop recording'),
      startBridge: vscode.l10n.t('Start Agent Bridge'),
      stopBridge: vscode.l10n.t('Stop Agent Bridge'),
      sendControl: vscode.l10n.t('Send Control'),
      fileSend: vscode.l10n.t('File send'),
      pickFile: vscode.l10n.t('Pick file'),
      sendFile: vscode.l10n.t('Send file'),
      sendLines: vscode.l10n.t('Send lines'),
      stopLines: vscode.l10n.t('Stop lines'),
      pauseLines: vscode.l10n.t('Pause lines'),
      resumeLines: vscode.l10n.t('Resume lines'),
      seqSend: vscode.l10n.t('Send sequence'),
      stopSeqSend: vscode.l10n.t('Stop sequence'),
      sendKey: vscode.l10n.t('Send key'),
      loop: vscode.l10n.t('Loop'),
      stop: vscode.l10n.t('Stop'),
      history: vscode.l10n.t('History'),
      interval: vscode.l10n.t('Interval (ms)'),
      empty: vscode.l10n.t('No data yet. Device output and sent bytes will appear here.'),
      truncated: vscode.l10n.t('{0} older entries hidden'),
      sendModeText: vscode.l10n.t('Text'),
      sendModeHex: vscode.l10n.t('HEX'),
      textPlaceholder: vscode.l10n.t('Text to send (supports \\r \\n \\t escapes), Ctrl+Enter to send'),
      hexPlaceholder: vscode.l10n.t('Hex bytes to send, e.g. 55 85 11 94'),
      lineEnding: vscode.l10n.t('Line ending'),
      endingNone: vscode.l10n.t('None'),
      endingCR: vscode.l10n.t('CR'),
      endingLF: vscode.l10n.t('LF'),
      endingCRLF: vscode.l10n.t('CRLF'),
      send: vscode.l10n.t('Send'),
      errOddLength: vscode.l10n.t('Hex input must contain an even number of digits.'),
      errInvalidChar: vscode.l10n.t('Hex input contains invalid characters.'),
      modbusMode: vscode.l10n.t('Modbus ASCII'),
      mbAddress: vscode.l10n.t('Address'),
      mbFunctionCode: vscode.l10n.t('Function code'),
      mbData: vscode.l10n.t('Data'),
      mbCrc: vscode.l10n.t('LRC'),
      mbInsertRow: vscode.l10n.t('Insert row below'),
      mbRemoveRow: vscode.l10n.t('Remove row'),
      mbErrAddress: vscode.l10n.t('Address is required and must be 00–F7.'),
      mbErrFunctionCode: vscode.l10n.t('Function code is required and must be 01–7F.'),
      mbErrDataOdd: vscode.l10n.t('Data must contain an even number of hex characters.'),
      mbErrDataLong: vscode.l10n.t('Data must not exceed 252 bytes.'),
      collapseCtrl: vscode.l10n.t('Collapse send control'),
      expandCtrl: vscode.l10n.t('Expand send control'),
    };
    const read = (name: string) => fs.readFileSync(path.join(__dirname, 'webview', name), 'utf8');
    const payload = JSON.stringify({ L, renderLimit: ASSIST_BUFFER_LIMIT, ctrlCollapsed: this.ctrlCollapsed });
    return `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
${read('assist.css')}
</style>
</head>
<body>
${read('assist.body.html')}
<script nonce="${nonce}">window.__ASSIST__ = ${payload};</script>
<script nonce="${nonce}">
${read('assistModbus.js')}
</script>
<script nonce="${nonce}">
${read('assist.js')}
</script>
</body>
</html>`;
  }
}

