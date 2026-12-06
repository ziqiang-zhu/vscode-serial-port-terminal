import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';

// 契约（doc/ConsumerDesign/SerialPortAssist设计.md §5.6）：Modbus 模式的纯逻辑与
// 页脚本共用同一个静态文件 webview/assistModbus.js——该文件不经 tsc 编译，这里直接
// require 源文件。CRC 为 CRC-16/MODBUS（多项式 0xA001 反射、初值 0xFFFF，帧内低字节
// 在前）。帧识别为逐帧推进的流式规则：帧可能分多条到达，调用方把未收全的字节带到
// 下一条。色块配色直读 webview/assist.css。纯函数（零依赖）。

interface AssistModbus {
  readonly MAX_ROWS: number;
  readonly MAX_DATA_BYTES: number;
  crc16(bytes: number[]): number;
  parseAddress(text: string): number | null;
  parseFunctionCode(text: string): number | null;
  parseData(text: string): { ok: true; bytes: number[] } | { ok: false; reason: 'invalid-char' | 'too-long' };
  groupHex(text: string): string;
  composeFrame(address: number, functionCode: number, data: number[]): number[];
  analyseEntry(bytes: number[], dir: 'tx' | 'rx', pending: { bytes: number[] } | null): {
    head: boolean;
    status: 'plain' | 'exception' | 'crc-error';
    pending: { bytes: number[] } | null;
  };
  chipHue(value: number, role: 'addr' | 'fc'): number;
}

type Rgb = [number, number, number];

const webviewDir = path.join(__dirname, '..', '..', '..', 'src', 'SerialPortConsumer', 'SerialPortAssist', 'webview');

const modbus = require(path.join(webviewDir, 'assistModbus.js')) as AssistModbus;

const bytes = (text: string): number[] =>
  text.length === 0 ? [] : text.split(' ').map((pair) => parseInt(pair, 16));

const withCrc = (address: number, functionCode: number, data: number[]): number[] =>
  modbus.composeFrame(address, functionCode, data);

// 把整帧的最后一个字节改掉，得到校验不通过的帧
const flipLastByte = (frame: number[]): number[] =>
  frame.map((byte, index) => (index === frame.length - 1 ? byte ^ 0x01 : byte));

// 按到达顺序识别一串条目，返回「帧头  状态  待续字节数」串，模拟页脚本对待续帧的传递
const outcomes = (dir: 'tx' | 'rx', chunks: number[][]): string[] => {
  let pending: { bytes: number[] } | null = null;
  return chunks.map((chunk) => {
    const result = modbus.analyseEntry(chunk, dir, dir === 'rx' ? pending : null);
    if (dir === 'rx') { pending = result.pending; }
    return (result.head ? 'head ' : '- ') + result.status + ' ' + (result.pending ? result.pending.bytes.length : 0);
  });
};

const hexToRgb = (text: string): Rgb =>
  [1, 3, 5].map((start) => parseInt(text.slice(start, start + 2), 16)) as Rgb;

const hslToRgb = (hue: number, saturation: number, lightness: number): Rgb => {
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const secondary = chroma * (1 - Math.abs(((hue / 60) % 2) - 1));
  const [r, g, b] = hue < 60 ? [chroma, secondary, 0]
    : hue < 120 ? [secondary, chroma, 0]
    : hue < 180 ? [0, chroma, secondary]
    : hue < 240 ? [0, secondary, chroma]
    : hue < 300 ? [secondary, 0, chroma]
    : [chroma, 0, secondary];
  const match = lightness - chroma / 2;
  return [(r + match) * 255, (g + match) * 255, (b + match) * 255];
};

// WCAG 对比度：两色的相对亮度之比
const contrast = (first: Rgb, second: Rgb): number => {
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const luminance = ([r, g, b]: Rgb): number => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  const a = luminance(first);
  const b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

describe('assistModbus（Modbus 组帧纯函数）', () => {
  it('#1 crc16 matches the standard check value', () => {
    assert.equal(modbus.crc16(Array.from(Buffer.from('123456789'))), 0x4b37);
  });

  it('#2 crc16 matches known Modbus vectors', () => {
    // 帧体 → 线上 CRC 两字节（低字节在前），期望值即 高字节 << 8 | 低字节
    const vectors: Array<[string, number]> = [
      ['01 03 00 00 00 0a', 0xcdc5],
      ['01 03 00 00 00 01', 0x0a84],
      ['01 83 02', 0xf1c0],
      ['01 06 00 01 00 64', 0xe1d9],
      ['01 04 00 00 00 02', 0xcb71],
      ['80 01 00 00', 0x2478],
    ];
    for (const [text, expected] of vectors) {
      assert.equal(modbus.crc16(bytes(text)), expected, text);
    }
  });

  it('#3 a composed frame has zero CRC residue', () => {
    assert.equal(modbus.crc16(modbus.composeFrame(0x01, 0x03, bytes('00 00 00 0a'))), 0);
  });

  it('#4 parseAddress accepts 00-F7 and rejects the rest', () => {
    assert.equal(modbus.parseAddress('00'), 0x00);
    assert.equal(modbus.parseAddress('01'), 0x01);
    assert.equal(modbus.parseAddress('f7'), 0xf7);
    assert.equal(modbus.parseAddress('F7'), 0xf7);
    assert.equal(modbus.parseAddress(' 0a '), 0x0a);
    for (const text of ['', 'f8', 'ff', '100', 'abc', 'g1']) {
      assert.equal(modbus.parseAddress(text), null, JSON.stringify(text));
    }
  });

  it('#5 parseFunctionCode accepts 01-7F and rejects the rest', () => {
    assert.equal(modbus.parseFunctionCode('01'), 0x01);
    assert.equal(modbus.parseFunctionCode('0F'), 0x0f);
    assert.equal(modbus.parseFunctionCode('10'), 0x10);
    assert.equal(modbus.parseFunctionCode('7f'), 0x7f);
    for (const text of ['', '00', '80', 'ff', '100']) {
      assert.equal(modbus.parseFunctionCode(text), null, JSON.stringify(text));
    }
  });

  it('#6 parseData tolerates whitespace and pads an odd trailing nibble', () => {
    const bytesOf = (text: string) => {
      const parsed = modbus.parseData(text);
      assert.ok(parsed.ok, `expected ${JSON.stringify(text)} to parse`);
      return parsed.bytes;
    };
    assert.deepEqual(bytesOf(''), []);
    assert.deepEqual(bytesOf('00 00 00 0A'), [0x00, 0x00, 0x00, 0x0a]);
    assert.deepEqual(bytesOf('0000'), [0x00, 0x00]);
    assert.deepEqual(bytesOf('00\n0a\tff'), [0x00, 0x0a, 0xff]);
    // 末位半字节按高位补 0 发送
    assert.deepEqual(bytesOf('0'), [0x00]);
    assert.deepEqual(bytesOf('A'), [0x0a]);
    assert.deepEqual(bytesOf('01 3'), [0x01, 0x03]);
    const limit = 'ab '.repeat(modbus.MAX_DATA_BYTES).trim();
    assert.equal(bytesOf(limit).length, modbus.MAX_DATA_BYTES);
  });

  it('#7 parseData tells invalid characters apart from the byte limit', () => {
    assert.deepEqual(modbus.parseData('0x'), { ok: false, reason: 'invalid-char' });
    assert.deepEqual(modbus.parseData('gg'), { ok: false, reason: 'invalid-char' });
    assert.deepEqual(modbus.parseData('01 0z'), { ok: false, reason: 'invalid-char' });
    const limit = 'ab '.repeat(modbus.MAX_DATA_BYTES).trim();
    assert.deepEqual(modbus.parseData(limit + ' ab'), { ok: false, reason: 'too-long' });
  });

  it('#8 groupHex splits every two characters and drops whitespace', () => {
    assert.equal(modbus.groupHex(''), '');
    assert.equal(modbus.groupHex('0'), '0');
    assert.equal(modbus.groupHex('0A'), '0A');
    assert.equal(modbus.groupHex('0a3'), '0a 3');
    assert.equal(modbus.groupHex('0103000000 0A'), '01 03 00 00 00 0A');
    assert.equal(modbus.groupHex('  01\n03\t0a  '), '01 03 0a');
    assert.equal(modbus.groupHex(modbus.groupHex('01030a')), '01 03 0a');
  });

  it('#9 composeFrame appends the CRC low byte first', () => {
    assert.deepEqual(modbus.composeFrame(0x01, 0x03, bytes('00 00 00 0a')), bytes('01 03 00 00 00 0a c5 cd'));
    assert.deepEqual(modbus.composeFrame(0xf7, 0x17, []), bytes('f7 17 07 8e'));
    assert.equal(modbus.MAX_DATA_BYTES, 252);
    assert.equal(modbus.MAX_ROWS, 8);
  });

  it('#10 analyseEntry marks a complete valid frame at the entry head', () => {
    assert.deepEqual(outcomes('tx', [withCrc(0x01, 0x03, [0x00, 0x00, 0x00, 0x0a])]), ['head plain 0']);
    assert.deepEqual(outcomes('rx', [withCrc(0x01, 0x06, [0x00, 0x01, 0x00, 0x64])]), ['head plain 0']);
  });

  it('#11 analyseEntry reports exception responses and CRC failures', () => {
    assert.deepEqual(outcomes('rx', [withCrc(0x01, 0x83, [0x02])]), ['head exception 0']);
    assert.deepEqual(outcomes('rx', [flipLastByte(withCrc(0x02, 0x03, [0x02, 0x00, 0x05]))]), ['- crc-error 0']);
  });

  it('#12 analyseEntry leaves partial, unknown and non-frame entries plain', () => {
    // 半帧：长度字段未到或帧未收全，字节留给下一条
    assert.deepEqual(outcomes('rx', [[0x01, 0x03]]), ['- plain 2']);
    assert.deepEqual(outcomes('rx', [[0x01, 0x06, 0x00, 0x01]]), ['- plain 4']);
    // 功能码不在长度规则内：整个条目当一帧校验
    assert.deepEqual(outcomes('rx', [withCrc(0x01, 0x41, [0x00, 0x01])]), ['head plain 0']);
    // 普通文本既不成帧，也不留待续
    assert.deepEqual(outcomes('rx', [Array.from(Buffer.from('hello\r\n'))]), ['- plain 0']);
  });

  it('#13 analyseEntry carries an unfinished RX frame into the next entry', () => {
    const long = withCrc(0x01, 0x03, [0x14, ...Array.from({ length: 20 }, (_, index) => index * 5)]);
    // 分两条到达的正确帧：两条都不高亮
    assert.deepEqual(outcomes('rx', [long.slice(0, 6), long.slice(6)]), ['- plain 6', '- plain 0']);
    const broken = flipLastByte(long);
    assert.deepEqual(outcomes('rx', [broken.slice(0, 6), broken.slice(6)]), ['- plain 6', '- crc-error 0']);
    // 分两条到达的异常响应：错误记在收全的那一条
    assert.deepEqual(outcomes('rx', [[0x01, 0x83], withCrc(0x01, 0x83, [0x02]).slice(2)]), ['- plain 2', '- exception 0']);
    // RX 上出现的请求帧按请求规则回退识别
    assert.deepEqual(outcomes('rx', [withCrc(0x01, 0x03, [0x00, 0x00, 0x00, 0x0a])]), ['head plain 0']);
    // 一条目两帧：帧头高亮，第二帧的错误不丢
    const second = flipLastByte(withCrc(0x02, 0x03, [0x02, 0x00, 0x05]));
    assert.deepEqual(outcomes('rx', [[...withCrc(0x10, 0x03, [0x04, 0x00, 0x00, 0x00, 0x64]), ...second]]), ['head crc-error 0']);
  });

  it('#14 analyseEntry fails a frame whose length exceeds the RTU limit', () => {
    // 字节数 0xFC：5 + 252 = 257 字节超过 256 上限，直接判失败，不留待续
    assert.deepEqual(outcomes('rx', [[0x01, 0x03, 0xfc, 0x00, 0x00, 0x00, 0x00]]), ['- crc-error 0']);
    // 字节数 0xFB 恰为合法上限：未收全，留给下一条
    assert.deepEqual(outcomes('rx', [[0x01, 0x03, 0xfb, 0x00, 0x00, 0x00, 0x00]]), ['- plain 7']);
  });

  it('#15 chipHue separates the two roles by 180 degrees', () => {
    assert.ok(Math.abs(modbus.chipHue(1, 'addr') - 137.508) < 1e-9);
    assert.equal(modbus.chipHue(0, 'addr'), 0);
    for (const role of ['addr', 'fc'] as const) {
      for (let value = 0; value <= (role === 'addr' ? 255 : 127); value += 1) {
        const address = modbus.chipHue(value, 'addr');
        const functionCode = modbus.chipHue(value, 'fc');
        assert.ok(address >= 0 && address < 360 && functionCode >= 0 && functionCode < 360);
        const gap = Math.abs(Math.abs(functionCode - address - 180) % 360);
        assert.ok(Math.min(gap, 360 - gap) < 1e-9, `hue offset drifts at ${value}`);
      }
    }
  });

  it('#16 chip colours keep at least 4.5:1 contrast in dark and light themes', () => {
    const css = fs.readFileSync(path.join(webviewDir, 'assist.css'), 'utf8');
    // 从样式表取底色的饱和度、明度与文字色，配色改动后在此重新校验
    const palette = (selector: string) => {
      const start = css.indexOf('\n' + selector + ' {');
      assert.notEqual(start, -1, `${selector} rule is missing`);
      const body = css.slice(start, css.indexOf('}', start));
      const background = /background: hsl\(var\(--chip-h\), (\d+)%, (\d+)%\)/.exec(body);
      const foreground = /color: (#[0-9a-fA-F]{6})\b/.exec(body);
      assert.ok(background && foreground, `${selector} must set a hue-based background and a hex text colour`);
      return { s: Number(background[1]) / 100, l: Number(background[2]) / 100, text: foreground[1] ?? '' };
    };
    for (const selector of ['.chip', 'body.vscode-light .chip']) {
      const { s, l, text } = palette(selector);
      let worst = Infinity;
      for (const role of ['addr', 'fc'] as const) {
        for (let value = 0; value <= (role === 'addr' ? 255 : 127); value += 1) {
          worst = Math.min(worst, contrast(hslToRgb(modbus.chipHue(value, role), s, l), hexToRgb(text)));
        }
      }
      assert.ok(worst >= 4.5, `${selector} contrast drops to ${worst.toFixed(2)}:1`);
    }
  });

  it('#17 analyseEntry falls back to the whole entry when spec lengths fail', () => {
    // 17 字节、功能码 02：请求按规约固定 8 字节、响应需 5 + 0x46 = 75 字节，两条长度都不成立，
    // 但整条 CRC 正确——厂商常用标准功能码承载非标长度，此时按一帧高亮且不判错
    const frame = bytes('01 02 46 54 98 49 84 61 98 49 19 81 98 19 08 7c d8');
    assert.equal(frame.length, 17);
    assert.equal(modbus.crc16(frame), 0);
    const result = modbus.analyseEntry(frame, 'rx', null);
    assert.deepEqual({ head: result.head, status: result.status, pending: result.pending }, { head: true, status: 'plain', pending: null });
    assert.deepEqual(outcomes('tx', [frame]), ['head plain 0']);
    assert.deepEqual(outcomes('rx', [flipLastByte(frame)]), ['- crc-error 0']);
  });
});
