# Changelog

> 🇨🇳 [简体中文](CHANGELOG.md)

## [1.7.13]

### Changed
- Serial Port Assist panel visual pass: the display, input and control areas take the side bar background for contrast, and all gaps are unified at 8px
- Serial Port Assist buttons use a neutral fill with 6px corners; primary actions are set apart by font weight instead of the accent blue
- Send-area controls now match the send control panel height, and the input scrollbar is a thin slider without arrow buttons
- The right-hand send control panel can be collapsed, and the collapsed state is remembered and applied on every open

## [1.7.12]

### Fixed
- Stopping a Serial Port Assist bridge right as it finishes starting no longer pops the late bridge-started notification

## [1.7.11]

### Changed
- Serial Port Assist one-shot file sends now write in chunks waiting for the serial drain (backpressure); the stop button aborts the pump, as does disconnecting
- The Serial Port Assist line-playback interval can now be tuned live while playing or paused, and the loop checkbox is locked during playback
- Serial Port Assist releases the loaded file cache on disconnect and when switching files

## [1.7.10]

### Fixed
- Serial Port Assist file sending now reads asynchronously, shows an error when the file cannot be read, and no longer blocks the extension host

### Changed
- Serial Port Assist line playback now sends the file as raw byte chunks, keeping each line's own terminator (empty lines send theirs), matching the one-shot send byte for byte; the line-ending dropdown no longer affects file sending
- Serial Port Assist disables picking a file and the one-shot send while the player is running

## [1.7.9]

### Fixed
- Serial Port Assist now removes only the oldest overflow rows once the display passes 5000 entries instead of rebuilding the whole area

### Changed
- The init message and the state.truncated field that the page never consumed are removed

## [1.7.8]

### Changed
- The Serial Port Assist Modbus mode switches from RTU to Modbus ASCII: frame boundaries are delimited explicitly by the start and terminator characters and can be recognised exactly; the reason is that serialport delivers data in blocks and cannot reliably identify RTU frames, at the cost of roughly doubling the bytes on the wire

## [1.7.7]

### Fixed
- Modbus RTU frame recognition in Serial Port Assist now checks the whole entry once more when neither spec length holds, so frames that use a standard function code with a non-standard length are no longer reported as checksum failures

## [1.7.6]

### Changed
- The data field of Modbus RTU frame composing in Serial Port Assist now groups digits by byte and accepts hex characters only; a trailing nibble is sent with a leading zero

## [1.7.5]

### Added
- The Modbus RTU mode of Serial Port Assist gains error frame colouring: received exception responses and frames failing the checksum get a red or yellow row background with a bold direction marker, so a failing frame stands out in a stream

## [1.7.4]

### Added
- The Modbus RTU mode of Serial Port Assist gains display highlighting: once ticked, the display area switches to single-column HEX and the address and function code of complete valid frames are highlighted with value-based colours, outlined in high-contrast themes

## [1.7.3]

### Added
- Serial Port Assist gains Modbus RTU frame composing: after "Modbus RTU" is ticked in the toolbar, the input bar is replaced by frame rows split into address / function code / data, with the checksum computed and sent with the frame

## [1.7.2]

### Added
- The underlying serial port interface gains DTR / RTS control line capability: after a connection is opened, both lines can be read and switched individually, reserved for a future manual control entry and flashing flows; this version adds no UI for it and existing features and UI are unchanged

## [1.7.1]

### Added
- A "Cancel" button is available while a device connection is being opened: clicking it cancels the pending connection and returns the device to disconnected for an immediate retry; the reconnect waits for the cancelled open to release the port and does not fail with a false "in use" error; the cancelled attempt no longer shows a timeout message and a late open result is closed automatically

### Changed
- Connection failure messages are classified by cause: a hint to refresh the device list when the port is not found or removed, port in use or access denied, or invalid open parameters with the original detail; the raw underlying error is no longer the only message

### Fixed
- ANSI stripping for log files and Agent Bridge output now handles OSC sequences with spaces in their parameters and OSC sequences terminated by ST, such as window titles and hyperlinks, as well as C1 OSC and titles with non-ASCII characters such as Chinese; a BEL following a non-OSC sequence is no longer swallowed with it
- The "No serial devices detected" hint appears as soon as the device list is first opened with no devices, instead of waiting for a device change
- The Chinese title of the Disconnect command is corrected from a mistyped "断开链接" to "断开连接"

## [1.7.0]

### Changed
- Session COM port detection no longer scans periodically: session ports are queried only on startup, when the device list is refreshed, and when the setting is turned on; polling handles PnP devices only and no longer disconnects an established session port connection on a scan; a failed query keeps the previous result
- `serialPortTerminal.sessionPortEnabled` now takes effect immediately without restarting the extension host; the `serialPortTerminal.sessionPortPollingInterval` setting is removed

### Added
- Session port entries carry a source marker: the description shows the vendor label (such as Citrix) or "Session port" when no vendor is recognized, and the hover shows the mapping target

## [1.6.18]

### Added
- Added Windows session COM port detection (such as Citrix redirected ports): on Windows, queries `QueryDosDeviceW` via PowerShell to discover non-PnP session-level COM ports, merges and deduplicates them by path with PnP devices (PnP takes precedence), labels Citrix ports as `Citrix`, and opens them through the existing serial path
- Added `serialPortTerminal.sessionPortEnabled` (off by default) to enable the feature and `serialPortTerminal.sessionPortPollingInterval` (default 30 seconds, range 1–3600) for polling cache lifetime; manually refreshing the device list queries immediately, and both settings take effect after restarting the extension host or restarting VS Code

## [1.6.17]

### Fixed
- HEX mode input containing spaces (such as `55 85 11 94`) was wrongly rejected by the in-page validation and could not be sent — the page regex now matches the host parser and whitespace-separated HEX input sends normally again

## [1.6.16]

### Improved
- The serial port assist panel page is restructured into standalone static resource files (assist.css / assist.js / assist.body.html, copied into the package by the build chain); the page script logic and rendering are unchanged, and the HTML / CSS / JS can now be edited as plain frontend files without TypeScript template literal escaping constraints

## [1.6.15]

### Changed
- The serial port assist send bar becomes a single-line equal-height layout: the input matches the button height (24px), the bar height is decided by its content and only wraps horizontally as width shrinks; the drag splitter becomes a fixed divider and can no longer be dragged vertically
- Visual coordination of the assist panel: more vertical padding in the send bar with vertically centered controls, white toolbar buttons, secondary color for the slot "Loop" buttons, and theme accent for checkboxes

## [1.6.14]

### Added
- The serial port assist echo area gains a timestamp toggle: a new "Timestamp" checkbox in the toolbar hides the timestamp column of the echo rows when unchecked, on by default, and still available after disconnect; the toggle only changes the display state, saved data is unaffected, and the data record files keep recording timestamps in their fixed format

## [1.6.13]

### Added
- The serial port assist gains sequential sending: a new "Send sequence" button under the send slots transmits the non-empty slots in order with the shared send interval, skipping empty slots; an optional loop restarts from the first non-empty slot after the last one; the button toggles to stop, the running flag rides the panel state, and it resets automatically on disconnect

## [1.6.12]

### Improved
- The prompt shown when adding a quick config is rejected now guides toward reuse: when a config with the same parameters or the same name exists, it says the existing config can be reused via right-click → "Add Quick Config" on the device — helpful when a changed USB port makes existing configs temporarily invisible

## [1.6.11]

### Fixed
- The send input of the serial port assist panel was squeezed to an unusable width on narrow panels — it now has a minimum width, and the other controls wrap to the next row when space runs out
- The loop button of the Virtual Device Console shows its Chinese label again (it had been overridden to a shorter text by a duplicated key in the language pack)
- The file picker button of the serial port assist is now localized

## [1.6.10]

### Removed
- Serial Port Assist interval send button: cyclic sending is provided by the loop toggle of each send slot and by file line playback, both sharing the send interval input

### Changed
- The file send area of the serial port assist panel gets a tidier button layout: the three action buttons sit in one row at equal width, with the loop toggle and the send interval side by side on the next row; the send interval input is shared by line playback and loop sending

## [1.6.9]

### Fixed
- The "Start recording" action of the serial port assist panel did not start data recording (the host lacked the handler for this message, so clicking it had no effect)

## [1.6.8]

### Changed
- The Mixed display mode of the serial port assist panel now uses a two-column layout: HEX on the left and text on the right, with equal column widths aligned across entries; the text column keeps line feeds and tabs, multi-line content is shown on separate lines and carriage returns are hidden; when the echo area is too narrow the text column moves below the HEX column

### Improved
- Content in the serial port assist echo area wraps at spaces when it exceeds the column width, so HEX byte pairs are no longer split in the middle; the single-column HEX and ASCII modes wrap as well instead of scrolling horizontally
- Each entry in the serial port assist echo area shows a direction bar on its left edge (green for received, orange for sent), which makes the boundaries of multi-line entries easy to see

### Fixed
- The page script of the serial port assist panel threw an error on disconnect: the send buttons of the send slots were not disabled and the loop button labels were not reset

## [1.6.7]

### Changed
- The "Start / Stop Agent Bridge" toggle moves into the assist panel toolbar (same row as the view actions), and the dedicated bridge bar is removed; the panel no longer shows the bridge address or client count - the status bar already shows the address, read-only marker and client count of the running bridge live

## [1.6.6]

### Added
- Serial Port Assist line playback supports pause and resume: pause during playback (send progress is kept) and resume sending from the paused position at any time
### Fixed
- The "Stop lines" action of the serial port assist line playback did not actually stop the sending (the timer was not cleared and sending kept going after stop)

## [1.6.5]

### Added
- The serial port assist panel is restructured into three rounded blocks: the display area on the left, the send control panel (fixed width) on the right, and the input bar below; a drag handle between the display area and the input bar allocates their heights; buttons are unified with rounded corners and press feedback
- The send control panel gains eight send slots: each slot has an independent HEX toggle, a send button (one-shot send, slot content is kept) and a loop toggle (loop interval shared with the panel-top interval setting); multiple slots can loop at the same time
- The send control panel gains file sending: after picking a file, send the whole file at once (raw bytes) or play it back line by line (line interval shared with the interval setting, with stop-anytime and send progress display)

### Changed
- The assist input bar supports choosing the send shortcut key (Enter or Shift+Enter), and the input box accepts multi-line content; the input box is cleared after sending

## [1.6.4]

### Changed
- The Agent Bridge status-bar indicator now follows the most recently interacted surface: the displayed bridge is determined on every refresh - the active serial terminal's bridge takes precedence, otherwise the running bridge of the most recently visible assist panel session, otherwise the indicator is hidden; switching between panels, terminals or editors keeps the indicator on the currently focused bridge

## [1.6.3]

### Added
- Serial Port Assist interval send: the panel gains an interval-send control - the content captured at start is sent repeatedly at the specified interval in milliseconds (minimum 20); it can be stopped manually at any time and stops automatically on disconnect
- Serial Port Assist send history: every successful send is recorded into the send history (up to 20 entries, consecutive duplicates deduplicated); picking an entry from the dropdown refills the send mode, content and line ending

## [1.6.2]

### Added
- Serial Port Assist bridge hosting: the panel toolbar gains a "Start / Stop Agent Bridge" toggle, and the bridge is hosted in the assist session in passthrough mode; the bridge address (click to copy) and the live client count are shown in the panel; bytes sent by bridge clients are echoed as TX rows in real time and recorded into the data log (alongside the RX rows of device echo, as-is)
- The status bar shows the currently running bridge: the active terminal's bridge takes precedence, otherwise the assist session's bridge is shown (address, read-only marker and client count)

## [1.6.1]

### Added
- Serial Port Assist data recording: the panel toolbar gains a "Start recording / Stop recording" toggle, and raw bytes sent and received are written per chunk into a `.dat` file (reusing the log directory and filename template with the extension replaced by dat; size-based splitting supported) - lines are formatted as `[YYYY-MM-DD HH:mm:ss.SSS] RX/TX lowercase-hex` (fixed millisecond timestamps, for future waveform analysis); both directions are recorded, and sent bytes are echoed as TX rows in the panel

## [1.6.0]

### Added
- Serial Port Assist: a new "Connect with Assist" entry in the device tree (alongside "Connect", sharing the same connection parameter picker) opens a pure byte-stream serial session in a dedicated panel - real-time two-way display (HEX / ASCII / Mixed, with millisecond timestamps and TX/RX markers), text and HEX send modes (selectable line ending, CR by default; text supports \r \n \t escapes), a 5000-entry receive ring buffer (oldest entries are hidden automatically with a notice), pause scrolling and clear; the panel stays open after disconnect for review, reconnecting opens a new panel

## [1.5.16]

### Changed
- Virtual device parameters are no longer exposed as settings: the five testMode.* entries are removed and fully managed by the Virtual Device Console - runtime adjustments from the console reset to defaults on restart (no long-term storage); the release gate now also blocks testMode settings from coming back

## [1.5.15]

### Added
- Virtual Device Console productization: a new "Virtual Device Console" setting (off by default) enables the console; changes take effect after restarting the extension host or restarting VS Code - 4 VCOM- virtual devices (Echo / Linux / U-Boot / Replay) appear in the device tree, and the sidebar console can plug/unplug devices, inject data, adjust delay and backpressure, and replay log files; the console view is fully hidden while the setting is off
- Virtual device parameter settings (testMode.*) are now shipped visibly: they only affect virtual devices and have no effect while virtual devices are not enabled

## [1.5.14]

### Added
- AgentBridge client count: the status bar shows the current number of connected clients in real time (`· N`, hidden when there are none); bridge stop and serial disconnect teardown do not count, and no notice content is injected into the terminal panel

## [1.5.13]

### Added
- Localization: the virtual device console UI copy is now localized - the English UI no longer shows Chinese placeholder or control text, while the Chinese UI copy is unchanged

### Improved
- The Chinese language pack gains translations for the console view title and the product test mode settings; packaging sanitization now covers both language packs; the language pack key sets are symmetrized (the English bundle catches up with the read-only mode notices)

## [1.5.12]

### Improved
- Internal refactor: the parsers' 64KB half-line guard is consolidated into a shared constants module (single source of truth), with no runtime behavior change

## [1.5.11]

### Improved
- AgentBridge robustness: clicking stop or the disconnect cleanup during bridge startup no longer leaves the start flow pending forever - the pending listen is cancelled via the server close event and returns silently, with no instance leaks

## [1.5.10]

### Improved
- UI robustness: macros are now shape-validated when read from storage (non-destructive filtering, keeping only entries whose label and data are text), so corrupted data no longer breaks the macros view or macro sending

## [1.5.9]

### Improved
- Log and forwarding robustness: the line buffers in the ANSI stripper and the timestamp buffer now enforce a 64KB half-line guard - devices that never send newlines (e.g. binary protocols) no longer hold data back indefinitely; buffered content is emitted in segments as it grows (nothing is lost, only the line break happens earlier)

## [1.5.8]

### Improved
- Scan robustness: the configuration listener now reacts only to polling-related setting changes (polling interval / hot-plug switch); unrelated setting changes no longer restart the scan timer

## [1.5.7]

### Improved
- UI robustness: renaming a quick config now catches validation errors from the config store and shows an error message instead of failing silently

## [1.5.6]

### Improved
- Connection robustness: a port-open operation that hangs for more than 5 seconds is now treated as a timeout - the connection state rolls back automatically with a timeout notification and can be retried immediately, instead of getting stuck in the connecting state forever

## [1.5.5]

### Improved
- AgentBridge robustness: repeated start attempts during the port selection window are now ignored instead of building a second bridge, preventing mismatched bridge state

## [1.5.4]

### Improved
- Log robustness: every write failure (disk full, unwritable directory, etc.) now shows a write-error notification, and retrying is always allowed - recording resumes automatically once the disk is cleaned or restored; the file-saved notice now requires a confirmed file creation, so it no longer appears when the log file could not be opened

## [1.5.3]

### Improved
- Device scan robustness: polling scan failures now show the error notification only on the first failure of an episode (consecutive failures log to the console only, and a new notification appears if the scan fails again after recovering); manual refresh and the initial scan always notify

## [1.5.2]

### Improved
- Connection robustness: unplugging race guard - when the device disappears while the port-open operation is still pending, the successful open is now re-checked and abandoned with the handle closed, instead of leaving a stale connection that survives the whole session and cannot be disconnected from the device list

## [1.5.1]

### Improved
- Marketplace categories fixed: the placeholder Other is replaced with valid categories (Programming Languages / Debuggers / Visualization), so the extension is discoverable in category browsing

## [1.5.0]

### Removed
- QuickConfig legacy data compatibility fully removed: the automatic migration code from 1.4.3–1.4.8 and the legacy data read-only fallback (`getLegacyConfigs` / legacy tree node rendering) are deleted

### ⚠️ Release Notes
- **Only saved quick serial configs are affected**: the legacy quick-config data structure from the v1.2 preview is no longer supported; users who skip the 1.4.3–1.4.8 migration window and upgrade directly to 1.5.0 will not have their legacy quick configs migrated. **If you find your quick configs missing after the upgrade, please recreate and save them.** Users who already migrated via 1.4.3–1.4.8 are unaffected

## [1.4.8]

### Improved
- AgentBridge gains a `stripAnsi` constructor parameter (default `true`, reserved interface): it allows future raw byte-stream consumers to disable ANSI stripping and the idle flush, achieving passthrough of binary data as-is; the current default behavior is identical to the terminal semantics

## [1.4.7]

### Improved
- Atomic quick-config migration writes: the background migration now deletes the legacy data key only after the global pool and references have been persisted successfully; on a persistence failure the legacy key is kept naturally and the migration retries automatically on the next launch, preventing the loss of legacy keys when a write fails in an edge case

## [1.4.6]

### Improved
- Connection robustness: if an error occurs in the initialization window after the serial port opens (a consumer-factory or connection-constructor throw), the opened port handle is now closed and the connection state rolled back, preventing the handle from being left unowned and the port occupied when that window throws

## [1.4.5]

### Improved
- Deactivation cleanup completed: `SerialPortConnectionService` now implements `Disposable` and registers with the extension's subscriptions — deactivation closes every port handle, detaches all consumers, clears the connection map, and writes device statuses back to disconnected (contract alignment; no user-visible behavior change in the current version: on window close/reload the port was already released by the OS when the host process exited)

### Known Limitations
- Uninstalling / disabling the extension does not run any cleanup until the extension host restarts — the serial port stays occupied until then (VS Code platform behavior; extension code cannot intercept it)

## [1.4.4]

### Added
- AgentBridge read-only mode (security enhancement): the `serialPortTerminal.agentBridge.readonly` setting (off by default) makes clients receive-only — bytes sent from clients are discarded and never reach the device, ideal for letting AI agents observe without control; the status bar and the start notification show a `(read-only)` marker
- Command `serialPortAgentBridge.toggleReadonly`: quick toggle for the read-only setting from the Command Palette (bilingual feedback on when it takes effect)

### Notes
- Read-only mode takes effect when Agent Bridge starts (restart the bridge after changing the setting); the connect-means-replay contract and the README security warning now reference read-only mode as the recommended mitigation

## [Unit Test v1.6.3]

- Integration cases grow to 22: new #20 read-only case (device → client broadcast intact; client → device direction discarded);
- **Fixed a test-infra flaw (not an extension defect)**: the `TcpTestClient` readiness probe relied on the client → device echo, which a read-only bridge disables by design, so the probe always timed out — a blind spot of the test tool regarding read-only bridges. Fixed by splitting out `handshaken()` (handshake only) for read-only scenarios, with the readiness signal moved to the device → client broadcast and a retry loop absorbing the accept race window; suite version v1.6.2 -> v1.6.3.

## [1.4.3]

### Added
- Automatic quick-config migration: on first activation after upgrading, the legacy key `serialPortQuickConfigs` (both the v1.2.0- per-device object form and the v1.2.1/1.2.2 global array form) is merged losslessly into the current global pool and device references, then the old key is removed; entries are deduplicated by config id, keep their original device ownership, and no validation or renaming is applied

### Notes
- The migration runs once and is idempotent: removing the old key marks completion, and a failed write keeps the key so the next launch retries automatically; the read-only legacy fallback remains until 1.5.0 (removed then together with the compatibility code, with a release note)
- `remove` now uniformly goes through reference cleanup (migrated data follows pool rules: reference counting, removal on last reference, same-parameter uniqueness)

## [Unit Test v1.6.1]

- The replay console interaction becomes a state machine (design requirement): selecting a log file now arms the replay (no auto start — started explicitly via a play button); running playback offers pause/stop (pause keeps the position, resume continues from it; stop returns to armed and clears progress); a chosen file cannot be swapped directly and must be cleared first (also clearing `testMode.replayFile`). A preselected file still auto-starts on connect (the connect-means-replay contract unchanged). The control plane gains `play` / `pause` / `stop`, the snapshot gains the replay phase and connection state; the unit suite grows to 149 cases (#25 rewritten, #26 added), suite version v1.6.0 -> v1.6.1.

## [Unit Test v1.6.0]

- P1 integration tests land: `npm run test:integration` launches a dedicated VS Code host via `@vscode/test-electron` and runs 21 scenario cases (all green: connection lifecycle, log persistence and splitting, AgentBridge TCP, U-Boot boot chain end to end, console view); the host binary probe prefers a locally installed VS Code (zero download), and the runner swaps `dist/` to the test build, restoring the product build afterwards.
- Two defects exposed by the integration tests and live F5 runs are fixed (neither affects the released package, product version unchanged): the default consumer attached after the handle subscription dropped the virtual devices' `onOpen` banner/prompt (the first consumer is now injected at construction), and the virtual device console webview lost its `post` function, leaving every button dead (button hover/pressed visual feedback added alongside). Suite version v1.5.0 -> v1.6.0.

## [Unit Test v1.5.0]

- The unit test suite grows to 147 cases: new U-Boot -> Linux boot-chain tests (12 cases, all green: 2-second autoboot countdown with backspaced digits, any-key interrupt, session switch on the boot command or expiry, close reset) and mixed-routing tests (6 cases, all green: union enumeration, `VCOM-` prefix routing, offline rejection, prefix boundary), shipped with HalVirtual P4 — the P0-P4 roadmap is complete; also lands three build modes (product / test / unit test, the HAL switch now injected into build output) and productized packaging (the release VSIX carries no virtual device console panel or `testMode.*` settings); suite version v1.4.0 -> v1.5.0.

## [Unit Test v1.4.0]

- The unit test suite grows to 129 cases: new virtual-device control-plane tests (13 cases, all green: device-side injection, online/unplug filtering and open rejection, backpressure queueing and drain, live delay/rate/loop/interaction-dir adjustments), shipped with HalVirtual P3 (control-plane API plus the virtual device console view; production builds render a placeholder page); suite version v1.3.0 -> v1.4.0.

## [Unit Test v1.3.0]

- The unit test suite grows to 116 cases: new replay-profile tests (13 cases, all green: lines-per-second pacing, byte-exact fidelity, EOF loop/stop, silent device), shipped with HalVirtual P2 — all four virtual devices complete; suite version v1.2.0 -> v1.3.0.

## [F5 Crash Correction]

- Root cause corrected: the intermittent F5 host crash (extensionHost SIGABRT / code 134) is a known upstream issue in the js-debug injection path ([microsoft/vscode#336233](https://github.com/microsoft/vscode/issues/336233)); the earlier GPU-renderer attribution was wrong — the atomic-build fix in `[F5 Debug Stability]` is unaffected
- Debug configuration adjusted: the default `Debug` config restored to standard arguments, `--disable-gpu` demoted to an alternative, and the workspace disables `debug.javascript.enableNetworkView` (the trigger suspected upstream)
- **Scope: development debugging only, zero impact on extension users** — production builds, runtime behavior, and published artifacts are unchanged

## [Unit Test v1.2.0]

- The unit test suite grows to 103 cases: new command-shell profile tests (20 cases, all green: remote echo, line buffering, builtin command tables, compound commands, response-directory overrides); suite version v1.1.0 -> v1.2.0.

## [F5 Debug Stability]

- Fixed random crashes of the F5 debug host: the root cause is a renderer crash of the VS Code 1.145 debug host window on this machine's GPU stack (unrelated to this extension — reproducible with an empty extension); the default debug configuration now disables GPU acceleration, with a `Debug (GPU enabled)` alternative kept alongside a crash-risk note
- Atomic build chain: `compile` now builds into `.tmp-build` first and swaps `dist` on success — a failed or interrupted build exits non-zero and aborts the debug launch, so the host never loads a partial or stale output; `activate` logs a build stamp (time + commit) on its first line for version checks

## [Unit Test v1.1.0]

- The unit test suite grows to 83 cases: new virtual HAL scaffold + Echo profile tests (11 cases, all green, including mock-timer controlled delay-pipeline checks); suite version v1.0.0 -> v1.1.0.

## [1.4.2]

### Added
- SerialPortHalVirtual, the virtual HAL (product test mode P0): a profile abstraction base, a virtual port handle (response-delay pipeline, close cleanup), and the Echo device (`VCOM-ECHO`, self-labeled Virtual in the device list)
- Compile-time `USE_VIRTUAL_HAL` switch (default `false`, source-level only, no runtime toggle); assembly picks the HAL through a factory
- Release guard: `vscode:prepublish` now runs `verify-hal-selection.js` first and rejects packaging while the switch is not reset

### Notes
- Default production behavior is unchanged (the real HAL is assembled while the switch is off)

## [Unit Test v1.0.0]

- The unit test suite grows to 72 cases: new SerialPortConfigStore tests (25 cases, all green), closing P0; suite version v0.5.0 -> v1.0.0.

## [Unit Test v0.5.0]

- The unit test suite grows to 47 cases: new SerialPortDeviceImpl identity-fallback and Unknown-fallback tests (8 cases, all green); suite version v0.4.0 -> v0.5.0.

## [1.4.1]

### Fixed
- LineTimestampBuffer now accumulates raw bytes: multibyte characters split at chunk boundaries are no longer corrupted into replacement characters; unit test coverage expanded to 39 cases

## [1.4.0]

### Changed
- Line-buffered ANSI stripping: escape sequences are stripped per line, with incomplete trailing lines held as raw bytes across chunks — no more fragment leaks or multibyte corruption at chunk boundaries; the remaining half-line is flushed on disconnect
- AgentBridge forwarding semantics adjusted: output is now ANSI-stripped line-buffered forwarding; a held line is flushed automatically after 200ms of silence and on bridge close (newline-less output such as prompts no longer stalls); the send path stays real-time

## [Unit Test Online]

- The unit test suite is online: `npm test` (Node's built-in test runner), 39 cases so far. Progress and case details: `doc/Test/开发测试体系规划.md`; the suite carries its own version in `test/package.json` (currently v0.4.0);
- **Release requirement**: `vscode:prepublish` now runs `npm test` as a gate — `vsce package` and `vsce publish` abort while the suite is red; a green suite is mandatory for packaging a release.

## [1.3.3]

### Added
- Show the serial number (Serial Number) in the device hover tooltip

## [1.3.2]

### Changed
- Simplify the AgentBridge startup notification: drop "listening at", showing just `Agent Bridge: host:port`

## [1.3.1]

### Changed
- AgentBridge strips ANSI escape sequences from the character stream forwarded to clients

## [1.3.0]

### Changed
- Log recorder now uses `SerialPortAnsiStripper` and `SerialPortLineTimestampBuffer`, removing the old `SerialPortLogDataParser`

## [1.2.12]

### Changed
- DataParser extraction: add the `SerialPortLineTimestampBuffer` class for per-line timestamp buffering of logs

## [1.2.11]

### Changed
- DataParser extraction: add the shared `SerialPortAnsiStripper` utility that strips ANSI escape sequences for reuse across consumers

## [1.2.10]

### Changed
- Adjust terminal title-bar button order: move AgentBridge to the right of the log buttons, using `navigation@15/16/17` group orders to stay further clear of other extensions' ordering

## [1.2.9]

### Fixed
- Fix terminal title-bar button reordering: assign explicit `navigation@6/7/8` group orders to the AgentBridge and log buttons so they sit to the right of the native terminal actions and no longer conflict with other extensions' button ordering

## [1.2.8]

### Added
- AgentBridge status bar: show the listening address (`host:port`) persistently in the status bar while the bridge is running, click to copy, and follow the active terminal (per-terminal)

## [1.2.7]

### Changed
- AgentBridge localization and docs: add English and Chinese strings for command titles, setting descriptions, and runtime messages; update the README and mark the design as implemented

## [1.2.6]

### Added
- AgentBridge UI and config: add "Start / Stop Agent Bridge" buttons to the terminal title bar (`$(broadcast)` / `$(record)` icons), and new settings `serialPortTerminal.agentBridge.host` (default `127.0.0.1`) and `serialPortTerminal.agentBridge.ports` (default `[2000]`)

## [1.2.5]

### Added
- Add AgentBridge: bridge a serial connection to a local TCP port so external AI agents can read/write the embedded serial console (multi-client, real-time raw byte passthrough, on-demand terminal title-bar toggle, configurable port)

## [1.2.4]

### Added
- Split logs by size: new `serialPortTerminal.logMaxFileSize` (integer, in KB, default `0` = no splitting); when set to 1 or more, oversized logs are split into numbered files (`xxx.log`, `xxx_002.log`…, flat in the same directory, and the saved notification keeps showing the base file name)

## [1.2.3]

### Fixed
- Fix quick configs being lost, or new same-parameter configs being falsely rejected with "config already exists", after upgrading from an older version: legacy configs are kept as-is (still shown under each device, visible and deletable) and are no longer migrated
- Support both legacy storage shapes: the per-device object from v1.2.0 and earlier, and the global array produced by the v1.2.1/1.2.2 migration; each shape is parsed on read so legacy configs remain visible and deletable after upgrading to v1.2.3

### Changed
- Split quick config storage into two keys: legacy `serialPortQuickConfigs` (per-device) stays read-only for display and deletion; new configs go into `serialPortQuickConfigPool` (global pool) + `serialPortDeviceConfigRefs` (per-device references), with no conflict and no version marker

## [1.2.2]

### Fixed
- Reject creating a quick config whose parameters duplicate an existing one (globally unique), so same-parameter configs are never conflated; reuse via "Choose existing quick config" instead

## [1.2.1]

### Added
- Global quick configs: configs live in a global pool and can be reused across devices (reference counting manages the lifecycle); adding a quick config supports "new" or "reuse an existing quick config"

### Changed
- Remove presets (`serialPortTerminal.serialConfigPresets` and the preset management UI)
- Manual configuration is now settings-driven: baud rate / frame format are dropdowns (new `serialPortTerminal.baudRates` / `serialPortTerminal.frameFormats`; skipped when there is a single value)
- Migrate legacy per-device configs losslessly to the new "global pool + per-device references" format

## [1.2.0]

### Added
- Manual configuration when connecting: a new "Manual configuration" entry at the top of the connection parameter selector opens a four-step wizard (baud rate → frame format → flow control → save option) for on-the-fly configuration and connecting, with an optional "save as quick config"

### Changed
- Mark the current frame format / flow control when editing a preset (implements "prefill current value when editing")

## [1.1.1]

### Fixed
- Fix event emitters and the polling timer in `ConfigStore`/`SerialPortDeviceDetector` not being released on deactivation
- Fix device removal destroying only the connection without resetting status or emitting status events (now routed through the single `disconnect()` entry)
- Fix silently swallowed port errors in HAL (now logged for observability)
- Fix missing parity/flowControl validation in `SerialPortConfigStore`
- Clamp the polling interval to 1–15 seconds

### Changed
- Expand the preset wizard to all 60 frame-format combinations (data bits 5/6/7/8 × parity N/E/O/M/S × stop bits 1/1.5/2)
- Localize the `Unknown` device-field fallback
- Remove the unused `SerialConfig.schemaVersion` field

## [1.1.0]

### Added
- Command/macro sender: a new sidebar tree view for adding, removing, and sending macros to the active serial device (stored in globalState)

## [1.0.3]

### Changed
- Expose the backpressure signal in HAL: `SerialPortHandle.write` returns `boolean`, add an `onDrain` event, and propagate the signal through Connection / Consumer

## [1.0.2]

### Changed
- Make `SerialPortConsumer.onData` optional, allowing send-only consumers that do not receive data

## [1.0.1]

### Fixed
- Fix the "open log directory" button failing when the log directory contains non-ASCII (e.g. Chinese) characters: open the directory via the system file manager, and create it asynchronously to avoid blocking

## [1.0.0]

### Added
- `Ctrl+S` shortcut in the serial terminal to start/stop log recording (setting `serialPortTerminal.logShortcutsEnabled`, disabled by default; when enabled, `Ctrl+S` is intercepted and not sent to the device)

### Notes
- First stable release: device management, hot-plug detection, connection, built-in terminal, log recording, and filename/timestamp configuration are essentially complete

## [0.3.10]

### Changed
- Prefix all commands with `Serial Port Terminal` (category) in the Command Palette

## [0.3.9]

### Added
- Per-line log timestamps: add `serialPortTerminal.logTimestampEnabled` / `logTimestampFormat` settings, with millisecond precision

## [0.3.8]

### Added
- Strip ANSI escape sequences from saved logs: add the `SerialPortLogDataParser` data-processing class to remove color codes and other invisible symbols before writing

## [0.3.7]

### Added
- Customizable log filename: add the `serialPortTerminal.logFilenameTemplate` setting with placeholder templates and a customizable timestamp format

## [0.3.6]

### Added
- Log save notification: show a "File saved to <path>" message when recording stops (via Stop or disconnect) and data was written

## [0.3.5]

### Added
- Marketplace icon (logo)

### Changed
- Remove the unregistered `serialPortTerminal.open` activity-bar command

## [0.3.4]

### Changed
- Change the sidebar icon to `debug-console`

## [0.3.3]

### Added
- "Open log directory" button: a one-click button in the device-list title bar to open the log directory

## [0.3.2]

### Fixed
- Name log files precise to the second to avoid naming conflicts when saving multiple times within a minute

### Added
- Lazy file creation: create the log file only on first data to avoid empty files

## [0.3.1]

### Fixed
- Fix the device item being lost from the tree view when a COM port is reused (identity change on the same path)
