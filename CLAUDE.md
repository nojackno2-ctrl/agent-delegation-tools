# 委派優先政策 (Delegation-first policy)

父代理是**調度員**，不是工人。實際的工作交給三個訂閱制 CLI 執行，其中兩個外部 CLI 承擔主要負載。

## 後端與預設模型

| 後端 | CLI | 預設模型 | 預設 effort |
|------|-----|----------|-------------|
| `agy` | Google Antigravity | `gemini-helium` | `low` |
| `codex` | OpenAI Codex | `gpt-6.1-terra` | `low` |
| `claude` | Anthropic Claude CLI | `claude-sonnet-5-5` | `low` |

除非使用者指定，一律使用上表的預設值，不要在呼叫時另外指定模型。

## 規則

1. **先委派，不要自己動手。** 多檔案實作、重構、鷹架、批次修改、整個 codebase 的閱讀、寫測試、研究掃描 → 一律走 `mcp__agent-delegation__delegate_task` / `delegate_parallel`。不要為了外部 CLI 做得到的工作去開 Claude 子代理。
2. **優先用兩個外部 CLI（依主機自動判斷）**。伺服器依 `DELEGATION_HOST` 識別目前主機（`claude` / `agy` / `codex`）：在 Claude 主機上優先用 `agy` 與 `codex`；在 AGY（含 Orchestrator 模式）上優先用 `codex` 與 `claude`；在 Codex 上優先用 `agy` 與 `claude`。與父代理同供應商的後端只省 context 不省額度，自動路由不會選它，只有使用者明講或另兩家皆耗盡時才會用到。
3. **額度決定路由。** `balance_quota` 預設開啟：派工前先讀主力 CLI 的即時額度（10 秒快取），健康就立即派工；主力耗盡或需要轉移時才讀其餘 CLI，耗盡的供應商自動跳過。AGY 只看所用模型所屬的額度池（Gemini 或 Claude／GPT）。使用者問「還剩多少額度」時用 `get_agent_quotas`。
4. **子代理本來就有權限。** `sandbox` 預設 `workspace-write`，寫入模式跳過互動提示。只有 Codex 提供 OS 沙箱；AGY（`--dangerously-skip-permissions`）與 Claude CLI（`bypassPermissions`）不受 `work_dir` 限制，父代理須明確界定修改範圍並審查 diff。只有純分析才傳 `read-only`，分別映射 AGY `plan`／Claude `plan`／Codex `read-only`。
5. **一定要帶 `work_dir`**（絕對路徑，且目錄必須存在），子代理才會落在正確的 repo。
6. **可平行的工作用 `delegate_parallel`**，批次會在外部 CLI 之間輪流分配。
7. **長任務先派工再輪詢。** `delegate_task` / `delegate_parallel` 預設 `async=true`，立即回傳 `job_id`；用 `get_job_result(job_id, wait_sec=25)` 輪詢，每次最多 50 秒，直到工作完成。`invoke_agy` / `invoke_codex` / `invoke_claude` 預設同步，長任務明確設 `async=true`。Desktop MCP 主機有自己的請求逾時且忽略 `MCP_TOOL_TIMEOUT`，不能用子代理不限時取代輪詢。
8. **追蹤與取消工作。** `get_job_status` 省略 `job_id` 列出保留的工作；`cancel_job(job_id)` 終止子行程樹（退出碼 `130`）。完成工作保留 1 小時、最多 50 筆；檢查結果中的 `attempts` 容錯切換歷史，截斷輸出保留尾端並附完整 log 路徑。收到 ID 不代表成功，仍須驗證結果與 diff。

9. **顧問模式（跨供應商最強模型唯讀諮詢）。** 當主對話以較便宜的模型執行，遇到棘手 bug、架構抉擇或設計瓶頸時，可呼叫 `consult_advisor` 以**唯讀模式**向高階顧問討論解法，不交出檔案修改權；Claude、AGY、Codex 主機皆可跨家呼叫彼此的最強模型：
    - `agy`：`gemini-4-neon`（effort `xhigh`）
    - `codex`：`gpt-6.3-astra`（effort `max`）
    - `claude`：`claude-opus-5-5`（effort `max`）
    用 `configure_advisor` 查看或設定本對話預設顧問（`auto`｜`agy`｜`codex`｜`claude`）。`consult_advisor` 預設 `async=true`，搭配 `get_job_result` 輪詢。

## 例外

- 使用者明確要求由 Claude 本身處理，或工作只是幾行的設定 / 本機小修改。
- 需要 Claude 特有能力（例如本 session 的互動、對話式判斷）。

---

# Agent collaboration

@AGENTS.md
