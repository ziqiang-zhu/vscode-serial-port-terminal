import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { SerialPortOpenError, wrapOpenError } from '../../src/hal/SerialPortOpenError';

// 契约（doc/Hal/SerialPortHalImpl实现.md §3.2）：打开失败按 serialport Windows 绑定的固定文案归类——File not found → notFound、Access denied → unavailable、构造期 TypeError 与 The parameter is incorrect → invalid；不可识别的错误原样透传。
describe('SerialPortOpenError（打开失败分类）', () => {
  it('#1 wraps "File not found" as notFound and keeps the cause', () => {
    const original = new Error('Opening COM3: File not found');
    const wrapped = wrapOpenError(original);
    assert.ok(wrapped instanceof SerialPortOpenError);
    const error = wrapped as SerialPortOpenError;
    assert.equal(error.failure, 'notFound');
    assert.equal(error.cause, original);
    assert.equal(error.message, original.message);
  });

  it('#2 wraps "Access denied" as unavailable', () => {
    const original = new Error('Opening COM3: Access denied');
    const wrapped = wrapOpenError(original);
    assert.ok(wrapped instanceof SerialPortOpenError);
    const error = wrapped as SerialPortOpenError;
    assert.equal(error.failure, 'unavailable');
    assert.equal(error.cause, original);
    assert.equal(error.message, original.message);
  });

  it('#3 wraps a TypeError from parameter validation as invalid', () => {
    const original = new TypeError('"baudRate" is not a valid baudRate');
    const wrapped = wrapOpenError(original);
    assert.ok(wrapped instanceof SerialPortOpenError);
    const error = wrapped as SerialPortOpenError;
    assert.equal(error.failure, 'invalid');
    assert.equal(error.cause, original);
    assert.equal(error.message, original.message);
  });

  it('#4 wraps "The parameter is incorrect" as invalid', () => {
    const original = new Error('Opening COM3: The parameter is incorrect');
    const wrapped = wrapOpenError(original);
    assert.ok(wrapped instanceof SerialPortOpenError);
    const error = wrapped as SerialPortOpenError;
    assert.equal(error.failure, 'invalid');
    assert.equal(error.cause, original);
    assert.equal(error.message, original.message);
  });

  it('#5 passes an unrecognised error through unchanged', () => {
    const original = new Error('Virtual port offline: COM3');
    const wrapped = wrapOpenError(original);
    assert.equal(wrapped, original);
  });

  it('#6 passes a non-Error value through unchanged', () => {
    const original = 'string failure';
    const wrapped = wrapOpenError(original);
    assert.equal(wrapped, original);
  });
});
