import { execFile } from 'node:child_process';
import { SerialPortInfo } from './SerialPortHal';

// Windows 会话串口枚举（契约见 doc/Hal/SerialPortHalImpl实现.md §3.5）：会话内的
// DOS 设备名映射只能经系统接口 QueryDosDeviceW 读取，Node 没有对应 API，因此派生
// PowerShell 调用。本模块只依赖 Node 内建模块，不 import vscode 与第三方包，可零桩单测。
export interface SessionPort {
  path: string;
  target: string;
}

export type SessionPortQuery = () => Promise<string>;

export interface SessionPortProviderOptions {
  query: SessionPortQuery;
  enabled?: boolean;
  platform?: NodeJS.Platform;
  warn?: (message: string) => void;
}

export const SESSION_PORT_QUERY_TIMEOUT_MS = 10_000;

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
    const info: SerialPortInfo = { path: port.path, sessionTarget: port.target };
    const manufacturer = sessionPortManufacturer(port.target);
    if (manufacturer !== undefined) {
      info.manufacturer = manufacturer;
    }
    appended.push(info);
  }
  return [...listed, ...appended];
}

export class SessionPortProvider {
  private cache: SessionPort[] = [];
  private enabled: boolean;
  private inFlight: Promise<void> | undefined;
  private disabled = false;
  private readonly warned = new Set<string>();
  private readonly query: SessionPortQuery;
  private readonly platform: NodeJS.Platform;
  private readonly warn: (message: string) => void;

  constructor(options: SessionPortProviderOptions) {
    this.enabled = options.enabled ?? false;
    this.query = options.query;
    this.platform = options.platform ?? process.platform;
    this.warn = options.warn ?? console.warn;
  }

  // 关闭时清空缓存：再次打开后的列表只来自新的查询结果。
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.cache = [];
    }
  }

  // 只读缓存，永不查询：轮询调用它，因此轮询不会改变会话端口。
  get(): SessionPort[] {
    return this.isDisabled() ? [] : [...this.cache];
  }

  // 与当前即插即用端口同名的条目不保留：一个端口名只对应一个可打开的端口，
  // 残留的同名条目会在即插即用设备拔出后顶替出现。
  drop(paths: string[]): SessionPort[] {
    if (this.isDisabled()) {
      return [];
    }
    if (paths.length > 0) {
      const names = new Set(paths.map(path => path.toUpperCase()));
      this.cache = this.cache.filter(port => !names.has(port.path));
    }
    return [...this.cache];
  }

  refresh(): Promise<SessionPort[]> {
    if (this.isDisabled()) {
      return Promise.resolve([]);
    }
    let running = this.inFlight;
    if (!running) {
      running = this.executeQuery();
      this.inFlight = running;
    }
    return running.then(() => [...this.cache]);
  }

  // 开关关闭、非 Windows 平台或已因 ENOENT 停用：功能关闭，不发起查询。
  private isDisabled(): boolean {
    return !this.enabled || this.disabled || this.platform !== 'win32';
  }

  // executeQuery 自身不 reject，调用方只拿有效缓存；失败保留上一次结果。
  private async executeQuery(): Promise<void> {
    try {
      const output = await this.query();
      if (this.isDisabled()) {
        return;
      }
      this.cache = parseSessionPorts(output);
    } catch (error) {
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

export function createSessionPortProvider(enabled = false): SessionPortProvider {
  return new SessionPortProvider({
    enabled,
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
