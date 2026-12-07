import assert from 'node:assert/strict';
import { after, describe, it } from 'mocha';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import { SerialPortAssist, type SlotSendOptions } from '../../../src/SerialPortConsumer/SerialPortAssist/SerialPortAssist';
import { SerialPortConsumerMode } from '../../../src/SerialPortConnection/SerialPortConnectionService';
import { RecordingConsumer, TcpTestClient, createHarness, findDevice, waitFor, withTempDir, type TestHarness } from './helpers';

// 串口助手连接模式契约（doc/ConsumerDesign/SerialPortAssist设计.md §3/§4/§12）：
// connect 第 4 参 mode 选型主 Consumer（缺省 terminal 向后兼容）；assist 模式下
// RX 经 AssistBuffer 可诊断（snapshotEntries，rx/tx 双向）；断开收尾后可重连
//（新实例、新缓冲）。面板 UI 交互（按钮/滚动/横幅）归人工验证，本文件只覆盖
// Consumer 生命周期与数据面；面板在 after 钩子统一关闭编辑器回收。
describe('串口助手连接模式（自装配）', () => {
  let harness: TestHarness;
  const instances: SerialPortAssist[] = [];
  const factoryModes: SerialPortConsumerMode[] = [];

  before(async () => {
    harness = createHarness(mode => {
      factoryModes.push(mode);
      if (mode === 'assist') {
        const assist = new SerialPortAssist();
        instances.push(assist);
        return assist;
      }
      // terminal 分支以记录型替身承载（真实 Terminal 的 UI 面归人工验证；
      // 默认模式的类型兼容性由替身工厂同样成立证明）。
      return new RecordingConsumer('terminal-stub');
    });
    await harness.detector.scan();
  });

  after(async () => {
    harness.detector.dispose();
    // 冻结保留的 Assist 面板（断开不销毁视图）统一回收，避免测试宿主标签页堆积。
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('#1 connects in assist mode and routes RX into the assist buffer', async () => {
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device, undefined, undefined, 'assist');
    try {
      assert.equal(device.status, 'connected');
      assert.deepEqual(factoryModes.at(-1), 'assist');
      const connection = harness.service.getConnection('VCOM-ECHO');
      assert.ok(connection);
      assert.ok(connection.send(Buffer.from('ping')));
      const assist = instances.at(-1);
      assert.ok(assist);
      // 真实事件循环：Echo 回显经广播进入 Assist 缓冲（rx 方向，含发送内容）。
      await waitFor(
        'assist rx entry',
        () => assist.snapshotEntries().some(entry => entry.dir === 'rx' && entry.bytes.toString().includes('ping'))
      );
    } finally {
      await harness.service.disconnect(device);
    }
  });

  it('#2 defaults the mode argument to terminal (backward compatible)', async () => {
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device);
    try {
      assert.equal(device.status, 'connected');
      assert.equal(factoryModes.at(-1), 'terminal');
      assert.ok(harness.service.getConnection('VCOM-ECHO'));
    } finally {
      await harness.service.disconnect(device);
    }
  });

  it('#3 reconnect in assist mode starts with a fresh buffer (old instance finalized)', async () => {
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device, undefined, undefined, 'assist');
    const first = instances.at(-1);
    assert.ok(first);
    assert.ok(connectionSend(harness, 'VCOM-ECHO', 'round-1'));
    await waitFor(
      'first instance rx',
      () => first.snapshotEntries().some(entry => entry.bytes.toString().includes('round-1'))
    );
    await harness.service.disconnect(device);
    const frozenCount = first.snapshotEntries().length;
    assert.ok(frozenCount > 0);

    await harness.service.connect(device, undefined, undefined, 'assist');
    try {
      const second = instances.at(-1);
      assert.ok(second && second !== first);
      assert.equal(second.snapshotEntries().length, 0);
      assert.ok(connectionSend(harness, 'VCOM-ECHO', 'round-2'));
      await waitFor(
        'second instance rx',
        () => second.snapshotEntries().some(entry => entry.bytes.toString().includes('round-2'))
      );
      // 旧实例冻结：断开后不再增长
      assert.equal(first.snapshotEntries().length, frozenCount);
    } finally {
      await harness.service.disconnect(device);
    }
  });

  it('#4 records rx traffic into a .dat file with fixed-format hex lines', async () => {
    const temp = withTempDir();
    const config = vscode.workspace.getConfiguration('serialPortTerminal');
    await config.update('logDirectory', temp.dir, vscode.ConfigurationTarget.Global);
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device, undefined, undefined, 'assist');
    const assist = instances.at(-1);
    assert.ok(assist);
    try {
      assist.startDataRecording();
      assert.ok(assist.isRecording());
      assert.ok(connectionSend(harness, 'VCOM-ECHO', 'ping'));
      // 'ping' 的小写十六进制 = 70 69 6e 67（固定机器行格式）
      await waitFor(
        'dat file with rx hex line',
        () => {
          try {
            const datFile = fs.readdirSync(temp.dir).find(name => name.endsWith('.dat'));
            return datFile !== undefined && fs.readFileSync(path.join(temp.dir, datFile), 'utf8').includes(' RX 70 69 6e 67');
          } catch {
            return false;
          }
        },
        2000
      );
      assist.stopDataRecording();
      assert.equal(assist.isRecording(), false);
    } finally {
      await harness.service.disconnect(device);
      await config.update('logDirectory', undefined, vscode.ConfigurationTarget.Global);
      temp.dispose();
    }
  });

  it('#5 skips empty chunks (no file created, no lines)', async () => {
    const temp = withTempDir();
    const config = vscode.workspace.getConfiguration('serialPortTerminal');
    await config.update('logDirectory', temp.dir, vscode.ConfigurationTarget.Global);
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device, undefined, undefined, 'assist');
    const assist = instances.at(-1);
    assert.ok(assist);
    try {
      assist.startDataRecording();
      assert.ok(connectionSend(harness, 'VCOM-ECHO', ''));
      // 空 chunk：Echo 无可回显内容 → 记录器跳过 → 收尾不建文件不弹「已保存」
      await harness.service.disconnect(device);
      await waitFor('finalize settled', () => harness.service.getConnection('VCOM-ECHO') === undefined, 2000);
      assert.equal(fs.readdirSync(temp.dir).filter(name => name.endsWith('.dat')).length, 0);
    } finally {
      await config.update('logDirectory', undefined, vscode.ConfigurationTarget.Global);
      temp.dispose();
    }
  });

  it('#6 forwards bridge client bytes into the panel (tx) and the recorder', async () => {
    const temp = withTempDir();
    const config = vscode.workspace.getConfiguration('serialPortTerminal');
    await config.update('logDirectory', temp.dir, vscode.ConfigurationTarget.Global);
    // 端口 [0] = 临时端口（OS 分配），规避测试环境端口冲突；单值跳过选择器。
    await config.update('agentBridge.ports', [0], vscode.ConfigurationTarget.Global);
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device, undefined, undefined, 'assist');
    const assist = instances.at(-1);
    assert.ok(assist);
    let client: TcpTestClient | undefined;
    try {
      assist.startDataRecording();
      await assist.startBridge();
      assert.ok(assist.isBridgeActive());
      const address = assist.getBridgeAddress();
      assert.ok(address && address.startsWith('127.0.0.1:'));
      const port = Number(address.split(':')[1]);
      assert.ok(port > 0);

      client = new TcpTestClient(port);
      await client.handshaken();
      client.write('bridge-ping');
      // 出站回调 → 面板 TX 行；Echo 回显 → RX 行（双向如实，不抑制回显）
      await waitFor(
        'tx entry from bridge bytes',
        () => assist.snapshotEntries().some(entry => entry.dir === 'tx' && entry.bytes.toString().includes('bridge-ping')),
        2000
      );
      await waitFor(
        'rx echo entry in buffer',
        () => assist.snapshotEntries().some(entry => entry.dir === 'rx' && entry.bytes.toString().includes('bridge-ping')),
        2000
      );
      // 'bridge-ping' 的小写十六进制
      const hex = '62 72 69 64 67 65 2d 70 69 6e 67';
      assist.stopDataRecording();
      await waitFor(
        'dat file has tx and rx lines for the bridge bytes',
        () => {
          try {
            const datFile = fs.readdirSync(temp.dir).find(name => name.endsWith('.dat'));
            if (!datFile) {
              return false;
            }
            const text = fs.readFileSync(path.join(temp.dir, datFile), 'utf8');
            return text.includes(` TX ${hex}`) && text.includes(` RX ${hex}`);
          } catch {
            return false;
          }
        },
        2000
      );
    } finally {
      client?.dispose();
      assist.stopBridge();
      assist.stopDataRecording();
      await harness.service.disconnect(device);
      await config.update('logDirectory', undefined, vscode.ConfigurationTarget.Global);
      await config.update('agentBridge.ports', undefined, vscode.ConfigurationTarget.Global);
      temp.dispose();
    }
  });

  it('#8 slot send and slot interval loop with per-slot control', async () => {
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device, undefined, undefined, 'assist');
    const assist = instances.at(-1);
    assert.ok(assist);
    try {
      // 槽单发（不清槽——宿主无槽内容状态，仅按参数发送）
      assert.equal(assist.sendSlot(1, { mode: 'text', text: 'slot1', lineEnding: 'cr' }), true);
      await waitFor(
        'slot1 rx echo',
        () => assist.snapshotEntries().some(entry => entry.bytes.toString() === 'slot1\r'),
        2000
      );
      // 槽循环（50ms）——至少 3 轮；与槽 1 单发内容不混淆
      assert.equal(
        assist.startSlotInterval(2, { mode: 'text', text: 'loop2', lineEnding: 'cr', interval: 50 }),
        true
      );
      assert.ok(assist.isSlotIntervalActive(2));
      await waitFor(
        'loop2 tx entries >= 3',
        () => assist.snapshotEntries().filter(entry => entry.dir === 'tx' && entry.bytes.toString() === 'loop2\r').length >= 3,
        2000
      );
      // 同槽重复启动幂等拒绝
      assert.equal(assist.startSlotInterval(2, { mode: 'text', text: 'loop2', lineEnding: 'cr', interval: 50 }), false);
      const loop2Count = assist.snapshotEntries().filter(entry => entry.bytes.toString() === 'loop2\r').length;
      assist.stopSlotInterval(2);
      assert.equal(assist.isSlotIntervalActive(2), false);
      // 停止后冻结
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(
        assist.snapshotEntries().filter(entry => entry.bytes.toString() === 'loop2\r').length,
        loop2Count
      );
      // 非法 HEX 拒绝
      assert.equal(assist.sendSlot(3, { mode: 'hex', text: 'zz', lineEnding: 'none' }), false);
    } finally {
      await harness.service.disconnect(device);
    }
  });

  it('#9 file send: one-shot raw bytes and line playback with loop', async () => {
    const temp = withTempDir();
    const file = path.join(temp.dir, 'cmds.txt');
    fs.writeFileSync(file, 'cmd1\ncmd2\ncmd3\n', 'utf8');
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device, undefined, undefined, 'assist');
    const assist = instances.at(-1);
    assert.ok(assist);
    try {
      // 装载：3 块（字节切行，块含原行尾）；一次性发送 = 原始字节（含文件原始 \n 行尾）
      assert.equal(await assist.loadSendFile(file), 3);
      assert.equal(await assist.sendFileOnce(), true);
      await waitFor(
        'raw file bytes as one tx entry',
        () => assist.snapshotEntries().some(entry => entry.bytes.toString() === 'cmd1\ncmd2\ncmd3\n'),
        2000
      );
      // 逐行（无循环）：每块带原行尾 \n，EOF 自动停；播放中一次性发送被拒绝
      assert.ok(assist.startFileSend(50, false));
      assert.equal(await assist.sendFileOnce(), false, 'one-shot rejected during playback');
      await waitFor(
        'all three lines sent as tx entries',
        () => {
          const lines = assist
            .snapshotEntries()
            .filter(entry => entry.dir === 'tx')
            .map(entry => entry.bytes.toString());
          return lines.includes('cmd1\n') && lines.includes('cmd2\n') && lines.includes('cmd3\n');
        },
        2000
      );
      assert.equal(assist.isFileSendActive(), false, 'EOF without loop stops the player');
      const cmd1Count = assist.snapshotEntries().filter(entry => entry.bytes.toString() === 'cmd1\n').length;
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(
        assist.snapshotEntries().filter(entry => entry.bytes.toString() === 'cmd1\n').length,
        cmd1Count,
        'stopped player stays frozen'
      );
      // 循环（文件周期发送）：EOF 后回到首行——cmd1 出现次数继续增长
      assert.ok(assist.startFileSend(50, true));
      await waitFor(
        'looped back to cmd1',
        () => assist.snapshotEntries().filter(entry => entry.bytes.toString() === 'cmd1\n').length >= cmd1Count + 1,
        2000
      );
      assist.stopFileSend();
      assert.equal(assist.isFileSendActive(), false);
      // 一次性分块写（>4096 字节跨多块）：tx 尾段拼接 = 原始字节
      const big = path.join(temp.dir, 'big.bin');
      const bigRaw = Buffer.concat([Buffer.alloc(4096, 0x41), Buffer.alloc(4096, 0x42), Buffer.from('tail', 'utf8')]);
      fs.writeFileSync(big, bigRaw);
      // 无行尾字节 → 整文件 1 行块；一次性泵按 4096 字节分 3 次写
      assert.equal(await assist.loadSendFile(big), 1);
      assert.equal(await assist.sendFileOnce(), true);
      await waitFor(
        'chunked one-shot tail equals the raw bytes',
        () => {
          const tx = assist
            .snapshotEntries()
            .filter(entry => entry.dir === 'tx')
            .map(entry => entry.bytes);
          const joined = Buffer.concat(tx);
          return joined.length >= bigRaw.length && joined.subarray(joined.length - bigRaw.length).equals(bigRaw);
        },
        2000
      );
    } finally {
      await harness.service.disconnect(device);
      temp.dispose();
    }
  });

  it('#10 line player pause/resume keeps progress; stop resets', async () => {
    const temp = withTempDir();
    const file = path.join(temp.dir, 'lines.txt');
    fs.writeFileSync(file, 'p1\np2\np3\n', 'utf8');
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device, undefined, undefined, 'assist');
    const assist = instances.at(-1);
    assert.ok(assist);
    try {
      assert.equal(await assist.loadSendFile(file), 3);
      assert.ok(assist.startFileSend(60, false));
      // 播放到第 2 块可见后暂停（进度保留）
      await waitFor(
        'p2 tx entry',
        () => assist.snapshotEntries().some(entry => entry.bytes.toString() === 'p2\n'),
        2000
      );
      assist.pauseFileSend();
      assert.equal(assist.isFileSendActive(), false);
      assert.ok(assist.isFileSendPaused());
      const frozen = assist.snapshotEntries().filter(entry => entry.dir === 'tx').length;
      await new Promise(resolve => setTimeout(resolve, 150));
      assert.equal(
        assist.snapshotEntries().filter(entry => entry.dir === 'tx').length,
        frozen,
        'paused player stays frozen'
      );
      // 继续：剩余块发完（p3）且 EOF 自动停（无循环）
      assert.equal(assist.resumeFileSend(), true);
      await waitFor(
        'p3 tx entry after resume',
        () => assist.snapshotEntries().some(entry => entry.bytes.toString() === 'p3\n'),
        2000
      );
      await waitFor('player auto-stops at EOF', () => !assist.isFileSendActive() && !assist.isFileSendPaused(), 2000);
      // 停止复位：重新开始从首块播放
      assert.ok(assist.startFileSend(60, false));
      await waitFor(
        'restart from p1',
        () => assist.snapshotEntries().some(entry => entry.bytes.toString() === 'p1\n'),
        2000
      );
      assist.stopFileSend();
      assert.equal(assist.isFileSendPaused(), false);
    } finally {
      await harness.service.disconnect(device);
      temp.dispose();
    }
  });

  it('#11 record toggle messages control recording through the page message handler', async () => {
    const temp = withTempDir();
    const config = vscode.workspace.getConfiguration('serialPortTerminal');
    await config.update('logDirectory', temp.dir, vscode.ConfigurationTarget.Global);
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device, undefined, undefined, 'assist');
    const assist = instances.at(-1);
    assert.ok(assist);
    try {
      // 页面「记录」按钮发出的消息经宿主消息处理入口生效（入口为私有方法，测试经类型断言调用）
      const onPageMessage = (message: unknown) =>
        (assist as unknown as { onPageMessage(m: unknown): void }).onPageMessage(message);
      assert.equal(assist.isRecording(), false);
      onPageMessage({ type: 'recordStart' });
      assert.equal(assist.isRecording(), true);
      assert.ok(connectionSend(harness, 'VCOM-ECHO', 'ping'));
      // 'ping' 的小写十六进制 = 70 69 6e 67
      await waitFor(
        'dat file with rx line after the recordStart message',
        () => {
          try {
            const datFile = fs.readdirSync(temp.dir).find(name => name.endsWith('.dat'));
            return datFile !== undefined && fs.readFileSync(path.join(temp.dir, datFile), 'utf8').includes(' RX 70 69 6e 67');
          } catch {
            return false;
          }
        },
        2000
      );
      onPageMessage({ type: 'recordStop' });
      assert.equal(assist.isRecording(), false);
    } finally {
      await harness.service.disconnect(device);
      await config.update('logDirectory', undefined, vscode.ConfigurationTarget.Global);
      temp.dispose();
    }
  });

  it('#12 sequential send: snapshot round-robin, loop restart, idempotent reject and empty skip', async () => {
    const device = findDevice(harness.detector, 'VCOM-ECHO');
    await harness.service.connect(device, undefined, undefined, 'assist');
    const assist = instances.at(-1);
    assert.ok(assist);
    try {
      // 4 槽快照：2、4 号空槽跳过；1、3 号合法 HEX（HEX 分支不追加行尾符，字节即解析结果）
      const slots: (SlotSendOptions | undefined)[] = [
        { mode: 'hex', text: '55 85 11 94', lineEnding: 'cr' },
        undefined,
        { mode: 'hex', text: 'aa bb', lineEnding: 'cr' },
        undefined,
      ];
      const txHexes = () =>
        assist
          .snapshotEntries()
          .filter(entry => entry.dir === 'tx')
          .map(entry => entry.bytes.toString('hex'));
      assert.equal(assist.startSeqSend(slots, 20, false), true);
      // 运行中重复启动幂等拒绝
      assert.equal(assist.startSeqSend(slots, 20, false), false);
      // 无循环：发完末个非空槽即自动停（2 槽 × 20ms，余量给足）
      await waitFor('seq send auto-stops at the last non-empty slot', () => !assist.isSeqSendActive(), 2000);
      // TX 恰为 1、3 号槽内容按序各一次（空槽 2、4 未产生 TX）
      assert.deepEqual(txHexes(), ['55851194', 'aabb']);
      // 循环：EOF 回首非空槽继续——相对启动前再凑满 ≥2 轮（4 条）后急停
      const baseline = txHexes().length;
      assert.equal(assist.startSeqSend(slots, 20, true), true);
      await waitFor('two more full rounds in loop mode', () => txHexes().length >= baseline + 4, 2000);
      // 循环重启回到首非空槽：轮发次序保持 1 号 → 3 号
      assert.deepEqual(txHexes().slice(baseline, baseline + 4), ['55851194', 'aabb', '55851194', 'aabb']);
      assist.stopSeqSend();
      assert.equal(assist.isSeqSendActive(), false);
      // 全空载荷拒绝
      assert.equal(assist.startSeqSend([undefined, undefined, undefined, undefined], 20, false), false);
    } finally {
      await harness.service.disconnect(device);
    }
  });
});

function connectionSend(harness: TestHarness, path: string, text: string): boolean {
  const connection = harness.service.getConnection(path);
  return connection ? connection.send(Buffer.from(text)) : false;
}
