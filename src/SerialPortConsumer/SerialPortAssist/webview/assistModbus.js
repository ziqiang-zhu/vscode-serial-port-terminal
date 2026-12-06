// 串口助手 Modbus 模式的纯逻辑，不依赖 DOM、不发消息：页脚本经 window.AssistModbus
// 调用（buildHtml 在页脚本之前内联本文件），单元测试经 require 载入同一份源文件。
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.AssistModbus = api;
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const MAX_ROWS = 8;
  // ADU 上限 256 字节，扣除地址、功能码与两字节 CRC 后数据至多 252 字节
  const MAX_DATA_BYTES = 252;
  const FRAME_MAX = 256;
  const REQUEST = 'request';
  const RESPONSE = 'response';

  const crc16 = (bytes) => {
    let crc = 0xffff;
    for (const byte of bytes) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit += 1) {
        crc = crc & 1 ? (crc >> 1) ^ 0xa001 : crc >> 1;
      }
    }
    return crc & 0xffff;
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

  // 数据栏：空白只作分隔，末位半字节按高位补 0；返回原因供提示区分非法字符与超过上限
  const parseData = (text) => {
    const clean = text.replace(/\s+/g, '');
    if (!/^[0-9a-fA-F]*$/.test(clean)) {
      return { ok: false, reason: 'invalid-char' };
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

  // 两位一组、单空格分隔，末位半字节单独成组；只用于输入框显示，发送按解析后的字节重建
  const groupHex = (text) => {
    const clean = text.replace(/\s+/g, '');
    const groups = [];
    for (let i = 0; i < clean.length; i += 2) {
      groups.push(clean.slice(i, i + 2));
    }
    return groups.join(' ');
  };

  // 整帧 = 地址 + 功能码 + 数据 + CRC，CRC 低字节在前
  const composeFrame = (address, functionCode, data) => {
    const body = [address, functionCode].concat(data);
    const crc = crc16(body);
    return body.concat([crc & 0xff, crc >> 8]);
  };

  const isException = (functionCode) => (functionCode & 0x80) !== 0;

  const crcValid = (bytes, start, length) =>
    length >= 5 && start + length <= bytes.length && crc16(bytes.slice(start, start + length)) === 0;

  // 帧应有长度：-1 = 定长所需字节未到；0 = 功能码不在长度规则内
  const frameLength = (bytes, start, rules) => {
    const functionCode = bytes[start + 1];
    if (rules === RESPONSE && isException(functionCode)) { return 5; }
    if (functionCode >= 1 && functionCode <= 4) {
      return rules === RESPONSE ? (bytes.length > start + 2 ? 5 + bytes[start + 2] : -1) : 8;
    }
    if (functionCode === 5 || functionCode === 6) { return 8; }
    if (functionCode === 15 || functionCode === 16) {
      return rules === RESPONSE ? 8 : (bytes.length > start + 6 ? 9 + bytes[start + 6] : -1);
    }
    return 0;
  };

  // 识别一条条目。帧可能分多条到达，pending 为上一条 RX 未收全的字节，识别从它接着推进；
  // 只有从条目第一个字节开始、且在本条目内收全的有效帧才让帧头高亮，所以分块到达的帧
  // 两条都不高亮。status：plain 未识别或正常、exception 异常响应、crc-error 校验失败。
  const analyseEntry = (bytes, dir, pending) => {
    const rules = dir === 'tx' ? REQUEST : RESPONSE;
    const other = rules === REQUEST ? RESPONSE : REQUEST;
    const stream = pending ? pending.bytes.concat(bytes) : bytes;
    const base = pending ? pending.bytes.length : 0;
    let start = 0;
    let head = false;
    let status = 'plain';
    const mark = (value) => { if (status === 'plain') { status = value; } };
    while (start + 2 <= stream.length) {
      const functionCode = stream[start + 1];
      // 主规则按方向选，另一方向的规则作回退，应对总线上出现另一方向的帧
      const lengths = [frameLength(stream, start, rules), frameLength(stream, start, other)];
      let matched = 0;
      let complete = 0;
      let oversize = false;
      for (const length of lengths) {
        if (length > FRAME_MAX) { oversize = true; continue; }
        if (length <= 0 || start + length > stream.length) { continue; }
        if (crcValid(stream, start, length)) { matched = length; break; }
        complete = complete || length;
      }
      if (matched > 0) {
        if (start === base) { head = true; }
        if (isException(functionCode)) { mark('exception'); }
        start += matched;
        continue;
      }
      if (complete > 0 || oversize) {
        // 规约长度对不上时，整条目仍可能是自洽的帧：厂商常用标准功能码承载非标长度，
        // 组帧栏也不限制功能码对应的数据长度。整条目 CRC 通过就按一帧处理。
        const rest = stream.length - start;
        if (rest <= FRAME_MAX && crcValid(stream, start, rest)) {
          if (start === base) { head = true; }
          if (isException(functionCode)) { mark('exception'); }
          start = stream.length;
          break;
        }
        mark(isException(functionCode) ? 'exception' : 'crc-error');
        start = oversize ? stream.length : start + complete;
        continue;
      }
      if (lengths[0] <= 0 && lengths[1] <= 0) {
        if (start === base && crcValid(stream, start, stream.length - start)) {
          head = true;
          if (isException(functionCode)) { mark('exception'); }
        }
        start = stream.length;
      }
      break;
    }
    const rest = stream.slice(start);
    return { head, status, pending: dir === 'rx' && rest.length > 0 ? { bytes: rest } : null };
  };

  // 色相按字节值以黄金角步进分布，功能码偏移 180° 与地址区分；调用方对异常响应取低 7 位
  const chipHue = (value, role) => (value * 137.508 + (role === 'fc' ? 180 : 0)) % 360;

  return {
    MAX_ROWS,
    MAX_DATA_BYTES,
    crc16,
    parseAddress,
    parseFunctionCode,
    parseData,
    groupHex,
    composeFrame,
    analyseEntry,
    chipHue,
  };
});
