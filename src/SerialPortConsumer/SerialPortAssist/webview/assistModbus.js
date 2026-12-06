// 串口助手 Modbus 模式的纯逻辑，不依赖 DOM、不发消息：页脚本经 window.AssistModbus
// 调用（buildHtml 在页脚本之前内联本文件），单元测试经 require 载入同一份源文件。
// 协议为 Modbus ASCII：':' 起始、CR 或 LF 结束、每字节两字符十六进制、LRC 校验——
// 帧界由结束符显式给出，不做长度推断。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.AssistModbus = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const MAX_ROWS = 8;
  // ADU 上限 256 字节，扣除地址、功能码与 LRC 后数据至多 252 字节
  const MAX_DATA_BYTES = 252;
  const START_CODE = 0x3a;
  // 帧内容（':' + 十六进制 + LRC）的字符上限：513 字符含 CRLF，故内容至多 511
  const FRAME_CHARS_MAX = 511;

  const isHexCode = (code) =>
    (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);
  const isTerminator = (code) => code === 0x0d || code === 0x0a;

  // LRC：地址到数据逐字节求和，取两补码；含 LRC 的总和低 8 位为 0 即通过
  const lrc = (bytes) => {
    let sum = 0;
    for (const byte of bytes) {
      sum = (sum + byte) & 0xff;
    }
    return (0x100 - sum) & 0xff;
  };

  const parseHexByte = (text) => (/^[0-9a-fA-F]{1,2}$/.test(text) ? parseInt(text, 16) : null);

  // 地址留空与 F8 以上的保留地址都判为非法：留空若当作 00 处理会成为广播
  const parseAddress = (text) => {
    const value = parseHexByte(text.trim());
    return value !== null && value <= 0xf7 ? value : null;
  };

  const parseFunctionCode = (text) => {
    const value = parseHexByte(text.trim());
    return value !== null && value >= 0x01 && value <= 0x7f ? value : null;
  };

  // 数据栏：帧数据域的十六进制字符，空白只作分隔；奇数个字符拒绝发送、不静默补零
  const parseData = (text) => {
    const clean = text.replace(/\s+/g, '');
    if (clean.length % 2 !== 0) {
      return { ok: false, reason: 'odd-length' };
    }
    const bytes = [];
    for (let i = 0; i < clean.length; i += 2) {
      bytes.push(parseInt(clean.slice(i, i + 2), 16));
    }
    if (bytes.length > MAX_DATA_BYTES) {
      return { ok: false, reason: 'too-long' };
    }
    return { ok: true, bytes };
  };

  // 两位一组、单空格分隔，统一大写；只用于输入框显示，发送按解析后的字节重建
  const groupHex = (text) => {
    const clean = text.replace(/\s+/g, '').toUpperCase();
    const groups = [];
    for (let i = 0; i < clean.length; i += 2) {
      groups.push(clean.slice(i, i + 2));
    }
    return groups.join(' ');
  };

  const toHexChars = (bytes) => bytes.map((byte) => byte.toString(16).padStart(2, '0').toUpperCase()).join('');

  // 组帧：':' + 地址 + 功能码 + 数据 + LRC + CR LF，大写十六进制
  const composeAsciiFrame = (address, functionCode, data) => {
    const body = [address, functionCode].concat(data);
    return ':' + toHexChars(body) + toHexChars([lrc(body)]) + '\r\n';
  };

  // 解帧：校验起始符、十六进制字符、偶数长度与 LRC；成功时给出字段供标注
  const decodeAsciiFrame = (text) => {
    if (text.length === 0 || text.charCodeAt(0) !== START_CODE) {
      return { ok: false, reason: 'not-frame' };
    }
    const body = text.slice(1);
    if (body.length % 2 !== 0) {
      return { ok: false, reason: 'odd-length' };
    }
    for (let i = 0; i < body.length; i += 1) {
      if (!isHexCode(body.charCodeAt(i))) {
        return { ok: false, reason: 'invalid-char' };
      }
    }
    const bytes = [];
    for (let i = 0; i < body.length; i += 2) {
      bytes.push(parseInt(body.slice(i, i + 2), 16));
    }
    // 最少 地址 + 功能码 + LRC
    if (bytes.length < 3) {
      return { ok: false, reason: 'too-short' };
    }
    const address = bytes[0];
    const functionCode = bytes[1];
    if (lrc(bytes) !== 0) {
      return { ok: false, reason: 'lrc', address, functionCode };
    }
    return { ok: true, address, functionCode, data: bytes.slice(2, -1) };
  };

  // 分帧器：按 ':' 与 CR/LF 切出帧与帧外字节，跨块到达的内容留作 partial。
  // 帧界由结束符显式给出，不需要长度推断，也不需要静默超时。
  const createAsciiSplitter = () => {
    let carry = '';
    return {
      reset() {
        carry = '';
      },
      get partial() {
        return carry;
      },
      push(text) {
        const buffer = carry + text;
        carry = '';
        const rows = [];
        let index = 0;
        while (index < buffer.length) {
          const start = buffer.indexOf(':', index);
          if (start === -1) {
            rows.push({ kind: 'garbage', text: buffer.slice(index) });
            break;
          }
          if (start > index) {
            rows.push({ kind: 'garbage', text: buffer.slice(index, start) });
          }
          let end = start + 1;
          while (end < buffer.length && !isTerminator(buffer.charCodeAt(end))) {
            end += 1;
          }
          if (end >= buffer.length) {
            const fragment = buffer.slice(start);
            if (fragment.length > FRAME_CHARS_MAX) {
              // 超过帧长上限仍无结束符：不可能成帧，按帧外字节处理
              rows.push({ kind: 'garbage', text: fragment.slice(0, FRAME_CHARS_MAX) });
              index = start + FRAME_CHARS_MAX;
              continue;
            }
            carry = fragment;
            break;
          }
          const frame = buffer.slice(start, end);
          const decoded = decodeAsciiFrame(frame);
          rows.push({
            kind: 'frame',
            text: frame,
            status: decoded.ok ? ((decoded.functionCode & 0x80) !== 0 ? 'exception' : 'plain') : 'crc-error',
            address: decoded.ok || decoded.reason === 'lrc' ? decoded.address : undefined,
            functionCode: decoded.ok || decoded.reason === 'lrc' ? decoded.functionCode : undefined,
          });
          index = end;
          while (index < buffer.length && isTerminator(buffer.charCodeAt(index))) {
            index += 1;
          }
        }
        return { rows, partial: carry };
      },
    };
  };

  // 色相按字节值以黄金角步进分布，功能码偏移 180° 与地址区分；调用方对异常响应取低 7 位
  const chipHue = (value, role) => (value * 137.508 + (role === 'fc' ? 180 : 0)) % 360;

  return {
    MAX_ROWS,
    MAX_DATA_BYTES,
    FRAME_CHARS_MAX,
    lrc,
    parseAddress,
    parseFunctionCode,
    parseData,
    groupHex,
    composeAsciiFrame,
    decodeAsciiFrame,
    createAsciiSplitter,
    chipHue,
  };
});
