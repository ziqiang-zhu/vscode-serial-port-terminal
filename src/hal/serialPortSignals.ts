export interface SerialPortSignalPatch {
  dtr?: boolean;
  rts?: boolean;
}

// rts 为 undefined 表示 RTS 由硬件流控占用、不可手动控制。
export interface SerialPortSignals {
  dtr: boolean;
  rts: boolean | undefined;
}

export class SerialPortSignalError extends Error {
  constructor(readonly reason: 'flowControlEnabled') {
    super(reason);
    this.name = 'SerialPortSignalError';
  }
}

// 打开后两线的缺省电平：流控打开时 RTS 归驱动管理；否则 Windows 的绑定在打开时置 DTR
// 有效、不开流控时 RTS 无效，其他平台的绑定不显式置位、按驱动缺省两线均有效。
export function initialSignals(platform: NodeJS.Platform, rtscts: boolean): SerialPortSignals {
  if (rtscts) {
    return { dtr: true, rts: undefined };
  }
  return { dtr: true, rts: platform === 'win32' ? false : true };
}

// 合并目标态：只替换 patch 给出的线。
export function mergeSignals(current: SerialPortSignals, patch: SerialPortSignalPatch): SerialPortSignals {
  // 流控开启期间两根线都不提供手动控制：RTS 归驱动管理；DTR 的清除被 Windows 串口驱动
  // 拒绝而底层库不报错，放行会使影子状态与线路脱节。
  if (current.rts === undefined && (patch.dtr !== undefined || patch.rts !== undefined)) {
    throw new SerialPortSignalError('flowControlEnabled');
  }
  return {
    dtr: patch.dtr ?? current.dtr,
    rts: patch.rts ?? current.rts,
  };
}
