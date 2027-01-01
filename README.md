# Agent Delegation MCP Server

[![MCP](https://img.shields.io/badge/MCP-Model%20Context%20Protocol-8A2BE2.svg)](https://modelcontextprotocol.io/)
[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%7C%2011-blue.svg)](https://www.microsoft.com/windows)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-18%2B%20%7C%2022%2B-green.svg)](https://nodejs.org/)
[![Supported Agents](https://img.shields.io/badge/Supported%20Agents-Antigravity%20%7C%20Codex%20%7C%20Claude%20Code-brightgreen.svg)](#三大子代理後端與能力矩陣)
[![License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

**Agent Delegation MCP Server** 是一套標準 **Model Context Protocol (MCP)** 伺服器，專為 Windows 環境打造，提供跨 CLI 子代理（Subagent）調度、即時訂閱配額監控與智慧負載均衡服務。

透過此 MCP Server，任何支援 MCP 的 AI 客戶端（如 **Claude Desktop**, **Antigravity**, **Cursor**, **Windsurf**, **Zed**, **VS Code**）皆能以強型別 JSON-RPC 工具呼叫，將程式碼實作、架構分析、深度審查等重型任務委派給獨立的外部 CLI（**Google Antigravity CLI**, **OpenAI Codex CLI**, **Anthropic Claude Code**）。

---

## 為什麼採用 MCP 模式？

相比傳統複製提示詞檔案的 Skill 模式，**MCP Server 具備顯著優勢**：

1. **原生強型別呼叫 (JSON-RPC)**：主 Agent 直接透過標準 Tool Call 傳遞結構化參數，免除終端機指令手動審批與跳轉。
2. **極致效能與 In-Memory TTL 快取**：內建記憶體配額快取（TTL 10s）與連線快取，將配額查詢與負載均衡開銷從 2000ms+ 降至 **<2ms**。
3. **系統級 Windows 痛點自動修復**：
   - 🛡️ **中文 / 非 ASCII 路徑修復**：自動建立 NTFS 純 ASCII Junction 映射，徹底解決 Codex 沙箱在非 ASCII 路徑下失效崩潰的問題。
   - ⚡ **Token 深度隔離**：Claude Code 呼叫時自動啟用 `--safe-mode` 隔離，節省高達 **90%+ Token 消耗**。
   - 🛑 **Process Tree 終止與防掛死**：採用 Windows `CommandLineToArgvW` 轉義、`taskkill /PID /T /F` 殺死孤兒進程與防遞迴防護（`AGENT_DELEGATION_DEPTH`）。
4. **100% 零外部運行依賴**：完全以原生 TypeScript / Node.js 實作，不依賴本機 PowerShell 腳本橋接。

---

## 委派政策（預設行為）

父代理是**調度員**：實作、重構、鷹架、批次修改、整份 codebase 閱讀等工作一律外送給 CLI 子代理執行，不自己動手，也不開 Claude 子代理。

- **兩個外部 CLI 承擔主要負載（依 `DELEGATION_HOST` 自動識別主機）。** 註冊腳本會為不同主機注入 `DELEGATION_HOST`（`agy` / `codex` / `claude`）：在 Claude 主機上優先用 AGY 與 Codex；在 Antigravity（含 **AGY Orchestrator 模式**的 Plan 與 Execute 階段）上優先用 **Codex 與 Claude**；在 Codex 主機上優先用 AGY 與 Claude。與父代理同供應商的後端只省 context 不省額度，因此自動路由永不選它。
- **額度決定路由。** `balance_quota` 預設開啟，派工前先讀主力 CLI 的即時額度（10 秒快取），健康就立即派工；主力耗盡或執行失敗需轉移時才讀其餘 CLI，耗盡者自動跳過。AGY 只看所用模型所屬的額度池（Gemini 或 Claude／GPT）。
- **子代理預設就有寫入權限。** `sandbox` 預設 `workspace-write`，寫入模式跳過互動提示；只有 Codex 提供 OS 沙箱邊界，AGY 與 Claude 不受 `work_dir` 限制（見下方沙箱說明）。純分析才傳 `read-only`。
- **MCP 優先發現與單一命名空間**：在 Codex 及所有支援環境中，一律優先搜尋 deferred/lazy 工具（`get_agent_quotas`、`delegate_task`、`delegate_parallel`、`invoke_agy`、`invoke_codex`、`invoke_claude`、`get_job_status`、`get_job_result`、`cancel_job`，包含 `ALL_TOOLS` / tool search），使用單一 canonical `agent_delegation` 命名空間。唯有確認無 MCP 連接時才 fallback 至 PowerShell 腳本。
- **沙盒透過主機 MCP bridge 使用外部 CLI。** `CodexSandboxOffline` 不直接繼承主機登入憑證；`invoke_*`、`delegate_*` 與 `get_agent_quotas` 由主機側 MCP Server 啟動已登入的 CLI。禁止把 `auth.json`、OAuth token 或其他憑證複製進 workspace／temp 來繞過身分隔離。在沙盒內執行 `codex mcp list` 僅讀取沙箱環境目錄，無法診斷 Desktop 主機註冊表，切勿將其誤判為 MCP 斷線。

MCP Server 會在連線時把這份政策以 `instructions` 送給客戶端，因此任何接上的代理都會依此行為。

---

## 三大子代理後端與能力矩陣

| 子代理後端 | MCP 工具 | 核心專長與適用情境 | 預設模型 | 額度消耗來源 |
|---|---|---|---|---|
| **Google Antigravity CLI** | `invoke_agy` | 超長脈絡閱讀、架構分析、Plan 規劃、低成本快速產出 | `gemini-helium` + effort `low`（可選 `gemini-4-neon`、`gemini-4-carbon`、`gemini-4-hydrogen`、`gemini-pro-orchestrator-neon`、`gemini-pro-orchestrator`、`claude-opus-5-5`、`claude-sonnet-5-5` 等） | Google Antigravity |
| **OpenAI Codex CLI** | `invoke_codex` | 跨檔案大型實作、深度代碼重構（內建 Windows 中文路徑 Junction） | `gpt-6.1-terra` + effort `low` | OpenAI / ChatGPT |
| **Anthropic Claude Code** | `invoke_claude` | 深度安全審查、邏輯對齊、架構邊界掃描；支援 Session 接續 | `claude-sonnet-5-5` + effort `low` | Anthropic Claude（**與父代理同一份額度**） |

### 依難度自動選模型與思考程度

`delegate_task`／`delegate_parallel` 的 `difficulty` 由呼叫的 AI 逐一判斷，不需要使用者指定；伺服器會替實際執行的那一家（包含中途換家）選好模型與思考程度。明確指定的 `*_model`／`*_effort` 優先；沒帶 `difficulty` 時用上表的預設值。

| `difficulty` | 適合 | AGY | Codex | Claude |
|---|---|---|---|---|
| `easy` | 機械式、單點小改、查找、格式、翻譯 | `gemini-helium` low | `gpt-6-luna` low | `claude-haiku-5-5` low |
| `normal` | 幾個檔案內、需求清楚的功能、修正、測試 | `gemini-helium` medium | `gpt-6.1-terra` low | `claude-sonnet-5-5` low |
| `hard` | 跨多檔、難查的錯誤、仔細審查 | `gemini-4-neon` high | `gpt-6.1-terra` high | `claude-sonnet-5-5` high |
| `expert` | 架構、並行、安全、做過一次仍失敗的難題 | `gemini-4-carbon` high | `gpt-6.2-sol` high | `claude-opus-5-5` high |

各模型的 API 官方定價（美元／每百萬 token，標準層級，2027-01-01 查證）。三個 CLI 用的是訂閱額度，不會照這個收費，只用來比較貴賤：

| 模型 | 輸入 | 快取輸入 | 輸出 |
|---|---|---|---|
| `gpt-6-luna` | $0.10 | $0.01 | $0.50 |
| `claude-haiku-5-5`（提示超過 10 萬 token 為 5 倍） | $0.10 | $0.01 | $0.50 |
| `gpt-6.1-terra` | $1 | $0.05 | $5 |
| `gemini-helium` | $1.50 | $0.075 | $7.50 |
| `gpt-6.2-sol` | $2 | $0.10 | $10 |
| `claude-sonnet-5-5` | $2 | $0.10 | $10 |
| `gemini-4-neon` | $3 | $0.15 | $15 |
| `gemini-4-carbon` | $4 | $0.20 | $20 |
| `claude-opus-5-5` | $4 | $0.20 | $20 |

來源：[Gemini API](https://ai.google.dev/gemini-api/docs/pricing)、[OpenAI rate card](https://help.openai.com/en/articles/20001415)、[Claude](https://platform.claude.com/docs/en/about-claude/pricing)。Gemini Carbon 自 2026-12-01 起由 $2／$10 調為 $4／$20。調整對照表時，同步修改 `mcp-server/src/core/defaults.ts`（`DIFFICULTY_MODELS`、`MODEL_RATES`）、`delegate.ps1` 與 `claude/workflow-guide.md`。

模型參數接受 CLI 支援的任意模型名稱，實際可用性依帳號與供應商而定。2026-12-22 本機 Codex 模型目錄（`codex-cli 0.179.0`）包含 `gpt-6.3-astra`（支援 `low`/`medium`/`high`/`xhigh`/`max`/`ultra`/`persistent`）、`gpt-6.2-astra`、`gpt-6.2-sol`、`gpt-6.1-terra`、`gpt-6.1-sol`、`gpt-6-astra`、`gpt-6-sol`、`gpt-6-luna`、`gpt-5.6-luna`（多數支援 `low`/`medium`/`high`/`xhigh`/`max`/`ultra` 思考強度）；2026-12-22 AGY（`1.6.1`）的 `agy models` 列出 23 組模型與思考強度：`gemini-4-neon`（顯示名稱 `Gemini Neon`，low／medium／high／xhigh）、`gemini-4-carbon`（顯示名稱 `Gemini Carbon`，low／medium／high）、`gemini-helium`（顯示名稱 `Gemini Helium`，low／medium／high／xhigh，預設）、`gemini-4-hydrogen`（顯示名稱 `Gemini Hydrogen`，low／medium／high／xhigh）、`gemini-pro-orchestrator-neon`（`Orchestrator (Neon)`，不接受 `--effort`）、`gemini-pro-orchestrator`（`Orchestrator (Carbon)`，不接受 `--effort`）、`claude-opus-5-5`（low／medium／high）、`claude-sonnet-5-5`（low／medium／high）。Claude Code（`2.1.352`）預設 `claude-sonnet-5-5`、顧問 `claude-opus-5-5`（也接受 `sonnet`/`opus`/`haiku` 等別名）。這些清單不是白名單；可使用 CLI 支援的新模型。
| **智慧動態調度器** | `delegate_task` | 自動依 `DELEGATION_HOST` 與任務類型路由（Claude 主機：`analysis`/`scaffolding` $\to$ AGY、`implementation`/`review` $\to$ Codex；AGY 主機／Orchestrator：`implementation`/`scaffolding` $\to$ Codex、`review`/`analysis` $\to$ Claude）並即時負載均衡 | 智慧選型 | 依選用後端 |
| **並行 Worker Pool** | `delegate_parallel` | 多任務並行批次分發執行，在兩個外部 CLI 之間輪流分配（可自訂並行上限，預設 4） | 智慧選型 | 依選用後端 |
| **即時配額檢測器** | `get_agent_quotas` | 零 Token 消耗即時讀取三大 CLI 訂閱用量、剩餘百分比與重置時間 | — | 0 Token |
| **顧問模式諮詢** | `consult_advisor` | 跨供應商唯讀高階顧問諮詢；便宜模型執行、遇難題時請最強模型討論解法（不修改檔案） | AGY `gemini-4-neon` (`xhigh`) / Codex `gpt-6.3-astra` (`max`) / Claude `claude-opus-5-5` (`max`) | 依選用顧問 |
| **顧問模式設定** | `configure_advisor` | 檢視或設定本對話預設顧問供應商／模型／思考強度（`auto`｜`agy`｜`codex`｜`claude`） | — | 0 Token |
| **工作狀態** | `get_job_status` | 省略 `job_id` 列出保留的工作；指定 ID 查詢摘要 | — | 0 Token |
| **工作結果** | `get_job_result` | 以 `job_id` 輪詢，`wait_sec` 預設 25、上限 50 秒 | — | 0 Token |
| **取消工作** | `cancel_job` | 取消指定工作並終止子行程樹 | — | 0 Token |

---

## 快速開始與客戶端配置

### 1. 建置 MCP Server

在專案目錄下安裝依賴並編譯：

```powershell
cd mcp-server
npm install
npm run build
```

編譯完成後，可執行檔將產生於：
`<REPO_ROOT>/mcp-server/dist/index.js`

`<REPO_ROOT>` 是 clone 後 repo 的絕對路徑（含 README.md 的目錄）。在 repo 根目錄用 PowerShell `(Get-Location).Path` 找到它；建置後用 `(Resolve-Path .\mcp-server\dist\index.js).Path` 取得完整入口路徑。將下方設定範例的 placeholder 換成實際路徑；JSON 可用 `/` 或將 `\` 寫成 `\\`。Node 路徑也請依本機安裝位置調整。

---

### 2. 在各 AI 客戶端中註冊 MCP Server

#### 🅰️ Claude Desktop (`%APPDATA%\Claude\claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "agent-delegation": {
      "command": "node",
      "args": ["<REPO_ROOT>/mcp-server/dist/index.js"]
    }
  }
}
```

#### 🅱️ Antigravity / Gemini CLI (`mcp_config.json` 或 Settings)

```json
{
  "mcpServers": {
    "agent-delegation": {
      "command": "node",
      "args": ["<REPO_ROOT>/mcp-server/dist/index.js"]
    }
  }
}
```

#### 🅲 Cursor / Windsurf / Zed

在設定介面新增 MCP Server：
- **Name**: `agent-delegation`
- **Command**: `node`
- **Args**: `<REPO_ROOT>/mcp-server/dist/index.js`

#### 🅳 VS Code (Roo Code / Cline / Copilot)

在 MCP 設定檔中加入：
```json
{
  "mcpServers": {
    "agent-delegation": {
      "command": "node",
      "args": ["<REPO_ROOT>/mcp-server/dist/index.js"],
      "disabled": false,
      "autoApprove": [
        "get_agent_quotas",
        "delegate_task",
        "delegate_parallel",
        "invoke_agy",
        "invoke_codex",
        "invoke_claude",
        "consult_advisor",
        "configure_advisor",
        "get_job_status",
        "get_job_result",
        "cancel_job"
      ]
    }
  }
}
```

#### 🅴 OpenAI Codex CLI (`~/.codex/config.toml`)

單一 Canonical 表名為 `[mcp_servers.agent_delegation]`，使用絕對 Node 路徑（支援 `CODEX_MCP_NODE_PATH` 覆寫）：
```toml
[mcp_servers.agent_delegation]
command = "C:\\Program Files\\nodejs\\node.exe"
args = ["<REPO_ROOT>/mcp-server/dist/index.js"]
```

---

## MCP 提供之標準工具 (Tools) 詳解

### 1. `get_agent_quotas`（即時配額查詢）
零模型 Token 消耗讀取本機各 CLI 的剩餘訂閱額度、使用率與重置時間。Codex 與 Claude 讀取 7 天窗口；AGY 透過官方 `/usage` slash command 同時讀取 Gemini、Claude/GPT pools 的 7 天與 5 小時窗口。若 AGY `/usage` 無法提供 7 天窗口，reader 會 fail closed 為 `unavailable`，不會拿 Language Server 的短期 `quotaInfo` 冒充週額度。
- **參數**：
  - `agent` (string, 可選): `"all"` (預設) | `"codex"` | `"claude"` | `"agy"`
  - `timeout_sec` (number, 可選): 查詢逾時秒數（預設 20）
  - `slots_only` (boolean, 可選): 只回傳各家目前適合同時跑幾個任務，例如 `{"codex":6,"agy":4,"claude":12}`；`0` 表示沒有可用額度
  - `bypass_cache` (boolean, 可選): 是否繞過 10 秒 TTL 記憶體快取強制重整（預設 `false`）
  - `work_dir` (string, 可選): 工作目錄上下文

### 2. `delegate_task`（智慧調度與負載均衡）
智慧評估任務性質與當前各後端配額健康度，自動路由至最佳後端執行。
- **參數**：
  - `prompt` (string, 必填): 任務說明或指令
  - `difficulty` (enum): `"easy"` | `"normal"` | `"hard"` | `"expert"`，決定模型與思考程度（見上方對照表）。工具描述標為必填讓 AI 每次判斷，漏帶仍會執行
  - `task_type` (enum, 可選): `"implementation"` (預設，導向 Codex) | `"review"` (導向 Codex) | `"analysis"` (導向 AGY) | `"scaffolding"` (導向 AGY)
  - `sandbox` (enum, 可選): `"workspace-write"` (預設) | `"read-only"` (純分析) | `"danger-full-access"`
  - `balance_quota` (boolean, 可選): 自動避開額度剩餘 $\le 10\%$ 或已耗盡的後端（預設 `true`）
  - `agent` (enum, 可選): 強制指定後端 (`"auto"` | `"codex"` | `"claude"` | `"agy"`)
  - `fallback_agent` (enum, 可選): 指定備用後端 (`"codex"` | `"claude"` | `"agy"` | `"none"`)。`"none"` 會把工作固定在主要後端：不做額度轉移、也不失敗轉移
  - `external_only` (boolean, 預設 `false`): 絕不使用與主機同供應商的後端；額度檢查後沒有可用的外部 CLI 時，不啟動任何工作，立即以退出碼 `75` 回報
  - `work_dir` (string, 必填): 絕對路徑，必須是既存目錄
  - `async` (boolean, 可選): 預設 `true`，立即傳回 `job_id`；`false` 同步等待
  - `timeout_sec` (number, 可選): 預設 `0` 不限執行時間；正值設定跨越所有續跑輪次的總逾時預算
  - `max_continuations` (integer `0–10`, 可選): 預設 `3`（可用環境變數 `AGENT_DELEGATION_MAX_CONTINUATIONS` 覆寫）。寫入模式的 `implementation`／`scaffolding` 任務會附加完成合約，解析並移除尾端 `DELEGATION_STATUS: complete|partial|blocked`；若退出碼 `0` 且為 `partial`，會以同一代理自動續跑（遇 `complete`／`blocked`／`unknown`、無進展、取消、非零退出或達上限即停止）。Codex 在目標模式下若缺少狀態行，也會額外以 `exec resume` 最多續跑 **1 次**詢問檢查目標與狀態。設為 `0` 可停用續跑但保留合約與狀態解析（與目標模式提示）。
  - `codex_ephemeral` (boolean, 可選，三態): **未設定（預設）**時，寫入模式的 `implementation`／`scaffolding` Codex 任務啟用 **Goal Mode**（持久執行緒、`create_goal`／`update_goal` 指示、`codex exec resume <session-id>` 續跑並維持同一 ASCII junction cwd，其餘任務維持 ephemeral）；顯式設為 `true` 恢復舊版 ephemeral 行為且不加目標提示；顯式設為 `false` 使用持久執行緒（`read-only`／`analysis`／`review` 仍不加目標提示或合約）。**注意**：持久執行緒會留在你的 Codex 歷史紀錄中，本工具不會自動刪除任何執行緒。
  - `agy_model` / `codex_model` / `claude_model`: 模型覆寫參數
  - `agy_effort`: Antigravity 思考強度 (`"low"` | `"medium"` | `"high"`)
  - 亦相容別名 `task`→`prompt`、`provider`→`agent`（顯式正式名稱優先）。

### 3. `delegate_parallel`（多任務並行 Worker Pool）
同時分發多項子代理任務並行處理，保持原始索引與輸出摘要。
- **參數**：
  - `tasks` (array of string, 必填): 待執行的任務提示詞陣列
  - `difficulty` (enum 或陣列): 整批一個難度，或每個任務各一個（長度須與 `tasks` 相同）
  - `task_type` (enum, 可選): `"implementation"` (預設) | `"analysis"` | `"review"` | `"scaffolding"`
  - `sandbox` (enum, 可選): `"workspace-write"` (預設) | `"read-only"` | `"danger-full-access"`
  - `max_concurrency` (number, 可選): 最大並行工作進程數（預設 4，上限 16）
  - `work_dir` (string, 必填): 絕對路徑，必須是既存目錄
  - `async` (boolean, 可選): 預設 `true`，傳回整批工作的 `job_id`
  - `timeout_sec` (number, 可選): 預設 `0` 不限執行時間；正值為每個任務跨越續跑輪次的總逾時預算
  - `max_continuations` (integer `0–10`, 可選): 預設 `3`（或 `AGENT_DELEGATION_MAX_CONTINUATIONS`），每個任務獨立計算；結果的每個 `tasks[]` 皆附 `completion` 與 `rounds`
  - `codex_ephemeral` (boolean, 可選，三態): 未設定時寫入模式 `implementation`／`scaffolding` Codex 任務啟用 Goal Mode（持久執行緒＋`exec resume` 續跑），其餘任務 ephemeral；`true` 為 ephemeral 且無目標提示；`false` 為持久執行緒。持久執行緒會累積在 Codex 歷史紀錄中，不會自動刪除。
  - 亦相容別名 `provider`→`agent`（顯式正式名稱優先）。

### 4. `invoke_agy`（直接呼叫 Antigravity CLI）
- **參數**：`prompt`, `mode` (`"plan"` | `"accept-edits"` | `"read-only"` | `"workspace-write"`)，`model`, `effort`, `work_dir`（必填、絕對且既存目錄）, `timeout_sec`, `async`（預設 `false`）

### 5. `invoke_codex`（直接呼叫 OpenAI Codex CLI）
- **參數**：`prompt`（別名 `task`）, `sandbox` (`"read-only"` | `"workspace-write"` | `"danger-full-access"`), `model`, `effort`, `ephemeral` (預設 `true`；`false` 移除 `--ephemeral` 以支援 goal tools), `work_dir`（必填、絕對且既存目錄）, `timeout_sec`, `async`（預設 `false`）
- 寫入模式使用 `--approve-for-me` 自動審核；目前 Codex CLI 由此旗標隱含 `workspace-write`，wrapper 不會再同傳互斥的 `--sandbox workspace-write`。唯讀模式仍顯式傳 `--sandbox read-only`。
- 主機側 resolver 優先選擇會自動更新的獨立安裝版（`~\.codex\packages\standalone\current\bin`），其次是同時包含 `codex.exe` 與匹配 `codex-code-mode-host.exe` 的 Desktop bundle；缺少 companion 的 `~\.codex\.sandbox-bin` 只作 fallback，避免工具呼叫 fail closed 後模型仍誤報完成。
- **網路卡死快速失敗**：若 Codex 尚未開始工作，且 `ERROR: Reconnecting... waiting for network` 持續重複出現滿 90 秒，會終止行程樹並回傳退出碼 `79` 以便 `delegate_task` 切換備援（可用環境變數 `AGENT_DELEGATION_NETWORK_STALL_SEC` 覆寫，`0` 停用）。

### 6. `invoke_claude`（直接呼叫 Anthropic Claude Code CLI）
- **參數**：`prompt`, `mode`, `context` (`"isolated"` 預設 | `"project"`), `model`, `effort`, `session_id`, `resume`, `work_dir`（必填、絕對且既存目錄）, `timeout_sec`, `async`（預設 `false`）

### 7. `get_job_status`（工作摘要／列表）
- **參數**：`job_id`（可選）；省略時列出所有仍保留的工作，指定時回傳該工作狀態摘要。

### 8. `get_job_result`（輪詢工作結果）
- **參數**：`job_id`（必填）、`wait_sec`（預設 25，大於 50 會被 clamp 到 `0–50` 秒）、`task_index`（可選，0 起算，只取 `delegate_parallel` 中單一已完成任務並享有完整預算）、`refetch`（預設 `false`）。`0` 立即查詢；等待時間用完仍在執行時，繼續輪詢同一個 ID。
- **重複輪詢保護**：同一 `(job_id, task_index)` 在完整結果回傳後 30 秒內再次查詢，只回傳精簡摘要與提示；傳 `refetch=true` 可立即重取完整內容。

### 9. `cancel_job`（取消與清理）
- **參數**：`job_id`（必填）；終止該工作的子行程樹，取消退出碼為 `130`。

### 10. `consult_advisor` 與 `configure_advisor`（跨供應商顧問模式）
讓 **Claude、AGY、Codex** 任一主機都能在同一個對話中以較便宜的模型執行日常開發，遇到架構抉擇、棘手 Bug 或設計瓶頸時，以**唯讀模式**向任一家可呼叫的最強模型請教解法（不修改檔案，由主對話模型自行決定如何實作），突破 Claude 內建顧問僅能呼叫自家模型的限制。

- **各供應商預設最強顧問模型**（定義於 `mcp-server/src/core/defaults.ts` 的 `ADVISOR_MODELS`，並與 `advisor.ps1` 保持 parity）：
  - `agy`：`gemini-4-neon`（effort `xhigh`）
  - `codex`：`gpt-6.3-astra`（effort `max`）
  - `claude`：`claude-opus-5-5`（effort `max`）
- **`configure_advisor` 參數**：`advisor` (`"auto"` | `"agy"` | `"codex"` | `"claude"`)、`model`（可選覆寫）、`effort` (`"low"` | `"medium"` | `"high"` | `"xhigh"` | `"max"` | `"ultra"` | `"persistent"`)、`fallback_agent` (`"agy"` | `"codex"` | `"claude"` | `"none"`)、`reset` (boolean)。不帶參數時回傳目前設定與三家最強預設模型。
- **`consult_advisor` 參數**：`question`（必填）、`context`（可選，提供已嘗試方向或錯誤訊息）、`work_dir`（必填、絕對且既存目錄，顧問以唯讀模式檢視）、`advisor`（可選，預設沿用 `configure_advisor` 設定）、`fallback_agent`、`balance_quota`（預設 `true`）、`model`、`effort`、`timeout_sec`（預設 `0`）、`async`（預設 `true`，回傳 `job_id` 並用 `get_job_result` 輪詢）。
- **環境變數預設**：可在 MCP Server 環境設定 `DELEGATION_ADVISOR`、`DELEGATION_ADVISOR_MODEL`、`DELEGATION_ADVISOR_EFFORT`。PowerShell 前端對應腳本為 `skills/agent-delegation-tools/scripts/advisor.ps1`。

## 非同步工作流程與主機逾時

Desktop MCP 主機有自己的請求逾時限制，會忽略 `MCP_TOOL_TIMEOUT`；子代理的 `timeout_sec=0` 也無法取消主機限制。因此長任務應採「派工 → 輪詢」：

1. 呼叫 `delegate_task` 或 `delegate_parallel`，預設 `async=true`，立即取得 `job_id`。所有派工與 `invoke_*` 呼叫都必須傳入絕對且既存目錄的 `work_dir`。
2. 每個工作同一時間只發一次 `get_job_result` 輪詢，長任務建議 `get_job_result({"job_id":"<JOB_ID>","wait_sec":50})`（`wait_sec` 超過 50 會 clamp 到 50）。執行中回應會包含 `elapsedSec`、`round` 與（有輸出時）`idleSec`、`lastLine`，`delegate_parallel` 另含 `progress`（如 `"3/5 done"`）與逐任務狀態／`queued` 數量，不需另外讀 log 或 sleep。直到狀態為 `succeeded`、`incomplete`（退出碼 `0` 但最終 `completion` 為 `partial` 或 `blocked`）、`failed`、`timed_out`、`cancelled` 或 `interrupted`（伺服器於執行中停止，請先檢查 worktree）。收到 ID 只代表已派工，不能當成成功。
3. **完成合約、Codex 目標模式與自動續跑（僅 MCP Server）**：對寫入模式的 `implementation`／`scaffolding` 任務，`delegate_task` 與 `delegate_parallel` 會附加完成合約並要求以 `DELEGATION_STATUS: complete|partial|blocked` 結尾（解析後從回傳輸出移除；非 Codex 目標模式時缺少標記為 `unknown`，不猜測也不續跑）。`partial`（退出碼 `0`）會自動以同一代理續跑（預設最多 3 次續跑、`AGENT_DELEGATION_MAX_CONTINUATIONS` 可改、每一輪各自寫獨立 log 檔 `<runId>-r<N>-<agent>.log`）。Codex 執行這些任務且 `codex_ephemeral` 未設定（或 `false`）時預設啟用 **Goal Mode**：開啟持久執行緒、在提示開頭加入 `create_goal`／`update_goal` 指示、保留 ASCII junction 至所有輪次結束才清理，續跑時以 `codex exec resume <session-id>` 接續同一執行緒（僅使用 `resume` 支援的參數與 `-c sandbox_mode`）；若缺少狀態行則額外最多續跑 **1 次**；若無 session id 或 `resume` 在做事前記錯誤退出（如 session not found / unsupported option），該輪退回新執行的 hand-off 提示。無進展（剩餘項目不變）、`blocked`、`unknown`、取消、總 `timeout_sec` 用盡或非零退出即停止（額度／認證／環境失敗仍會帶上部分成果上下文轉移）。`read-only`、`analysis`、`review` 與 `invoke_*` 不加合約／目標提示也不續跑（`invoke_codex` 維持預設 `ephemeral=true`）。持久執行緒會保留在 Codex 歷史紀錄中，不會自動刪除。PowerShell `delegate.ps1` 不做完成合約與自動續跑（僅做跨 CLI 容錯切換）。
4. 用 `get_job_status` 列出本行程的工作或查摘要；需要停止時呼叫 `cancel_job`，它會終止子行程樹並回傳精簡摘要。
5. 回應採用精簡 JSON（無縮排），總長度預算為 `32000` 字元：單一任務只於失敗或多次嘗試時附精簡 `attempts`（無重複 `outputTail`）；`delegate_parallel` 直接回傳結構化 `tasks` 陣列（不再包一層字串化 JSON），超額時公平分配預算並保留尾端，可搭配 `task_index` 單獨讀取某個任務。寫入模式下若前次嘗試超過 20 秒後（或已有 `partial` 進度後）才容錯切換，`delegate_task` 會自動加上 hand-off 提示，要求下一個代理先檢查 `git status` / `git diff`。

`invoke_agy`、`invoke_codex`、`invoke_claude` 預設同步（`async=false`），長任務請明確傳 `async=true`，再使用同一套輪詢流程。`delegate_*` 也可傳 `async=false` 同步等待，但仍受主機請求逾時限制。工作結果以原子寫入保存於 `<logsDir>/jobs/<job_id>.json`（`AGENT_DELEGATION_LOG_DIR` 可指定絕對路徑，預設為系統 tmp 下的 log 目錄），在磁碟上保留 **7 天**，可跨伺服器重啟查詢；**執行中的工作不會跨重啟保留**（若原擁有行程已結束，狀態會標記為 `interrupted`）。同資料夾的完整執行 log（`*.log`）保留 **14 天**，寫入新 log 時自動清除過期檔案（每小時最多一次），只刪本工具產生的檔名。

## Claude Code Workflow（Ultracode）自動分工

Workflow 腳本只能開 Claude 子代理。這套整合讓工作自動由三家分工，不必每次開口要求；大量工作由 Claude 子代理並行，AGY 與 Codex 只要有額度就不閒著，分擔 Claude 的用量。檔案在 `skills/agent-delegation-tools/claude/`：

| 檔案 | 作用 |
|---|---|
| `external-worker.md` | 轉接代理（Haiku）：把一個任務交給 `delegate_task`（`external_only=true`），輪詢到結束後原樣回傳。安裝到 `~/.claude/agents/` |
| `workflow-guide.md` | 規則與 `ext()` 輔助函式：依即時額度算出各家可同時跑幾個（AGY／Codex 最多各 6、Claude 最多 12，上限由 `MAX` 設定），照比例分給三家、外部優先；模型與思考程度依難度決定，沒寫難度時由 Haiku 判定；一家沒額度或失敗時由其他家接手，不是額度問題則升一級重做 |
| `workflow-hook.mjs` | `SessionStart` 注入規則；`PreToolUse(Workflow)` 擋下工作全部只由一家做、或 `agent()` 都沒指定 `model`（會沿用主對話強模型）的腳本，並附上規則。發生錯誤時一律放行 |

- **額度**：派給 AGY／Codex 時都讀即時額度，任一時段剩餘 10% 以下就由其他家頂上；重置後下一次派工自動恢復使用。
- **中斷接手**：AGY／Codex 做到一半斷額度時，已改的檔案留在工作樹，`delegate_*` 會把交接內容（執行期間改過的檔案、commit、最後輸出、完整 log 路徑）交給下一家；兩家都斷時，交接內容附在失敗結果的 `Hand-off for the next worker` 段落，由 Claude 接著完成。只適用寫入模式；檔案清單需要 git 儲存庫。
- **例外**：腳本加上 `// single-provider: 原因` 即放行；以 `resumeFromRunId` 接續與以名稱執行的已存 Workflow 不檢查。
- **安裝**：`npm run install:mcp`（或 `install.ps1 -Mcp`）會一併安裝代理與 hook，只增修自己的項目，並把原設定備份為 `~/.claude/settings.json.agent-delegation.bak`。安裝前就開著的 Claude session 要重開才載得到轉接代理。
- **移除**：`install.ps1 -Uninstall -Mcp -Target claude`。

---

## 沙箱邊界與 Windows 疑難排解

只有 **Codex** 的 `workspace-write` 提供 OS 沙箱限制。**AGY** 寫入模式使用 `--dangerously-skip-permissions`，**Claude CLI** 使用 `bypassPermissions`：兩者跳過權限提示，**不會被限制在 `work_dir`**。`work_dir` 是工作起始目錄；父代理仍須界定可修改檔案並審查 diff。`read-only` 分別映射為 AGY `plan`、Claude `plan`、Codex `read-only`；前兩者是 CLI 計畫模式，不能宣稱等同 OS 檔案隔離。`danger-full-access` 也沒有 workspace 沙箱邊界。

若 Codex 記錄 `helper_unknown_error: setup refresh had errors`，並出現 `write ACE failed ... open ACL target for update`，repo 資料夾可能由另一個（已孤立的）SID 擁有，導致 Windows 沙箱無法更新 ACL；這和 Git 的 `dubious ownership` 是同一個所有權問題。在**系統管理員**終端機，將 `<repo>` 換成受影響 repo 的絕對路徑後執行：

```powershell
takeown /F <repo> /R /D Y
```

修復所有權後重試；單純增加逾時不會修好 ACL。此處只是操作說明，不會自動修改主機設定。

---

## 退出碼與異常處理規範

| 退出碼 | 狀態含義 | 建議處理方式 |
|:---:|---|---|
| `0` | **成功 (Success)** | 讀取結果並驗證變更。 |
| `1` | **一般失敗 (Generic failure)** | 檢查 stderr 與完整 log。 |
| `10` | **單一供應商額度耗盡 (Single provider quota exceeded)** | 調度器嘗試健康備援；勿以私人 API Key 盲目重試。 |
| `75` | **所有供應商耗盡／拒絕遞迴委派 (All providers depleted / recursive delegation refused)** | 等待額度重置或移除遞迴派工；勿繞過深度防護。 |
| `78` | **設定／認證錯誤 (Config/auth error)** | 修復設定或執行對應登入；不當成額度耗盡。 |
| `79` | **環境失敗 (Environment failure)** | 例如 Codex Windows 沙箱設定失敗，或 Codex 連續 90 秒無法連上 API endpoint（`AGENT_DELEGATION_NETWORK_STALL_SEC`）；調度器會切換備援 (fails over)，查看 `attempts` 並修復環境。 |
| `124` | **逾時 (Timeout)** | 子代理 `timeout_sec` / `-TimeoutSec` 預設 `0` 不限時；正值限制執行，配額查詢另有逾時。 |
| `130` | **取消 (Cancelled)** | 使用者或呼叫端取消；子行程樹已終止。 |

退出碼唯一來源為 [`mcp-server/src/core/types.ts`](mcp-server/src/core/types.ts) 的 `EXIT_CODES`；README 與 SKILL 表格依此同步。

---

## 自動化測試與開發維護

本專案內建完整的 **零依賴 Node.js 原生測試套件**（基於 `node:test` 與 `node:assert`）：

```powershell
cd mcp-server

# 執行單元與整合測試套件，含使用測試替身的 Stdio JSON-RPC 測試
npm test

# 執行 TypeScript 型別檢查
npm run lint
```

---

## 專案目錄結構

### 兩套前端與同步規則

PowerShell wrappers 與 TypeScript MCP Server 是刻意保留的兩套前端：前者支援純終端／無 MCP 的環境，後者以原生 TypeScript 提供 MCP 工具，不透過 PowerShell 橋接。預設模型／effort 以 `mcp-server/src/core/defaults.ts` 為準，退出碼以 `mcp-server/src/core/types.ts` 為準；`tests/parity.Tests.ps1` 檢查兩套前端的預設模型與退出碼一致性。詳見 [架構與前端同步說明 (docs/architecture.md)](docs/architecture.md)。

PowerShell 腳本只存放於 `skills/agent-delegation-tools/scripts/`，技能說明只存放於 `skills/agent-delegation-tools/SKILL.md`；`install.ps1` 將此套件安裝到使用者技能目錄。從 repo 根目錄執行 parity 檢查：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/parity.Tests.ps1
```

```
.
├── mcp-server/                       # Model Context Protocol (MCP) Server 核心專案
│   ├── package.json                  # TypeScript / Node.js 專案配置
│   ├── tsconfig.json                 # TypeScript 編譯設定
│   └── src/
│       ├── index.ts                  # MCP Stdio Server 入口與 Tool 註冊
│       ├── core/                     # 核心基礎設施 (行程管理、路徑轉義、NTFS Junction、可執行檔快取)
│       │   ├── executables.ts
│       │   ├── junction.ts
│       │   ├── process.ts
│       │   └── types.ts
│       ├── services/
│       │   ├── quota/                # 原生配額查詢服務 (Codex JSON-RPC, Claude OAuth, AGY /usage, TTL 快取)
│       │   │   ├── agy-quota.ts
│       │   │   ├── claude-quota.ts
│       │   │   ├── codex-quota.ts
│       │   │   └── quota-service.ts
│       │   ├── invokers/             # 原生 CLI 呼叫器 (AGY, Codex, Claude)
│       │   │   ├── agy-invoker.ts
│       │   │   ├── claude-invoker.ts
│       │   │   └── codex-invoker.ts
│       │   └── dispatcher/           # 智慧調度服務 (動態負載均衡、並行 Worker Pool)
│       │       ├── delegate-service.ts
│       │       └── parallel-service.ts
│       ├── tools/                    # MCP 工具定義 (get_agent_quotas, delegate_task, delegate_parallel 等)
│       │   ├── quota.ts
│       │   ├── delegate.ts
│       │   └── invokers.ts
│       └── tests/                    # 零依賴原生 Node.js 單元與整合測試套件
│       │   ├── core.test.ts
│       │   ├── quota-parsers.test.ts
│       │   ├── quota-cache.test.ts
│       │   └── dispatcher.test.ts
├── README.md                         # 本專案說明文件 (MCP Server 核心指南)
├── AGENTS.md                         # 跨 Agent 協作規範
├── AI_HANDOFF.md                     # 即時共享專案記憶與交接手冊
├── docs/handoff-archive.md            # 2026-11-26 以前的交接歷史
├── docs/architecture.md               # 兩套前端架構與 Parity 同步規範
└── skills/agent-delegation-tools/scripts/ # PowerShell 腳本
```

---

## 附錄：終端獨立腳本備用參考 (Standalone CLI)

若需要在純 PowerShell 終端機環境中直接執行，從專案根目錄呼叫技能套件的封裝腳本：

- `.\skills\agent-delegation-tools\scripts\delegate.ps1 -TaskType implementation -Sandbox workspace-write "實作功能"`
- `.\skills\agent-delegation-tools\scripts\status.ps1 -Agent all`
- 驗證腳本：`powershell -ExecutionPolicy Bypass -File .\validate.ps1`

---

## 授權條款

本專案採用 [MIT License](LICENSE) 授權釋出。
