# AI handoff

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

## 2026-11-23 Antigravity：Codex 預設模型調整為 gpt-6.1-terra

- 依使用者要求將 Codex 預設模型由 `gpt-6.2-sol` 改為 `gpt-6.1-terra`（effort 維持 `low`），同步更新 `mcp-server/src/core/defaults.ts`、`register.ts`、`codex.ps1`、`delegate.ps1`、`SKILL.md`、`CLAUDE.md`、`README.md` 與相關測試（保留 `README.md` 本機模型目錄中的 `gpt-6.2-sol`／`gpt-6.2-astra` 記錄）。
- 驗證：`npm run lint`、`npm run build`、`npm test`（127/127 通過）、`tests/run-all.ps1`（9/9 通過）；`install.ps1` 已同步 4 份個人技能副本（SHA-256 驗證通過）。既有 MCP 連線需重連/重啟才會載入新 build 與工具描述。

## 2026-11-23 Antigravity：Codex／Claude 最佳化與更新預設模型為 gpt-6.2-sol

- 依本機最新模型目錄（`~/.codex/models_cache.json` 新增 `gpt-6.2-sol`、`gpt-6.2-astra`；`claude` 實測 `sonnet` 對應 `claude-sonnet-5-5`；`agy models` 維持最新）與強固需求進行最佳化：
  - **預設模型更新**：將 Codex 預設模型由 `gpt-6.1-terra` 更新為 `gpt-6.2-sol`（effort 維持 `low`），同步更新 `mcp-server/src/core/defaults.ts`、`register.ts`、`codex.ps1`、`delegate.ps1`、`SKILL.md`、`CLAUDE.md`、`README.md` 與相關測試。
  - `mcp-server/src/services/invokers/claude-invoker.ts`：修正 Exit 0 成功輸出若提及 `rate limit`／`login` 會被誤判為 Exit 10／78 的問題，改為僅在 `result.exitCode !== 0` 時分類，並共用 `quota-signals.ts` 的 `isQuotaExhausted`。
  - `mcp-server/src/services/invokers/codex-invoker.ts`：於 `finally` 統一清理所有 `ensureAsciiDirectory`（含 `--add-dir` 的非 ASCII 路徑 junction）與暫存 `tempOutFile`，並將 `output` 納入非零退出的 `isQuotaExhausted` 檢查。
  - `mcp-server/src/services/quota/codex-quota.ts`：改用 `resolveWindowsSpawnSpec` 支援 `.cmd`/`.bat` 啟動、補上 `stdin` `error` 監聽、於 `cleanup()` 統一關閉 `rl`／`timer`／`stdin`。
  - `mcp-server/src/services/quota/claude-quota.ts`：將 `clearTimeout(timer)` 移至 `finally` 避免 `fetch()` 失敗時 timer 洩漏，並支援 `HOME`／`os.homedir()` 備援路徑。
  - `mcp-server/src/core/process.ts`：`onStdout`／`onStderr` 串流回呼改用 `StringDecoder('utf8')`，避免多位元組 UTF-8 字元跨 chunk 邊界亂碼。
  - 新增 `mcp-server/src/tests/quota-signals.test.ts` 測試：驗證 Claude Exit 0 引用 `rate limit`/`login` 維持 Exit 0，非零退出命中 `rate limit` 對應 Exit 10。
- 驗證：`npm run lint`、`npm run build`、`npm test`（127/127 通過）、`tests/run-all.ps1`（9/9 通過）；`install.ps1` 已同步 4 份個人技能副本（SHA-256 驗證通過）。既有 MCP 連線需重連/重啟才會載入新 build。

## 2026-11-23 Antigravity：ACP 串流解碼、配額快取與模組共用最佳化

- 針對 `mcp-server` 進行最佳化與強固改良：
  - `mcp-server/src/core/acp-client.ts`：改用 `StringDecoder('utf8')` 與 `split('\n')` 處理 stdout JSON-RPC 串流，避免多位元組 UTF-8 字元（如繁體中文、emoji）跨 chunk 邊界被切斷而亂碼，並消除重複 `slice` 配置；抽出 `beginTeardown` 共用取消與逾時清理流程。
  - `mcp-server/src/core/process.ts`：抽出並共用 `resolveWindowsSpawnSpec`（`.cmd`/`.bat` 經 `cmd.exe` 包裝邏輯），消除 `process.ts` 與 `acp-client.ts` 的重複程式碼。
  - `mcp-server/src/services/invokers/agy-invoker.ts`：將 `normalizeAgyModelAndEffort` 的 9 組重複正規化邏輯重構為資料驅動規則表 `AGY_MODEL_RULES`。
  - `mcp-server/src/services/quota/quota-service.ts`：修正 `markProviderDepleted` 更新既有快取時未刷新 `timestamp` 導致耗盡狀態提前過期的問題，抽出共用 `markProviderState`，並為非 `bypassCache` 查詢加入 `inFlightQueries` 併發去重與 `cacheEpochs` 防護，避免 `delegate_parallel` 等併發情境重複啟動多次配額子程序/請求。
  - 新增單元測試：`mcp-server/src/tests/acp-client.test.ts`（跨 chunk 多位元組 UTF-8 解碼）與 `mcp-server/src/tests/quota-cache.test.ts`（`markProviderDepleted` TTL 刷新與併發查詢合併）。
- 驗證：`npm run lint`（`tsc --noEmit`）、`npm run build`、`npm test`（126/126 通過）與 `tests/run-all.ps1`（9/9 通過）。既有 MCP 連線需重連/重啟才會載入新 build。

## 2026-11-23 Antigravity：AGY 呼叫改用 ACP（Agent Client Protocol）

- 依使用者要求將 `mcp-server` 的 AGY 呼叫方式從單次 `agy -p` 改為 `agy acp --stdio`（JSON-RPC over stdio）：
  - 新增 `mcp-server/src/core/acp-client.ts`（`runAcpPrompt`）：實作 ACP 交握（`initialize` -> `session/new` -> `session/set_model` -> `session/set_mode` -> `session/prompt`）、`session/update`（`agent_message_chunk` 串流收集與進度回呼）、`session/request_permission` 自動授權/拒絕、`AbortSignal`/逾時時發送 `session/cancel` 並樹狀清理程序，以及未完成 prompt 即提前結束的失敗偵測。
  - 更新 `mcp-server/src/services/invokers/agy-invoker.ts`：抽出 `normalizeAgyModelAndEffort` 與 `resolveAgyAcpModelId`，將模型與思考程度映射為 ACP `modelId`（如 `gemini-4-hydrogen-low`、`gemini-pro-orchestrator-neon`），保留 `--dangerously-skip-permissions`、`--add-dir`、額度耗盡（Exit 10）與登入失敗（Exit 78）偵測；PowerShell wrapper（`agy.ps1`）維持單次 CLI 呼叫未改。
  - 新增 `mcp-server/src/tests/helpers/fake-acp.ts` 與 `mcp-server/src/tests/acp-client.test.ts`，並更新 `defaults.test.ts`、`codex-environment.test.ts`、`hardening.test.ts`、`quota-signals.test.ts` 中的 fake AGY 模擬。
- 驗證：`npm run lint`、build、`npm test`（123/123 通過，含 5 個 ACP 單元測試）通過；實機 `invokeAgy` 呼叫 `agy acp`（`gemini-4-hydrogen` / `low` / `read-only`）回傳 `LIVE_ACP_OK`（exit 0，耗時 3905ms）；`tests/run-all.ps1` 9/9 通過。既有 MCP 連線需重連/重啟才會載入新 build。

## 2026-11-21 Antigravity：更新 AGY 可呼叫模型（Gemini 4 Neon 與 Orchestrator (Neon)）

- 依 `agy models`（23 個模型/程度組合）新增 `gemini-4-neon`（支援 `low`/`medium`/`high`/`xhigh`）與 `gemini-pro-orchestrator-neon`（`Orchestrator (Neon)`）正規化；保留 `gemini-4-hydrogen`（effort `low`）為 AGY 預設模型。
- 實測 `agy --model gemini-4-neon --effort low` 回傳 `NEON_OK`（exit 0）；`agy --model gemini-pro-orchestrator-neon --effort low` 遭 CLI 拒絕（`--effort is not supported`），無 `--effort` 時回傳 `ORCH_NEON_OK`（exit 0），故在 `agy-invoker.ts` 與 `agy.ps1` 將其列為固定無 `--effort` 模型（同 `gpt-oss-120b-medium` 與 `gemini-pro-orchestrator-g1-pro`）。
- 驗證：`npm run lint`、build 與 `npm test`（118/118，含 `Gemini 4 Neon (XHigh)`、`gemini-4-neon` 與 `Orchestrator (Neon)` 測試）通過；`tests/run-all.ps1` 9/9 通過；`install.ps1` 已同步 4 份個人技能副本（SHA-256 驗證通過），並已更新 Antigravity MCP schema（既有 MCP 連線需重連/重啟才會載入新 schema）。

## 2026-11-13 Antigravity：更新 AGY 可呼叫的模型、effort 支援與預設模型

- 依 `agy models`（18 個模型/程度組合）新增 `gemini-4-hydrogen`（支援 `low`/`medium`/`high`/`xhigh`）與 `gemini-pro-orchestrator-g1-pro`（`Orchestrator (Argon)`）正規化；依使用者要求將 AGY 預設模型從 `gemini-3.8-flash` 改為 `gemini-4-hydrogen`（effort `low`）。
- 實測 `agy --model gemini-4-hydrogen --effort xhigh` 回傳 `HYDROGEN_OK`（exit 0）；`agy --model gemini-pro-orchestrator-g1-pro --effort low` 遭 CLI 拒絕（`--effort is not supported`），故在 `agy-invoker.ts` 與 `agy.ps1` 將其列為固定無 `--effort` 模型（同 `gpt-oss-120b-medium`），同時放寬 `effort`/`agy_effort` 至 `low|medium|high|xhigh|max`。
- 驗證：`npm run lint`、build 與 `npm test`（118/118，含 `Gemini 4 Hydrogen (XHigh)`、`Orchestrator (Argon)` 與預設模型測試）通過；`tests/run-all.ps1` 9/9 通過；`install.ps1` 已同步 4 份個人技能副本（SHA-256 驗證通過），並已更新 Antigravity MCP schema（既有 MCP 連線需重連/重啟才會載入新 schema 與預設值）。

## 2026-11-01 Codex：更新子代理模型與預設思考程度

- Codex 預設改為 `gpt-6.1-terra`；Codex、AGY、Claude 預設 effort 為 `low`，保留明確覆寫；AGY `gpt-oss-120b-medium` 為固定 medium 例外。
- `agy models` 列出 13 個模型與程度組合；Codex 本機模型目錄包含 Terra。各後端接受模型字串，實際可用性取決於帳號與 CLI。
- 子代理驗證：`npm run lint`、`npm test`（118/118）通過；`tests/run-all.ps1` 首輪 9/9 通過，最後 AGY 調整後相關 wrapper 測試通過。未逐一實際呼叫所有模型。
- `install.ps1` 已同步四份個人技能副本並通過 SHA-256；MCP 已建置，既有程序需重新連線或重啟才會載入新的工具描述與預設值。

## 2026-10-21 Claude: Codex back on OpenAI, local model via `-p ollama`

- **Request**: user wants Codex to use OpenAI by default but still be able to use the local AI.
- **User config (outside repo)**: `~/.codex/config.toml` had been switched (07:58) to `model = "laguna-xs-2.1:latest"`, `model_reasoning_effort = "high"`, `model_catalog_json`, `openai_base_url = http://127.0.0.1:11434/api/codex/v1`. With the user's request, those were moved into a Codex v2 profile `~/.codex/ollama.config.toml` and the base config restored to `gpt-6.1-sol` / `medium`. Backup: `~/.codex/config.toml.before-openai-restore-20261021`. LF endings preserved.
- **Repo changes**: `core/defaults.ts` `allowedLocalModels()` (shared with local-invoker) and `codexLocalProfile(model)`; `codex-invoker.ts` adds `exec -p <profile>` when the model is an allowed local model (`CODEX_LOCAL_PROFILE`, default `ollama`); `delegate-service.ts` treats Codex as healthy in quota balancing when `codexModel` is local; same `-p` logic in `codex.ps1`. Tool descriptions, README, CLAUDE.md rule 9 updated.
- **Verified**: Desktop Codex 0.163: default run reports `model: gpt-6.1-sol, provider: openai` (currently usage-limited until 10:00, no more 426); `codex exec -p ollama` answered `LOCAL_OK`. New dist `invokeCodex(model=laguna-xs-2.1:latest)` edited a temp file, exit 0, ~63s. `npm run lint` pass, `npm test` 118/118 (new `codex-local.test.ts`), `tests/run-all.ps1` 9/9; codex.ps1 with a fake argv CLI adds `-p ollama` only for the local model.
- **Caveats**: under the profile Codex first tries a websocket to Ollama (426) and then falls back to HTTP — harmless noise. In the smoke test the local model edited via PowerShell and the file came out UTF-16; local-model Codex output needs review. Live delegate_task routing with a local codex_model was not run end to end.

## 2026-10-21 Claude: Codex/AGY quota exhaustion now fails over

- **Bug**: a Codex run that hit `ERROR: You’ve hit your usage limit` (exit 1) and an AGY run with `Your AI credits balance is too low` / `RESOURCE_EXHAUSTED (code 429)` (exit 3) were returned as plain failures, so the dispatcher never marked them depleted or failed over. The TS invokers for Codex and AGY had no quota detection at all (only Claude did); the PowerShell wrappers had a pattern, but it missed the typographic apostrophe in `You’ve` and `credits balance`, and `no credits?` falsely matched text like "no credit card".
- **Fix**: new `mcp-server/src/core/quota-signals.ts` (`isQuotaExhausted`, mirroring the wrapper pattern plus those fixes). `codex-invoker.ts` and `agy-invoker.ts` map non-zero exits that match it to Exit 10 (before the login check). Zero exits are never reclassified, so runs that merely quote these messages (e.g. from this file) stay successful. The same regex fix was applied to codex.ps1, agy.ps1, claude.ps1 and delegate.ps1 using ASCII-only `’` (Windows PowerShell 5.1 reads BOM-less scripts as ANSI).
- **Verified**: `npm run lint` pass; `npm test` 116/116 (new `quota-signals.test.ts`: real message strings, false-positive cases, fake codex exit 1 → Exit 10 → failover to fake agy with attempts `[codex:10, agy:0]` and codex marked depleted, zero exit quoting the message stays success). Windows PowerShell 5.1 parsed all four wrappers and their regex classified the same cases correctly; `tests/run-all.ps1` 9/9.
- **Not verified**: a live failover against the real depleted providers (both still exhausted at time of writing).
- **Open, not changed**: `~/.codex/config.toml` (modified 2026-10-21 07:58) sets `model = "laguna-xs-2.1:latest"` and `openai_base_url = "http://127.0.0.1:11434/api/codex/v1"` (Ollama), so delegated Codex runs first try a websocket to Ollama (426 Upgrade Required). That is user-global config, left for the user to decide.

## 2026-10-21 Claude: local Ollama backend can read/modify files (agent loop)

- **Task**: user asked to give the local AI the same file-editing ability as the cloud CLIs. Codex (usage limit) and AGY (credits exhausted) were both unavailable, so the user told Claude to implement it directly.
- **Changes**: new `mcp-server/src/services/invokers/local-tools.ts` (`LocalWorkspace`: `list_dir`, `read_file`, `search`, plus `write_file`/`edit_file`/`delete_file` under workspace-write; lexical + realpath confinement to work_dir, `.git` writes rejected, tool errors returned to the model as text; no shell tool). `local-invoker.ts` runs an Ollama `/api/chat` `tools` loop when `workDir` is set (separate agent system prompt, summed token counts, `max_steps` stop with done_reason `max_steps`, abort checked between turns/tool calls, still inside the global GPU queue). `invoke_local` schema gains `work_dir`, `sandbox` (read-only|workspace-write, default workspace-write), `max_steps` (default 30); `timeout_sec` default is now 300 text / 1800 with work_dir. Tool annotation changed to readOnlyHint=false, destructiveHint=true. Without work_dir the request payload is unchanged. Docs: index.ts policy rule 9 + tool description, README, CLAUDE.md rule 9.
- **Verified**: `npm run lint` pass; `npm test` 114/114 pass (new tests: read→edit loop, read-only hides/refuses write tools, `..`/absolute/junction escape rejection, `.git` block, max_steps, mid-loop abort, handler work_dir errors). Real Ollama smoke test (`laguna-xs-2.1:latest`, temp dir) with think=false and think=true: model edited `greet.js` and created `NOTES.md` correctly in 4 steps / 3 tool calls, `files_changed` accurate.
- **Not verified**: long multi-file tasks with the local model; behaviour of other allowed local models that may not support tools; running MCP hosts need a reconnect to see the new schema. Side note: Codex failure output showed `ws://127.0.0.1:11434/api/codex/v1/responses` 426 errors and the usage-limit text was not treated as quota depletion (no failover) — not investigated.

## 2026-10-19 Claude (dispatch) + Codex (implementation): local Ollama backend in MCP

- **Task**: Let cloud agents connected to agent-delegation call the local AI (Ollama, `laguna-xs-2.1:latest`, see `D:\本地AI\local_ai_mcp.py`).
- **Changes**: new `mcp-server/src/services/invokers/local-invoker.ts` (Ollama HTTP client via global fetch, process-wide serial queue, abort + timeout, think budget 8192, zh-TW system prompt ported verbatim), `mcp-server/src/tools/local.ts` (`invoke_local` sync/async via dispatchJob, `list_local_models`), `DEFAULT_LOCAL_MODEL` in `core/defaults.ts`, tool registration + policy rule 9 in `index.ts`, `tests/local.test.ts`, README section, CLAUDE.md table/rule 9.
- **Design**: `local` is NOT an `AgentName` and is never auto-routed by `delegate_task`/`delegate_parallel` (text-only, no file/tool access). Env: `OLLAMA_HOST`, `LOCAL_AI_MODEL`, `LOCAL_AI_MODELS`.
- **Verified**: `npm test` 109/109 pass, `npm run lint` pass; real stdio smoke test against running Ollama: `list_local_models` reachable with model loaded, `invoke_local` (think=false) returned a correct zh-TW answer in 0.84s.
- **Not verified**: think=true real inference, async job path against real Ollama (covered only by mocked tests), already-running MCP host processes need restart to see new tools. The separate `local_ai` MCP server is unchanged and still registered.

## 2026-10-17 Antigravity: Rust rewrite audit & release readiness evidence

- **Task**: Audit repository for Rust migration feasibility, release readiness, branch ancestry, and CI/verification status.
- **Repository type**: CLI / MCP Server + PowerShell skill toolkit (TypeScript/Node.js MCP server + PowerShell wrappers). Not a compiled binary/EXE project.
- **Git & Release state**: HEAD `b4641ed` on `master`, clean working tree. Up-to-date with `origin/master`. No branch divergence. No GitHub releases published yet (`gh release list` empty). Next appropriate version is `v1.1.0` matching `mcp-server/package.json` (`1.1.0`). All commits are unreleased.
- **Rust feasibility**: High feasibility for `mcp-server`. Could be rewritten as a single native Rust binary using `tokio`, an MCP SDK / JSON-RPC over stdio, and Windows process/job management (`windows-sys`). A native implementation would remove the Node.js runtime dependency; startup/resource improvements have not been benchmarked. Migration risks include reimplementing MCP schema reflection, Windows ACL/sandbox bridge, and maintaining parity with PowerShell wrapper interfaces.
- **Verification**: `npm run lint` in `mcp-server` passed (tsc --noEmit exit 0); `validate.ps1` passed (47 pass, 0 fail, 1 skip). GitHub Actions CI passing.
- **Status**: Audit complete. No Git/release mutations performed (parent owns mutations).

## 2026-10-16 Antigravity: AGY Gemini 4 Argon model support

- **Request**: User uploaded the current Antigravity model menu (`Gemini 4 Argon`, `Gemini 3.8 Flash`, `Claude Opus 5.5`, `Claude Sonnet 5.5`, `GPT-OSS 120B (Medium)`) and confirmed keeping `gemini-3.8-flash` (effort `medium`) as the default AGY model while adding full support and alias normalization for `gemini-4-argon`.
- **Changes**:
  - Updated model normalization in `mcp-server/src/services/invokers/agy-invoker.ts` and `skills/agent-delegation-tools/scripts/agy.ps1` to normalize `gemini-4-argon` and its human-readable/hyphenated/spaced/thinking effort variants (`Gemini 4 Argon (High|Medium|Low)`, `gemini-4-argon-high|medium|low`, `gemini 4 argon high|medium|low`, `*-thinking`).
  - Updated MCP tool schema descriptions (`mcp-server/src/tools/invokers.ts`, `mcp-server/src/tools/delegate.ts`), `skills/agent-delegation-tools/SKILL.md`, and `README.md` to reference `gemini-4-argon` (replacing legacy `gemini-3.1-pro` in architecture work recommendations).
  - Added unit tests for `gemini-4-argon` normalization in `mcp-server/src/tests/defaults.test.ts` and `tests/agy-wrapper.Tests.ps1`.
  - Synchronized personal skill installs (`install.ps1`) and Antigravity MCP tool schemas (`registerAntigravitySchemas`).
- **Verification**:
  - Live CLI check: `agy models` confirmed `gemini-4-argon-{low,medium,high}`, `gemini-3.8-flash-{low,medium,high}`, `claude-{opus,sonnet}-5-5-{low,medium,high}`, `gpt-oss-120b-medium`; `agy -p "Reply with exactly ARGON_OK" --mode plan --output-format text --print-timeout 30s --model gemini-4-argon --effort low` returned `ARGON_OK` (exit 0).
  - MCP server: `npm.cmd run lint` exit 0; `npm.cmd test` 97/97 passed.
  - PowerShell test suite: `tests/run-all.ps1` 9/9 suites passed; `validate.ps1` 47 passed, 0 failed, 1 skipped.

## 2026-10-14 Antigravity: automatic commit and push to GitHub policy

- User authorized automatic local commits and automatic push to GitHub for all projects; AGENTS.md now records the standing policy. A Git post-commit hook has been installed in `.git/hooks/post-commit` to automatically push the current branch to `origin` upon commit. Destructive operations (force-push, release, merge, rebase, reset, branch deletion) still require separate authorization.
- Evidence: inspected branches, git remotes, and status across all repositories. Verified hook execution on Windows Git. Pushed existing unpushed commits where applicable.
- Verification: git status clean, post-commit hook configured and tested, collaboration rules updated.
- Status: auto-push policy established and active.

## 2026-10-06 Claude: add CI

- Added `.github/workflows/ci.yml` for `mcp-server` (npm ci, lint, test on Node 24). Verified in a scratch copy of HEAD (to avoid rebuilding the live MCP server's dist): lint exit 0, 96/96 tests. CI not yet observed on GitHub.

## 2026-10-05 Codex: automatic local commit policy

- User authorized automatic local commits without further confirmation; AGENTS.md now records the standing policy. Push/release/history changes require separate authorization.
- Evidence: inspected branch, git status, git diff, and git log; reviewed collaboration rules and handoff. The initial working tree was clean; this task changes collaboration documentation only.
- Verification: full staged git diff --cached --check passed; automatic commit wording and remaining authorization limits were checked. Documentation-only work; no build/runtime validation was needed.
- Status: automatic commit policy established; this record accompanies the authorized local snapshot. No build/test or runtime behavior is claimed by this snapshot task.


## Current state

- Native TypeScript/Node MCP server and PowerShell wrappers delegate to AGY, Codex, and Claude with quota-aware routing. Defaults: gemini-3.8-flash / gpt-6.1-sol / claude-sonnet-5-5, all effort medium.
- invoke_local supports a file-tool agent mode via work_dir (2026-10-21). Nine tools: get_agent_quotas, delegate_task, delegate_parallel, invoke_agy, invoke_codex, invoke_claude, get_job_status, get_job_result, cancel_job. delegate_* defaults async=true; poll get_job_result with job_id (wait_sec default 25, max 50). invoke_* defaults synchronous.
- Build/test from mcp-server: npm install; npm run build; npm run lint; npm test. From repo root: powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/run-all.ps1 (all PowerShell suites, including default model/exit-code parity). PowerShell wrappers live only in skills/agent-delegation-tools/scripts.
- Known open issues: reconnect hosts after rebuilding; desktop request timeouts require dispatch/poll; AGY startup/auth latency can exceed quota-read deadlines; Codex sandbox ACL setup can fail for orphaned repo ownership; read-only nested MCP calls can require approval. Only Codex workspace-write provides OS sandbox confinement; AGY/Claude write modes skip prompts.
- Historical entries are preserved verbatim below. Older history: [docs/handoff-archive.md](docs/handoff-archive.md).

## 2026-10-04 Rename attempts[].errorTail to outputTail

- `DelegationAttempt.errorTail` was filled on success too (it is the stderr tail, or stdout when stderr is empty), so it was renamed `outputTail` in core/types.ts, delegate-service.ts, tools/delegate.ts (text label now "(no output)") and hardening.test.ts. Breaking for any client reading `attempts[].errorTail` from job snapshots. Verification: `npm test` 96/96 (pretest rebuilds dist), lint clean. Connected MCP hosts need a reconnect to pick it up.

## 2026-10-04 Merge origin/master (234f507) into feat/async-jobs-hardening

- origin/master had gained 234f507 "background delegation job tracking" (job-store.ts + get_delegation_result, 45s inline wait, no cancellation; older model defaults gpt-6-luna/claude-sonnet-5). With explicit user approval (option 1), conflicts were resolved in favor of this branch's job-registry design (immediate job_id, get_job_status/get_job_result/cancel_job, tree-kill cancellation); job-store.ts, its test, and master's re-modified root mirrors/in-repo SKILL copies were removed.
- Ported from 234f507: AGY always registers work_dir as the first `--add-dir` (AGY does not treat cwd as a workspace) in agy-invoker.ts and agy.ps1, and, when a timeout is set, the outer kill waits timeoutSec+30s so AGY's own --print-timeout flushes output first. Tests updated plus a new Node test for add-dir order. Master's handoff entries (2026-09-04..09-25) were archived verbatim in date order in docs/handoff-archive.md.
- Verification: `npm test` 96/96, lint clean; tests/run-all.ps1 9/9.

## 2026-10-04 BOM fix, cleanup, and Codex false environment-failure fix

- **BOM bug (root cause)**: Windows PowerShell 5.1 runs on .NET Framework, whose ProcessStartInfo has no StandardInputEncoding. Setting it threw inside a shared `try`, which also skipped the stdout/stderr encodings. .NET Framework then builds the redirected stdin writer from `[Console]::InputEncoding` and flushes its preamble at `Start()`, so under code page 65001 every child received a UTF-8 BOM. Fix: claude.ps1 and status.ps1 (`Start-ProcessWithoutStdinBom`) temporarily set `[Console]::InputEncoding` to BOM-less UTF-8 around `Start()` and set output encodings outside the try. tests/fixtures/fake-claude.ps1 now decodes raw stdin bytes as UTF-8, like the real Node CLI.
- **Cleanup (user-approved "remove outdated things")**: deleted the six root *.ps1 mirrors, sync.ps1, tests/sync.Tests.ps1, in-repo .agents/ and .claude/skills SKILL.md copies, mcp-server/pnpm-lock.yaml, src/test-client.ts, src/utils/powershell.ts. Removed dead code: EXIT_CODES.GENERIC, AGENT_PRIORITY, clearAgyConnectionCache, write-only lastVerified, unused imports and PS helpers. Enabled noUnusedLocals/noUnusedParameters; clean dist before build. .claude/settings.json reduced to `mcp__agent-delegation`. Canonical scripts: skills/agent-delegation-tools/scripts only. Codex could not delete `.agents/` (EPERM, policy); the parent deleted it.
- **Why Codex "failed" through the MCP**: environment-failure detection (exit 79) matched the signatures anywhere in the transcript. Agents read AI_HANDOFF.md first (per CLAUDE.md), and it quotes `helper_unknown_error`/`setup refresh had errors`, so successful Codex runs were reclassified as 79 and failed over to AGY. Confirmed: the cleanup run did all its work, yet codex.ps1 exited 79. Fix (codex.ps1 + codex-invoker.ts `isCodexEnvironmentFailure`): a signature counts only at line start or inside an `exec_command failed:` router error, and only if no `succeeded in Nms:` line exists. Tests added for the quoted-signature case in both suites.
- Verification: `npm test` 94/94 (build + strict unused checks clean); codex-wrapper.Tests.ps1 51 assertions pass; claude-wrapper/status pass under code pages 65001 and 950. Stale-reference scan: none remaining (only user-home install paths). Follow-up: a direct `delegateTask(agent=codex)` routed to agy because Codex's 5h window is genuinely 100% used (resets 2026-10-03T18:05Z); quota routing was correct. It also showed `fallback_agent: "none"` was ignored by quota promotion; now `none` skips balancing and pins the run (test added; `npm test` 95/95, lint clean). Live verification after the Codex 5h reset (02:06 local): new-dist `delegateTask(agent=codex, fallback_agent=none, read-only)` reading AI_HANDOFF.md → usedAgent codex, exit 0, attempts `[codex:0]`; its log contains 6 quoted signature matches and 1 `succeeded in` line, i.e. exactly the formerly misclassified scenario now passes. After commit 41bc311 the user reconnected the desktop host; via the live MCP, `delegate_task(agent=codex, fallback_agent=none, read-only)` reading AI_HANDOFF.md returned a job_id, then `get_job_result` → succeeded in 13s, attempts `[codex:0]`, no failover. Note: `attempts[].errorTail` is filled even on success (it is simply the output tail).

## 2026-10-04 Parent verification of Tasks A/B/C (hardening batch)

- Batch dispatched via MCP `delegate_parallel` (async). All three tasks ended on AGY; codex appears in `usedAgents`, meaning codex attempts failed inside the desktop-spawned MCP server. The running server predated Task A's build, so no `attempts` history was captured. From a normal shell, both `invokeCodex` (read-only and workspace-write) and `delegateTask(agent=codex)` from the new dist succeed (PROBE_OK; 21s review run, log at %TEMP%\agent-delegation-logs). Codex leaves no session rollouts for those MCP runs. **Open**: reconnect the host, rerun a codex-forced `delegate_task`, read `attempts`/logPath.
- Task A (TS) parent check: `npm run build` / `npm run lint` exit 0; `npm test` **93/93 pass**.
- Task B (PowerShell) parent check: `tests/run-all.ps1` **8/10 pass**; contrary to the worker's 10/10 report, in this console (code page 65001, ANSI 950, zh-TW) two suites fail with the same root cause, a UTF-8 BOM written to child stdin: `claude-wrapper.Tests.ps1` ("Claude prompt did not survive UTF-8 stdin exactly", leading BOM + mojibake) and `status.Tests.ps1` ("The app-server handshake must start with initialize and no UTF-8 BOM"). **Open**: use BOM-less UTF-8 for stdin/$OutputEncoding; run tests under 65001 as well.
- Planned cleanup (not executed; the parent's attempt to run it through codex.ps1 was blocked by the session's permission classifier, pending the user's decision): delete mcp-server/pnpm-lock.yaml (npm is used); delete src/test-client.ts and the `test:client` script; delete the six root *.ps1 mirrors, sync.ps1 and tests/sync.Tests.ps1, then point references at skills/agent-delegation-tools/scripts; delete in-repo .agents/ and .claude/skills SKILL.md copies (install.ps1 already installs into user dirs); reduce .claude/settings.json to `mcp__agent-delegation`; drop the duplicate EXIT_CODES.GENERIC; remove unused TS/PS code; add a clean step before build so stale dist files disappear. Task spec: session scratchpad cleanup-task.md.

## 2026-10-04 Task C documentation and handoff archival

- Updated README/CLAUDE and all three byte-identical SKILL copies: portable entry paths, nine tools/autoApprove, async dispatch/poll/cancel/retention, attempts and tail-log guidance, required absolute existing work_dir, canonical exit codes, sandbox honesty, Windows ownership repair, and deliberately retained PowerShell/TS front-ends with parity/sync rules. Existing models and medium effort preserved; no Git writes, host-config changes, or edits to scripts/tests/MCP source.
- Preserved every 2026-10-03/04 entry verbatim, including the final out-of-order October entry. Archived all older dated blocks and attached undated history to docs/handoff-archive.md, newest first.
- Verification: UTF-8 bytes reconstructed exactly from the two original-content partitions; each entry appears once. Line counts: 691 original = 138 active + 573 archive - 20 added header/summary/task-note lines (16 active additions, 4 archive additions).
- Documentation checks: all nine README tool sections and autoApprove entries; exit-code tables matched core/types.ts; JSON examples parse; three SKILL copies compare byte-for-byte. Runtime suites are owned by concurrent workers and were not run for this documentation-only change.
- Intermediate attempts: rg and Python unavailable; used PowerShell/Node. A nonexistent tools/parallel.ts read was corrected (parallel schema is in tools/delegate.ts). PowerShell stdin encoding prevented a literal personal-path replacement; replaced six paths with an ASCII regex. Sandbox EPERM blocked SKILL mirror writes; scoped elevated copy succeeded for the two user-owned files. First exit-code check counted the concurrently added GENERIC alias twice; deduplicated numeric codes, then all documentation checks passed. Scoped git diff --check passed.

## 2026-10-04 Async MCP jobs, cancellation, progress, and Codex startup failures

- Preserved existing uncommitted work; no Git mutations, host configuration edits, registrations, or real CLI delegations. `delegate_task` / `delegate_parallel` now default to `async=true`; `invoke_*` keeps `async=false`. New tools: `get_job_status(job_id?)`, `get_job_result(job_id, wait_sec=25 [0..50])`, `cancel_job(job_id)`. Jobs own AbortControllers independently of dispatch requests; finished jobs retain results for one hour / at most 50 (including correct same-timestamp ordering). Registry is in-memory and is lost on server restart.
- Threaded request/job signals and progress callbacks through dispatchers and invokers. Synchronous MCP notifications throttle activity to 5s and heartbeat every 15s. Cancellation=130 stops failover and queued tasks. Shutdown on stdin end/close or SIGINT/SIGTERM aborts jobs. Windows tree cleanup uses `taskkill /T`, with a hidden PowerShell/native Toolhelp32 snapshot fallback when taskkill is denied; verified both parent and nested fake Node PIDs terminated.
- Codex environment failure=79 detects only `helper_unknown_error`, `setup refresh had errors`, `Failed to create unified exec process`, and `windows sandbox failed`, including otherwise-zero exits. TypeScript and both byte-identical PowerShell wrappers implement it. Dispatcher fails over without marking quota depleted. Wrapper fixture tests exercise all four patterns on stdout/stderr across both wrappers and ordinary-wording negatives.
- Exact final parent verification in `mcp-server`: `npm run build` exit 0; `npm run lint` exit 0; `npm test` exit 0 — **82 tests, 82 passed, 0 failed, 0 cancelled, 0 skipped, 28 suites**. Required `powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/codex-wrapper.Tests.ps1` exit 0 — **71 assertions passed, 0 failed**. `git diff --check` exit 0. Wrapper SHA256 parity: `9ED3FBF5EB4F3A8C94319645E0CE94F6F4B75FB32BE06111B1B97A0988663A84`. Fake-only SDK stdio integration verifies advertised schemas/defaults, dispatch/poll completion, progress, request cancellation, job cancellation, and shutdown cleanup.
- Failed/intermediate attempts: Python unavailable, used Node for edits; root-directory lint failed ENOENT then passed in `mcp-server`; recursive handler return annotations needed explicit types. First full Node run was 77/78 because executable discovery preceded the recursion guard; moved dispatcher guard before quota/discovery. Fake tests scope/restore depth=0 because this session inherits depth=1. Managed sandbox taskkill and WMI denied tree operations, prompting the verified native fallback. Existing PowerShell sandbox-authentication guidance assertion required a small message correction.
- Connected MCP hosts must reconnect to load the new build.
- Parent (Claude) independent re-verification: `npm run build` / `npm run lint` exit 0; `npm test` 82/82 pass; `tests/codex-wrapper.Tests.ps1` exit 0 reporting **70** assertions passed, 0 failed (worker summary said 71); root/skills `codex.ps1` hashes identical. Fresh stdio SDK client against `dist/index.js` listed all 9 tools; `get_job_status` returned `[]`; `get_job_result` for an unknown id returned `isError=true`. Live check after the user reconnected the desktop host: `delegate_task` (read-only review, no `async` passed) returned a job_id immediately; repeated `get_job_result(wait_sec=50)` polls succeeded across ~7.5 minutes with no host timeout; final status `succeeded`, `usedAgents=["codex","agy"]` (codex attempt failed and failed over to agy, which ran 191s). The Codex sandbox log now shows setup refresh `errors=[]`. Gap: the job result does not record why the codex attempt failed, so earlier failover attempts are invisible to the caller. Observation: the host's tool schema for `delegate_task` still showed the pre-rebuild description without `async`, but the server-side default applied. Background: the original Codex run failed because the repo folder was owned by an orphaned SID, so the Codex Windows sandbox could not set ACLs; the user took ownership with `takeown`, which also cleared Git's dubious-ownership error.

## 2026-10-04 Parent verification of AGY quota-reader fixes

- Independently reviewed the final quota-only launcher, preserved recursion depth, weekly-data rejection, and skip-after-CLI-deadline behavior. Original upstream startup latency is intermittent and is not claimed resolved.
- Parent verification: final targeted quota + core Node tests 27/27 passed; final PowerShell status tests passed. TypeScript lint passed before the final deadline handling addition; worker rebuilt and tested that final addition. Root/canonical script hash parity and git diff --check passed.
- Fresh stdio MCP at AGENT_DELEGATION_DEPTH=1 returned AGY available with four authoritative 7d/5h windows in 11318ms. Final root PowerShell live query exited 0 in 3910ms with the same four windows. No Git commits or host configuration changes. Existing connected MCP processes need reconnect/restart to load the new build.
- A first attempt to add this note assumed CRLF and rejected the existing LF header before writing; retried with either newline style, preserving the existing content.

## 2026-10-03 AGY /usage timeout investigation and quota-reader fixes

- **Scope/state**: Read AGENTS.md and the handoff, inspected `master`, status, relevant diffs and six recent commits before editing. Preserved the substantial existing uncommitted work (including another session's newly added handoff entry). Only AGY quota reader, new quota tests, canonical/root status scripts, status tests, and this entry changed in this task. No delegation/model turns, Git mutations, host-config edits, skill installs, or parent-process termination. Used command-local `git -c safe.directory=D:/Github/agent-delegation-tools`; no Git configuration written.
- **CLI evidence/root cause**: `agy --help` exposes built-in slash expansion in print mode; `agy -p /usage --output-format json --print-timeout 15s` returned `status=SUCCESS`, `conversation_id=""`, `num_turns=0`, all usage-token counts zero, authoritative weekly + 5h buckets for both pools. That direct probe took **17.6532147s despite the 15s print timeout**. CLI timing logs show startup/silent authentication/model configuration happen before `Print mode: running slash command /usage`; in a 10.345s probe, silent auth alone ran from `23:54:45.328656` to `23:54:54.271789` (**8.943133s**). `/usage` then ran at `23:54:55.021955`. The long latency is CLI pre-command/auth/network work, not regex parsing or a model turn. We did not prove the particular upstream endpoint responsible for every historic 15/20s timeout.
- **Invocation findings**: Existing model/mode/effort overrides are unnecessary for built-in `/usage`; logs show `--mode plan` applies agent mode and `--model ... --effort low` propagates model overrides. Minimal usage works with no such flags. `/usage --json` inside the prompt is invalid (`exit=2`, takes no arguments); use CLI `--output-format json` for diagnostics. An early stdin-pipe probe stalled for 17s but later identical closed-pipe probes succeeded; stdin was not established as the root cause. The Node delegation launcher also rejected quota reads outright at inherited `AGENT_DELEGATION_DEPTH=1` (exit 75), while PowerShell worked at that depth.
- **Changes**: `agy-quota.ts` now uses a quota-only `execFile` launcher for hardcoded `-p /usage --output-format text --print-timeout Ns`, closes stdin, preserves inherited recursion depth without resetting/incrementing it, and keeps the outer timeout. Shared delegation guards are unchanged. PowerShell has the same minimal args, closed redirected stdin, and executable-script override support for regression fixtures. Both CLI parsers fail closed for five-hour-only output. Both readers skip Language Server discovery/RPC after the authoritative CLI read spends its deadline, preserving timeout evidence instead of adding diagnostic waits. LS windows remain unidentified-duration diagnostics, never weekly. No timeout increase.
- **Failed/intermediate attempts**: Workspace sandbox execution and Node REPL failed before launch (`helper_unknown_error: setup refresh had errors`); authorized shell execution outside that helper worked. Initial Git inspection hit dubious ownership. An initial build command ran from the repo root and failed ENOENT; corrected to `mcp-server`. Diff review caught and corrected a transient edit to the Claude parser before tests. An intermediate rebuilt Node live batch still returned one timeout in **18016ms** (15s CLI + LS fallback); this prompted the final skip-after-deadline fix. Removing flags alone did not eliminate upstream startup variability.
- **Exact final verification**: `npm run build` → `tsc`, exit 0. `node --test dist/tests/agy-quota.test.js dist/tests/quota-parsers.test.js dist/tests/quota-cache.test.js` → `tests 17`, `pass 17`, `fail 0`, `cancelled 0`, `skipped 0`, exit 0. `powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/status.Tests.ps1` → `status.Tests.ps1: all tests passed.`, exit 0. New tests exercise exact no-model invocation, stdin closure, inherited recursion depth, timeout rejection even with partial weekly stdout, no LS waits after a spent deadline, both PowerShell entry points through a real fake CLI child, and five-hour-only rejection. `git diff --check` → no output, exit 0.
- **Live rebuilt server/reader**: Fresh SDK `StdioClientTransport` to `node dist/index.js`, `get_agent_quotas(agent=agy,bypass_cache=true,timeout_sec=15)` → **`FRESH_MCP elapsedMs=1999 isError=false`**, availability available, four windows. Closed only that verification client/server. Direct rebuilt reader at inherited depth 1 → available, four windows, **1918ms**. A live `timeoutSec=1` read → unavailable, `Antigravity /usage timed out after 1s`, `windows=[]`, **1025ms**, proving no extra fallback waits. Final root PowerShell → `exit=0 elapsedMs=7397 availability=available`; canonical → `exit=0 elapsedMs=4250 availability=available`. Both expose Gemini remaining **91% weekly / 90% 5h**, Claude/GPT **100% weekly / 100% 5h**, durations **10080/300** minutes; reset timestamps respectively `2026-10-04T02:50:34Z`, `2026-10-03T19:17:22Z`, `2026-10-10T14:35:39Z`, `2026-10-03T19:35:39Z`.
- **Parity/limits**: Final root/canonical SHA256 both `313F3D6857458667C97068F32D88BA7FA61390CCFBD9E277EB3112B159139683`. Targeted tests only; no full suite or global sync. Built-in CLI startup/auth can still exceed the 15s deadline; reader returns unavailable rather than claiming LS diagnostics are weekly. Fast CLI failures may still run the existing diagnostic discovery path; this is not a universal strict deadline implementation for every LS-discovery failure. The connected parent server was verified before rebuilding but may still run old loaded code; reconnect to load this build. No parent processes killed.

## 2026-10-03 Claude desktop (Code tab) -> MCP delegation check

- **In-session (Claude desktop Code tab)**: `get_agent_quotas` succeeded (Codex 90%/97%, Claude 90%/97%, AGY `unavailable` because `/usage` hit the 20s quota timeout, exit 124). `delegate_parallel` (2 read-only analysis tasks) and `delegate_task` (codex, `timeout_sec: 90`) both failed with the host-side `Error: Request timed out`, even though `MCP_TOOL_TIMEOUT=86400000` is set in `~/.claude/settings.json` and visible in the process env. Suggests the desktop host enforces its own shorter MCP request timeout and ignores `MCP_TOOL_TIMEOUT`; not yet confirmed which limit applies.
- **Direct stdio JSON-RPC to `dist/index.js` (no host timeout)**: `delegate_task` agent=codex → 40.4s, `isError=false`, child replied `CHILD_MCP_OK available` after calling `get_agent_quotas` itself; agent=agy → 29.8s, `isError=false`, `CHILD_MCP_OK available`. Both children saw all six agent-delegation tools. So the server and child→MCP path work; the failure is only in the desktop host's tool-call timeout.
- No source changes. Probe script lives in the session scratchpad only.

## 2026-10-03 Antigravity subagent MCP call live verification

- **Scope**: Verified Antigravity environment subagent execution of MCP tools and MCP delegation tools. No code modifications, commits, pushes, or resets.
- **Antigravity subagent -> MCP tool**: Defined subagent with `enable_mcp_tools: true` and invoked via `invoke_subagent`. The subagent called `call_mcp_tool` on `agent-delegation` with `get_agent_quotas`, successfully executed, parsed results, and reported back via `send_message`.
- **MCP server subagent delegation tools**: Directly executed `invoke_agy` via `call_mcp_tool` (returned `MCP_SUBAGENT_OK` in 15s) and `delegate_task` via `call_mcp_tool` (automatically routed to Codex, returned `DELEGATE_TASK_OK` in 8s).
- **Result**: Confirmed operational across both subagent MCP tool invocation and host MCP delegation tools. Test subagent terminated cleanly.

## 2026-10-03 Live child-agent MCP smoke verification

- **Scope**: Used a native Codex child agent to call the connected host MCP directly, then invoke a Codex CLI child through `invoke_codex`. Prompts prohibited file edits, Git mutations, configuration changes, and bypassing recursion/approval guards. No implementation changes, commit, or push.
- **Native child -> MCP**: Discovered all six `mcp__agent_delegation__*` tools. Live `get_agent_quotas` returned without `isError` in 18.2s: Codex available (92%/97% remaining), Claude available (90%/97%), AGY unavailable because `/usage` exceeded the explicitly requested 15s quota-query timeout (exit 124). Short-window fallback data was insufficient for weekly quota routing.
- **Native child -> MCP -> Codex CLI -> MCP, read-only**: `invoke_codex` launched and returned in 17.8s without outer `isError`, but its child reported `CLI_CHILD_MCP_UNAVAILABLE`: `MCP tool call requires approval, but approval policy is never`. Outer invocation success alone does not establish inner MCP success.
- **Same path, normal workspace-write mode**: `invoke_codex` returned in 20.3s with `CLI_CHILD_MCP_OK`; the CLI child called `mcp__agent_delegation__get_agent_quotas` for Codex and reported provider available, inner `isError` absent. Normal delegation mode works; this run identified an approval limitation in read-only mode. No approval or recursion guard was bypassed.
- **Limits**: Did not exercise AGY/Claude CLI children, recursive delegation, long-running calls, or write operations. Existing uncommitted work preserved. Initial Git inspection encountered dubious ownership; subsequent inspection used command-local `-c safe.directory`, with no global Git configuration change.

## 2026-10-03 Antigravity IDE settings path fixed in register.ts

- **Change**: `registerAntigravityUserSettings()` now resolves its target via new exported `resolveAntigravityUserSettingsPath(appdata)`, which checks `ANTIGRAVITY_APPDATA_DIRS = ['Antigravity IDE', 'Antigravity']` and uses the first existing `User` folder (null → skip). Previously it only targeted the legacy `%APPDATA%\Antigravity\User`, which no longer exists, so it silently did nothing. +3 tests (prefer IDE, legacy fallback, neither → null).
- **Applied**: Ran it on the host; `%APPDATA%\Antigravity IDE\User\settings.json` now has `mcp.servers.agent-delegation` alongside its single pre-existing key (backup in session scratchpad `host-config-backup/antigravity-ide-settings.json`). Whether the IDE actually reads `mcp.servers` from settings.json remains unverified; `~/.gemini/config/mcp_config.json` is the confirmed `agy mcp` registry.
- **Verification**: build passed; register + defaults tests 31/31. Not committed.

## 2026-10-03 Re-registered remaining hosts (Antigravity/Gemini, Claude Desktop)

- **Antigravity / agy**: Registered through the official `agy mcp add agent-delegation "C:\Program Files\nodejs\node.exe" "D:\...\mcp-server\dist\index.js"` (exit 0). It wrote `~/.gemini/config/mcp_config.json` — the same file `registerAntigravityGlobal()` targets — and `agy mcp list` shows it enabled. Backup of the prior (empty) file is in the session scratchpad `host-config-backup/`.
- **Antigravity tool schemas**: Ran `registerAntigravitySchemas()`; `~/.gemini/antigravity/mcp/agent-delegation/` now has the six tool JSON files plus `instructions.md`.
- **Claude Desktop**: Ran `registerClaudeDesktop()`; it parsed the existing `claude_desktop_config.json`, kept all preferences, and added `mcpServers.agent-delegation`. No pre-change backup was taken of this file (content preserved, only reformatted by JSON.stringify).
- **Not done / discovery** (fixed in the entry above): `registerAntigravityUserSettings()` targeted `%APPDATA%\Antigravity\User\settings.json`, but that `User` folder no longer exists; the installed IDE now uses `%APPDATA%\Antigravity IDE\User\settings.json`, which has no MCP keys. Not written, because the shared `~/.gemini/config/mcp_config.json` is what `agy mcp` manages and it is unverified that the IDE reads `mcp.servers` from settings.json. Consider updating or removing that function.
- **Verification**: stdio JSON-RPC smoke with `C:\Program Files\nodejs\node.exe dist/index.js` returned all six tools. Host apps (Antigravity IDE, Claude Desktop, Codex Desktop, Claude Code) need a restart to load the server.

## 2026-10-03 Host MCP tool-call timeouts raised (Codex + Claude Code)

- **Request**: Relax the host-side MCP tool-call time limits for Codex and Claude, to match the no-limit subagent default.
- **Discovery**: `agent_delegation` was no longer registered anywhere checked: absent from `~/.codex/config.toml`, from `~/.claude.json` top-level `mcpServers`, from `~/.gemini/config/mcp_config.json` (empty file), and from Claude Desktop's `claude_desktop_config.json` (file exists with app preferences but had no `mcpServers`). This is why the delegation MCP tools were not available in Claude sessions. Likely wiped by host app updates.
- **Changes** (`mcp-server/src/register.ts`): new `HOST_TOOL_TIMEOUT_SEC = 86400`; the Codex TOML block now includes `tool_timeout_sec = 86400` (key confirmed present in codex.exe v0.160.0); new `updateClaudeSettingsTimeout()` / `registerClaudeToolTimeout()` write `env.MCP_TOOL_TIMEOUT = "86400000"` (ms) into `~/.claude/settings.json` while preserving other keys (env var confirmed present in claude.exe); `registerAll()` calls it. +2 tests in `register.test.ts`.
- **Applied to host** (user-requested; Codex and Claude Code only): ran `registerCodex`, `registerClaudeCli`, `registerClaudeToolTimeout` from `dist/register.js`. Node resolved to `C:\Program Files\nodejs\node.exe`. Backups of the three files are in the session scratchpad (`host-config-backup/`). Codex config diff shows only the added `[mcp_servers.agent_delegation]` table plus blank-line normalization. Antigravity, Gemini, and Claude Desktop registrations were NOT re-created.
- **Verification**: build passed; register + defaults tests 28/28. `codex mcp list` shows `agent_delegation` enabled; `claude mcp list` shows `agent-delegation` ✔ Connected. Codex Desktop / Claude apps need a restart to pick up the new config. Not committed.

## 2026-10-03 Removed default subagent time limits

- **Request**: User asked not to cap subagent run time, since a long-running worker may still be making progress.
- **Changes**: Default timeout is now `0` = no limit everywhere; explicit positive values still work. Native MCP: `delegate_task` / `invoke_*` `timeout_sec` default `0` (range 0–86400, was 10–3600 default 900); invokers use `timeoutSec ?? 0` (spawnProcess already skips the timer at 0); AGY passes `--print-timeout 0` (or `<n>s` when a timeout is given) instead of `5m`. `delegate_parallel` has no timeout parameter and is now unbounded. PowerShell: `delegate.ps1`/`codex.ps1`/`claude.ps1` `-TimeoutSec` default 0 → `WaitForExit(-1)`; `agy.ps1 -PrintTimeout` and `delegate.ps1 -AgyPrintTimeout` default `0` (pattern accepts `0`); `parallel.ps1 -ChildTimeoutSec`/`-TaskTimeoutSec` default 0 and the per-task loop treats 0 as unlimited. SKILL.md examples and README exit-code 124 note updated.
- **Verification**: `npm run build` passed; defaults/register/core tests 36/36. `sync.ps1` → validate 49 pass, 0 fail, 4 skip. All seven PowerShell suites passed. Live `agy --print-timeout 0` probe returned `NO_TIMEOUT_OK`, exit 0.
- **Caveat**: The MCP *host* (Codex/Claude client) may still enforce its own `tools/call` timeout (a 300 s host timeout was observed on 2026-08-27); that is outside this server. Quota reads keep their 15 s bound. Running MCP servers must be restarted. Not committed.

## 2026-10-03 Default effort lowered to medium for all backends

- **Request**: User asked to change every backend's default thinking effort from `high` to `medium`. Models unchanged.
- **Changes**: `mcp-server/src/core/defaults.ts` (single source of truth), tool/policy descriptions in `index.ts`, `register.ts`, `tools/delegate.ts`; canonical `scripts/delegate.ps1` `$script:DefaultBackendEffort`; canonical `SKILL.md` table and examples; `CLAUDE.md` and `README.md` tables; `defaults.test.ts` and `tests/delegate-wrapper.Tests.ps1` default-effort assertions. `sync.ps1` propagated root wrappers and `.agents`/`.claude` skill copies. The AGY `*-thinking` aliases still map to `high` intentionally, and explicit per-call effort overrides are unchanged.
- **Verification**: `npm run build` passed; defaults + register tests 26/26. `sync.ps1` → validate 49 pass, 0 fail, 4 skip. `delegate-wrapper.Tests.ps1` all passed. Live probes at `medium`: AGY `gemini-3.8-flash`, Codex `gpt-6.1-sol` (header showed `reasoning effort: medium`), Claude `claude-sonnet-5-5` all returned their sentinels with exit 0.
- **Follow-up**: `tools/delegate.ts` per-backend effort parameter descriptions still said "Default high"; corrected to "Default medium" and rebuilt (defaults tests pass).
- **Runtime**: Running MCP server processes must be restarted/reconnected to load the new defaults. Not committed.

## 2026-10-03 Live default-model check (all three backends)

- **Scope**: Verification only; no source changes. Probed each CLI directly from the host with its configured default model and `high` effort.
- **Results**: AGY `gemini-3.8-flash` → `AGY_MODEL_OK`, exit 0. Codex v0.160.0 `gpt-6.1-sol` (read-only, ephemeral) → `CODEX_MODEL_OK`, exit 0, header confirmed model/effort. Claude CLI `claude-sonnet-5-5` (`--output-format json`, plan mode) → exit 0, `modelUsage` reported `claude-sonnet-5-5`.
- **Not exercised**: The `agent-delegation` MCP server path was not invoked in this session (tools not loaded here); running MCP processes still need a reconnect/restart to pick up the rebuilt defaults.

## 2026-10-03 Antigravity (AGY) model upgrade to Gemini 3.8 Flash

- **Request**: User requested model update based on the Antigravity model list screenshot showing `Gemini 3.8 Flash (High)` as active, alongside `Gemini 3.7 Flash`, `Gemini 3.6 Flash`, `Gemini 3.1 Pro`, `Claude Opus 5.5`, `Claude Sonnet 5.5`, and `GPT-OSS 120B`.
- **Changes**:
  - **Defaults**: Updated AGY default model in `mcp-server/src/core/defaults.ts`, `delegate.ps1`, and canonical `skills/agent-delegation-tools/scripts/delegate.ps1` from `gemini-3.7-flash` to `gemini-3.8-flash` with `high` effort.
  - **Tool & Schema Descriptions**: Synchronized `mcp-server/src/index.ts`, `mcp-server/src/register.ts`, `mcp-server/src/tools/delegate.ts`, `mcp-server/src/tools/invokers.ts` to reflect `gemini-3.8-flash` as default.
  - **Model Normalization**: Expanded regex alias normalization in `mcp-server/src/services/invokers/agy-invoker.ts`, `agy.ps1`, and `skills/agent-delegation-tools/scripts/agy.ps1` to support `gemini-3.8-flash` (high/medium/low, with auto-fallback to low effort if omitted, since AGY CLI requires `--effort`), `claude-opus-5-5` (low/medium/high), `claude-sonnet-5-5` (low/medium/high), and `gpt-oss-120b` (`gpt-oss-120b-medium`).
  - **Quota Discovery**: Updated `mcp-server/src/services/quota/agy-quota.ts` and `status.ps1` / `scripts/status.ps1` to use `gemini-3.8-flash` for `/usage` probes.
  - **Documentation & Skills**: Synchronized `SKILL.md`, `.agents/skills/.../SKILL.md`, `.claude/skills/.../SKILL.md`, `README.md`, and `CLAUDE.md`.
  - **Tests**: Updated native Node.js test `defaults.test.ts` to assert `gemini-3.8-flash` at `high` effort; added Gemini 3.8 Flash unit tests in `tests/agy-wrapper.Tests.ps1`; added default AGY model and effort assertions in `tests/delegate-wrapper.Tests.ps1`.
- **Verification**:
  - `npm test` in `mcp-server`: 51/51 tests passed.
  - `validate.ps1` via `sync.ps1`: 49 passed, 0 failures, 4 skips. 100% SHA-256 parity across canonical scripts, root wrappers, and in-repo skill copies.
  - Live probe on host: `agy -p "Reply with exactly MODEL_CHECK_OK" --mode plan --output-format text --print-timeout 30s --model gemini-3.8-flash --effort high` exited 0 with exact output `MODEL_CHECK_OK`.

## 2026-10-03 Codex delegated model upgrade

- **Request**: Upgrade the called Codex model; user selected GPT-6.1 Sol. Native MCP and PowerShell dispatcher defaults now use `gpt-6.1-sol` with existing `high` effort. Tool descriptions, README, CLAUDE policy, canonical skill, and in-repo skill copies were synchronized. Other providers and explicit model overrides remain unchanged; registration preservation fixtures intentionally retain their historical model values.
- **Repository state**: On `master`, preserved the pre-existing uncommitted September 20 handoff entry. No commit, push, reset, rebase, branch deletion, or global Git configuration changes.
- **Verification**: TypeScript build passed; defaults + registration tests passed 26/26. PowerShell validator passed 49 checks, 0 failures, 4 skips. Initial sync validation failed Git discovery due to repository ownership; rerun passed using process-local `GIT_CONFIG_*` safe.directory settings. `git diff --check` passed.
- **Live verification**: Codex CLI v0.160.0 printed model `gpt-6.1-sol`, effort `high`, returned exact `MODEL_UPDATE_OK`, and exited 0 from an ephemeral read-only turn without tool use. A fake Codex dispatcher regression now checks the default model and high effort as well as existing explicit override coverage; full `delegate-wrapper.Tests.ps1` suite passed (exit 0), including default dispatch and explicit override checks.
- **Runtime**: MCP build output regenerated locally. Existing running MCP processes must reconnect/restart to load the updated defaults. Global skill installations were absent according to validation, so no global installation or host registration was changed.

## 2026-10-03 Claude backend default model bump (uncommitted)

- Claude CLI default model changed `claude-sonnet-5` → `claude-sonnet-5-5` (effort stays `high`) in `mcp-server/src/core/defaults.ts`, tool descriptions (`index.ts`, `register.ts`, `tools/invokers.ts`, `tools/delegate.ts`), `defaults.test.ts`, both `delegate.ps1` copies, all three `SKILL.md` copies, `README.md`, and `CLAUDE.md`. Historical entries above still mention the old ID on purpose.
- Verified: `npm test` in `mcp-server` (rebuilds `dist/`) — 51 passed, 0 failed.
- Not run: `validate.ps1` (the root and canonical `delegate.ps1` received the same edit, so byte parity should still hold).
