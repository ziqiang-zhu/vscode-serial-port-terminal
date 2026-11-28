import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as vm from 'vm';
import * as fs from 'fs';
import * as path from 'path';

// 页脚本语法守卫：串口助手面板的页脚本是独立静态文件 webview/assist.js，随包
// 直接下发、不经任何模板拼接——拆分残留或语法错误都会让面板全部控件失效。
// Consumer 侧用例不执行页脚本，测试全绿也发现不了。本守卫直接读该文件做语法
// 解析，语法错误在此即时失败；#3 另行核对 body 片段文案与宿主 L 表的一致性。

const repoRoot = path.join(__dirname, '..', '..', '..');

const readPageScript = (): string => {
  const script = fs.readFileSync(
    path.join(repoRoot, 'src', 'SerialPortConsumer', 'SerialPortAssist', 'webview', 'assist.js'),
    'utf8'
  );
  assert.ok(script.length > 0, 'page script file is empty');
  return script;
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
];

describe('串口助手页脚本（语法守卫）', () => {
  it('#1 the delivered page script parses without syntax errors', () => {
    const script = readPageScript();
    assert.ok(script.includes('acquireVsCodeApi()'), 'extracted block is not the panel script');
    // 静态性守卫：独立文件不应残留模板插值
    assert.ok(!script.includes('${'), 'page script must be static (no ${} interpolation leftovers)');
    assert.doesNotThrow(() => new vm.Script(script, { filename: 'serialPortAssist.page.js' }));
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
    const pageScript = readPageScript();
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
});
