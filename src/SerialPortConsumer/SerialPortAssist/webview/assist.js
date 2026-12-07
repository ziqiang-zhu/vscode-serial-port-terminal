(function () {
  const vscode = acquireVsCodeApi();
  const L = window.__ASSIST__.L;
  const dataEl = document.getElementById('data');
  const bannerEl = document.getElementById('banner');
  const statusEl = document.getElementById('status');
  const noticeEl = document.getElementById('truncatedNotice');
  const sendInput = document.getElementById('sendInput');
  const sendModeEl = document.getElementById('sendMode');
  const lineEndingEl = document.getElementById('lineEnding');
  const sendErrorEl = document.getElementById('sendError');
  const RENDER_LIMIT = window.__ASSIST__.renderLimit;
  const Modbus = window.AssistModbus;

  // 右侧控制面板收起：初始状态来自宿主持久化记忆（globalState），点击时回写
  const layoutEl = document.getElementById('layout');
  const ctrlToggleEl = document.getElementById('btnCtrlToggle');
  const syncCtrlToggle = (collapsed) => {
    // 不设 title：悬停不弹提示；仅供读屏的 aria-label 随状态翻转
    ctrlToggleEl.setAttribute('aria-label', collapsed ? L.expandCtrl : L.collapseCtrl);
  };
  if (window.__ASSIST__.ctrlCollapsed === true) { layoutEl.classList.add('collapsed'); }
  syncCtrlToggle(layoutEl.classList.contains('collapsed'));
  ctrlToggleEl.addEventListener('click', () => {
    const collapsed = layoutEl.classList.toggle('collapsed');
    syncCtrlToggle(collapsed);
    vscode.postMessage({ type: 'setCtrlCollapsed', collapsed });
  });

  // l10n 文案填充：宿主经 JSON 岛下发（webview 无 l10n 运行时）；data-l 元素启动时填充。
  document.querySelectorAll('[data-l]').forEach(el => {
    el.textContent = L[el.getAttribute('data-l')] || '';
  });

  let entries = [];      // { seq, ts, dir, bytes:number[] }——与 DOM 同步裁剪
  let hidden = 0;        // 本地裁剪掉的最旧条数（展示为「已隐藏 N 条」）
  let mode = 'mixed';
  let modbus = false;   // Modbus 模式（页内会话态）：回显区固定单栏 HEX 并高亮有效帧的帧头
  let paused = false;
  let closed = false;
  let recording = false;
  let bridgeActive = false;
  const history = [];   // { mode, text, lineEnding }——发送历史（页内会话态，点击回填）

  const toHex = (bytes) => bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');
  // 文本表示：可打印字符原样；换行/制表保留（行结构可见）；回车符丢弃（避免 CRLF 双跳行）；其余非可打印 → '.'。
  const toAscii = (bytes) =>
    bytes
      .map((b) => {
        if (b === 0x0a) { return '\n'; }
        if (b === 0x09) { return '\t'; }
        if (b === 0x0d) { return ''; }
        return b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
      })
      .join('');
  const formatTs = (ts) => {
    const d = new Date(ts);
    const pad = (n, w) => String(n).padStart(w || 2, '0');
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3);
  };

  // 行结束符不产生空行：内容以换行结尾时，显示去掉一个尾随换行。
  const shownText = (bytes) => {
    const text = toAscii(bytes);
    return text.endsWith('\n') ? text.slice(0, -1) : text;
  };

  // Modbus 模式的行内容：按文本原样显示 ASCII 帧，地址与功能码的十六进制字符对做成色块。
  // 色相按解码值写入自定义属性，底色与文字色由样式表按主题选择。
  const fillMbCell = (cell, item) => {
    const text = shownText(item.bytes);
    const chips = item.mb ? item.mb.chips : [];
    if (chips.length === 0) {
      cell.textContent = text;
      return;
    }
    const starts = new Map(chips.map((chip) => [chip.at, chip]));
    const parts = [];
    let index = 0;
    while (index < text.length) {
      const chip = starts.get(index);
      if (!chip) {
        parts.push(text[index]);
        index += 1;
        continue;
      }
      const slice = text.slice(index, index + chip.len);
      const value = parseInt(slice, 16);
      const element = document.createElement('span');
      element.className = 'chip';
      element.style.setProperty('--chip-h', String(Modbus.chipHue(chip.role === 'fc' ? (value & 0x7f) : value, chip.role)));
      element.textContent = slice;
      parts.push(element);
      index += chip.len;
    }
    cell.append(...parts);
  };

  // 行渲染：HEX / 文本模式单栏（ts + dir + 内容）；混合模式双栏 grid（左 = HEX、
  // 右 = 文本，中缝竖线分隔）——内容两栏等宽，跨条目对齐；回显区过窄时由样式
  // 切换为上下堆叠。每条数据左缘的方向色条贯穿其全部显示行。
  const makeRow = (item) => {
    const row = document.createElement('div');
    const dual = mode === 'mixed' && !modbus;
    row.className = 'row ' + item.dir + (dual ? ' dual' : '');
    // 错误帧只给 RX 着色：异常响应红、校验失败黄，仅方向色条与方向标记变色，TX 不着色
    if (modbus && item.dir === 'rx' && item.mb && item.mb.status !== 'plain') {
      row.classList.add(item.mb.status === 'exception' ? 'mb-err' : 'mb-crc');
    }
    const ts = document.createElement('span');
    ts.className = 'ts';
    ts.textContent = formatTs(item.ts);
    const dir = document.createElement('span');
    dir.className = 'dir';
    dir.textContent = item.dir.toUpperCase();
    row.append(ts, dir);
    const hexCell = document.createElement('span');
    hexCell.className = 'cellHex';
    if (modbus) {
      fillMbCell(hexCell, item);
    } else {
      hexCell.textContent = dual || mode === 'hex' ? toHex(item.bytes) : shownText(item.bytes);
    }
    row.append(hexCell);
    if (dual) {
      const textCell = document.createElement('span');
      textCell.className = 'cellText';
      textCell.textContent = shownText(item.bytes);
      row.append(textCell);
    }
    return row;
  };

  const updateNotice = () => {
    noticeEl.textContent = hidden > 0 ? L.truncated.replace('{0}', String(hidden)) : '';
  };

  const refreshRows = () => {
    dataEl.textContent = '';
    const source = modbus ? mbScreenRows : entries;
    for (const item of source) {
      item.el = makeRow(item);
      dataEl.append(item.el);
    }
    updateNotice();
  };

  const appendEntries = (list) => {
    if (entries.length === 0) { dataEl.textContent = ''; }
    for (const entry of list) {
      entries.push(entry);
      if (modbus) {
        feedMbEntry(entry);
      } else {
        const row = makeRow(entry);
        entry.el = row;
        dataEl.append(row);
      }
    }
    if (entries.length > RENDER_LIMIT) {
      const drop = entries.length - RENDER_LIMIT;
      // 与 Modbus 模式对称：只移除溢出的最旧行，不清空重建整个回显区
      for (const dropped of entries.splice(0, drop)) {
        if (dropped.el) { dropped.el.remove(); }
      }
      hidden += drop;
    }
    updateNotice();
    if (!paused) { dataEl.scrollTop = dataEl.scrollHeight; }
  };

  const setStatus = () => {
    if (closed) {
      statusEl.textContent = L.disconnected;
      statusEl.className = 'offline';
      bannerEl.textContent = L.disconnected;
      bannerEl.classList.add('show');
    } else {
      statusEl.textContent = L.connected;
      statusEl.className = 'rx';
    }
  };

  const applyClosed = () => {
    closed = true;
    setStatus();
    sendInput.disabled = true;
    document.getElementById('btnSend').disabled = true;
    document.getElementById('btnRecord').disabled = true;
    document.getElementById('btnBridge').disabled = true;
    document.getElementById('intervalMs').disabled = true;
    document.getElementById('fileLoop').disabled = true;
    document.getElementById('btnPickFile').disabled = true;
    document.getElementById('btnFileOnce').disabled = true;
    document.getElementById('btnFileLines').disabled = true;
    sendModeEl.disabled = true;
    lineEndingEl.disabled = true;
    // 槽面板：全部禁用；循环中的槽按钮文案复位（宿主断开已自动停全部循环）。
    for (let i = 1; i <= SLOT_COUNT; i++) {
      const el = slotEls[i - 1];
      el.input.disabled = true;
      el.hex.disabled = true;
      el.sendBtn.disabled = true;
      el.loopBtn.disabled = true;
      el.loopBtn.textContent = L.loop;
    }
    setMbRowsEnabled(false);
    const btnSeqEl = document.getElementById('btnSeq');
    btnSeqEl.disabled = true;
    btnSeqEl.textContent = L.seqSend;
    document.getElementById('seqLoop').disabled = true;
    slotLooping.clear();
  };

  const sendHistoryEl = document.getElementById('sendHistory');
  const sendKeyEl = document.getElementById('sendKey');
  const fileNameEl = document.getElementById('fileName');
  const fileProgressEl = document.getElementById('fileProgress');
  const fileLoopEl = document.getElementById('fileLoop');
  const btnPickFile = document.getElementById('btnPickFile');
  const btnFileOnce = document.getElementById('btnFileOnce');
  const btnFileLines = document.getElementById('btnFileLines');
  const btnFileStop = document.getElementById('btnFileStop');
  let fileLoaded = false;
  let fileActive = false;
  let filePaused = false;
  let filePumping = false;
  const pushHistory = (entry) => {
    const last = history[history.length - 1];
    if (last && last.text === entry.text && last.mode === entry.mode) { return; }
    history.push(entry);
    if (history.length > 20) { history.shift(); }
    refreshHistory();
  };
  const refreshHistory = () => {
    sendHistoryEl.textContent = '';
    const label = document.createElement('option');
    label.value = '';
    label.textContent = L.history + ' (' + history.length + ')';
    sendHistoryEl.append(label);
    history.forEach((h, i) => {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = (h.mode === 'hex' ? '[HEX] ' : '') + h.text.slice(0, 40);
      sendHistoryEl.append(opt);
    });
  };
  refreshHistory();
  sendHistoryEl.addEventListener('change', () => {
    const index = Number(sendHistoryEl.value);
    const picked = history[index];
    if (!picked) { return; }
    sendModeEl.value = picked.mode === 'hex' ? 'hex' : 'text';
    sendModeEl.dispatchEvent(new Event('change'));
    sendInput.value = picked.text;
    lineEndingEl.value = picked.lineEnding || 'cr';
    sendHistoryEl.value = '';
  });

  const doSend = () => {
    const text = sendInput.value;
    if (!text || closed) { return; }
    const hex = sendModeEl.value === 'hex';
    if (hex) {
      // HEX 客户端预校验（与宿主 parseHexInput 同规则）：合法才发送并计入历史，
      // 非法标红输入框且不入历史。
      const clean = text.replace(/\s+/g, '');
      if (clean.length === 0 || clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) {
        sendInput.classList.add('invalid');
        return;
      }
    }
    const entry = { mode: hex ? 'hex' : 'text', text, lineEnding: lineEndingEl.value };
    vscode.postMessage(hex ? { type: 'sendHex', text } : { type: 'sendText', text, lineEnding: lineEndingEl.value });
    pushHistory(entry);
    sendInput.value = '';
    sendInput.classList.remove('invalid');
  };
  document.getElementById('btnSend').addEventListener('click', doSend);
  // 发送快捷键可选（Enter 或 Shift+Enter——另一组合插入换行）；Ctrl+Enter 恒发送。
  sendInput.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey && ev.key === 'Enter') {
      doSend();
      return;
    }
    if (ev.key === 'Enter') {
      const shiftSends = sendKeyEl.value === 'shiftEnter';
      if (ev.shiftKey === shiftSends) {
        ev.preventDefault();
        doSend();
      }
      // 另一组合保持默认行为（textarea 插入换行）
    }
  });
  sendModeEl.addEventListener('change', () => {
    const hex = sendModeEl.value === 'hex';
    sendInput.placeholder = hex ? L.hexPlaceholder : L.textPlaceholder;
    lineEndingEl.disabled = hex || closed;
    sendErrorEl.textContent = '';
  });
  sendInput.placeholder = L.textPlaceholder;

  // Modbus 模式（页内会话态，默认关）：输入栏换成组帧输入栏，组帧结果经 HEX 发送通路
  // 发出，不进发送历史；组帧栏内容驻留页面，退出模式后再进入不丢失。回显区固定单栏
  // HEX，识别结果挂在条目上、重绘不重复识别。纯逻辑在 assistModbus.js，这里只管
  // DOM 与消息。
  const leftColEl = document.getElementById('leftCol');
  const displayModeEl = document.getElementById('displayMode');
  const mbRowsEl = document.getElementById('mbRows');
  const mbErrorEl = document.getElementById('mbError');
  const mbRows = [];
  // Modbus 模式的显示行按 ASCII 帧切分：一帧一行。分帧器按 ':' 与 CR/LF 切段，
  // 跨块到达的半个帧先以 partial 行显示，收全后替换成带色块的帧行。
  const mbSplitters = { rx: Modbus.createAsciiSplitter(), tx: Modbus.createAsciiSplitter() };
  const mbScreenRows = [];
  const mbPartial = { rx: null, tx: null };
  const toText = (bytes) => {
    let text = '';
    for (const byte of bytes) { text += String.fromCharCode(byte); }
    return text;
  };
  const toByteList = (text) => {
    const list = [];
    for (let i = 0; i < text.length; i += 1) { list.push(text.charCodeAt(i)); }
    return list;
  };
  const appendMbScreenRow = (row) => {
    mbScreenRows.push(row);
    row.el = makeRow(row);
    dataEl.append(row.el);
    if (mbScreenRows.length > RENDER_LIMIT) {
      const drop = mbScreenRows.length - RENDER_LIMIT;
      for (const dropped of mbScreenRows.splice(0, drop)) {
        if (dropped.el) { dropped.el.remove(); }
        if (mbPartial[dropped.dir] === dropped) { mbPartial[dropped.dir] = null; }
      }
      hidden += drop;
    }
  };
  const settleMbPartial = (dir) => {
    const row = mbPartial[dir];
    if (!row) { return; }
    if (row.el) { row.el.remove(); }
    const index = mbScreenRows.indexOf(row);
    if (index !== -1) { mbScreenRows.splice(index, 1); }
    mbPartial[dir] = null;
  };
  const updateMbPartial = (dir, text, ts) => {
    if (text.length === 0) {
      settleMbPartial(dir);
      return;
    }
    const bytes = toByteList(text);
    const existing = mbPartial[dir];
    if (!existing) {
      const row = { ts, dir, bytes, mb: null, el: null };
      mbPartial[dir] = row;
      appendMbScreenRow(row);
      return;
    }
    existing.bytes = bytes;
    const next = makeRow(existing);
    if (existing.el) { existing.el.replaceWith(next); }
    existing.el = next;
  };
  const feedMbEntry = (entry) => {
    const result = mbSplitters[entry.dir].push(toText(entry.bytes));
    for (const segment of result.rows) {
      const row = { ts: entry.ts, dir: entry.dir, bytes: toByteList(segment.text), mb: null, el: null };
      if (segment.kind === 'frame') {
        const chips = [];
        if (segment.address !== undefined) {
          chips.push({ at: 1, len: 2, role: 'addr' }, { at: 3, len: 2, role: 'fc' });
        }
        row.mb = { status: segment.status, chips };
      }
      appendMbScreenRow(row);
    }
    updateMbPartial(entry.dir, result.partial, entry.ts);
  };
  const resetMbScreen = () => {
    mbSplitters.rx.reset();
    mbSplitters.tx.reset();
    mbPartial.rx = null;
    mbPartial.tx = null;
    mbScreenRows.length = 0;
  };
  const rebuildMbScreen = () => {
    resetMbScreen();
    for (const entry of entries) { feedMbEntry(entry); }
  };
  const setMbRowsEnabled = (enabled) => {
    for (const row of mbRows) {
      row.addr.disabled = !enabled;
      row.fc.disabled = !enabled;
      row.data.disabled = !enabled;
      row.crc.disabled = !enabled;
      row.sendBtn.disabled = !enabled;
    }
  };
  // 满八栏时「+」全部置灰，第八行的「+」不显示但保留占位使输入框对齐；仅剩一栏时不可删
  const syncMbButtons = () => {
    const full = mbRows.length >= Modbus.MAX_ROWS;
    mbRows.forEach((row, index) => {
      row.plus.disabled = full;
      row.plus.classList.toggle('off', full && index === Modbus.MAX_ROWS - 1);
      row.delBtn.disabled = mbRows.length <= 1;
    });
  };
  const refreshMbRow = (row) => {
    const address = Modbus.parseAddress(row.addr.value);
    const functionCode = Modbus.parseFunctionCode(row.fc.value);
    const parsed = Modbus.parseData(row.data.value);
    const data = parsed.ok ? parsed.bytes : null;
    // 校验栏显示 LRC 单字节：地址到数据求和的两补码
    row.crc.value = address !== null && functionCode !== null && data !== null
      ? Modbus.lrc([address, functionCode].concat(data)).toString(16).padStart(2, '0').toUpperCase()
      : '';
    return { address, functionCode, data, dataReason: parsed.ok ? null : parsed.reason };
  };
  const sendMbRow = (row) => {
    if (closed) { return; }
    const { address, functionCode, data, dataReason } = refreshMbRow(row);
    const badAddress = address === null;
    const badFunctionCode = functionCode === null;
    row.addr.classList.toggle('invalid', badAddress);
    row.fc.classList.toggle('invalid', badFunctionCode);
    row.data.classList.toggle('invalid', dataReason !== null);
    // 提示取地址、功能码、数据顺序上第一个非法栏的文案；数据栏再区分奇数字符与超过上限
    const error = badAddress ? L.mbErrAddress
      : badFunctionCode ? L.mbErrFunctionCode
      : dataReason === 'too-long' ? L.mbErrDataLong
      : dataReason === 'odd-length' ? L.mbErrDataOdd
      : '';
    if (error !== '') {
      mbErrorEl.textContent = error;
      return;
    }
    mbErrorEl.textContent = '';
    // 组帧结果按 ASCII 发出：':' + 十六进制 + LRC + CRLF，外层仍是宿主既有的 HEX 发送通路
    const frame = Modbus.composeAsciiFrame(address, functionCode, data);
    const frameBytes = [];
    for (let i = 0; i < frame.length; i += 1) { frameBytes.push(frame.charCodeAt(i)); }
    vscode.postMessage({ type: 'sendHex', text: toHex(frameBytes) });
  };
  // 数据栏按两位一组显示：改写后把光标放回第 n 个非空白字符之后，空格不参与计数
  const applyMbDataValue = (input, nextValue, caretChars) => {
    input.value = Modbus.groupHex(nextValue);
    let caret = 0;
    let counted = 0;
    while (caret < input.value.length && counted < caretChars) {
      if (input.value[caret] !== ' ') { counted += 1; }
      caret += 1;
    }
    if (input.value[caret] === ' ') { caret += 1; }
    input.setSelectionRange(caret, caret);
  };
  // after 给定时插到该栏下方，否则追加到末尾
  const addMbRow = (after) => {
    if (mbRows.length >= Modbus.MAX_ROWS) { return undefined; }
    // 栏目名以占位文字显示在输入框内，与输入栏发送框的做法相同
    const makeInput = (className, placeholder) => {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = className;
      input.placeholder = placeholder;
      input.disabled = closed;
      return input;
    };
    const row = {
      plus: document.createElement('button'),
      addr: makeInput('mbAddr', L.mbAddress),
      fc: makeInput('mbFc', L.mbFunctionCode),
      data: makeInput('mbData', L.mbData),
      crc: makeInput('mbCrc', L.mbCrc),
      sendBtn: document.createElement('button'),
      delBtn: document.createElement('button'),
      el: document.createElement('div'),
    };
    // 校验栏只展示不交互：只读、不进 Tab 顺序，鼠标事件由样式表屏蔽，点不到也选不中
    row.crc.readOnly = true;
    row.crc.tabIndex = -1;
    row.el.className = 'mbRow';
    row.plus.className = 'secondary mbPlus';
    row.plus.textContent = '+';
    row.plus.title = L.mbInsertRow;
    row.sendBtn.className = 'mbSend';
    row.sendBtn.textContent = L.send;
    row.sendBtn.disabled = closed;
    row.delBtn.className = 'secondary mbDel';
    row.delBtn.textContent = '×';
    row.delBtn.title = L.mbRemoveRow;
    // 发送与删除成组：栏宽不足时两个按钮一起换行，不拆开
    const actions = document.createElement('span');
    actions.className = 'mbActions';
    actions.append(row.sendBtn, row.delBtn);
    row.el.append(row.plus, row.addr, row.fc, row.data, row.crc, actions);
    mbRowsEl.insertBefore(row.el, after ? after.el.nextSibling : null);
    mbRows.splice(after ? mbRows.indexOf(after) + 1 : mbRows.length, 0, row);
    row.plus.addEventListener('click', () => {
      const added = addMbRow(row);
      if (added) { added.addr.focus(); }
    });
    row.delBtn.addEventListener('click', () => {
      if (mbRows.length <= 1) { return; }
      row.el.remove();
      mbRows.splice(mbRows.indexOf(row), 1);
      mbErrorEl.textContent = '';
      syncMbButtons();
    });
    row.sendBtn.addEventListener('click', () => { sendMbRow(row); });
    // 三栏只接受十六进制字符：键盘拦非十六进制单字符，粘贴带入的非法字符一并剥掉；
    // 数据栏的分隔空格由界面插入，groupHex 统一转大写显示
    for (const input of [row.addr, row.fc]) {
      input.addEventListener('input', () => {
        const clean = input.value.toUpperCase().replace(/[^0-9a-fA-F]/g, '');
        if (clean !== input.value) { input.value = clean; }
        input.classList.remove('invalid');
        mbErrorEl.textContent = '';
        refreshMbRow(row);
      });
      input.addEventListener('keydown', (ev) => {
        if (ev.key.length === 1 && !/[0-9a-fA-F]/.test(ev.key) && !ev.ctrlKey && !ev.metaKey) {
          ev.preventDefault();
          return;
        }
        if (ev.key === 'Enter') { sendMbRow(row); }
      });
    }
    row.data.addEventListener('input', () => {
      const caretAt = row.data.selectionStart === null ? row.data.value.length : row.data.selectionStart;
      const typed = row.data.value.slice(0, caretAt).replace(/[^0-9a-fA-F]/g, '').length;
      applyMbDataValue(row.data, row.data.value.replace(/[^0-9a-fA-F]/g, ''), typed);
      row.data.classList.remove('invalid');
      mbErrorEl.textContent = '';
      refreshMbRow(row);
    });
    row.data.addEventListener('keydown', (ev) => {
      if (ev.key.length === 1 && !/[0-9a-fA-F]/.test(ev.key) && !ev.ctrlKey && !ev.metaKey) {
        ev.preventDefault();
        return;
      }
      const start = row.data.selectionStart;
      const end = row.data.selectionEnd;
      // 光标停在分隔空格之后时，退格连空格前面的字符一起删，避免按一下没有反应
      if (ev.key === 'Backspace' && start !== null && start === end && start > 0 && row.data.value[start - 1] === ' ') {
        ev.preventDefault();
        const caretChars = row.data.value.slice(0, start - 2).replace(/\s+/g, '').length;
        applyMbDataValue(row.data, row.data.value.slice(0, start - 2) + row.data.value.slice(start), caretChars);
        row.data.classList.remove('invalid');
        mbErrorEl.textContent = '';
        refreshMbRow(row);
        return;
      }
      if (ev.key === 'Enter') { sendMbRow(row); }
    });
    syncMbButtons();
    refreshMbRow(row);
    return row;
  };
  document.getElementById('mbToggle').addEventListener('change', (ev) => {
    modbus = ev.target.checked;
    leftColEl.classList.toggle('modbus', modbus);
    displayModeEl.disabled = modbus;
    if (modbus && mbRows.length === 0) { addMbRow(); }
    if (modbus) { rebuildMbScreen(); }
    refreshRows();
    if (!paused) { dataEl.scrollTop = dataEl.scrollHeight; }
  });
  displayModeEl.addEventListener('change', (ev) => {
    mode = ev.target.value;
    refreshRows();
    if (!paused) { dataEl.scrollTop = dataEl.scrollHeight; }
  });
  // 时间戳列开关（页内会话态，默认显示）：CSS 隐藏 .ts 列并修正混合模式双栏列映射，
  // 不重建 DOM；断开态保持可用（对齐显示模式等回看控件先例）。
  document.getElementById('tsToggle').addEventListener('change', (ev) => {
    dataEl.classList.toggle('noTs', !ev.target.checked);
  });
  document.getElementById('btnPause').addEventListener('click', (ev) => {
    paused = !paused;
    ev.target.textContent = paused ? L.resumeScroll : L.pauseScroll;
  });
  document.getElementById('btnClear').addEventListener('click', () => {
    entries = [];
    hidden = 0;
    resetMbScreen();
    dataEl.textContent = '';
    updateNotice();
  });
  const recordBtn = document.getElementById('btnRecord');
  recordBtn.addEventListener('click', () => {
    if (closed) { return; }
    vscode.postMessage({ type: recording ? 'recordStop' : 'recordStart' });
  });
  const applyRecording = (value) => {
    recording = value;
    recordBtn.textContent = recording ? L.stopRecording : L.startRecording;
  };

  const intervalInput = document.getElementById('intervalMs');

  // 文件发送：文件内容驻留宿主（装载后的行块），页面只显示文件名与
  // 进度；循环勾选 = 逐行 EOF 后循环（文件周期发送）。逐行三态按钮：
  // 空闲 → 开始；播放中 → 暂停；暂停中 → 继续；停止按钮 = 复位重头。
  // 播放/暂停中禁用「选择文件」与「一次性发送」（先停止再操作）。
  const applyFile = (info) => {
    fileLoaded = !!info;
    fileActive = fileLoaded && info.active === true;
    filePaused = fileLoaded && info.paused === true;
    filePumping = fileLoaded && info.pumping === true;
    fileNameEl.textContent = info ? info.name : '';
    const playing = fileActive || filePaused || filePumping;
    btnPickFile.disabled = closed || playing;
    btnFileOnce.disabled = closed || !fileLoaded || playing;
    btnFileLines.disabled = closed || !fileLoaded || filePumping;
    btnFileStop.disabled = closed || (!fileActive && !filePaused);
    fileLoopEl.disabled = closed || playing;
    btnFileLines.textContent = fileActive ? L.pauseLines : filePaused ? L.resumeLines : L.sendLines;
    fileProgressEl.textContent = info && info.total > 0 ? info.index + '/' + info.total : '';
  };
  btnPickFile.addEventListener('click', () => {
    if (closed || fileActive || filePaused || filePumping) { return; }
    vscode.postMessage({ type: 'pickSendFile' });
  });
  btnFileOnce.addEventListener('click', () => {
    if (!closed && fileLoaded && !fileActive && !filePaused && !filePumping) { vscode.postMessage({ type: 'sendFileOnce' }); }
  });
  btnFileLines.addEventListener('click', () => {
    if (closed || !fileLoaded) { return; }
    if (fileActive) {
      vscode.postMessage({ type: 'pauseFileSend' });
    } else if (filePaused) {
      vscode.postMessage({ type: 'resumeFileSend' });
    } else {
      vscode.postMessage({
        type: 'startFileSend',
        interval: Number(intervalInput.value) || 0,
        loop: fileLoopEl.checked
      });
    }
  });
  btnFileStop.addEventListener('click', () => {
    if (closed || !fileLoaded) { return; }
    vscode.postMessage({ type: 'stopFileSend' });
  });
  // 播放/暂停中改间隔实时生效（change = 提交值而非每次按键）
  intervalInput.addEventListener('change', () => {
    if (!closed && (fileActive || filePaused)) {
      vscode.postMessage({ type: 'updateFileSendInterval', interval: Number(intervalInput.value) || 0 });
    }
  });

  // 槽发送面板：8 槽——HEX 勾选 + 输入 + 单发（不清框）+ 循环开关
  //（共享间隔 = 文件发送区的间隔输入框）；槽内容驻留页面（会话态，刷新即失）。
  const SLOT_COUNT = 8;
  const slotsEl = document.getElementById('slots');
  const slotEls = [];
  const slotLooping = new Set();
  const markSlotInvalid = (i) => {
    slotEls[i - 1].input.classList.add('invalid');
  };
  const buildSlotPost = (i) => {
    const el = slotEls[i - 1];
    const text = el.input.value;
    if (!text) { return undefined; }
    const hex = el.hex.checked;
    if (hex) {
      const clean = text.replace(/\s+/g, '');
      if (clean.length === 0 || clean.length % 2 !== 0 || /[^0-9a-fA-F]/.test(clean)) {
        return undefined;
      }
    }
    return { mode: hex ? 'hex' : 'text', text, lineEnding: lineEndingEl.value };
  };
  const sendSlot = (i) => {
    const post = buildSlotPost(i);
    if (!post) { markSlotInvalid(i); return; }
    vscode.postMessage({ type: 'slotSend', index: i, ...post });
  };
  const toggleSlotLoop = (i) => {
    if (closed) { return; }
    if (slotLooping.has(i)) {
      slotLooping.delete(i);
      slotEls[i - 1].loopBtn.textContent = L.loop;
      vscode.postMessage({ type: 'slotIntervalStop', index: i });
      return;
    }
    const post = buildSlotPost(i);
    if (!post) { markSlotInvalid(i); return; }
    slotLooping.add(i);
    slotEls[i - 1].loopBtn.textContent = L.stop;
    vscode.postMessage({ type: 'slotIntervalStart', index: i, interval: Number(intervalInput.value) || 0, ...post });
  };
  for (let i = 1; i <= SLOT_COUNT; i++) {
    const row = document.createElement('div');
    row.className = 'slotRow';
    const hexWrap = document.createElement('label');
    hexWrap.className = 'slotHex muted';
    hexWrap.title = L.modeHex;
    const hex = document.createElement('input');
    hex.type = 'checkbox';
    hexWrap.append(hex, document.createTextNode('HEX'));
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = '#' + i;
    const sendBtn = document.createElement('button');
    sendBtn.textContent = L.send;
    const loopBtn = document.createElement('button');
    loopBtn.className = 'secondary';
    loopBtn.textContent = L.loop;
    loopBtn.title = L.interval;
    row.append(hexWrap, input, sendBtn, loopBtn);
    slotsEl.append(row);
    slotEls.push({ input, hex, sendBtn, loopBtn });
    const doSend = () => { if (!closed) { sendSlot(i); } };
    sendBtn.addEventListener('click', doSend);
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { doSend(); }
    });
    input.addEventListener('input', () => input.classList.remove('invalid'));
    loopBtn.addEventListener('click', () => toggleSlotLoop(i));
  }

  // 顺序发送：槽区下方二态按钮——启动时把 8 槽构建参数整组发宿主（空槽为 null），
  // 宿主快照轮发；页侧只做预校验（非法标红拒绝）与按钮状态渲染。
  const seqLoopEl = document.getElementById('seqLoop');
  const btnSeq = document.getElementById('btnSeq');
  let seqActive = false;
  const applySeq = (value) => {
    seqActive = value === true;
    btnSeq.textContent = seqActive ? L.stopSeqSend : L.seqSend;
  };
  btnSeq.addEventListener('click', () => {
    if (closed) { return; }
    if (seqActive) { vscode.postMessage({ type: 'seqStop' }); return; }
    const posts = [];
    let count = 0;
    for (let i = 1; i <= SLOT_COUNT; i++) {
      const post = buildSlotPost(i);
      if (!post) {
        if (slotEls[i - 1].input.value) { markSlotInvalid(i); return; }
        posts.push(null);
        continue;
      }
      posts.push(post);
      count += 1;
    }
    if (count === 0) { return; }
    vscode.postMessage({ type: 'seqSend', interval: Number(intervalInput.value) || 0, loop: seqLoopEl.checked, slots: posts });
  });

  const bridgeBtn = document.getElementById('btnBridge');
  const applyBridge = (value) => {
    bridgeActive = value === true;
    bridgeBtn.textContent = bridgeActive ? L.stopBridge : L.startBridge;
    bridgeBtn.disabled = closed;
  };
  bridgeBtn.addEventListener('click', () => {
    if (closed) { return; }
    vscode.postMessage({ type: bridgeActive ? 'bridgeStop' : 'bridgeStart' });
  });

  window.addEventListener('message', (event) => {
    const message = event.data;
    if (!message || !message.type) { return; }
    if (message.type === 'append') {
      appendEntries(message.entries);
    } else if (message.type === 'state') {
      applyRecording(message.recording === true);
      applyFile(message.file);
      applyBridge(message.bridge?.active === true);
      applySeq(message.seq && message.seq.active === true);
      if (message.connection === 'closed' && !closed) {
        applyClosed();
      } else if (!closed) {
        setStatus();
      }
    } else if (message.type === 'sendError') {
      sendErrorEl.textContent = message.reason === 'odd-length' ? L.errOddLength : L.errInvalidChar;
    }
  });
  vscode.postMessage({ type: 'ready' });
})();
