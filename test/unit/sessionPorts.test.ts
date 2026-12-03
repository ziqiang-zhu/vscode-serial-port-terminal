import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { SerialPortInfo } from '../../src/hal/SerialPortHal';
import {
  SessionPort,
  SessionPortProvider,
  SessionPortProviderOptions,
  SessionPortQuery,
  buildSessionPortScript,
  mergeSessionPorts,
  parseSessionPorts,
  sessionPortManufacturer,
} from '../../src/hal/sessionPorts';

// 契约（doc/Hal/SerialPortHalImpl实现.md §3.5）：会话端口查询脚本、解析、识别、合并，
// 以及 SessionPortProvider 的缓存与降级（只读缓存 / 查询入口 / 失败保留上次结果 /
// 同名剔除 / 运行期开关 / ENOENT 停用 / 告警按错误文本去重）。enabled / query /
// platform / warn 全部注入替身，不派生真实进程；查询经门控显式放行，时序断言确定。

interface QueryGate {
  query: SessionPortQuery;
  callCount(): number;
  resolve(output: string): void;
  reject(error: unknown): void;
}

// 查询门控：记录调用次数，resolve / reject 放行当前在途查询。
const createQueryGate = (): QueryGate => {
  let calls = 0;
  let complete: ((output: string) => void) | undefined;
  let fail: ((error: unknown) => void) | undefined;
  return {
    query: () =>
      new Promise<string>((resolve, reject) => {
        calls += 1;
        complete = resolve;
        fail = reject;
      }),
    callCount: () => calls,
    resolve: output => {
      assert.ok(complete, 'no pending query to resolve');
      complete(output);
    },
    reject: (error: unknown) => {
      assert.ok(fail, 'no pending query to reject');
      fail(error);
    },
  };
};

// 等待在途查询的后台续体落地（缓存写回发生在微任务链中）。
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

type ProviderExtras = Partial<Omit<SessionPortProviderOptions, 'query'>>;

// exactOptionalPropertyTypes 下可选字段不接受显式 undefined：未提供的替身以
// 条件赋值补入，不经过展开。
const makeProvider = (gate: QueryGate, extras: ProviderExtras = {}): SessionPortProvider => {
  const options: SessionPortProviderOptions = {
    enabled: extras.enabled ?? true,
    query: gate.query,
    platform: extras.platform ?? 'win32',
  };
  if (extras.warn !== undefined) {
    options.warn = extras.warn;
  }
  return new SessionPortProvider(options);
};

describe('sessionPorts（会话端口枚举）', () => {
  it('#1 builds the PowerShell query script with QueryDosDeviceW pieces', () => {
    const script = buildSessionPortScript();
    assert.ok(script.includes('QueryDosDeviceW'));
    assert.ok(script.includes('[NullString]::Value'));
    assert.ok(script.includes('[Out] char[]'));
    assert.ok(script.includes('^COM\\d+$'));
    assert.equal(script.split('\n').length, 5);
  });

  it('#2 parses Citrix and regular COM mappings, uppercasing names and keeping order', () => {
    const output = [
      'COM11 = \\DEVICE\\PICASERIALREDIRECTOR\\COM11\\1\\CLIENTPORT:COM11:',
      'com3 = \\Device\\Serial3',
    ].join('\n');
    assert.deepEqual(parseSessionPorts(output), [
      { path: 'COM11', target: '\\DEVICE\\PICASERIALREDIRECTOR\\COM11\\1\\CLIENTPORT:COM11:' },
      { path: 'COM3', target: '\\Device\\Serial3' },
    ]);
  });

  it('#3 ignores non-COM names, empty and malformed lines, and keeps the first duplicate', () => {
    const output = [
      '',
      'AUX = \\Device\\Aux',
      'LPT1 = \\Device\\Lpt1',
      'COM5 = \\Device\\Serial5',
      'no-separator-line',
      'COM7 =',
      ' = \\Device\\X',
      'COM8 = \\Device\\Serial8',
      'com5 = \\Device\\Other5',
    ].join('\r\n');
    const ports = parseSessionPorts(output);
    assert.deepEqual(ports.map(port => port.path), ['COM5', 'COM8']);
    const first = ports[0];
    assert.ok(first);
    assert.equal(first.target, '\\Device\\Serial5');
  });

  it('#4 recognizes PICASERIALREDIRECTOR case-insensitively as Citrix', () => {
    assert.equal(sessionPortManufacturer('\\DEVICE\\PicaserialRedirector\\COM1\\1\\CLIENTPORT:COM1:'), 'Citrix');
    assert.equal(sessionPortManufacturer('\\Device\\Serial3'), undefined);
    assert.equal(sessionPortManufacturer(''), undefined);
  });

  it('#5 merges case-insensitively with listed first and session ports appended in order', () => {
    const listed: SerialPortInfo[] = [
      { path: 'com3', manufacturer: 'ACME' },
      { path: 'COM4' },
    ];
    const sessionPorts: SessionPort[] = [
      { path: 'COM3', target: '\\Device\\Serial3' },
      { path: 'COM11', target: '\\DEVICE\\PICASERIALREDIRECTOR\\COM11\\1\\CLIENTPORT:COM11:' },
      { path: 'COM12', target: '\\Device\\Serial12' },
    ];
    const merged = mergeSessionPorts(listed, sessionPorts);
    assert.deepEqual(merged, [
      { path: 'com3', manufacturer: 'ACME' },
      { path: 'COM4' },
      {
        path: 'COM11',
        sessionTarget: '\\DEVICE\\PICASERIALREDIRECTOR\\COM11\\1\\CLIENTPORT:COM11:',
        manufacturer: 'Citrix',
      },
      { path: 'COM12', sessionTarget: '\\Device\\Serial12' },
    ]);
    for (const info of merged) {
      assert.equal('pnpId' in info, false);
    }
    // 输入不被修改：listed 条目原样保留（含原大小写与既有字段）。
    assert.deepEqual(listed, [
      { path: 'com3', manufacturer: 'ACME' },
      { path: 'COM4' },
    ]);
  });

  it('#6 stays off on non-Windows platforms without querying', async () => {
    const gate = createQueryGate();
    const provider = makeProvider(gate, { platform: 'linux' });
    assert.deepEqual(provider.get(), []);
    assert.deepEqual(await provider.refresh(), []);
    assert.equal(gate.callCount(), 0);
  });

  it('#7 stays off while disabled without querying', async () => {
    const gate = createQueryGate();
    const provider = makeProvider(gate, { enabled: false });
    assert.deepEqual(provider.get(), []);
    assert.deepEqual(provider.drop(['COM3']), []);
    assert.deepEqual(await provider.refresh(), []);
    assert.equal(gate.callCount(), 0);
  });

  it('#8 get() only reads the cache and never queries', () => {
    const gate = createQueryGate();
    const provider = makeProvider(gate);
    assert.deepEqual(provider.get(), []);
    assert.equal(gate.callCount(), 0);
  });

  it('#9 refresh() replaces the cache on success and returns it', async () => {
    const gate = createQueryGate();
    const provider = makeProvider(gate);
    const pending = provider.refresh();
    gate.resolve('COM5 = \\Device\\Serial5');
    assert.deepEqual(await pending, [{ path: 'COM5', target: '\\Device\\Serial5' }]);
    assert.deepEqual(provider.get(), [{ path: 'COM5', target: '\\Device\\Serial5' }]);
    assert.equal(gate.callCount(), 1);
  });

  it('#10 refresh() reuses the query already in flight', async () => {
    const gate = createQueryGate();
    const provider = makeProvider(gate);
    const first = provider.refresh();
    const reused = provider.refresh();
    assert.equal(gate.callCount(), 1); // 在途查询复用
    gate.resolve('COM5 = First');
    assert.deepEqual(await first, [{ path: 'COM5', target: 'First' }]);
    assert.deepEqual(await reused, [{ path: 'COM5', target: 'First' }]);
    const next = provider.refresh();
    gate.resolve('COM6 = Second');
    assert.deepEqual(await next, [{ path: 'COM6', target: 'Second' }]);
    assert.equal(gate.callCount(), 2);
  });

  it('#11 refresh() keeps the last result on failure', async () => {
    const gate = createQueryGate();
    const provider = makeProvider(gate, { warn: () => {} });
    const warm = provider.refresh();
    gate.resolve('COM5 = \\Device\\Serial5');
    await warm;
    const failing = provider.refresh();
    gate.reject(new Error('command timed out'));
    assert.deepEqual(await failing, [{ path: 'COM5', target: '\\Device\\Serial5' }]);
    assert.deepEqual(provider.get(), [{ path: 'COM5', target: '\\Device\\Serial5' }]);
    assert.equal(gate.callCount(), 2);
  });

  it('#12 disables itself on ENOENT and never queries again afterwards', async () => {
    const gate = createQueryGate();
    const provider = makeProvider(gate, { warn: () => {} });
    const first = provider.refresh();
    gate.reject(Object.assign(new Error('spawn powershell.exe ENOENT'), { code: 'ENOENT' }));
    await first;
    assert.deepEqual(provider.get(), []);
    assert.deepEqual(await provider.refresh(), []);
    assert.deepEqual(await provider.refresh(), []);
    assert.equal(gate.callCount(), 1);
  });

  it('#13 dedupes failure warnings by error text', async () => {
    const gate = createQueryGate();
    const warnings: string[] = [];
    const provider = makeProvider(gate, {
      warn: message => {
        warnings.push(message);
      },
    });
    const first = provider.refresh();
    gate.reject(new Error('boom'));
    await first;
    assert.deepEqual(warnings, ['boom']);
    const second = provider.refresh();
    gate.reject(new Error('boom'));
    await second;
    assert.equal(warnings.length, 1);
    const third = provider.refresh();
    gate.reject(new Error('different'));
    await third;
    assert.deepEqual(warnings, ['boom', 'different']);
  });

  it('#14 drop() removes same-name entries case-insensitively and returns the rest', async () => {
    const gate = createQueryGate();
    const provider = makeProvider(gate);
    const warm = provider.refresh();
    gate.resolve(['COM3 = \\Device\\Serial3', 'com11 = \\Device\\Serial11', 'COM12 = \\Device\\Serial12'].join('\n'));
    await warm;
    assert.deepEqual(provider.drop(['com3', 'COM11']), [{ path: 'COM12', target: '\\Device\\Serial12' }]);
    assert.deepEqual(provider.get(), [{ path: 'COM12', target: '\\Device\\Serial12' }]);
    assert.deepEqual(provider.drop([]), [{ path: 'COM12', target: '\\Device\\Serial12' }]);
  });

  it('#15 setEnabled(false) clears the cache and discards a query completed afterwards', async () => {
    const gate = createQueryGate();
    const provider = makeProvider(gate);
    const warm = provider.refresh();
    gate.resolve('COM5 = \\Device\\Serial5');
    await warm;
    assert.deepEqual(provider.get(), [{ path: 'COM5', target: '\\Device\\Serial5' }]);
    provider.setEnabled(false);
    assert.deepEqual(provider.get(), []);
    assert.deepEqual(await provider.refresh(), []);
    assert.equal(gate.callCount(), 1);
    provider.setEnabled(true);
    const pending = provider.refresh();
    provider.setEnabled(false);
    gate.resolve('COM6 = \\Device\\Serial6');
    assert.deepEqual(await pending, []);
    assert.deepEqual(provider.get(), []);
    assert.equal(gate.callCount(), 2);
    provider.setEnabled(true);
    const again = provider.refresh();
    gate.resolve('COM5 = \\Device\\Serial5');
    assert.deepEqual(await again, [{ path: 'COM5', target: '\\Device\\Serial5' }]);
    assert.deepEqual(provider.get(), [{ path: 'COM5', target: '\\Device\\Serial5' }]);
    assert.equal(gate.callCount(), 3);
  });
});
