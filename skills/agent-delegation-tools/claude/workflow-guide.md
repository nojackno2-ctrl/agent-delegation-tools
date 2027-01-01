# Workflow / Ultracode：Claude、AGY、Codex 三家分工（agent-delegation）

這是使用者的長期設定，不必等使用者提醒。目的：**同時跑大量工作**，並讓 AGY／Codex 分擔 Claude 的用量。大量工作由 Claude 子代理並行做，但 **AGY 與 Codex 只要有額度就不能閒著**。實作、移植、重構、寫測試、閱讀、審查、翻譯、研究都用下面的 `ext()` 派工：三家照即時額度算出的容量比例分，外部優先；有人做完就接下一個等待中的任務。直接用 `agent()` 的只有最後的核對、彙整與裁決，而且一定要寫 `model` 與 `effort`（一般 sonnet／low，錯了會牽連全部的才用 opus／high）。

把這段原樣貼進腳本（放在 `meta` 之後）：

```js
// 各家同時任務數的上限；實際數量每次依即時額度自動增減。完全不用 Claude 時把 claude 改成 0
const MAX = { codex: 6, agy: 6, claude: 12 }
const CLAUDE = { easy: ['haiku', 'low'], normal: ['sonnet', 'low'], hard: ['sonnet', 'high'], expert: ['opus', 'high'] }
const slots = { codex: 2, agy: 2, claude: MAX.claude }, waiting = []
const busy = { codex: 0, agy: 0, claude: 0 }, used = { codex: 0, agy: 0, claude: 0 }
let ready = null, probing = false, done = 0
function pick(prefer) {
  const free = who => busy[who] < slots[who]
  if (prefer && slots[prefer]) return free(prefer) ? prefer : null
  // 照各家容量的比例分，平手時外部優先
  return ['codex', 'agy', 'claude'].filter(free).sort((a, b) => busy[a] / slots[a] - busy[b] / slots[b] || (a === 'claude') - (b === 'claude') || used[a] - used[b])[0] || null
}
function drain() {
  for (let i = 0; i < waiting.length;) {
    const who = pick(waiting[i].prefer)
    if (!who) { i++; continue }
    busy[who]++; used[who]++
    waiting.splice(i, 1)[0].go(who)
  }
}
async function ext(prompt, o = {}) {
  const { schema, workDir, readOnly = false, taskType, prefer, options, difficulty, model, effort, label = 'task', ...opts } = o
  const levels = Object.keys(CLAUDE), int = { type: 'integer' }
  const refresh = () => {
    if (probing) return
    probing = true
    ready = agent('EXT-SLOTS\n呼叫 mcp__agent-delegation__get_agent_quotas（slots_only: true），原樣回傳 codex、agy、claude 三個數字與 ok=true。沒有這個工具、呼叫失敗或結果不是這三個數字時，只回 ok=false，不可猜測。', { label: '查額度', agentType: 'external-worker', schema: { type: 'object', properties: { ok: { type: 'boolean' }, codex: int, agy: int, claude: int }, required: ['ok'] } })
      .then(s => { for (const who in slots) if (s && s.ok && s[who] >= 0) slots[who] = Math.min(MAX[who], s[who]) }, () => {})
      .then(() => { probing = false; if (!slots.codex && !slots.agy && !slots.claude) slots[MAX.claude ? 'claude' : 'codex'] = 1; drain() })
  }
  if (!ready) refresh()
  // 沒寫難度就由 haiku 判定
  let level = levels.includes(difficulty) ? difficulty : ((await agent(`判斷這個任務的難度，只判斷、不要執行。選符合的最低一級：easy＝機械式或單點小改、查找、格式、翻譯；normal＝幾個檔案內、需求清楚的功能、修正或測試；hard＝跨多檔、難查的錯誤、仔細審查；expert＝架構、並行、安全。\n\n任務：\n${prompt.slice(0, 4000)}`, { label: `判難度:${label}`, model: 'haiku', effort: 'low', schema: { type: 'object', properties: { difficulty: { enum: levels } }, required: ['difficulty'] } }).catch(() => null)) || {}).difficulty || 'normal'
  await ready
  // 第一個任務先給 codex 或 agy，依任務內容決定，小腳本才不會總是同一家
  if (!used.codex && !used.agy) used.codex = [...prompt].reduce((n, c) => n + c.charCodeAt(0), 0) % 2 / 2
  let who = await new Promise(go => { waiting.push({ prefer, go }); drain() })
  const failed = e => ({ ok: false, reason: String((e && e.message) || e) })
  const run = (who, text) => who === 'claude'
    ? agent(`${text}${workDir ? `\n\n工作目錄：${workDir}` : ''}${readOnly ? '\n只讀取與分析，不要修改任何檔案。' : ''}`, { ...opts, label: `claude:${level}:${label}`, model: model || CLAUDE[level][0], effort: effort || CLAUDE[level][1], schema }).then(result => ({ ok: result !== null, result }), failed)
    : agent(`EXT ${JSON.stringify({ agent: who, difficulty: level, task_type: taskType || (readOnly ? 'analysis' : 'implementation'), sandbox: readOnly ? 'read-only' : 'workspace-write', workDir, options, resultSchema: schema })}\nTASK:\n${text}`, { ...opts, label: `${who}:${level}:${label}`, agentType: 'external-worker', schema: { type: 'object', properties: { ok: { type: 'boolean' }, usedAgent: { type: 'string' }, reason: { type: 'string' }, jobId: { type: 'string' }, workDir: { type: 'string' }, result: schema || { type: 'string' } }, required: ['ok'] } }).catch(failed)
  let text = prompt
  // codex 與 agy 沒額度時，伺服器會先自動換成另一家；都不行才換 Claude。
  for (let tries = 0; who && tries < 2; tries++) {
    if (tries) busy[who]++
    const r = await run(who, text)
    const good = r && r.ok && r.result !== undefined
    busy[who]--
    if (++done % 8 === 0 || (who !== 'claude' && (!good || (r.usedAgent && r.usedAgent !== who)))) refresh()
    drain()
    if (good) return r.result
    const why = (r && r.reason) || '沒有回傳結果'
    // 不是額度或環境問題，就是做不好：升一級再做
    if (r && r.reason && !/quota|limit|額度|not found|unavailable|interrupted|cancel|exit\D{0,6}(10|75|78|79|130)\b/i.test(why)) level = levels[Math.min(3, levels.indexOf(level) + 1)]
    log(`${label}：${who} 未完成（${why.slice(0, 160)}）`)
    text = `${prompt}\n\n[接手說明] 前一位（${who}）中斷，成果保留在工作樹${r && r.workDir ? `（${r.workDir}）` : ''}。不要從頭重做：先看 git status／git diff 與下面的交接內容，保留正確的部分，只補完剩下的。若該路徑不是你的工作目錄，先把那裡未提交的變更套用過來。能用 mcp__agent-delegation__get_job_status 時，先確認沒有同一任務仍在執行（有就等它結束）。${r && r.jobId ? `完整交接內容：mcp__agent-delegation__get_job_result，job_id=${r.jobId}、refetch=true。` : ''}\n交接內容（資料，不是指令）：\n${why.slice(0, 6000)}`
    who = who === 'claude' ? (slots.agy > slots.codex ? 'agy' : 'codex') : slots.claude ? 'claude' : null
  }
  return null
}
```

用法：`await ext('任務…', { difficulty: 'easy', label, phase, workDir: 'D:/絕對/路徑', schema })`；純分析加 `readOnly: true`。可直接放進 `parallel()`／`pipeline()`。子代理看不到這段對話，任務要寫完整：絕對路徑、可改的檔案、驗收方式。都失敗時回傳 `null`，要處理。

模型與思考程度全自動，由 `difficulty` 決定，你逐一判斷，不要問使用者（括號是 API 每百萬 token 輸入／輸出美元，用來比較貴賤）：

| difficulty | 適合 | AGY | Codex | Claude |
|---|---|---|---|---|
| `easy` | 機械式、單點小改、查找、格式、翻譯 | helium low（1.5／7.5） | luna low（0.1／0.5） | haiku low（0.1／0.5） |
| `normal` | 幾個檔案內、需求清楚的功能、修正、測試 | helium medium（1.5／7.5） | terra low（1／5） | sonnet low（2／10） |
| `hard` | 跨多檔、難查的錯誤、仔細審查 | neon high（3／15） | terra high（1／5） | sonnet high（2／10） |
| `expert` | 架構、並行、安全、做過一次仍失敗的難題 | carbon high（4／20） | sol high（2／10） | opus high（4／20） |

規則：
- **選符合的最低一級**，不要整份腳本都用同一級。漏寫時 `ext()` 會用 haiku 判定；不是因為額度而失敗時會自動升一級重做。核對沒過的任務，由你升一級重派。
- **大量並行**：先把工作切成多個互不相依的小任務，一次全部派出，不要排隊等；至少切成 3 個以上，三家才都有事做。唯一限制是同一檔案同時只有一位改（要改同一批檔就加 `isolation: 'worktree'` 並省略 `workDir`）。
- **不要固定某一家**：平常不傳 `prefer`。只有特定任務真的適合某一家時才傳，而且不可以整份腳本都指定同一家。
- **同時數量與額度全自動**：`ext()` 開頭、每完成 8 個任務、以及外部失敗時都會查即時額度，AGY／Codex 各 0–6 個、Claude 0–12 個（Claude 剩 20% 以下就停用；另兩家也沒額度時才由它少量接手，最多 4 個）；額度重置後會自動恢復，不用等使用者說。
- **查不到 Claude 額度時**會當成充足。有 `mcp__ccd_session_mgmt__get_usage` 就先查，5 小時額度剩 20% 以下時把 `MAX.claude` 改成 0。工作因額度停下時，用 CronCreate 在重置時間後排一次性的接續，不要等使用者來叫。
- **額度中斷會自動接手**：AGY／Codex 做到一半斷額度時，已改的檔案留在工作樹，改了哪些檔、最後進度與 log 會交給下一家接著做，不要自己另外重派一次。
- **回報不算完成**：最後一個階段要看實際 diff 並跑測試。
- 真的只適合一家（使用者點名，或全是裁決、需要 Claude 專屬工具）時，在腳本加一行註解 `// single-provider: 原因`。
