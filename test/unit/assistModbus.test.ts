import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';

// 契约（doc/ConsumerDesign/SerialPortAssist设计.md §5.6）：Modbus 模式使用 Modbus ASCII
// 协议——':' 起始、CR 或 LF 结束、每字节两字符十六进制、LRC 校验，帧界由结束符显式给出。
// 纯逻辑与页脚本共用同一个静态文件 webview/assistModbus.js，这里直接 require 源文件。
// 色块配色直读 webview/assist.css。纯函数（零依赖）。

interface AsciiRow {
  kind: 'frame' | 'garbage';
  text: string;
  status?: 'plain' | 'exception' | 'crc-error';
  address?: number;
  functionCode?: number;
}

interface Splitter {
  reset(): void;
  readonly partial: string;
  push(text: string): { rows: AsciiRow[]; partial: string };
}

interface AssistModbus {
  readonly MAX_ROWS: number;
  readonly MAX_DATA_BYTES: number;
  readonly FRAME_CHARS_MAX: number;
  lrc(bytes: number[]): number;
  parseAddress(text: string): number | null;
  parseFunctionCode(text: string): number | null;
  parseData(text: string): { ok: true; bytes: number[] } | { ok: false; reason: 'odd-length' | 'too-long' };
  groupHex(text: string): string;
  composeAsciiFrame(address: number, functionCode: number, data: number[]): string;
  decodeAsciiFrame(text: string):
    | { ok: true; address: number; functionCode: number; data: number[] }
    | { ok: false; reason: string; address?: number; functionCode?: number };
  createAsciiSplitter(): Splitter;
  chipHue(value: number, role: 'addr' | 'fc'): number;
}

type Rgb = [number, number, number];

const webviewDir = path.join(__dirname, '..', '..', '..', 'src', 'SerialPortConsumer', 'SerialPortAssist', 'webview');

const modbus = require(path.join(webviewDir, 'assistModbus.js')) as AssistModbus;

// 把分帧结果压成可读字符串：类别|文本|状态|地址|功能码
const brief = (rows: AsciiRow[]): string[] =>
  rows.map((row) => [
    row.kind,
    row.text,
    row.status ?? '-',
    row.address === undefined ? '-' : String(row.address),
    row.functionCode === undefined ? '-' : String(row.functionCode),
  ].join('|'));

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

const hexToRgb = (text: string): Rgb =>
  [1, 3, 5].map((start) => parseInt(text.slice(start, start + 2), 16)) as Rgb;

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

describe('assistModbus（Modbus ASCII 组帧与分帧）', () => {
  it('#1 lrc matches the specification example', () => {
    // 规约示例：01 03 00 00 00 01 → LRC 0xFB
    assert.equal(modbus.lrc([0x01, 0x03, 0x00, 0x00, 0x00, 0x01]), 0xfb);
    // 含 LRC 的整车求和低 8 位为 0
    assert.equal(modbus.lrc([0x01, 0x03, 0x00, 0x00, 0x00, 0x01, 0xfb]), 0x00);
    assert.equal(modbus.lrc([]), 0x00);
  });

  it('#2 composeAsciiFrame writes the documented frame', () => {
    assert.equal(modbus.composeAsciiFrame(0x01, 0x03, [0x00, 0x00, 0x00, 0x01]), ':010300000001FB\r\n');
    assert.equal(modbus.composeAsciiFrame(0x01, 0x07, []), ':0107F8\r\n');
    assert.equal(modbus.composeAsciiFrame(0xf7, 0x17, [0xaa]), ':F717AA48\r\n');
    // 发送的帧自带结束符：分帧器必须把它切成一个完整帧，而不是留作进行中片段
    const result = modbus.createAsciiSplitter().push(modbus.composeAsciiFrame(0x01, 0x03, [0x00, 0x00, 0x00, 0x01]));
    assert.deepEqual(brief(result.rows), ['frame|:010300000001FB|plain|1|3']);
    assert.equal(result.partial, '');
  });

  it('#3 decodeAsciiFrame returns fields for a valid frame', () => {
    assert.deepEqual(modbus.decodeAsciiFrame(':010300000001FB'), {
      ok: true,
      address: 0x01,
      functionCode: 0x03,
      data: [0x00, 0x00, 0x00, 0x01],
    });
    // 异常响应同样可解，最高位由调用方判断
    const exception = modbus.decodeAsciiFrame(':0183027A');
    assert.equal(exception.ok, true);
    assert.equal(exception.ok && exception.functionCode, 0x83);
    // 小写十六进制同样接受
    assert.equal(modbus.decodeAsciiFrame(':010300000001fb').ok, true);
  });

  it('#4 decodeAsciiFrame reports why a frame is rejected', () => {
    assert.deepEqual(modbus.decodeAsciiFrame('0103'), { ok: false, reason: 'not-frame' });
    assert.deepEqual(modbus.decodeAsciiFrame(':01030'), { ok: false, reason: 'odd-length' });
    assert.deepEqual(modbus.decodeAsciiFrame(':01030Z01FB'), { ok: false, reason: 'invalid-char' });
    assert.deepEqual(modbus.decodeAsciiFrame(':0103'), { ok: false, reason: 'too-short' });
    // LRC 不符时仍能给出地址与功能码，供页面标注
    assert.deepEqual(modbus.decodeAsciiFrame(':010300000001FA'), { ok: false, reason: 'lrc', address: 0x01, functionCode: 0x03 });
  });

  it('#5 splitter turns one complete frame into one row', () => {
    const splitter = modbus.createAsciiSplitter();
    const result = splitter.push(':010300000001FB\r\n');
    assert.deepEqual(brief(result.rows), ['frame|:010300000001FB|plain|1|3']);
    assert.equal(result.partial, '');
    // 接收容忍小写：照常识别，文本按原样保留
    const lower = splitter.push(':010300000001fb\r\n');
    assert.deepEqual(brief(lower.rows), ['frame|:010300000001fb|plain|1|3']);
    assert.equal(lower.rows[0] && lower.rows[0].text, ':010300000001fb');
  });

  it('#6 splitter keeps a half frame until the terminator arrives', () => {
    const splitter = modbus.createAsciiSplitter();
    assert.deepEqual(brief(splitter.push(':0103').rows), []);
    assert.equal(splitter.partial, ':0103');
    const result = splitter.push('00000001FB\n');
    assert.deepEqual(brief(result.rows), ['frame|:010300000001FB|plain|1|3']);
    assert.equal(result.partial, '');
  });

  it('#7 splitter handles several frames in one chunk', () => {
    const splitter = modbus.createAsciiSplitter();
    const result = splitter.push(':010300000001FB\r\n:01030000000AF2\r\n');
    assert.deepEqual(brief(result.rows), [
      'frame|:010300000001FB|plain|1|3',
      'frame|:01030000000AF2|plain|1|3',
    ]);
  });

  it('#8 splitter accepts CR, LF and CRLF as terminator', () => {
    for (const ending of ['\r', '\n', '\r\n']) {
      const splitter = modbus.createAsciiSplitter();
      const result = splitter.push(':010300000001FB' + ending);
      assert.deepEqual(brief(result.rows), ['frame|:010300000001FB|plain|1|3'], JSON.stringify(ending));
      assert.equal(result.partial, '');
    }
  });

  it('#9 splitter reports bytes outside a frame as garbage', () => {
    const splitter = modbus.createAsciiSplitter();
    const result = splitter.push('xx:010300000001FB\r\n');
    assert.deepEqual(brief(result.rows), [
      'garbage|xx|-|-|-',
      'frame|:010300000001FB|plain|1|3',
    ]);
  });

  it('#10 splitter colours a frame whose LRC fails', () => {
    const splitter = modbus.createAsciiSplitter();
    const result = splitter.push(':010300000001FA\r\n');
    assert.deepEqual(brief(result.rows), ['frame|:010300000001FA|crc-error|1|3']);
  });

  it('#11 splitter drops an unterminated oversized fragment', () => {
    const splitter = modbus.createAsciiSplitter();
    const result = splitter.push(':' + 'A'.repeat(modbus.FRAME_CHARS_MAX + 40));
    assert.ok(result.rows.every((row) => row.kind === 'garbage'));
    assert.equal(result.partial, '');
  });

  it('#12 splitter reset drops the pending fragment', () => {
    const splitter = modbus.createAsciiSplitter();
    splitter.push(':0103');
    assert.equal(splitter.partial, ':0103');
    splitter.reset();
    assert.equal(splitter.partial, '');
    // 待续被丢弃后，后段没有起始符，按帧外字节处理
    assert.deepEqual(brief(splitter.push('00000001FB\n').rows), ['garbage|00000001FB\n|-|-|-']);
  });

  it('#13 parseAddress accepts 00-F7 and rejects the rest', () => {
    assert.equal(modbus.parseAddress('00'), 0x00);
    assert.equal(modbus.parseAddress('01'), 0x01);
    assert.equal(modbus.parseAddress('f7'), 0xf7);
    assert.equal(modbus.parseAddress('F7'), 0xf7);
    assert.equal(modbus.parseAddress(' 0a '), 0x0a);
    for (const text of ['', 'f8', 'ff', '100', 'abc', 'g1']) {
      assert.equal(modbus.parseAddress(text), null, JSON.stringify(text));
    }
  });

  it('#14 parseFunctionCode accepts 01-7F and rejects the rest', () => {
    assert.equal(modbus.parseFunctionCode('01'), 0x01);
    assert.equal(modbus.parseFunctionCode('0F'), 0x0f);
    assert.equal(modbus.parseFunctionCode('10'), 0x10);
    assert.equal(modbus.parseFunctionCode('7f'), 0x7f);
    for (const text of ['', '00', '80', 'ff', '100']) {
      assert.equal(modbus.parseFunctionCode(text), null, JSON.stringify(text));
    }
  });

  it('#15 parseData tolerates whitespace and requires whole bytes', () => {
    const bytesOf = (text: string) => {
      const parsed = modbus.parseData(text);
      assert.ok(parsed.ok, `expected ${JSON.stringify(text)} to parse`);
      return parsed.bytes;
    };
    assert.deepEqual(bytesOf(''), []);
    assert.deepEqual(bytesOf('00 00 00 0A'), [0x00, 0x00, 0x00, 0x0a]);
    assert.deepEqual(bytesOf('0000'), [0x00, 0x00]);
    assert.deepEqual(bytesOf('00\n0a\tff'), [0x00, 0x0a, 0xff]);
    const limit = 'ab '.repeat(modbus.MAX_DATA_BYTES).trim();
    assert.equal(bytesOf(limit).length, modbus.MAX_DATA_BYTES);
  });

  it('#16 parseData tells odd nibbles apart from the byte limit', () => {
    assert.deepEqual(modbus.parseData('0'), { ok: false, reason: 'odd-length' });
    assert.deepEqual(modbus.parseData('A'), { ok: false, reason: 'odd-length' });
    assert.deepEqual(modbus.parseData('01 3'), { ok: false, reason: 'odd-length' });
    const limit = 'ab '.repeat(modbus.MAX_DATA_BYTES).trim();
    assert.deepEqual(modbus.parseData(limit + ' ab'), { ok: false, reason: 'too-long' });
  });

  it('#17 groupHex splits every two characters, uppercases and drops whitespace', () => {
    assert.equal(modbus.groupHex(''), '');
    assert.equal(modbus.groupHex('0a'), '0A');
    assert.equal(modbus.groupHex('0a3'), '0A 3');
    assert.equal(modbus.groupHex('0103000000 0A'), '01 03 00 00 00 0A');
    assert.equal(modbus.groupHex('  01\n03\t0a  '), '01 03 0A');
    assert.equal(modbus.groupHex(modbus.groupHex('01030a')), '01 03 0A');
  });

  it('#18 chipHue separates the two roles by 180 degrees', () => {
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

  it('#19 chip colours keep at least 4.5:1 contrast in dark and light themes', () => {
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
});
