export type SerialPortOpenFailure = 'notFound' | 'unavailable' | 'invalid';

// 可识别的串口打开失败：类别供上层本地化提示，cause 保留底层原始错误。
export class SerialPortOpenError extends Error {
  constructor(
    readonly failure: SerialPortOpenFailure,
    readonly cause: Error
  ) {
    super(cause.message);
    this.name = 'SerialPortOpenError';
  }
}

// serialport 的 Windows 绑定不提供错误码，失败原因只出现在消息文本末尾
// （ErrorCodeToString 的固定文案）；参数校验失败则在构造期以 TypeError 同步抛出。
const FAILURE_PATTERNS: ReadonlyArray<readonly [RegExp, SerialPortOpenFailure]> = [
  [/: File not found$/, 'notFound'],
  [/: Access denied$/, 'unavailable'],
  [/: The parameter is incorrect/, 'invalid'],
];

export function wrapOpenError(error: unknown): unknown {
  if (!(error instanceof Error)) {
    return error;
  }
  const failure = error instanceof TypeError
    ? 'invalid'
    : FAILURE_PATTERNS.find(([pattern]) => pattern.test(error.message))?.[1];
  return failure === undefined ? error : new SerialPortOpenError(failure, error);
}
