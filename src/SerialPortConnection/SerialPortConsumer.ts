import { SerialConfig } from '../SerialPortConfig/SerialPortQuickConfig';

export interface SerialPortConsumerHost {
  readonly path: string;
  readonly config: SerialConfig;
  readonly label: string | undefined;
  send(data: Buffer): boolean;
  requestDisconnect(): void;
  addConsumer(consumer: SerialPortConsumer): void;
  removeConsumer(id: string): void;
  // 写缓冲排空事件（serialport drain）：分块大文件发送的背压等待用；可选——
  // 测试假宿主无需实现。
  onDrain?(listener: () => void): void;
}

export abstract class SerialPortConsumer {
  abstract readonly id: string;
  abstract readonly displayName: string;
  onData?(data: Buffer): void;
  abstract onClosed(): void;
  onError?(error: Error): void;

  private host?: SerialPortConsumerHost;

  public attach(host: SerialPortConsumerHost): void {
    this.host = host;
  }

  protected send(data: Buffer): boolean {
    return this.host?.send(data) ?? false;
  }

  protected requestDisconnect(): void {
    this.host?.requestDisconnect();
  }

  protected addConsumer(consumer: SerialPortConsumer): void {
    this.host?.addConsumer(consumer);
  }

  protected removeConsumer(id: string): void {
    this.host?.removeConsumer(id);
  }

  // 等 serialport 写缓冲排空（send 返回 false 后续写前调用）；宿主不支持
  // drain 时退化为固定等待。超时放行由调用方的断开/停止检查兜底。
  protected waitForDrain(timeoutMs = 2000): Promise<boolean> {
    const host = this.host;
    // 回调内不保留 host 的可选链收窄：先把注册函数绑定出来
    const onDrain = host?.onDrain?.bind(host);
    if (!onDrain) {
      return new Promise(resolve => setTimeout(() => resolve(true), timeoutMs));
    }
    return new Promise(resolve => {
      let settled = false;
      const finish = (value: boolean) => {
        if (settled) { return; }
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(true), timeoutMs);
      onDrain(() => finish(true));
    });
  }
}
