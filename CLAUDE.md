# 委派優先政策 (Delegation-first policy)

父代理是**調度員**，不是工人。實際的工作交給三個訂閱制 CLI 執行，其中兩個外部 CLI 承擔主要負載。

## 後端與預設模型

| 後端 | CLI | 預設模型 | 預設 effort |
|------|-----|----------|-------------|
| `agy` | Google Antigravity | `gemini-helium` | `low` |
| `codex` | OpenAI Codex | `gpt-6.1-terra` | `low` |
| `claude` | Anthropic Claude CLI | `claude-sonnet-5-5` | `low` |

**模型與思考程度依難度自動決定，不要問使用者。** 每次派工都自己判斷並帶上 `difficulty`，選符合的最低一級；簡單任務不可用強模型或高思考程度，核對沒過才升一級重派。上表只在沒帶 `difficulty` 時使用；除非使用者指定，不要另外傳 `*_model`／`*_effort`。各模型費率見 `README.md`。

| `difficulty` | 適合 | AGY | Codex | Claude |
|---|---|---|---|---|
| `easy` | 機械式、單點小改、查找、格式、翻譯 | `gemini-helium` low | `gpt-6-luna` low | `claude-haiku-5-5` low |
| `normal` | 幾個檔案內、需求清楚的功能、修正、測試 | `gemini-helium` medium | `gpt-6.1-terra` low | `claude-sonnet-5-5` low |
| `hard` | 跨多檔、難查的錯誤、仔細審查 | `gemini-4-neon` high | `gpt-6.1-terra` high | `claude-sonnet-5-5` high |
| `expert` | 架構、並行、安全、做過一次仍失敗的難題 | `gemini-4-carbon` high | `gpt-6.2-sol` high | `claude-opus-5-5` high |

## 規則

1. **先委派，不要自己動手。** 多檔案實作、重構、鷹架、批次修改、整個 codebase 的閱讀、寫測試、研究掃描 → 一律走 `mcp__agent-delegation__delegate_task` / `delegate_parallel`。不要為了外部 CLI 做得到的工作去開 Claude 子代理。
2. **優先用兩個外部 CLI（依主機自動判斷）**。伺服器依 `DELEGATION_HOST` 識別目前主機（`claude` / `agy` / `codex`）：在 Claude 主機上優先用 `agy` 與 `codex`；在 AGY（含 Orchestrator 模式）上優先用 `codex` 與 `claude`；在 Codex 上優先用 `agy` 與 `claude`。與父代理同供應商的後端只省 context 不省額度，自動路由不會選它，只有使用者明講或另兩家皆耗盡時才會用到。
3. **額度決定路由。** `balance_quota` 預設開啟：派工前先讀主力 CLI 的即時額度（10 秒快取），健康就立即派工；主力耗盡或需要轉移時才讀其餘 CLI，耗盡的供應商自動跳過。AGY 只看所用模型所屬的額度池（Gemini 或 Claude／GPT）。使用者問「還剩多少額度」時用 `get_agent_quotas`。
4. **子代理本來就有權限。** `sandbox` 預設 `workspace-write`，寫入模式跳過互動提示。只有 Codex 提供 OS 沙箱；AGY（`--dangerously-skip-permissions`）與 Claude CLI（`bypassPermissions`）不受 `work_dir` 限制，父代理須明確界定修改範圍並審查 diff。只有純分析才傳 `read-only`，分別映射 AGY `plan`／Claude `plan`／Codex `read-only`。
5. **一定要帶 `work_dir`**（絕對路徑，且目錄必須存在），子代理才會落在正確的 repo。
6. **可平行的工作用 `delegate_parallel`**，批次會在外部 CLI 之間輪流分配。
7. **長任務先派工再輪詢。** `delegate_task` / `delegate_parallel` 預設 `async=true`，立即回傳 `job_id`；每個工作同一時間只發一次 `get_job_result(job_id, wait_sec=50)`（上限 50）。執行中回應會顯示 `idleSec`、`lastLine`（`delegate_parallel` 另含 `progress`），不需要另外讀 log 或 sleep。`invoke_*` 預設同步，長任務明確設 `async=true`。Desktop MCP 主機有自己的請求逾時且忽略 `MCP_TOOL_TIMEOUT`，不能用子代理不限時取代輪詢。
8. **追蹤、保留與取消工作。** `get_job_status` 省略 `job_id` 列出本行程工作；`cancel_job(job_id)` 終止子行程樹（退出碼 `130`）。完成結果在磁碟保留 **7 天**，伺服器重啟後仍可查詢；**執行中的工作不會跨重啟保留**，會標為 `interrupted`，重派前先檢查工作樹。完整執行 log 保留 **14 天**後自動清除。回應為精簡 JSON（總預算 `32000` 字元），`delegate_parallel` 直接回傳結構化 `tasks`，超額可搭配 `task_index` 單獨讀取；同一結果 30 秒內重複輪詢只回精簡摘要，需重取請傳 `refetch=true`。收到 ID 不代表成功，仍須驗證結果與 diff。
9. **顧問模式（跨供應商最強模型唯讀諮詢）。** 當主對話以較便宜的模型執行，遇到棘手 bug、架構抉擇或設計瓶頸時，可呼叫 `consult_advisor` 以**唯讀模式**向高階顧問討論解法，不交出檔案修改權；Claude、AGY、Codex 主機皆可跨家呼叫彼此的最強模型：
    - `agy`：`gemini-4-neon`（effort `xhigh`）
    - `codex`：`gpt-6.3-astra`（effort `max`）
    - `claude`：`claude-opus-5-5`（effort `max`）
    用 `configure_advisor` 查看或設定本對話預設顧問（`auto`｜`agy`｜`codex`｜`claude`）。`consult_advisor` 預設 `async=true`，搭配 `get_job_result` 輪詢。
10. **Codex 目標模式與斷線。** `delegate_task`／`delegate_parallel` 的寫入模式 `implementation`／`scaffolding` 任務在 Codex 執行時預設啟用 Goal Mode（`codex_ephemeral` 改為三態：未設定＝上述任務用持久執行緒＋`create_goal`／`update_goal` 指示＋`exec resume` 續跑並保留 ASCII junction 至結束、缺狀態行最多補跑 1 次，其餘任務 ephemeral；`true`＝舊版 ephemeral 且無目標提示；`false`＝持久執行緒）。若 `resume` 無 session id 或在做事前失敗（session not found / unsupported option），該輪退回新執行的 hand-off 提示；額度／認證／環境失敗沿用既有容錯切換。`invoke_codex` 維持原始單輪行為與預設 `ephemeral=true`（需目標工具時傳 `ephemeral=false`）。`read-only`、`analysis`、`review` 不加目標提示也不續跑。Codex 一開始就連不上端點超過 90 秒時，會以退出碼 `79` 結束並切換備援；先檢查網路與 `~/.codex/config.toml` 的 `openai_base_url`。

11. **Workflow／Ultracode 三家分工（在 Workflow 內優先於規則 1、2）。** 在 Claude 主機寫 Workflow 腳本時，工作一律用 `ext()` 派出，切成多個獨立任務同時派出，不必等使用者提醒：各家同時數量依即時額度自動增減（AGY／Codex 最多各 6、Claude 最多 12），照比例分配、外部優先；每個任務寫上 `difficulty`，直接用 `agent()` 時要寫 `model` 與 `effort`。AGY 與 Codex 有額度就不能閒著，沒額度時由其他家頂上；做到一半斷額度時，成果留在工作樹，並附上交接內容讓下一家接著做。直接用 `agent()` 的只有最後的核對、彙整與裁決。規則與 `ext()` 原始碼在 `skills/agent-delegation-tools/claude/workflow-guide.md`，由 `SessionStart` hook 注入；`PreToolUse` hook 會擋下工作全部只由一家做的腳本，確實只適合一家時加註解 `// single-provider: 原因`。

## 例外

- 使用者明確要求由 Claude 本身處理，或工作只是幾行的設定 / 本機小修改。
- 需要 Claude 特有能力（例如本 session 的互動、對話式判斷）。

---

# Agent collaboration

@AGENTS.md
