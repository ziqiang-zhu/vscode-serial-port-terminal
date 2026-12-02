import { execFile } from 'node:child_process';
import { SerialPortInfo } from './SerialPortHal';

// Windows 会话串口枚举（契约见 doc/Hal/SerialPortHalImpl实现.md §3.5）：会话内的
// DOS 设备名映射只能经系统接口 QueryDosDeviceW 读取，Node 没有对应 API，因此派生
// PowerShell 调用。本模块只依赖 Node 内建模块，不 import vscode 与第三方包，可零桩单测。
export interface SessionPort {
  path: string;
  target: string;
}

export interface SessionPortOptions {
  enabled: boolean;
  ttlMs: number;
}

export type SessionPortQuery = () => Promise<string>;

export interface SessionPortProviderOptions extends SessionPortOptions {
  query: SessionPortQuery;
  platform?: NodeJS.Platform;
  now?: () => number;
  warn?: (message: string) => void;
}

export const SESSION_PORT_QUERY_TIMEOUT_MS = 10_000;
export const DEFAULT_SESSION_PORT_TTL_MS = 30_000;

// 脚本两处写法由接口语义决定：枚举全部设备名须传空指针，而 PowerShell 把 $null
// 传给字符串参数时会降级为空字符串，所以用 [NullString]::Value；返回值以空字符
// 分隔且经 StringBuilder 封送时在首个空字符处截断，所以缓冲用 char[]。
export function buildSessionPortScript(): string {
  return [
    `Add-Type -Name N -Namespace P -MemberDefinition '[DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern uint QueryDosDeviceW(string n, [Out] char[] b, int s);'`,
    '$b = New-Object char[] 65536',
    '$n = [P.N]::QueryDosDeviceW([NullString]::Value, $b, $b.Length)',
    '$names = (-join $b).Split([char]0) | Where-Object { $_ -match "^COM\\d+$" } | Sort-Object',
    'foreach ($name in $names) { $t = New-Object char[] 1024; [void][P.N]::QueryDosDeviceW($name, $t, $t.Length); $name + " = " + ((-join $t).Split([char]0))[0] }',
  ].join('\n');
}

export function parseSessionPorts(output: string): SessionPort[] {
  const ports: SessionPort[] = [];
  const seen = new Set<string>();
  for (const line of output.split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator < 0) {
      continue;
    }
    const name = line.slice(0, separator).trim();
    const target = line.slice(separator + 1).trim();
    const path = name.toUpperCase();
    if (!name || !target || !/^COM\d+$/i.test(name) || seen.has(path)) {
      continue;
    }
    seen.add(path);
    ports.push({ path, target });
  }
  return ports;
}

export function sessionPortManufacturer(target: string): string | undefined {
  return target.toUpperCase().includes('PICASERIALREDIRECTOR') ? 'Citrix' : undefined;
}

// 合并不修改输入：listed 原样保留在前，未冲突的会话端口按序追加在后。
export function mergeSessionPorts(listed: SerialPortInfo[], sessionPorts: SessionPort[]): SerialPortInfo[] {
  const seen = new Set<string>(listed.map(info => info.path.toUpperCase()));
  const appended: SerialPortInfo[] = [];
  for (const port of sessionPorts) {
    const path = port.path.toUpperCase();
    if (seen.has(path)) {
      continue;
    }
    seen.add(path);
    const manufacturer = sessionPortManufacturer(port.target);
    appended.push(
      manufacturer === undefined
        ? { path: port.path, pnpId: port.target }
        : { path: port.path, pnpId: port.target, manufacturer }
    );
  }
  return [...listed, ...appended];
}

export class SessionPortProvider {
  private cache: SessionPort[] = [];
  // 显式联合 undefined：区分「尚无缓存」与「缓存时刻」（同 SerialPortInfo 约定）。
  private fetchedAt: number | undefined;
  private inFlight: Promise<void> | undefined;
  private disabled = false;
  private readonly enabled: boolean;
  private readonly warned = new Set<string>();
  private readonly query: SessionPortQuery;
  private readonly ttlMs: number;
  private readonly platform: NodeJS.Platform;
  private readonly now: () => number;
  private readonly warn: (message: string) => void;

  constructor(options: SessionPortProviderOptions) {
    this.enabled = options.enabled;
    this.query = options.query;
    this.ttlMs = options.ttlMs;
    this.platform = options.platform ?? process.platform;
    this.now = options.now ?? Date.now;
    this.warn = options.warn ?? console.warn;
  }

  // 永不阻塞：无缓存与缓存过期都返回旧值（可能为空）并转入后台刷新，轮询路径只读缓存。
  get(): SessionPort[] {
    if (this.isDisabled()) {
      return [];
    }
    const fetchedAt = this.fetchedAt;
    if (fetchedAt === undefined || this.now() - fetchedAt >= this.ttlMs) {
      void this.ensureInFlight();
    }
    return [...this.cache];
  }

  refresh(): Promise<SessionPort[]> {
    if (this.isDisabled()) {
      return Promise.resolve([]);
    }
    return this.ensureInFlight().then(() => [...this.cache]);
  }

  // 开关关闭、非 Windows 平台、有效期非正或已因 ENOENT 停用：功能关闭，不发起查询。
  private isDisabled(): boolean {
    return !this.enabled || this.disabled || this.platform !== 'win32' || this.ttlMs <= 0;
  }

  private ensureInFlight(): Promise<void> {
    let running = this.inFlight;
    if (!running) {
      running = this.executeQuery();
      this.inFlight = running;
    }
    return running;
  }

  // executeQuery 自身不 reject：后台触发（get）没有 await 方，rejection 必须在此消化。
  private async executeQuery(): Promise<void> {
    try {
      const output = await this.query();
      this.cache = parseSessionPorts(output);
      this.fetchedAt = this.now();
    } catch (error) {
      this.cache = [];
      this.fetchedAt = this.now();
      if (isEnoent(error)) {
        this.disabled = true;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (!this.warned.has(message)) {
        this.warned.add(message);
        this.warn(message);
      }
    } finally {
      this.inFlight = undefined;
    }
  }
}

// ENOENT（powershell.exe 不存在）不随时间恢复：停用至下次扩展激活重造实例。
const isEnoent = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT';

export function createSessionPortProvider(
  options: SessionPortOptions = { enabled: true, ttlMs: DEFAULT_SESSION_PORT_TTL_MS }
): SessionPortProvider {
  return new SessionPortProvider({
    enabled: options.enabled,
    ttlMs: options.ttlMs,
    query: () =>
      new Promise<string>((resolve, reject) => {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', buildSessionPortScript()],
          { timeout: SESSION_PORT_QUERY_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
          (error, stdout) => {
            if (error) {
              reject(error);
              return;
            }
            resolve(stdout);
          }
        );
      }),
  });
}
