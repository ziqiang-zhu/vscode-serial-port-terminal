import { PENDING_LIMIT } from './constants';

// OSC 支：ESC ] 或 C1 OSC（0x9D）起头，参数为任意非控制字符（含空格、冒号、斜杠），
// 以 BEL 或 ST（ESC \、0x9C）终止；须以 ] 起头，ESC ( B 之类的字符集选择序列
// 后跟文本与 BEL 不会被当作 OSC 吞食。CSI / 字符集支沿用终止字节字符集。
const ANSI_ESCAPE_SEQUENCE =
  /(?:\u001B\]|\u009D)[^\u0000-\u0008\u000A-\u001F\u007F\u009B]*(?:\u0007|\u001B\\|\u009C)|[\u001B\u009B][[\]()#;?]*(?:(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~])/g;

const LINE_FEED = 0x0a;

// 行缓冲式 ANSI 剥离（契约见 doc/Test/开发测试体系.md §6.1）：
// 以 \n 为行单位，转义序列不跨行生效；未获得换行时尾行按原始字节保留，
// 等待后续数据，断开收尾经 flush() 剥离刷出。
export class SerialPortAnsiStripper {
  private pending: Buffer = Buffer.alloc(0);

  // 处理一个 chunk：输出其中完整行的剥离结果，尾行保留；尾行超过上限（永不
  // 换行的流）即按整行剥离刷出，防 pending 无界增长。
  process(data: Buffer): Buffer {
    if (data.length > 0) {
      this.pending = Buffer.concat([this.pending, data]);
    }
    const outputs: string[] = [];
    let start = 0;
    for (let i = 0; i < this.pending.length; i++) {
      if (this.pending[i] === LINE_FEED) {
        outputs.push(this.stripLine(this.pending.subarray(start, i + 1)));
        start = i + 1;
      }
    }
    this.pending = this.pending.subarray(start);
    // 半行保护：内容不丢失，仅提前断行；剥离契约不受影响（序列不跨行，整段
    // 剥离与逐行剥离同结果）。
    if (this.pending.length > PENDING_LIMIT) {
      outputs.push(this.stripLine(this.pending));
      this.pending = Buffer.alloc(0);
    }
    return Buffer.from(outputs.join(''), 'utf-8');
  }

  // 断开收尾：剥离并刷出剩余半行，随后状态复位。
  flush(): Buffer {
    if (this.pending.length === 0) {
      return Buffer.alloc(0);
    }
    const rest = this.stripLine(this.pending);
    this.pending = Buffer.alloc(0);
    return Buffer.from(rest, 'utf-8');
  }

  private stripLine(line: Buffer): string {
    return line.toString('utf-8').replace(ANSI_ESCAPE_SEQUENCE, '');
  }
}
