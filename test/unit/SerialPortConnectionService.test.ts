import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as vscode from 'vscode';

import { SerialPortHal, SerialPortHandle, SerialPortInfo, SerialPortOpenOptions } from '../../src/hal/SerialPortHal';
import { SerialPortOpenError } from '../../src/hal/SerialPortOpenError';
import { SerialPortDeviceDetector } from '../../src/SerialPortDeviceDetector/SerialPortDeviceDetector';
import { SerialPortConnectionService } from '../../src/SerialPortConnection/SerialPortConnectionService';

// 契约（doc/Test/开发测试体系.md §6.13）：打开挂起超时——定时器先到即回滚
// disconnected 并提示「连接超时」恰一次，迟到的打开结果被兜底关闭（无人持有），
// 超时后可重连。取消仅作用于 connecting 态：旧尝试凭令牌失效静默退出（不改状态、
// 不提示），紧随其后的新尝试不受影响。打开失败按 HAL 归一化类别给出本地化文案
// （notFound / unavailable / invalid），不可识别错误展示原始信息。受控 FakeHal
// （openPort 挂起 / 放行可控）+ 注入短超时做确定性验证；
// 提示经模块桩记录器（__shownErrorMessages）断言（快照增量）。
// 被取代的尝试其在途的打开无法中止：同端口的下一次打开等句柄关闭后才发起，尚未发起即被取代的尝试不再打开端口。

const stub = vscode as unknown as {
  __shownErrorMessages(): string[];
};

interface DeferredHandle extends SerialPortHandle {
  closed: boolean;
}

const makeTrackedHandle = (): DeferredHandle => {
  const handle: DeferredHandle = {
    closed: false,
    close: async () => {
      handle.closed = true;
    },
    write: () => true,
    onDrain: () => {},
    onData: () => {},
    onError: () => {},
    signals: { dtr: true, rts: false },
    setSignals: async () => {},
  };
  return handle;
};

// openPort 挂起直到 release：release(handle) 以调用方句柄放行（供迟到兜底断言）。
function makeDeferredHal(): {
  hal: SerialPortHal;
  release: (handle?: SerialPortHandle) => void;
} {
  let release: ((handle?: SerialPortHandle) => void) | undefined;
  const hal: SerialPortHal = {
    listDevices: () => Promise.resolve<SerialPortInfo[]>([{ path: 'COM3' }]),
    openPort: (_options: SerialPortOpenOptions) =>
      new Promise<SerialPortHandle>(resolve => {
        release = (handle?: SerialPortHandle) => resolve(handle ?? makeTrackedHandle());
      }),
  };
  return { hal, release: (handle?: SerialPortHandle) => release?.(handle) };
}

async function waitForHandleClosed(handle: DeferredHandle): Promise<void> {
  const deadline = Date.now() + 2000;
  while (!handle.closed) {
    if (Date.now() > deadline) {
      throw new Error('waitFor timeout: handle closed');
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

function makeFailingHal(error: Error): SerialPortHal {
  return {
    listDevices: () => Promise.resolve<SerialPortInfo[]>([{ path: 'COM3' }]),
    openPort: () => Promise.reject(error),
  };
}

// 独占端口模型：同一端口同一时刻只允许一个打开在途，后来的打开排队；轮到它时若端口
// 仍被占用（在途未放行或句柄未关闭）以 Access denied 失败，对应真实串口的独占语义。
function makeExclusiveHal(options: { openMs: number; firstOpenMs?: number; closeMs: number }): {
  hal: SerialPortHal;
  stats(): { opened: number; rejected: number; issued: number };
} {
  const firstOpenMs = options.firstOpenMs ?? options.openMs;
  const stats = { opened: 0, rejected: 0, issued: 0 };
  const queue: Array<{ resolve: (handle: SerialPortHandle) => void; reject: (error: Error) => void }> = [];
  let held = false;
  let busy = false;
  let first = true;
  const pump = () => {
    if (busy || queue.length === 0) {
      return;
    }
    busy = true;
    const next = queue.shift();
    if (!next) {
      return;
    }
    if (held) {
      busy = false;
      stats.rejected += 1;
      next.reject(new SerialPortOpenError('unavailable', new Error('Opening COM3: Access denied')));
      pump();
      return;
    }
    held = true;
    const delay = first ? firstOpenMs : options.openMs;
    first = false;
    setTimeout(() => {
      busy = false;
      stats.opened += 1;
      const handle: SerialPortHandle = {
        close: async () => {
          await new Promise<void>(resolve => setTimeout(resolve, options.closeMs));
          held = false;
          pump();
        },
        write: () => true,
        onDrain: () => {},
        onData: () => {},
        onError: () => {},
        signals: { dtr: true, rts: false },
        setSignals: async () => {},
      };
      next.resolve(handle);
      pump();
    }, delay);
  };
  return {
    hal: {
      listDevices: () => Promise.resolve<SerialPortInfo[]>([{ path: 'COM3' }]),
      openPort: () =>
        new Promise<SerialPortHandle>((resolve, reject) => {
          stats.issued += 1;
          queue.push({ resolve, reject });
          pump();
        }),
    },
    stats: () => ({ ...stats }),
  };
}

function createService(hal: SerialPortHal, connectTimeoutMs: number) {
  const subscriptions: { dispose(): unknown }[] = [];
  const context = { subscriptions } as unknown as vscode.ExtensionContext;
  const detector = new SerialPortDeviceDetector(hal, context);
  const service = new SerialPortConnectionService(hal, detector, context, undefined, connectTimeoutMs);
  const dispose = () => {
    detector.dispose();
    for (const subscription of subscriptions) {
      subscription.dispose();
    }
  };
  return { detector, service, dispose };
}

function findDevice(detector: SerialPortDeviceDetector) {
  const device = detector.getDevices().find(item => item.path === 'COM3');
  if (!device) {
    throw new Error('device not found after scan: COM3');
  }
  return device;
}

describe('SerialPortConnectionService（打开超时、取消与失败提示）', () => {
  it('#1 rolls back to disconnected and notifies the timeout once', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    const { hal, release } = makeDeferredHal();
    const { detector, service, dispose } = createService(hal, 50);
    try {
      await detector.scan();
      const device = findDevice(detector);
      await service.connect(device);
      assert.equal(device.status, 'disconnected');
      assert.equal(service.getConnection('COM3'), undefined);
      const errors = stub.__shownErrorMessages();
      assert.equal(errors.length, errorBefore + 1);
      assert.match(errors[errors.length - 1] ?? '', /Connection timed out/);
    } finally {
      release?.(); // 放行悬挂的 openPort，避免遗留 pending promise
      dispose();
    }
  });

  it('#2 closes a late-resolving handle after the timeout has won', async () => {
    const { hal, release } = makeDeferredHal();
    const { detector, service, dispose } = createService(hal, 50);
    try {
      await detector.scan();
      const device = findDevice(detector);
      await service.connect(device); // 超时：状态已回滚
      assert.equal(device.status, 'disconnected');
      const late = makeTrackedHandle();
      release(late); // 迟到的打开成功 → 无人持有 → 兜底关闭
      await waitForHandleClosed(late);
      assert.equal(service.getConnection('COM3'), undefined);
    } finally {
      dispose();
    }
  });

  it('#3 allows a retry after the timeout once the late handle is closed', async () => {
    const { hal, release } = makeDeferredHal();
    const { detector, service, dispose } = createService(hal, 50);
    try {
      await detector.scan();
      const device = findDevice(detector);
      await service.connect(device); // 挂起 → 超时回滚
      assert.equal(device.status, 'disconnected');
      const late = makeTrackedHandle();
      release(late); // 迟到的句柄关闭后端口才放行
      await waitForHandleClosed(late);
      const second = service.connect(device);
      release(makeTrackedHandle());
      await second; // 重试 → connected
      assert.equal(device.status, 'connected');
      assert.ok(service.getConnection('COM3'));
    } finally {
      dispose();
    }
  });

  it('#4 cancel rolls back to disconnected immediately without a toast', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    const { hal, release } = makeDeferredHal();
    const { detector, service, dispose } = createService(hal, 50);
    try {
      await detector.scan();
      const device = findDevice(detector);
      const pending = service.connect(device);
      assert.equal(device.status, 'connecting');
      service.cancelConnect(device);
      assert.equal(device.status, 'disconnected');
      await pending; // 旧尝试超时：不改状态、不提示
      assert.equal(device.status, 'disconnected');
      assert.equal(stub.__shownErrorMessages().length, errorBefore);
    } finally {
      release?.();
      dispose();
    }
  });

  it('#5 closes a handle that resolves after cancel and creates no connection', async () => {
    const { hal, release } = makeDeferredHal();
    const { detector, service, dispose } = createService(hal, 5000);
    try {
      await detector.scan();
      const device = findDevice(detector);
      const pending = service.connect(device);
      service.cancelConnect(device);
      const late = makeTrackedHandle();
      release(late);
      await pending;
      await waitForHandleClosed(late);
      assert.equal(service.getConnection('COM3'), undefined);
      assert.equal(device.status, 'disconnected');
    } finally {
      dispose();
    }
  });

  it('#6 ignores cancel outside the connecting state', async () => {
    const { detector, service, dispose } = createService(makeDeferredHal().hal, 50);
    try {
      await detector.scan();
      const device = findDevice(detector);
      assert.equal(device.status, 'disconnected');
      service.cancelConnect(device);
      assert.equal(device.status, 'disconnected');
    } finally {
      dispose();
    }
  });

  it('#7 makes a reconnect wait until the cancelled attempt releases the port', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    const deferred: Array<(handle: SerialPortHandle) => void> = [];
    const events: string[] = [];
    const hal: SerialPortHal = {
      listDevices: () => Promise.resolve<SerialPortInfo[]>([{ path: 'COM3' }]),
      openPort: () => {
        events.push('open');
        return new Promise<SerialPortHandle>(resolve => deferred.push(resolve));
      },
    };
    const { detector, service, dispose } = createService(hal, 2000);
    try {
      await detector.scan();
      const device = findDevice(detector);
      const first = service.connect(device);
      service.cancelConnect(device);
      const second = service.connect(device);
      assert.equal(device.status, 'connecting');
      assert.deepEqual(events, ['open']); // 新尝试尚未打开：等旧尝试放行
      const stale = makeTrackedHandle();
      const rawClose = stale.close;
      stale.close = async () => {
        await rawClose();
        events.push('closed');
      };
      deferred[0]?.(stale);
      await first;
      await waitForHandleClosed(stale);
      const deadline = Date.now() + 2000;
      while (deferred.length < 2 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.deepEqual(events, ['open', 'closed', 'open']); // 旧句柄关闭完成后才发起第二次打开
      deferred[1]?.(makeTrackedHandle());
      await second;
      assert.equal(device.status, 'connected');
      assert.ok(service.getConnection('COM3'));
      assert.equal(stub.__shownErrorMessages().length, errorBefore);
    } finally {
      dispose();
    }
  });

  it('#8 localizes a not-found open failure', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    const { detector, service, dispose } = createService(makeFailingHal(new SerialPortOpenError('notFound', new Error('Opening COM3: File not found'))), 50);
    try {
      await detector.scan();
      await service.connect(findDevice(detector));
      const errors = stub.__shownErrorMessages();
      assert.match(errors[errors.length - 1] ?? '', /Port not found or removed; refresh the device list and retry/);
      assert.equal(errors.length, errorBefore + 1);
    } finally {
      dispose();
    }
  });

  it('#9 localizes an unavailable open failure', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    const { detector, service, dispose } = createService(makeFailingHal(new SerialPortOpenError('unavailable', new Error('Opening COM3: Access denied'))), 50);
    try {
      await detector.scan();
      await service.connect(findDevice(detector));
      const errors = stub.__shownErrorMessages();
      assert.match(errors[errors.length - 1] ?? '', /Port is in use or access is denied/);
      assert.equal(errors.length, errorBefore + 1);
    } finally {
      dispose();
    }
  });

  it('#10 localizes an invalid-parameter open failure with the original detail', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    const { detector, service, dispose } = createService(makeFailingHal(new SerialPortOpenError('invalid', new TypeError('"baudRate" is not a valid baudRate'))), 50);
    try {
      await detector.scan();
      await service.connect(findDevice(detector));
      const errors = stub.__shownErrorMessages();
      assert.match(errors[errors.length - 1] ?? '', /Invalid open parameters: "baudRate" is not a valid baudRate/);
      assert.equal(errors.length, errorBefore + 1);
    } finally {
      dispose();
    }
  });

  it('#11 shows the raw message for an unrecognised open failure', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    const { detector, service, dispose } = createService(makeFailingHal(new Error('Virtual port offline: COM3')), 50);
    try {
      await detector.scan();
      await service.connect(findDevice(detector));
      const errors = stub.__shownErrorMessages();
      assert.match(errors[errors.length - 1] ?? '', /Virtual port offline: COM3/);
      assert.equal(errors.length, errorBefore + 1);
    } finally {
      dispose();
    }
  });

  it('#12 lets an immediate reconnect after cancel succeed without an in-use error', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    const { hal, stats } = makeExclusiveHal({ openMs: 30, closeMs: 10 });
    const { detector, service, dispose } = createService(hal, 5000);
    try {
      await detector.scan();
      const device = findDevice(detector);
      const first = service.connect(device);
      service.cancelConnect(device);
      const second = service.connect(device);
      await Promise.all([first, second]);
      assert.equal(device.status, 'connected');
      assert.ok(service.getConnection('COM3'));
      assert.deepEqual(stats(), { opened: 2, rejected: 0, issued: 2 });
      assert.equal(stub.__shownErrorMessages().length, errorBefore);
    } finally {
      dispose();
    }
  });

  it('#13 lets a reconnect after timeout wait for the late handle', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    const { hal, stats } = makeExclusiveHal({ firstOpenMs: 260, openMs: 20, closeMs: 5 });
    const { detector, service, dispose } = createService(hal, 200);
    try {
      await detector.scan();
      const device = findDevice(detector);
      await service.connect(device); // 首次打开 260ms，超过 200ms 超时
      assert.equal(device.status, 'disconnected');
      await service.connect(device); // 立即重连：等迟到句柄关闭后发起，在超时窗口内完成
      assert.equal(device.status, 'connected');
      assert.deepEqual(stats(), { opened: 2, rejected: 0, issued: 2 });
      const errors = stub.__shownErrorMessages();
      assert.equal(errors.length, errorBefore + 1);
      assert.match(errors[errors.length - 1] ?? '', /Connection timed out/);
    } finally {
      dispose();
    }
  });

  it('#14 never opens the port for an attempt cancelled while waiting', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    const deferred: Array<(handle: SerialPortHandle) => void> = [];
    let issued = 0;
    const hal: SerialPortHal = {
      listDevices: () => Promise.resolve<SerialPortInfo[]>([{ path: 'COM3' }]),
      openPort: () => {
        issued += 1;
        return new Promise<SerialPortHandle>(resolve => deferred.push(resolve));
      },
    };
    const { detector, service, dispose } = createService(hal, 2000);
    try {
      await detector.scan();
      const device = findDevice(detector);
      const first = service.connect(device);
      service.cancelConnect(device);
      const second = service.connect(device); // 排队等待旧尝试放行
      service.cancelConnect(device);
      assert.equal(device.status, 'disconnected');
      deferred[0]?.(makeTrackedHandle()); // 旧尝试放行：轮到排队者时它已作废，不再打开
      await Promise.all([first, second]);
      assert.equal(issued, 1);
      assert.equal(device.status, 'disconnected');
      assert.equal(stub.__shownErrorMessages().length, errorBefore);
    } finally {
      dispose();
    }
  });

  it('#15 times out a retry while the superseded open never settles', async () => {
    const errorBefore = stub.__shownErrorMessages().length;
    let issued = 0;
    const hal: SerialPortHal = {
      listDevices: () => Promise.resolve<SerialPortInfo[]>([{ path: 'COM3' }]),
      openPort: () => {
        issued += 1;
        return new Promise<SerialPortHandle>(() => {}); // 驱动假死：永不返回
      },
    };
    const { detector, service, dispose } = createService(hal, 50);
    try {
      await detector.scan();
      const device = findDevice(detector);
      await service.connect(device);
      await service.connect(device); // 重试等不到放行 → 自身超时
      assert.equal(device.status, 'disconnected');
      assert.equal(service.getConnection('COM3'), undefined);
      assert.equal(issued, 1); // 旧打开在途期间不发起第二次打开
      assert.equal(stub.__shownErrorMessages().length, errorBefore + 2);
    } finally {
      dispose();
    }
  });
});
