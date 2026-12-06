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

  const parseData = (text) => {
    const clean = text.replace(/\s+/g, '');
    if (clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) {
      return null;
    }
    const bytes = [];
    for (let i = 0; i < clean.length; i += 2) {
      bytes.push(parseInt(clean.slice(i, i + 2), 16));
    }
    return bytes.length <= MAX_DATA_BYTES ? bytes : null;
  };

  // 整帧 = 地址 + 功能码 + 数据 + CRC，CRC 低字节在前
  const composeFrame = (address, functionCode, data) => {
    const body = [address, functionCode].concat(data);
    const crc = crc16(body);
    return body.concat([crc & 0xff, crc >> 8]);
  };

  return { MAX_ROWS, MAX_DATA_BYTES, crc16, parseAddress, parseFunctionCode, parseData, composeFrame };
});
