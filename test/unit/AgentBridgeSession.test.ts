import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as net from 'node:net';
import * as vscode from 'vscode';

import { AgentBridgeSession } from '../../src/SerialPortConsumer/SerialPortAgentBridge/AgentBridgeSession';
import { AgentBridgeCancelledError, SerialPortAgentBridge } from '../../src/SerialPortConsumer/SerialPortAgentBridge/SerialPortAgentBridge';
import { SerialPortConsumer, SerialPortConsumerHost } from '../../src/SerialPortConnection/SerialPortConsumer';

// 契约（doc/ConsumerDesign/SerialPortAssist设计.md §7 / AgentBridge设计 §7）：
// AgentBridgeSession 是 startBridge 全流程的公共工厂——读 agentBridge.* 配置选
// 端口（单端口直用、多端口 showQuickPick、空列表错误提示后静默返回），构造桥并
// 注册为 consumer，listen 成功回调 onStarted、取消类错误静默、其余失败回滚注册
// 并回调 onFailed；starting 与已激活双重防重入；stop 经 owner.removeConsumer
// 触发桥关闭并复位、可重启；detach 仅丢弃会话引用（桥随 Connection 关闭链清
// 理）、不经 owner 与 presenter。vscode 经全局桩提供（node --require
// test/mocks/install-vscode-stub.cjs），配置经 __setConfiguration 注入、端口 0
// 用临时端口避冲突；QuickPick 桩可注入选择结果。假 owner 镜像
// SerialPortConnection 的注册语义（同 id 旧 consumer 先 onClosed、attach 注入
// 宿主、remove 触发 onClosed 并移除）。

type StubWithHooks = {
  __setConfiguration(key: string, value: unknown): void;
  __shownErrorMessages(): string[];
  __setQuickPickResult(value: unknown): void;
  __setQuickPickResultGate(release: () => void): void;
  __releaseQuickPickGate(): void;
  __shownQuickPicks(): unknown[][];
};

const stub = vscode as unknown as StubWithHooks;

class FakeOwner {
  readonly consumers = new Map<string, SerialPortConsumer>();
  added = 0;
  private readonly host: SerialPortConsumerHost = {
    path: 'fake-host',
    config: {} as never,
    label: undefined,
    send: () => true,
    requestDisconnect: () => {},
    addConsumer: consumer => this.addConsumer(consumer),
    removeConsumer: id => this.removeConsumer(id),
  };

  addConsumer(consumer: SerialPortConsumer): void {
    const old = this.consumers.get(consumer.id);
    if (old) { old.onClosed(); }
    consumer.attach(this.host);
    this.consumers.set(consumer.id, consumer);
    this.added += 1;
  }

  removeConsumer(id: string): void {
    const consumer = this.consumers.get(id);
    if (consumer) {
      consumer.onClosed();
      this.consumers.delete(id);
    }
  }
}

class FakePresenter {
  changes = 0;
  readonly started: Array<{ address: string; readonlyMode: boolean }> = [];
  readonly failed: Error[] = [];

  onChange(): void { this.changes += 1; }
  onStarted(address: string, readonlyMode: boolean): void { this.started.push({ address, readonlyMode }); }
  onFailed(error: Error): void { this.failed.push(error); }
}

const waitUntil = (probe: () => boolean): Promise<void> =>
  new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (probe()) { resolve(); return; }
      if (Date.now() - start > 2000) { reject(new Error('condition not met within 2000ms')); return; }
      setTimeout(tick, 10);
    };
    tick();
  });

const connectClient = (port: number): Promise<net.Socket> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => resolve(socket));
    socket.once('error', reject);
  });

const makeSession = (ports: number[], readonlyMode = false) => {
  stub.__setConfiguration('agentBridge.host', '127.0.0.1');
  stub.__setConfiguration('agentBridge.ports', ports);
  stub.__setConfiguration('agentBridge.readonly', readonlyMode);
  const owner = new FakeOwner();
  const presenter = new FakePresenter();
  const outbound: Buffer[] = [];
  const session = new AgentBridgeSession(owner, presenter, false, data => outbound.push(data));
  return { session, owner, presenter, outbound };
};

describe('AgentBridgeSession（启动与守卫）', () => {
  afterEach(() => {
    stub.__setConfiguration('agentBridge.ports', undefined);
    stub.__setConfiguration('agentBridge.host', undefined);
    stub.__setConfiguration('agentBridge.readonly', undefined);
    stub.__setQuickPickResult(undefined);
  });

  it('#1 start succeeds and reports via presenter', async () => {
    const { session, owner, presenter } = makeSession([0]);
    try {
      await session.start();
      assert.ok(session.active);
      const started = presenter.started[0];
      assert.ok(started && started.address === session.bridgeAddress);
      assert.match(session.bridgeAddress ?? '', /^127\.0\.0\.1:\d+$/);
      assert.equal(started && started.readonlyMode, false);
      assert.equal(presenter.failed.length, 0);
      assert.equal(owner.consumers.size, 1);
      assert.ok(presenter.changes >= 2);
    } finally {
      session.stop();
    }
  });

  it('#2 guards re-entry while starting and while active', async () => {
    const { session, owner, presenter } = makeSession([0]);
    try {
      const first = session.start();
      const second = session.start(); // starting=true 窗口内的同步二次调用
      await Promise.all([first, second]);
      await session.start(); // active 窗口内的再次调用
      assert.equal(owner.added, 1);
      assert.equal(presenter.started.length, 1);
    } finally {
      session.stop();
    }
  });

  it('#3 empty port list shows an error and returns silently', async () => {
    const { session, presenter } = makeSession([]);
    const before = stub.__shownErrorMessages().length;
    await session.start();
    assert.ok(!session.active);
    assert.equal(presenter.started.length, 0);
    assert.equal(presenter.failed.length, 0);
    const messages = stub.__shownErrorMessages();
    assert.equal(messages.length, before + 1);
    assert.match(messages[messages.length - 1] ?? '', /No Agent Bridge port configured/);
  });

  it('#4 multi-port flow: cancel stays silent, a picked port starts', async () => {
    const { session, presenter } = makeSession([0, 0]);
    await session.start(); // 桩默认 undefined = 用户取消
    assert.ok(!session.active);
    assert.equal(presenter.started.length, 0);
    assert.equal(presenter.failed.length, 0);
    const picks = stub.__shownQuickPicks();
    assert.equal(picks.length, 1);
    assert.deepEqual(picks[0], [{ label: '0' }, { label: '0' }]);
    stub.__setQuickPickResult({ label: '0' });
    await session.start();
    assert.ok(session.active);
    const started = presenter.started[0];
    assert.ok(started && /^127\.0\.0\.1:\d+$/.test(started.address));
    assert.equal(started && started.readonlyMode, false);
    session.stop();
  });

  it('#5 occupied port rolls back and reports failure', async () => {
    const blocker = new SerialPortAgentBridge('127.0.0.1', 0);
    const address = await blocker.listen();
    const { session, owner, presenter } = makeSession([address.port]);
    try {
      await session.start();
      assert.ok(!session.active);
      assert.equal(presenter.started.length, 0);
      assert.equal(presenter.failed.length, 1);
      const failure = presenter.failed[0];
      assert.ok(failure && !(failure instanceof AgentBridgeCancelledError));
      assert.equal(owner.consumers.size, 0); // 回滚已 removeConsumer
    } finally {
      blocker.onClosed();
    }
  });
});

describe('AgentBridgeSession（停止与分离）', () => {
  afterEach(() => {
    stub.__setConfiguration('agentBridge.ports', undefined);
    stub.__setConfiguration('agentBridge.host', undefined);
    stub.__setConfiguration('agentBridge.readonly', undefined);
    stub.__setQuickPickResult(undefined);
  });

  it('#6 stop resets state, closes via owner, and allows restart', async () => {
    const { session, owner, presenter } = makeSession([0]);
    await session.start();
    const changesAfterStart = presenter.changes;
    session.stop();
    assert.ok(!session.active);
    assert.equal(session.bridgeAddress, undefined);
    assert.equal(session.clients, 0);
    assert.equal(owner.consumers.size, 0);
    assert.ok(presenter.changes > changesAfterStart);
    session.stop(); // 幂等：无 bridge 时静默
    assert.equal(presenter.changes, changesAfterStart + 1);
    await session.start(); // 停止后可重启
    assert.ok(session.active);
    assert.equal(presenter.started.length, 2);
    session.stop();
  });

  it('#7 stop during port picking is a silent no-op and the start completes', async () => {
    // 选端口窗口（QuickPick 挂起）里 bridge 尚未置位，stop 为静默空操作；
    // 取消类 listen 竞争已在 SerialPortAgentBridge 单测覆盖，此处不断言时序
    const { session, owner, presenter } = makeSession([0, 0]);
    const gate = new Promise<void>(resolve => { stub.__setQuickPickResultGate(resolve); });
    stub.__setQuickPickResult({ then: (resolve: (value: { label: string }) => void) => gate.then(() => resolve({ label: '0' })) });
    const pending = session.start();
    await waitUntil(() => stub.__shownQuickPicks().length > 0);
    session.stop(); // bridge 未置位：静默返回
    assert.ok(!session.active);
    assert.equal(owner.added, 0);
    stub.__releaseQuickPickGate();
    await pending;
    assert.ok(session.active);
    assert.equal(presenter.started.length, 1);
    session.stop();
  });

  it('#8 detach drops the reference without owner or presenter effects', async () => {
    const { session, owner, presenter } = makeSession([0]);
    await session.start();
    const changesAfterStart = presenter.changes;
    session.detach();
    assert.ok(!session.active);
    assert.equal(session.bridgeAddress, undefined);
    assert.equal(session.isReadonly, false);
    assert.equal(session.clients, 0);
    assert.equal(owner.consumers.size, 1); // 不经 owner：consumer 留待 Connection 关闭链清理
    assert.equal(presenter.changes, changesAfterStart);
    session.detach(); // 幂等
    // detach 后服务器仍在监听（不经 owner 清理）：测试收尾须显式关闭，否则
    // 未关闭的监听句柄会让 node 进程不退出
    owner.consumers.get('serialPortAgentBridge')?.onClosed();
  });
  it('#11 stop during listen stays silent whichever side wins the race', async () => {
    const { session, owner, presenter } = makeSession([0]);
    const pending = session.start();
    await waitUntil(() => owner.added > 0); // bridge 已置位、listen 窗口
    session.stop();
    await pending; // 竞态两种结局（取消 / 启动完成后停止）都收敛为已停止
    assert.ok(!session.active);
    assert.equal(session.bridgeAddress, undefined);
    assert.equal(presenter.failed.length, 0);
    assert.equal(owner.consumers.size, 0);
    await session.start(); // starting 已复位，可重新启动
    assert.ok(session.active);
    session.stop();
  });
});

describe('AgentBridgeSession（桥客户端）', () => {
  afterEach(() => {
    stub.__setConfiguration('agentBridge.ports', undefined);
    stub.__setConfiguration('agentBridge.host', undefined);
    stub.__setConfiguration('agentBridge.readonly', undefined);
    stub.__setQuickPickResult(undefined);
  });

  it('#9 forwards client bytes to the outbound callback and counts clients', async () => {
    const { session, presenter, outbound } = makeSession([0]);
    await session.start();
    const port = Number((session.bridgeAddress ?? '').split(':')[1]);
    const socket = await connectClient(port);
    try {
      await waitUntil(() => session.clients === 1);
      assert.equal(presenter.started.length, 1);
      socket.write('hi');
      await waitUntil(() => outbound.length > 0);
      assert.equal(outbound[0] && outbound[0].toString('utf-8'), 'hi');
      socket.destroy();
      await waitUntil(() => session.clients === 0);
    } finally {
      socket.destroy();
      session.stop();
    }
  });

  it('#10 readonly mode tolerates client writes without outbound callbacks', async () => {
    const { session, presenter, outbound } = makeSession([0], true);
    await session.start();
    const started = presenter.started[0];
    assert.ok(started && started.readonlyMode);
    assert.ok(session.isReadonly);
    const port = Number((session.bridgeAddress ?? '').split(':')[1]);
    const socket = await connectClient(port);
    try {
      await waitUntil(() => session.clients === 1);
      socket.write('hi');
      // readonly 不挂 data handler：等一拍确认零回调，而非事件序假设
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(outbound.length, 0);
    } finally {
      socket.destroy();
      session.stop();
    }
  });
});
