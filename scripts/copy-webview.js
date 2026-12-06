// 复制 SerialPortAssist 的 webview 静态资产（assist.css / assist.body.html /
// assist.js / assistModbus.js）到目标树的同相对路径。tsc 只发射 JS：build.js（dist）
// 与 npm test（out-test/src）在编译后各调一次本模块补齐资产。
// 用法：node scripts/copy-webview.js <目标树根>（如 out-test/src）；也可 require 后传根路径。
'use strict';

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const srcDir = path.join(root, 'src', 'SerialPortConsumer', 'SerialPortAssist', 'webview');

function copyWebviewAssets(targetRoot) {
  const destDir = path.join(targetRoot, 'SerialPortConsumer', 'SerialPortAssist', 'webview');
  fs.mkdirSync(destDir, { recursive: true });
  const names = fs.readdirSync(srcDir);
  console.log(`[copy-webview] ${path.relative(root, srcDir)} -> ${path.relative(root, destDir)}`);
  for (const name of names) {
    fs.copyFileSync(path.join(srcDir, name), path.join(destDir, name));
    console.log(`[copy-webview]   ${name}`);
  }
  return names;
}

module.exports = copyWebviewAssets;

if (require.main === module) {
  const targetRoot = process.argv[2];
  if (!targetRoot) {
    console.error('[copy-webview] usage: node scripts/copy-webview.js <target-root> (e.g. out-test/src)');
    process.exit(1);
  }
  copyWebviewAssets(path.join(root, targetRoot));
}
