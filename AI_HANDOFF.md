# AI handoff

## Current state

- Native TypeScript/Node MCP server and PowerShell wrappers delegate to AGY, Codex, and Claude with quota-aware routing. Defaults (all effort `low`): `gemini-helium` / `gpt-6.1-terra` / `claude-sonnet-5-5`. Advisor defaults: `gemini-4-neon` (`xhigh`) / `gpt-6.3-astra` (`max`) / `claude-opus-5-5` (`max`).
- Claude Workflow/Ultracode bridge: `skills/agent-delegation-tools/claude/` (relay agent, `ext()` guide, hook); see the 2026-12-31 and 2027-01-01 entries.
- Model and effort follow `difficulty` (`DIFFICULTY_MODELS`); the defaults above apply only when it is omitted.
- Eleven tools: get_agent_quotas, delegate_task, delegate_parallel, consult_advisor, configure_advisor, invoke_agy, invoke_codex, invoke_claude, get_job_status, get_job_result, cancel_job. delegate_* and consult_advisor default to async=true; poll get_job_result (wait_sec default 25, clamped to 50; task_index / refetch). Finished jobs are kept 7 days on disk in <logs dir>/jobs; running jobs die with the server. invoke_* default to synchronous.
- Build/test from mcp-server: npm install; npm run build; npm run lint; npm test (rebuilds dist, so never run two at once). From repo root: powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/run-all.ps1. PowerShell wrappers live only in skills/agent-delegation-tools/scripts; install.ps1 syncs the personal copies.
- Known open issues: reconnect hosts after rebuilding; desktop request timeouts require dispatch/poll; AGY /usage takes about 3-6 s; Codex sandbox ACL setup can fail for orphaned repo ownership; read-only nested MCP calls can require approval; a Claude CLI child whose last message answers a background-task notice loses its real report (seen once).167 alpha) even though `~/.codex/packages/standalone/releases/0.180.0-x86_64-pc-windows-msvc/bin` contains both `codex.exe` and `codex-code-mode-host.exe` (workaround: set `CODEX_CLI_PATH` to the standalone `codex.exe`, selection logic intentionally unchanged for now); Codex 0.180 warns that `-c model_reasoning_effort` is deprecated in favour of `--effort` (still works); Codex can exit 0 after reporting it could not write any file (two jobs in the history, cause unknown, not reproduced), so exit 0 never proves a change was made; if a dead server's PID is reused, its job shows as running under another owner. Only Codex workspace-write provides OS sandbox confinement; AGY/Claude write modes skip prompts.
- Older history (before 2026-11-26): [docs/handoff-archive.md](docs/handoff-archive.md). Read it only when a past decision matters. When this file grows past about ten dated entries, move the oldest there verbatim.

## 2027-01-01 Claude：依難度自動選模型與思考程度、AGY／Codex 同時數量自動增減（1.5.0）

- **使用者要求**：三家列出的模型（AGY neon／carbon／helium、Codex sol／terra／luna、Claude opus／sonnet／haiku）與思考程度全自動依難度分配，簡單任務不用強模型；AGY／Codex 同時數量不限 1 個；寫入各模型費率。
- **改動**：
  - `core/defaults.ts`：`DIFFICULTY_MODELS`（`easy`／`normal`／`hard`／`expert`）與 `MODEL_RATES`。`delegate_task`／`delegate_parallel` 新增 `difficulty`（後者可逐任務給陣列），在 `delegateTask` 內解析，換家後維持同級；工具 schema 標為必填讓模型每次判斷，伺服器仍接受省略（用 `DEFAULT_MODELS`）。`delegate.ps1 -Difficulty`、`parallel.ps1` 的 `difficulty` 欄位同步，`parity.Tests.ps1` 會比對。
  - `get_agent_quotas(slots_only=true)`：`recommendWorkerSlots` 依最緊的額度視窗算出同時數量（AGY／Codex 最多 6、Claude 最多 12）。主機剩 20% 以下停用，但另兩家也沒額度時保留 4 個，避免整個 Workflow 停工。
  - `ext()`：`MAX`＋即時 `slots` 取代固定 `SLOTS`；照使用比例分配；漏寫難度由 Haiku 判定；非額度／環境原因的失敗升一級重做。hook 另外擋下 `agent()` 都沒寫 `model` 的腳本。
- **發現**：官方把 Carbon 定位為最強，且自 2026-12-01 起由 $2／$10 調為 $4／$20，比 Neon（$3／$15）貴，所以 Carbon 放 `expert`、Neon 放 `hard`。顧問模式的 AGY 預設仍是 Neon `xhigh`，未更動。
- **驗證**：`npm test` 222/222、`tests/*.Tests.ps1` 10/10（最後一次 `ext()`／代理修正後只重跑 parity 與 install）。真實呼叫：AGY `easy`（Helium low）與 `hard`（Neon high）經 `delegate_task` 有回覆；Carbon high 只有直接呼叫 `agy` 有回覆，經 `delegate_task` 的那次超過 55 秒測試上限。Workflow 唯讀實測（本 session，仍是舊 MCP 伺服器）：Haiku 把讀版本號判為 `easy`、架構題判為 `expert`；AGY 剩 6–8%、Codex 0% 被拒後由 Claude 接手完成三個任務。
  - 第一次實測時，沒有額度工具的舊轉接代理直接編造「三家都是 0」，整個 Workflow 停工；現在查額度必須回 `ok=true` 才採用，三家都是 0 時仍保留 1 個名額。
  - **未驗證**：Codex 三個型號只確認帳號接受（額度用完，尚未看到回覆）；新版伺服器的 `slots_only` 經轉接代理在 Workflow 中實際調整數量，以及額度充足時 AGY／Codex 同時跑多個（只有替身測試）；失敗升級（只有替身測試）
- 既有 MCP 連線與已開啟的 Claude session 需重開才會載入新版。

## 2026-12-31 Claude：Workflow／Ultracode 三家自動分工與中斷接手（1.4.0）

- **原因**：檢查 `D:\D2-Survivors` 的對話紀錄，兩個主要 session 共 71 次 Workflow、454 份子代理紀錄，沒有任何一份呼叫過 AGY／Codex，使用者只能一直手動要求分工、提醒額度重置。Workflow 的 `agent()` 只能開 Claude。
- **使用者定調**：大量工作由 Claude 子代理並行做，但 AGY 與 Codex 有額度就不能閒著；三家都要用到；AGY／Codex 斷額度時保留成果，讓其他 AI 接手。
- **改動**：
  - `skills/agent-delegation-tools/claude/`：`external-worker.md`（Haiku 轉接代理）、`workflow-guide.md`（規則與 `ext()`，同時任務數 `SLOTS` 預設 codex 1／agy 1／claude 12，外部有空位先派）、`workflow-hook.mjs`（`SessionStart` 注入規則；`PreToolUse(Workflow)` 擋下只用一家的腳本，例外註解 `// single-provider: 原因`）。
  - `register.ts` 安裝代理與 hook（合併進 `~/.claude/settings.json`，先備份為 `.agent-delegation.bak`）；`install.ps1 -Uninstall -Mcp` 移除。
  - `delegate_task` 新增 `external_only`：不使用主機同供應商；沒有可用外部 CLI 時立即回 `75`。
  - `core/handoff.ts`：寫入模式中斷時產生交接內容（執行期間改過的檔案、commit、最後輸出、log 路徑），逐家累積，附給下一家或附在失敗結果的 `Hand-off for the next worker`。
  - Codex 提示超過 16,000 字改走 stdin；先前一律走命令列參數，超過 Windows 約 32K 上限會 `ENAMETOOLONG`。
- **發現**：
  - Workflow 會把使用者最新一則訊息附給每個子代理，並註明衝突時以它為準。轉接代理曾因此把「主題不同」當成衝突而不派工，`external-worker.md` 已寫明如何判斷。
  - session 開始時若 `~/.claude/agents` 不存在，該 session 不會立即載到新代理；hook 則即時生效。這種情況 `ext()` 會改由 Claude 接手。
  - 指派取決於完成順序，所以 `resumeFromRunId` 可能重跑部分已完成的任務。
- **驗證**：
  - 自動測試：`npm test` 213/213、`tests/*.Tests.ps1` 10/10。`total timeout budget spans across rounds`（0.9 秒預算）曾在機器忙碌時失敗一次，重跑通過。
  - 真實測試（全新 `claude -p` session，提示沒提 AGY／Codex）：5 個任務分給 AGY 1、Codex 1、Claude 3 並行，全部完成。
  - 真實測試（Codex 用「做一半就斷額度」的替身）：真的 AGY 保留半成品並完成；另一個 session 由真的 Claude Sonnet 接手完成。
- **未驗證**：真實額度在執行途中耗盡（只用替身模擬）；AGY 中斷後由真的 Codex 接手，以及兩家都斷的累積交接（只有替身測試）；Claude 5 小時額度偏低時調整 `SLOTS`、額度重置後用 CronCreate 接續（只寫在規則裡，靠模型遵守）。
- 既有 MCP 連線與已開啟的 Claude session 需重開才會載入新版。

## 2026-12-24 Antigravity（Gemini Helium）：完成合約、Codex 目標模式、自動續跑與 `incomplete` 終態（MCP 1.3.0）

- **AGY 額度用完被當成成功（同日修）**：實際發生三次——AGY 做到一半額度用完，只在最後一行印 `Individual quota reached…`，結束碼仍是 0，工作狀態顯示 `succeeded`。現在最後一行正好是這句就回報 Exit 10，換供應商接手並帶上已做的進度；報告中引用這句話不算。
- **執行檔選擇（同日補）**：桌面版在 `%LOCALAPPDATA%\OpenAI\Codex\bin` 留下 11 月的 `0.167.0-alpha`，舊搜尋順序一直選到它。改為優先用自動更新的 `~/.codex/packages/standalone/current/bin`（需有 `codex-code-mode-host.exe`），`codex.ps1`、`status.ps1` 同步；使用者要求後已刪除該舊元件。`~/.codex/plugins/.plugin-appserver` 另有一份 0.167，屬 Codex 外掛元件，未動。
- **真實 CLI 實測**：同一個「先做 a 就停」的目標，0.167 的 `codex exec` 一輪就結束，`exec resume` 後能接續並完成；0.180 會自己接續到目標完成。

- **原因與實機事實**（使用者實測，本次未重跑真實 CLI）：
  - 先前實測 6 筆 Codex 實作工作中有 3 筆在 90–190 秒或約 390 秒後以退出碼 `0` 主動結束且未完成；舊調度器誤報 `succeeded`。
  - Codex `0.167.0-alpha`：`goals` 為 stable/true，工具為 `create_goal`、`get_goal`、`update_goal`（需要持久執行緒，不能帶 `--ephemeral`）。
  - `codex exec` 即使目標仍為 active 仍會在單輪後以退出碼 `0` 結束，不會自動續跑；必須由調度器續接執行緒。
  - `codex exec resume <SESSION_ID> --skip-git-repo-check -m <model> -c 'model_reasoning_effort="low"' -c 'sandbox_mode="workspace-write"' -o <file> "<prompt>"` 會保留目標並完成剩餘工作、標記 complete。
  - `codex exec resume` 僅接受 `-c`、`--last`、`--all`、`--enable`/`--disable`、`-i`、`--strict-config`、`-m`、`--skip-git-repo-check`、`--ephemeral`、`--output-schema`、`--json`、`-o`（無 `--cd`、`--sandbox`、`--approve-for-me`、`--add-dir`、`--color`）；須靠行程 `cwd`（與第 1 輪相同的 ASCII junction）與 `-c sandbox_mode`。Session ID 位於 stderr header 的 `session id: <uuid>`。
- **改動**（MCP 版本 `1.2.0` → `1.3.0`，PowerShell `delegate.ps1` 未動，已明文標註僅 MCP Server 自動續跑）：
  - 完成合約與 `incomplete` 終態（`delegate-service.ts`、`core/types.ts`、`parallel-service.ts`、`job-registry.ts`、`job-store.ts`、`tools/execution.ts`、`tools/job-presenter.ts`、`tools/delegate.ts`、`core/logging.ts`）：
    - 寫入模式且 `taskType` 為 `implementation`／`scaffolding` 時附加完成合約，以 `parseCompletionStatus` 解析並移除最後一行 `DELEGATION_STATUS: complete|partial|blocked`（缺標記為 `unknown`）；`exitCode === 0` 且 `partial` 時自動以同一代理續跑（預設最多 3 次、`0–10`、`AGENT_DELEGATION_MAX_CONTINUATIONS` 可覆寫；`0` 停用續跑但保留合約／解析）。每輪寫獨立 log（`<runId>-r<N>-<agent>.log`，`RUN_LOG_NAME` 允許 `-r\d+`）並記於 `attempts`。`incomplete` 終態（退出碼 `0`）可跨重啟還原並結束輪詢。
  - Codex Goal Mode 與 `exec resume`（`core/types.ts`、`services/invokers/codex-invoker.ts`、`services/dispatcher/delegate-service.ts`、`tools/delegate.ts`）：
    - `codex_ephemeral` 改為三態（移除 `.default(true)`）：未設定＝寫入模式 `implementation`／`scaffolding` 的 Codex 任務預設啟用 Goal Mode（持久執行緒、無 `--ephemeral`、開頭加入 `create_goal`/`update_goal`/不可用時繼續的指示且不與 `DELEGATION_STATUS` 重複），其餘任務 ephemeral；`true`＝舊版 ephemeral 且無目標提示；`false`＝持久執行緒。`read-only`、`analysis`、`review` 與 `invoke_codex`（維持預設 `ephemeral=true` 與原始行為）不受影響。
    - `codex-invoker.ts` 新增 `parseCodexSessionId`、`isCodexResumePreWorkFailure`、`resumeSessionId`（只傳 `resume` 允許參數＋`-c sandbox_mode`＋行程 `cwd`）與由呼叫端持有生命週期的 `directoryResolution`（使 ASCII junction 跨越所有輪次存活，僅在 `delegateTask` 結束時清理）。
    - Codex Goal Mode 續跑改用 `codex exec resume <session-id>` 搭配簡短提示（檢查目標與工作樹、完成剩餘項目、驗證、`update_goal` complete、`DELEGATION_STATUS`）；缺狀態行時額外最多續跑 **1 次**（其他供應商維持 `unknown` 不重跑）。缺 session id 或 resume 做事前失敗（session not found / unsupported option）時該輪退回新執行 hand-off 提示；額度／認證／環境失敗沿用既有容錯切換（並帶部分進度上下文）。不自動刪除 Codex 歷史執行緒（已載明於 README）。
  - 測試隔離修正：`defaults.test.ts` 與 `quota-signals.test.ts` 已自行保存／重設 `AGENT_DELEGATION_DEPTH=0` 避免受父環境影響；`completion-continuation.test.ts`（`unknown`/`prose-only` 案例）與 `codex-environment.test.ts`（`fallback_agent none` 案例）補設 `codexEphemeral: true` 以維持非 Goal Mode 語意；`job-presenter.test.ts` 同步更新 `codex_ephemeral` 說明斷言。
  - 文件：`index.ts`（政策與工具描述）、`README.md`（含持久執行緒留在歷史紀錄提醒）、`docs/architecture.md`、`skills/agent-delegation-tools/SKILL.md`、`CLAUDE.md`（規則 10）；`mcp-server/package.json` 與 `hardening.test.ts` 升至 `1.3.0`。
- **驗證**（全數使用假 CLI，未執行任何真實 agy／codex／claude 子行程，未執行 commit／push／`install.ps1`）：
  - 新增 `mcp-server/src/tests/codex-goal-mode.test.ts`（10 項；實作前 7 項失敗、2 項通過，補上 prompt helper 測試後全數 `10/10` 通過），涵蓋三態 schema、無 `--ephemeral`、目標與合約無重複、非寫入／分析／審查／`codex_ephemeral=true` 不變、`partial` → `exec resume` 參數與 `cwd`、缺狀態行最多 1 次 resume、resume 做事前失敗與缺 session id 退回 fresh、resume 期間額度耗盡帶上下文 failover、非 ASCII junction 跨輪次保留且結束清理。
  - `mcp-server/src/tests/completion-continuation.test.ts`（12 項）：`12/12` 通過。
  - `mcp-server`：`npm run lint`（通過，0 錯誤）；`npm test`（`179` pass / `0` fail，37 suites；包含原本受 `AGENT_DELEGATION_DEPTH=1` 影響的 `defaults.test.ts` 與 `quota-signals.test.ts`）。
  - Repo 根目錄：`tests/run-all.ps1`（`10/10` pass，48.25s）；`validate.ps1`（`49` pass / `3` fail / `1` skip；3 項失敗皆因未執行 `install.ps1` 導致 3 份個人全域 `SKILL.md` SHA-256 與 repo 不同步）。
- **真實驗證**：以新版 `dist` 直接派工給 Codex 0.180（要求它先只做一個檔案就停），一輪內自己接續到三個檔案完成並回報 `complete`（52 秒）。未驗證：真實環境中 `partial` 後的 `exec resume` 輪次、AGY／Claude 的合約遵循率；既有 MCP 連線需重啟才會載入新版。

## 2026-12-24 Claude：執行 log 保留 14 天後自動清除

- `core/logging.ts` 的 `pruneRunLogs`：寫入新 log 時觸發（每個伺服器行程每小時最多一次），刪除最後修改時間滿 14 天的執行 log。只認 `<8 hex>[-task-N]-<agy|codex|claude>.log`，不進子資料夾，也不動其他檔案，因為 `AGENT_DELEGATION_LOG_DIR` 可能指向共用資料夾。
- 更正：先前估計的 log 用量約 208 MB 有誤，實際為 732 個檔案、約 113 MB，最舊為 2026-12-15，所以目前還沒有檔案會被刪。
- 驗證：`npm run lint`、`npm test`（157/157，真實 log 資料夾前後都是 732 個檔案）。在真實 log 的複本上模擬時間：今天刪 0 個，7 天後刪 58 個，21 天後其餘 674 個全刪，都符合預期。`tests/run-all.ps1`（10/10）、`validate.ps1`（52 pass／0 fail／1 skip）；`install.ps1 -All` 已同步 4 份技能副本。
- 既有 MCP 連線需重啟才會載入新版。

## 2026-12-23 Claude（調度）＋ Codex／AGY（實作）：依歷史對話紀錄改良工作輪詢與結果回傳

- **依據**：用本機腳本統計三家 CLI 的對話紀錄。實際使用幾乎都來自 Claude 主機（780 次呼叫），AGY 主機只有少量，Codex 主機沒有任何委派呼叫，所以結論主要反映 Claude 主機的用法。
- **發現的問題**：
  - 已完成工作的回應共 198 萬字元，真正的輸出約 47 萬；其餘是重複的 `attempts` 與 JSON 裡再包 JSON。161 次取回中有 45 次是 30 秒內重複取同一份。
  - 完成的結果只保留 1 小時。至少 3 批工作在 15 分鐘內就完成，但父代理 1 小時後才來拿，只能重做。
  - 執行中看不到任何進度，父代理改用 `sleep` 迴圈和偷看 log。
  - Codex 設定指向沒在跑的端點時會無限重連，一批工作卡了 18 分鐘才被人發現（Codex 0.180 仍可重現）。
  - `task`、`provider`、`wait_sec` 超過 50 等參數錯誤；其中 `provider` 會被默默忽略。
- **改動**（MCP 版本 1.2.0，PowerShell wrapper 未動）：
  - `tools/job-presenter.ts`：精簡 JSON、`delegate_parallel` 直接回傳 `tasks`、總長上限 32000（以序列化後長度計，大輸出均分並保留尾端）、`task_index` 取單一任務（執行中也可取已完成的）、30 秒內重複輪詢只回摘要（`refetch=true` 可重取）。
  - `services/jobs/job-store.ts`：工作寫入磁碟保留 7 天；伺服器中途消失時狀態為 `interrupted`，批次中已完成的任務仍可取回；其他伺服器行程的工作可查詢但不能取消。
  - 執行中回應加上 `elapsedSec`、`idleSec`、`lastLine`、`progress`、`queued`。
  - Codex 開始工作前，若第一次出現 `waiting for network` 滿 90 秒後又再出現一次，就終止並回傳 `79`，交給容錯切換。刻意不用計時器，避免網路恢復後模型安靜思考時被誤殺（`AGENT_DELEGATION_NETWORK_STALL_SEC`，`0` 停用）。成功的執行也常出現 `failed to connect to Responses WebSocket`，不可拿來判斷。
  - 寫入模式下前一個代理執行超過 20 秒才失敗時，接手者的提示會要求先檢查 `git status`／`git diff`。
  - 參數別名 `task`→`prompt`、`provider`→`agent`；公布的 schema 同步放寬，因為有些主機會先依 schema 擋下。
  - `codex_ephemeral=false`（`invoke_codex` 為 `ephemeral=false`）：Codex 目標工具需要持久執行緒。
  - `AGENT_DELEGATION_LOG_DIR` 可改 log 位置；測試改用暫存目錄，不再把假 log 寫進真實資料夾。
- **放棄的做法**：原本要在 Codex 提示加上「請用相對路徑，真實路徑在沙箱外」。在 C: 的非暫存 junction 以 Codex 0.180 實測，用真實絕對路徑也能寫入，因此移除。歷史上「退出碼 0 但沒寫入」的兩個工作原因仍未查明。
- 驗證：`npm run lint`、`npm test`（154/154，前後真實 log 資料夾檔案數不變）、`tests/run-all.ps1`（10/10）、`validate.ps1`（52 pass／0 fail／1 skip）。用新版 `dist` 實機測試：AGY＋Codex 真實批次完成後重啟伺服器仍取回同一 `job_id`；端點設為關閉的埠時回傳 `79`（時限設 15 秒）；強制結束伺服器後由另一個伺服器讀到 `interrupted`。`ephemeral=false` 時真實 Codex 的 `create_goal` 成功，預設時失敗；重放 161 筆歷史回應：1,976,397 → 458,591 字元（少 76.8%）；不含當時因過大被主機擋下的回應，且輸出已被舊版限制在每項 2 萬字元。
- 未驗證：真實額度耗盡時的交接提示與 90 秒預設時限只用假 CLI 或縮短時限測過。既有 MCP 連線需重啟才會載入新版。

## 2026-12-23 Claude（調度）＋ AGY／Codex（實作）：AGY 額度池依模型分開判斷

- **分池判斷**：AGY 的 Gemini 與 Claude／GPT 額度池互相獨立，健康度只取所用模型所屬池的最小值（MCP 的 `evaluateProviderHealth(report, agyModel)`、wrapper 的 `ConvertTo-QuotaHealth -AgyModel`）。無法辨識的模型或找不到對應視窗時，仍取全部視窗的最小值。不會自動換模型；所選模型的池耗盡時，照舊轉給其他供應商。
- **分池標記耗盡**：`markProviderDepleted('agy', model)` 只歸零該模型的池；沒有快取時不寫入，讓下次重新讀取。登入／設定錯誤仍套用到整個 AGY。
- **修正 `/usage` 解析**（MCP 與 `status.ps1`）：額度池未使用（100%）時重置時間是空的，舊規則會丟掉整行，導致該池消失；若因此沒有任何每週視窗，整個 AGY 會被判為不可用。現在保留該行，`resetsAt` 為 `null`。
- **修正 `-Model`／`-Effort` 外洩**（`delegate.ps1`）：`-BalanceQuota` 改派後，原本給主力的模型名會傳給新的 CLI（假 CLI 記錄到 AGY 收到 `--model gpt-6.1-sol`）。現在只套用於最初指定的後端。
- **測試穩定性**：`acp-client.test.ts` 的逾時測試時限由 0.3 秒改為 2 秒，避免比假 CLI 冷啟動還短而偶發失敗；斷言不變。
- 驗證：實機 `/usage` 四個視窗皆可讀取（Gemini 72%、Claude／GPT 100%），兩種模型得到各自的結果；`npm run lint`、`npm test`（132/132，連續 3 次）、`tests/run-all.ps1`（10/10）、`validate.ps1`（52 pass／0 fail／1 skip）。`install.ps1 -All` 已同步 4 份技能副本（重跑 `updated 0`）；未執行 `register.js`（schema 未變）。
- 未驗證：池真的耗盡時的轉移只用假 CLI 測過。既有 MCP 連線需重啟才會載入新版 `dist`。
- 注意：在 Git Bash 執行 `agy -p /usage` 會被改寫成檔案路徑並送出真正的提示，請用 PowerShell 或 `MSYS_NO_PATHCONV=1`。

## 2026-12-23 Claude（調度）＋ AGY／Codex（實作）：派工延遲、額度平衡與測試時間最佳化

- **MCP 惰性額度查詢**（`delegate-service.ts`）：派工前只讀主力 CLI 的額度，健康就立即執行；主力不健康時維持原本的三家排序。主力執行後以 `10`／`78`／`79` 失敗，且已排入的候選（含明確指定的 `fallbackAgent`）都用完，才讀其餘 CLI。主力沿用執行前的健康度來排序，否則快取已標成耗盡，會誤把主機自己的 `claude` 拉進候選。工具參數與 10 秒快取不變，只更新說明文字。
  - 本機實測（清空快取，各 3 次）：三家全查 5719／2992／2935 ms；只查 Codex 829／829／829 ms。AGY 的 `/usage` 時快時慢（約 3–6 秒），以 AGY 為主力的任務仍要付這段時間。
- **資源與 CPU**：`codex-quota.ts` 每次查詢會留下一個 15 秒計時器，已清除（`close` 事件刻意不呼叫 `cleanup()`，避免對已結束的 PID 啟動 PowerShell 終止程序）。ACP 串流不再對未完成的長行重複切割；移除多餘的 `Buffer.from` 複製。
- **PowerShell wrapper 修正**：
  - 8 處 `Join-Path $PSHOME 'powershell.exe'` 在 PowerShell 7 下不存在，導致 `delegate.ps1`／`parallel.ps1` 無法啟動子程序；改用與目前相同的引擎。
  - `delegate.ps1 -BalanceQuota` 原本循序查三家、每家 5 秒、總上限 7 秒；AGY 較慢時會逾時並默默停用額度平衡（實測 8.1 秒與 6.1 秒各一次）。改為三家並行、每家 15 秒、總上限 25 秒，單家失敗不影響其他家，逾時會終止整個程序樹。實測 4.1–4.4 秒。
  - 健康度由各額度視窗的最大值改為最小值，與 MCP 的 `evaluateProviderHealth` 一致；先前 5 小時剩 80%、每週剩 0% 會被當成可用。
- **測試**：`tests/run-all.ps1` 改為並行（`-ThrottleLimit` 預設 4，`1` 為循序），123 秒降至約 51 秒。新增惰性查詢、明確備援、ACP 分段、PowerShell 7 啟動與最小額度視窗的測試；惰性查詢的兩個測試已確認在舊路由上會失敗。
- **交接檔瘦身**：本檔由 72 KB 降至約 17 KB，2026-11-26 以前的條目原文移至 `docs/handoff-archive.md`，並重寫過時的 Current state。
- 驗證：`npm run lint`、`npm test`（126/126）、`tests/run-all.ps1`（10/10，`pwsh` 與 5.1 皆跑過）、`validate.ps1`（52 pass／0 fail／1 skip）。
- 技能同步：`install.ps1 -All` 已更新 4 份個人技能副本的 6 個腳本，重跑 `-DryRun` 確認 `updated 0`。未執行 `register.js`（schema 未變）。
- 後續：當時 AGY 尚未依模型區分額度池，已於下一則（2026-12-23 AGY 額度池）處理。
- 未驗證：沒有用真實模型跑完整派工或真實的額度耗盡轉移，只用假 CLI。短時間密集查詢 Claude 額度端點會得到 HTTP 429，該次會顯示為 `unavailable`。既有 MCP 連線需重啟才會載入新版 `dist`。

## 2026-12-22 Antigravity：檢查所有 AI 可呼叫模型並修正 AGY 1.6.1 顯示名稱正規化

- 依使用者要求重新盤點本機三大 CLI 最新可用模型：
  - **AGY（`1.6.1`，`agy models` 共 23 組模型／強度）**：模型 ID 清單與 2026-12-19 相同（`gemini-4-neon`、`gemini-4-carbon`、`gemini-helium`（預設 `low`）、`gemini-4-hydrogen`、`gemini-pro-orchestrator-neon`、`gemini-pro-orchestrator`、`claude-opus-5-5`、`claude-sonnet-5-5`），但顯示名稱移除 `4`（改為 `Gemini Neon`、`Gemini Carbon`、`Gemini Hydrogen`）。
    - 修正 `mcp-server/src/services/invokers/agy-invoker.ts` 與 `skills/agent-delegation-tools/scripts/agy.ps1` 的正規化規則，讓 `4` 為選填（保留舊別名 `Gemini 4 ...`／`gemini-4-...` 相容），確保 `Gemini Neon (High)`、`Gemini Carbon (Medium)`、`Gemini Hydrogen (XHigh)` 等新顯示名稱正確對應至 `gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`。
    - 補齊單元測試：`mcp-server/src/tests/defaults.test.ts` 與 `tests/agy-wrapper.Tests.ps1`。
  - **Codex（`codex-cli 0.179.0`，`~/.codex/models_cache.json` `fetched_at: 2026-12-21T21:00:08Z`）**：可見模型與 2026-12-19 相同（`gpt-6.3-astra`、`gpt-6.2-astra`、`gpt-6.2-sol`、`gpt-6.1-terra`、`gpt-6.1-sol`、`gpt-6-astra`、`gpt-6-sol`、`gpt-6-luna`、`gpt-5.6-luna`），預設維持 `gpt-6.1-terra`（`low`）、顧問維持 `gpt-6.3-astra`（`max`）。
  - **Claude Code（`2.1.352`）**：版本與預設（`claude-sonnet-5-5` `low`／顧問 `claude-opus-5-5` `max`）未變；實測 `claude -p "Reply OK" --model opus --effort low --max-turns 1` 仍回傳登入逾時（`Failed to authenticate: this login reached its time limit and cannot be renewed`），未做互動登入。
  - 更新 `README.md` 模型盤點日期與 AGY 顯示名稱說明。
- 驗證：
  - `mcp-server`：`npm.cmd run lint`、`npm.cmd run build`、`npm.cmd test`（121/121 通過）。
  - PowerShell：`tests/run-all.ps1`（10/10 通過）、`validate.ps1`（51 pass / 0 fail / 1 skip）。
  - 技能同步：`install.ps1` 已同步 `scripts\agy.ps1` 至 4 份個人技能副本（SHA-256 驗證通過）。未更動 MCP 工具 schema／預設值，既有 MCP 連線重啟後才會載入新版 `dist`。

## 2026-12-19 Antigravity：更新 AGY／Codex／Claude 模型、AGY 預設改為 Helium 並移除本機 AI

- 依使用者要求完成兩項變更：
  - **移除本機 AI（Ollama）後端**：
    - 刪除 `local-invoker.ts`、`local-tools.ts`、`tools/local.ts`、`tests/local.test.ts`、`tests/codex-local.test.ts`。
    - 移除 `defaults.ts` 的 `DEFAULT_LOCAL_MODEL`／`allowedLocalModels`／`codexLocalProfile`，以及 `codex-invoker.ts`、`delegate-service.ts`、`codex.ps1` 中的 `-p ollama` 邏輯。
    - 從 `index.ts`、`register.ts`、`tools/delegate.ts`、`tools/invokers.ts`、`mcp-jobs.test.ts`、`CLAUDE.md`、`README.md`、`SKILL.md` 移除 `invoke_local`／`list_local_models` 工具與說明（工具總數 13 → 11）。`registerAntigravitySchemas` 會自動清理舊有的 `invoke_local.json`／`list_local_models.json`。
  - **更新可用模型與預設值**：
    - **AGY（`agy models` 共 23 組模型／強度）**：新增 `gemini-helium`（`low`/`medium`/`high`/`xhigh`）正規化規則（`agy-invoker.ts`、`agy.ps1`），並依要求將 **AGY 預設模型改為 `gemini-helium`（effort `low`）**。其餘現行模型：`gemini-4-neon`（顧問預設 `xhigh`）、`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-pro-orchestrator-neon`、`gemini-pro-orchestrator`、`claude-opus-5-5`、`claude-sonnet-5-5`（舊別名規則保留相容）。
    - **Codex（`~/.codex/models_cache.json`）**：新增 `gpt-6.3-astra`（支援 `low`/`medium`/`high`/`xhigh`/`max`/`ultra`/`persistent`），將 **Codex 顧問預設模型更新為 `gpt-6.3-astra`（effort `max`）**，並在 `advisor-service.ts`、`tools/advisor.ts`、`tools/invokers.ts`、`advisor.ps1` 補齊 `persistent` 思考強度支援（AGY 端自動對應為 `max`）。執行預設維持 `gpt-6.1-terra`（`low`）。
    - **Claude Code（`2.1.352`）**：維持預設 `claude-sonnet-5-5`（`low`）、顧問 `claude-opus-5-5`（`max`）。
- 驗證：
  - 實機 CLI：`agy -p "Reply with HELIUM_OK" --mode plan --output-format text --print-timeout 30s --model gemini-helium --effort low` 回傳 `HELIUM_OK`（Exit 0）。Claude CLI 實測 `sonnet`/`opus` 皆回傳登入逾時（`Failed to authenticate: this login reached its time limit`），未做互動登入；Codex 未消耗額度實測 `gpt-6.3-astra`。
  - `mcp-server`：`npm.cmd run lint`、`npm.cmd run build`、`npm.cmd test`（121/121 通過）。
  - PowerShell：`tests/run-all.ps1`（10/10 通過）、`validate.ps1`（51 pass / 0 fail / 1 skip）。
  - 本機註冊與同步：`node .\mcp-server\dist\register.js` 更新 8 個客戶端目標並清除舊有 `invoke_local.json`／`list_local_models.json`；`install.ps1` 同步 4 份技能副本（SHA-256 驗證通過）。既有 MCP 連線需重連／重啟才會載入新 schema 與工具清單。

## 2026-12-02 Antigravity：更新所有可用模型（AGY Gemini 4 Carbon / Orchestrator Carbon & Argon、Codex ultra effort）

- 依本機最新 CLI 模型目錄全面盤點並更新所有可用模型與思考強度：
  - **AGY（`agy models` 共 20 組模型／強度）**：
    - 新增 `gemini-4-carbon`（支援 `low`/`medium`/`high`）正規化與別名支援（`agy-invoker.ts`、`agy.ps1`）。
    - 新增 `gemini-pro-orchestrator`（`Orchestrator (Carbon)`）並更新 `Orchestrator (Argon)` 對應至新版 ID `gemini-pro-orchestrator-argon`（保留舊別名 `gemini-pro-orchestrator-g1-pro` 相容映射）；兩者皆列為固定無 `--effort` 模型（實測帶 `--effort low` 遭 CLI 拒絕，無 `--effort` 皆回傳 Exit 0）。
    - 既有模型維持支援：`gemini-4-neon`（`low`/`medium`/`high`/`xhigh`，AGY 顧問預設）、`gemini-4-hydrogen`（`low`/`medium`/`high`/`xhigh`，AGY 預設）、`gemini-pro-orchestrator-neon`、`claude-opus-5-5`、`claude-sonnet-5-5`。
  - **Codex（`~/.codex/models_cache.json`）**：
    - 確認可見模型包含 `gpt-6.2-sol`、`gpt-6.2-astra`、`gpt-6.1-terra`、`gpt-6.1-sol`、`gpt-6-astra`、`gpt-6-sol`、`gpt-6-luna`、`gpt-5.6-sol`、`gpt-5.6-terra`、`gpt-5.6-luna`，且多數模型支援 `ultra` 思考強度；同步於 `invokeCodexSchema`、`advisor-service.ts`、`tools/advisor.ts`、`advisor.ps1` 補齊 `ultra` 支援（AGY 端自動對應為 `max` 以保留型別與 ACP 相容性）。預設模型維持 `gpt-6.1-terra` (`low`)、顧問維持 `gpt-6.2-astra` (`max`)。
  - **Claude Code（`2.1.332`）**：實測 `sonnet` 對應 `claude-sonnet-5-5`、`opus` 對應 `claude-opus-5-5`（Exit 0），維持不變。
  - **本機 Ollama**：查核當下服務未啟動，預設維持 `laguna-xs-2.1:latest`。
  - **文件、Schema 與測試同步**：更新 `tools/invokers.ts`、`tools/delegate.ts`、`tools/advisor.ts`、`README.md`、`skills/agent-delegation-tools/SKILL.md`、`mcp-server/src/tests/defaults.test.ts` 與 `tests/agy-wrapper.Tests.ps1`。
- 驗證：
  - 實機 CLI 驗證：`agy --model gemini-4-carbon --effort low` 回傳 `CARBON_OK`（Exit 0）；`agy --model gemini-pro-orchestrator` 回傳 `ORCH_CARBON_OK`（Exit 0，帶 `--effort` 回傳 Exit 1）；`agy --model gemini-pro-orchestrator-argon` 回傳 `ORCH_ARGON_OK`（Exit 0，帶 `--effort` 回傳 Exit 1）；`claude -p --model sonnet` / `--model opus` 皆回傳 `OK`（Exit 0）。
  - `mcp-server`：`npm.cmd run lint`、`npm.cmd run build`、`npm.cmd test`（140/140 通過）。
  - PowerShell：`tests/run-all.ps1`（10/10 通過）、`validate.ps1`（51 pass / 0 fail / 1 skip）。
  - 本機註冊與同步：`node .\mcp-server\dist\register.js` 更新 8 個客戶端目標；`install.ps1` 同步 4 份技能副本（SHA-256 驗證通過）。既有 MCP 連線需重連／重啟才會載入新 schema 與 build。

## 2026-11-28 Antigravity：支援 AGY Orchestrator 模式透過 MCP 呼叫 Codex 與 Claude

- 依使用者要求讓 Antigravity（AGY）的 Orchestrator 模式（Plan + Execute）能無縫透過 `agent-delegation` MCP 呼叫 Codex 與 Claude 模型：
  - **主機感知路由（`DELEGATION_HOST`）**：於 `mcp-server/src/core/defaults.ts` 新增 `getHostAgent`、`getExternalAgents`、`defaultAgentForTaskType`，並將 `isExternalAgent` 改為依主機動態判斷（預設維持 `claude` 以保留既有行為與測試相容性）。在 `DELEGATION_HOST=agy` 下，外部後端為 `codex`（`implementation`/`scaffolding`）與 `claude`（`review`/`analysis`），`delegate_task`、`delegate_parallel` 與 `consult_advisor` 皆優先路由至這兩者，不自動回呼 `agy`。同步更新 `delegate-service.ts` 與 `parallel-service.ts`。
  - **動態政策與工具描述**：`mcp-server/src/index.ts` 改為 `buildDelegationPolicy(hostAgent)`（加入 `main()` 執行保護以便匯入測試），在 `agy` 主機下附加第 11 條 **AGY Orchestrator Mode (Plan + Execute)** 指引（Plan 階段唯讀諮詢／分析、Execute 階段委派 Codex/Claude 實作與審查）；依主機動態調整 `invoke_agy`/`invoke_codex`/`invoke_claude` 工具描述，並更新 `tools/delegate.ts` 與 `tools/invokers.ts` schema 描述。
  - **主機註冊與 AGY 權限授權**：`mcp-server/src/register.ts` 為各主機註冊寫入 `DELEGATION_HOST`（AGY `mcp_config.json` 與 IDE `settings.json` 設 `agy`、Claude 設 `claude`、Codex `config.toml` `[mcp_servers.agent_delegation.env]` 設 `codex`），補齊 `registerAntigravitySchemas` 的 13 個工具 schema 與 `instructions.md`，並新增 `registerAntigravityPermissions` 自動將 `agent-delegation` 的 11 項工具加入 `~/.gemini/config/config.json` `userSettings.globalPermissionGrants.allow`（保留既有設定）。
  - **文件與技能同步**：更新 `skills/agent-delegation-tools/SKILL.md`、`CLAUDE.md`、`README.md`，補充 `DELEGATION_HOST` 與 AGY Orchestrator 模式說明。
- 驗證：
  - `mcp-server`：`npm.cmd run lint`、`npm.cmd run build`、`npm.cmd test`（140/140 通過，含新增 `host-orchestrator.test.ts` 與擴充的 `register.test.ts`，涵蓋 `DELEGATION_HOST=agy` 路由、Advisor 容錯切換、stdio MCP `instructions`/工具描述與權限合併）。
  - 本機註冊與同步：`node .\mcp-server\dist\register.js` 成功寫入 8 個客戶端目標；`install.ps1` 同步 4 份技能副本（SHA-256 驗證通過）；已確認 `~/.gemini/config/mcp_config.json` 含 `DELEGATION_HOST: "agy"`、`~/.gemini/config/config.json` 保留 `orchestratorModel`／`orchestratorExecutorModel` 並新增全部 11 項 `mcp(agent-delegation/...)` 授權。
  - PowerShell 測試：`tests/run-all.ps1`（10/10 通過）、`validate.ps1`（51 pass / 0 fail / 1 skip）。未以真實收費/額度端到端呼叫實機 Codex/Claude CLI（路由與 stdio MCP 皆以假 CLI 驗證）。既有 Antigravity 對話需重新載入／重連 `agent-delegation` MCP Server 才會套用 `DELEGATION_HOST=agy` 與新版工具指令。

## 2026-11-26 Antigravity：新增跨供應商顧問模式（Advisor Mode）

- 依使用者要求為 Claude、AGY、Codex 三大主機加入跨供應商「顧問模式」（便宜模型執行、遇難題時以唯讀模式諮詢各家可呼叫的最強模型，突破 Claude 內建顧問僅能呼叫自家模型的限制）：
  - 依本機實測與模型目錄確認各家可呼叫最強模型並定義 `ADVISOR_MODELS`（`mcp-server/src/core/defaults.ts`）：
    - `agy`：`gemini-4-neon`（effort `xhigh`，對應 `agy models` 的 `gemini-4-neon-xhigh`）
    - `codex`：`gpt-6.2-astra`（effort `max`，`~/.codex/models_cache.json` 最強模型且 API 支援 `max`）
    - `claude`：`claude-opus-5-5`（effort `max`，實測 `claude -p --model opus --effort max` Exit 0；`fable` 實測回傳 429 `model_requires_usage_credits` 需額外 credits 故未採用）
  - 新增 `mcp-server/src/services/dispatcher/advisor-service.ts`（工作階段顧問設定、唯讀諮詢提示詞包裝、跨供應商最強模型解析與配額容錯切換）與 `mcp-server/src/tools/advisor.ts`（`consult_advisor` 預設 `async=true`、`readOnlyHint=true`；`configure_advisor` 檢視／設定本對話顧問與重設）。
  - 註冊於 `mcp-server/src/index.ts`（含 `DELEGATION_POLICY` 第 10 條）與 `mcp-server/src/register.ts`，同步更新 Antigravity MCP schemas（`consult_advisor.json`、`configure_advisor.json`）。
  - 新增 PowerShell 前端 `skills/agent-delegation-tools/scripts/advisor.ps1`，並於 `tests/parity.Tests.ps1`、`validate.ps1`、`CLAUDE.md`、`skills/agent-delegation-tools/SKILL.md`、`README.md` 同步 parity 與說明。
- 驗證：`npm run lint`（`tsc --noEmit`）、`npm run build`、`npm test`（135/135 通過，含 `advisor.test.ts` 8 項測試，覆蓋三家最強模型、唯讀模式、跨家容錯切換與 stdio MCP 非同步諮詢）、`tests/run-all.ps1`（10/10 通過，含 `advisor-wrapper.Tests.ps1` 與 `parity.Tests.ps1`）、`validate.ps1`（51 pass / 0 fail / 1 skip）；`install.ps1` 已同步 4 份個人技能副本（SHA-256 驗證通過）。未以真實收費/額度端到端呼叫 `consult_advisor`（僅以假 CLI／ACP 驗證協定與參數，另單獨實測 `claude --model opus --effort max` Exit 0）。既有 MCP 連線需重連/重啟才會載入新工具。
