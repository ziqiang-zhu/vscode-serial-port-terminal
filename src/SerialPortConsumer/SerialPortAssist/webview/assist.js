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

  // l10n 文案填充：宿主经 JSON 岛下发（webview 无 l10n 运行时）；data-l 元素启动时填充。
  document.querySelectorAll('[data-l]').forEach(el => {
    el.textContent = L[el.getAttribute('data-l')] || '';
  });

  let entries = [];      // { seq, ts, dir, bytes:number[] }——与 DOM 同步裁剪
  let hidden = 0;        // 本地裁剪掉的最旧条数（展示为「已隐藏 N 条」）
  let mode = 'mixed';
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

  // 行渲染：HEX / 文本模式单栏（ts + dir + 内容）；混合模式双栏 grid（左 = HEX、
  // 右 = 文本，中缝竖线分隔）——内容两栏等宽，跨条目对齐；回显区过窄时由样式
  // 切换为上下堆叠。每条数据左缘的方向色条贯穿其全部显示行。
  const makeRow = (entry) => {
    const row = document.createElement('div');
    const dual = mode === 'mixed';
    row.className = 'row ' + entry.dir + (dual ? ' dual' : '');
    const ts = document.createElement('span');
    ts.className = 'ts';
    ts.textContent = formatTs(entry.ts);
    const dir = document.createElement('span');
    dir.className = 'dir';
    dir.textContent = entry.dir.toUpperCase();
    row.append(ts, dir);
    const hexCell = document.createElement('span');
    hexCell.className = 'cellHex';
    hexCell.textContent = dual || mode === 'hex' ? toHex(entry.bytes) : shownText(entry.bytes);
    row.append(hexCell);
    if (dual) {
      const textCell = document.createElement('span');
      textCell.className = 'cellText';
      textCell.textContent = shownText(entry.bytes);
      row.append(textCell);
    }
    return row;
  };

  const updateNotice = () => {
    noticeEl.textContent = hidden > 0 ? L.truncated.replace('{0}', String(hidden)) : '';
  };

  const refreshRows = () => {
    dataEl.textContent = '';
    for (const entry of entries) {
      dataEl.append(makeRow(entry));
    }
    updateNotice();
  };

  const appendEntries = (list) => {
    if (entries.length === 0) { dataEl.textContent = ''; }
    for (const entry of list) {
      entries.push(entry);
      dataEl.append(makeRow(entry));
    }
    if (entries.length > RENDER_LIMIT) {
      const drop = entries.length - RENDER_LIMIT;
      entries.splice(0, drop);
      hidden += drop;
      refreshRows();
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
      // 注：此正则忠实迁移自模板字面量时代——彼时 \s 经 ES 转义求值为字面 s，
      // 实际行为 = /s+/g（空白未剥离、带空格 HEX 输入被页内拒绝），与宿主
      // parseHexInput（/\s+/g）不符，属历史笔误；修复待独立小批（记入待办）。
      const clean = text.replace(/s+/g, '');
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
  document.getElementById('displayMode').addEventListener('change', (ev) => {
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

  // 文件发送（P2-c）：文件内容驻留宿主（装载后的行表），页面只显示文件名与
  // 进度；循环勾选 = 逐行 EOF 后循环（文件周期发送）。逐行三态按钮：
  // 空闲 → 开始；播放中 → 暂停；暂停中 → 继续；停止按钮 = 复位重头。
  const applyFile = (info) => {
    fileLoaded = !!info;
    fileActive = fileLoaded && info.active === true;
    filePaused = fileLoaded && info.paused === true;
    fileNameEl.textContent = info ? info.name : '';
    btnFileOnce.disabled = closed || !fileLoaded;
    const playing = fileActive || filePaused;
    btnFileLines.disabled = closed || !fileLoaded;
    btnFileStop.disabled = closed || !playing;
    btnFileLines.textContent = fileActive ? L.pauseLines : filePaused ? L.resumeLines : L.sendLines;
    fileProgressEl.textContent = info && info.total > 0 ? info.index + '/' + info.total : '';
  };
  btnPickFile.addEventListener('click', () => {
    if (closed) { return; }
    vscode.postMessage({ type: 'pickSendFile', lineEnding: lineEndingEl.value });
  });
  btnFileOnce.addEventListener('click', () => {
    if (!closed && fileLoaded) { vscode.postMessage({ type: 'sendFileOnce' }); }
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

  // 槽发送面板（P2-b）：8 槽——HEX 勾选 + 输入 + 单发（不清框）+ 循环开关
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
      // 注：此正则忠实迁移自模板字面量时代——彼时 \s 经 ES 转义求值为字面 s，
      // 实际行为 = /s+/g（空白未剥离、带空格 HEX 输入被页内拒绝），与宿主
      // parseHexInput（/\s+/g）不符，属历史笔误；修复待独立小批（记入待办）。
      const clean = text.replace(/s+/g, '');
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
