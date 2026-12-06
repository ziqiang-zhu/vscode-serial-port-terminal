import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as path from 'path';

// 契约（doc/ConsumerDesign/SerialPortAssist设计.md §5.6）：Modbus 模式的纯逻辑与
// 页脚本共用同一个静态文件 webview/assistModbus.js——该文件不经 tsc 编译，这里直接
// require 源文件。CRC 为 CRC-16/MODBUS（多项式 0xA001 反射、初值 0xFFFF，帧内低字节
// 在前）。纯函数（零依赖）。

interface AssistModbus {
  readonly MAX_ROWS: number;
  readonly MAX_DATA_BYTES: number;
  crc16(bytes: number[]): number;
  parseAddress(text: string): number | null;
  parseFunctionCode(text: string): number | null;
  parseData(text: string): number[] | null;
  composeFrame(address: number, functionCode: number, data: number[]): number[];
}

const modbus = require(
  path.join(__dirname, '..', '..', '..', 'src', 'SerialPortConsumer', 'SerialPortAssist', 'webview', 'assistModbus.js')
) as AssistModbus;

const bytes = (text: string): number[] =>
  text.length === 0 ? [] : text.split(' ').map((pair) => parseInt(pair, 16));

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

  it('#6 parseData tolerates whitespace and rejects malformed or oversized input', () => {
    assert.deepEqual(modbus.parseData(''), []);
    assert.deepEqual(modbus.parseData('00 00 00 0A'), [0x00, 0x00, 0x00, 0x0a]);
    assert.deepEqual(modbus.parseData('0000'), [0x00, 0x00]);
    assert.deepEqual(modbus.parseData('00\n0a\tff'), [0x00, 0x0a, 0xff]);
    const limit = 'ab '.repeat(modbus.MAX_DATA_BYTES).trim();
    assert.equal(modbus.parseData(limit)?.length, modbus.MAX_DATA_BYTES);
    for (const text of ['0', '0x', 'gg', limit + ' ab']) {
      assert.equal(modbus.parseData(text), null, text.slice(0, 8));
    }
  });

  it('#7 composeFrame appends the CRC low byte first', () => {
    assert.deepEqual(modbus.composeFrame(0x01, 0x03, bytes('00 00 00 0a')), bytes('01 03 00 00 00 0a c5 cd'));
    assert.deepEqual(modbus.composeFrame(0xf7, 0x17, []), bytes('f7 17 07 8e'));
    assert.equal(modbus.MAX_DATA_BYTES, 252);
    assert.equal(modbus.MAX_ROWS, 8);
  });
});
