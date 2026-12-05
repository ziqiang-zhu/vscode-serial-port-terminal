import { SerialPort } from 'serialport';
import { ListDevicesOptions, SerialPortHal, SerialPortHandle, SerialPortInfo, SerialPortOpenOptions } from './SerialPortHal';
import { wrapOpenError } from './SerialPortOpenError';
import { SerialPortSignalPatch, SerialPortSignals, initialSignals, mergeSignals } from './serialPortSignals';
import { SessionPortProvider, createSessionPortProvider, mergeSessionPorts } from './sessionPorts';

class SerialPortHandleImpl implements SerialPortHandle {
  private current: SerialPortSignals;

  constructor(
    private readonly port: SerialPort,
    // 打开时的 RTS/CTS 流控：开启后不提供控制线手动控制
    rtscts: boolean
  ) {
    this.current = initialSignals(process.platform, rtscts);
    // 兜底监听：防止无监听时 Node 因 unhandled 'error' 事件崩溃，同时保留错误可观测性。
    port.on('error', (error) => {
      console.error('[serial-port] port error:', error);
    });
  }

  close(): Promise<void> {
    return new Promise(resolve => {
      this.port.close(() => resolve());
    });
  }

  write(data: Buffer): boolean {
    return this.port.write(data);
  }

  onDrain(listener: () => void): void {
    this.port.on('drain', listener);
  }

  onData(listener: (data: Buffer) => void): void {
    this.port.on('data', listener);
  }

  onError(listener: (error: Error) => void): void {
    this.port.on('error', listener);
  }

  get signals(): SerialPortSignals {
    return this.current;
  }

  // 整态提交：底层的 set() 以缺省标志补齐未给出的字段，只提交单根线会连带翻转另一根。
  async setSignals(patch: SerialPortSignalPatch): Promise<void> {
    const next = mergeSignals(this.current, patch);
    await new Promise<void>((resolve, reject) => {
      this.port.set({ dtr: next.dtr, rts: next.rts ?? false, brk: false }, error => (error ? reject(error) : resolve()));
    });
    this.current = next;
  }
}

export class SerialPortHalImpl implements SerialPortHal {
  constructor(private readonly sessionPorts: SessionPortProvider = createSessionPortProvider()) {}

  // 轮询不带参数，只读缓存；启动扫描、手动刷新与开关打开时传入 freshSessionPorts。
  async listDevices(options?: ListDevicesOptions): Promise<SerialPortInfo[]> {
    const listed = await SerialPort.list();
    if (options?.freshSessionPorts) {
      await this.sessionPorts.refresh();
    }
    return mergeSessionPorts(listed, this.sessionPorts.drop(listed.map(info => info.path)));
  }

  openPort(options: SerialPortOpenOptions): Promise<SerialPortHandle> {
    return new Promise((resolve, reject) => {
      let port: SerialPort;
      try {
        port = new SerialPort({ ...options, autoOpen: false } as ConstructorParameters<typeof SerialPort>[0]);
      } catch (error) {
        reject(wrapOpenError(error));
        return;
      }
      port.open(error => {
        if (error) {
          port.on('error', () => {});
          try {
            port.close(() => {});
          } catch {
            // 打开失败后的尽力清理，忽略关闭错误
          }
          reject(wrapOpenError(error));
          return;
        }
        resolve(new SerialPortHandleImpl(port, options.rtscts === true));
      });
    });
  }
}
