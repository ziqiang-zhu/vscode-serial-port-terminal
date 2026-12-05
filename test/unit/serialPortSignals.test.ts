import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { SerialPortSignalError, initialSignals, mergeSignals } from '../../src/hal/serialPortSignals';

// 契约（doc/Hal/SerialPortHal设计.md §3.6）：控制线初态按平台约定推导，流控开启时 RTS 归
// 驱动管理且两根线都不提供手动控制；目标态只替换 patch 给出的线。纯函数、零桩。
describe('serialPortSignals（控制线初态与目标态合并）', () => {
  it('#1 derives the Windows default with flow control off', () => {
    assert.deepEqual(initialSignals('win32', false), { dtr: true, rts: false });
  });

  it('#2 derives the non-Windows driver default with flow control off', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      assert.deepEqual(initialSignals(platform, false), { dtr: true, rts: true });
    }
  });

  it('#3 marks RTS as flow-control managed when rtscts is on', () => {
    for (const platform of ['win32', 'linux'] as const) {
      assert.deepEqual(initialSignals(platform, true), { dtr: true, rts: undefined });
    }
  });

  it('#4 changes only the line given in the patch', () => {
    assert.deepEqual(mergeSignals({ dtr: true, rts: false }, { dtr: false }), { dtr: false, rts: false });
    assert.deepEqual(mergeSignals({ dtr: true, rts: false }, { rts: true }), { dtr: true, rts: true });
  });

  it('#5 changes both lines when both are given', () => {
    assert.deepEqual(mergeSignals({ dtr: true, rts: false }, { dtr: false, rts: true }), { dtr: false, rts: true });
  });

  it('#6 keeps the current state for an empty patch, even with flow control on', () => {
    assert.deepEqual(mergeSignals({ dtr: false, rts: true }, {}), { dtr: false, rts: true });
    assert.deepEqual(mergeSignals({ dtr: true, rts: undefined }, {}), { dtr: true, rts: undefined });
  });

  it('#7 rejects a dtr patch while flow control is on', () => {
    assert.throws(
      () => mergeSignals({ dtr: true, rts: undefined }, { dtr: false }),
      { name: 'SerialPortSignalError', message: 'flowControlEnabled' }
    );
  });

  it('#8 rejects an rts patch while flow control is on', () => {
    assert.throws(
      () => mergeSignals({ dtr: true, rts: undefined }, { rts: true }),
      { name: 'SerialPortSignalError', message: 'flowControlEnabled' }
    );
  });
});
