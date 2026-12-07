import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as vm from 'vm';
import * as fs from 'fs';
import * as path from 'path';

// 页脚本语法守卫：串口助手面板的页脚本 webview/assist.js 与其纯逻辑脚本
// webview/assistModbus.js 是独立静态文件，随包直接下发、不经任何模板拼接——拆分
// 残留或语法错误都会让面板全部控件失效。Consumer 侧用例不执行页脚本，测试全绿
// 也发现不了。本守卫直接读这两个文件做语法解析，语法错误在此即时失败；#3 另行
// 核对 body 片段文案与宿主 L 表的一致性。

const repoRoot = path.join(__dirname, '..', '..', '..');

const readWebviewFile = (name: string): string => {
  const source = fs.readFileSync(
    path.join(repoRoot, 'src', 'SerialPortConsumer', 'SerialPortAssist', 'webview', name),
    'utf8'
  );
  assert.ok(source.length > 0, `${name} is empty`);
  return source;
};

// 宿主分支集合的期望快照：新增页面消息时必须同步更新此列表与宿主分支、
// 页面发送点三处（对账测试 #2 的冻结锚点）。
const EXPECTED_PAGE_MESSAGES = [
  'ready',
  'sendText',
  'sendHex',
  'recordStart',
  'recordStop',
  'bridgeStart',
  'bridgeStop',
  'slotSend',
  'slotIntervalStart',
  'slotIntervalStop',
  'seqSend',
  'seqStop',
  'pickSendFile',
  'sendFileOnce',
  'startFileSend',
  'stopFileSend',
  'pauseFileSend',
  'resumeFileSend',
  'updateFileSendInterval',
  'setCtrlCollapsed',
];

describe('串口助手页脚本（语法守卫）', () => {
  it('#1 the delivered page script parses without syntax errors', () => {
    for (const name of ['assistModbus.js', 'assist.js']) {
      const script = readWebviewFile(name);
      // 静态性守卫：独立文件不应残留模板插值
      assert.ok(!script.includes('${'), name + ' must be static (no ${} interpolation leftovers)');
      assert.doesNotThrow(() => new vm.Script(script, { filename: name }));
    }
    assert.ok(readWebviewFile('assist.js').includes('acquireVsCodeApi()'), 'extracted block is not the panel script');
  });

  it('#2 every page message type has a matching host branch', () => {
    const source = fs.readFileSync(
      path.join(repoRoot, 'src', 'SerialPortConsumer', 'SerialPortAssist', 'SerialPortAssist.ts'),
      'utf8'
    );
    // 宿主分支集合：msg.type === '…' 的全部字面量
    // 同一分支可能在复合条件与内层判断各出现一次（如 pickSendFile）——按集合去重
    const handled = [...new Set([...source.matchAll(/msg\.type === '([A-Za-z]+)'/g)].map(match => match[1]))].sort();
    // 对账一：宿主分支与期望快照完全一致——增删分支必须显式更新此列表，
    // 强制同步审视页面发送点与宿主处理两侧
    assert.deepEqual(handled, [...EXPECTED_PAGE_MESSAGES].sort());
    // 对账二：每个宿主处理的类型，页面脚本中必须存在其带引号字面量（发送点或
    // 三元分支两侧均算）——宿主有分支而页面从不发送（按钮失效类缺陷）在此暴露
    const pageScript = readWebviewFile('assist.js');
    for (const type of EXPECTED_PAGE_MESSAGES) {
      assert.ok(
        pageScript.includes(`'${type}'`),
        `page script must reference '${type}' (host handles it)`
      );
    }
  });

  it('#3 every data-l key in the body fragment exists in the host L table', () => {
    const html = fs.readFileSync(
      path.join(repoRoot, 'src', 'SerialPortConsumer', 'SerialPortAssist', 'webview', 'assist.body.html'),
      'utf8'
    );
    const keys = [...html.matchAll(/data-l="([A-Za-z]+)"/g)].map(match => match[1]);
    assert.ok(keys.length >= 25, 'unexpectedly few data-l keys');
    const source = fs.readFileSync(
      path.join(repoRoot, 'src', 'SerialPortConsumer', 'SerialPortAssist', 'SerialPortAssist.ts'),
      'utf8'
    );
    const lKeys = [...source.matchAll(/([A-Za-z]+): vscode\.l10n\.t\(/g)].map(match => match[1]);
    for (const key of keys) {
      assert.ok(lKeys.includes(key), `data-l "${key}" has no matching L table entry`);
    }
  });

  it('#4 buildHtml injects the remembered control-panel collapse state', () => {
    // 收起状态存 globalState：面板打开时按记忆值注入 JSON 岛（§5.5）
    const { SerialPortAssist } = require(path.join(
      repoRoot, 'out-test', 'src', 'SerialPortConsumer', 'SerialPortAssist', 'SerialPortAssist.js'
    )) as typeof import('../../src/SerialPortConsumer/SerialPortAssist/SerialPortAssist');
    const makeStorage = (value: boolean | undefined) => ({
      get: (key: string, fallback?: unknown) => (key === 'assistControlCollapsed' ? value : fallback),
      update: async () => undefined,
    });
    // buildHtml 为私有实现，守卫直取页面产物（与 harness 生成器同一入口）
    const htmlOf = (assist: unknown): string =>
      (assist as { buildHtml(): string }).buildHtml();
    const collapsed = htmlOf(new SerialPortAssist(makeStorage(true) as never));
    assert.match(collapsed, /"ctrlCollapsed":true/);
    const expanded = htmlOf(new SerialPortAssist(makeStorage(undefined) as never));
    assert.match(expanded, /"ctrlCollapsed":false/);
    const bare = htmlOf(new SerialPortAssist());
    assert.match(bare, /"ctrlCollapsed":false/);
  });
});
