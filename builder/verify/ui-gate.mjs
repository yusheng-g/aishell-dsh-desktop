// ui-gate.mjs — 用户路径级验证门：驱动真实 UI，断言 aishell 插件在页面生效
// 用法: node ui-gate.mjs <wsUrl> [projectDir]
//   <wsUrl>       CDP 页面的 webSocketDebuggerUrl
//   [projectDir]  可导入为 workspace 的目录（默认 $HOME/project）
// 断言（全部满足才 PASS）:
//   A. 会话输入区上方的凭据 chip 存在（aria-label 契约锚点，credentials 插件注册）
//   B. 点击 chip 后凭据表单弹出（role=group + AK/SK 输入框 aria-label，credentials 插件生效）
//   C. 页面出现 aishell/ 模型前缀（llm 网关注册的 provider 路由）
//
// 锚点纪律（2026-10-18 改写）：断言认"元素的无障碍契约"（aria-label / role），
// 不认"元素上印的字"（innerText）。前者的值就是读屏软件念给盲人用户的功能名，
// 改视觉文案不动它，功能变更才动它 —— 检查恰好在"需要人来看"的时刻才断。
// AK/SK 输入框的 aria-label 在中英两种词典里都是 "Access Key"/"Secret Key"
// （华为云控制台词汇，插件刻意不翻译），是全表单最稳的锚。
// 已知例外（各自标脆）:
//   - C 的 aishell/ 前缀是底座把 provider/modelId 拼进输入区的展示串，无 aria 锚，
//     文案匹配保留；
//   - workspace 芯片的 aria-label 是本地化的 hero.chooseWorkspace（默认英文）。
//
// 命名：这是"界面层"的门（与 verify.sh 的安装/服务层互补），不绑死任何页面 —
// 出生时断言 Settings 侧栏（settings-gate），0.0.1-alpha.26 起 Settings 无 AI Shell
// 节（chip 开表单取代区块），断言 A/B 移到 chip 路径时随之更名。
//
// 环境前提：workspace 选择需走页面内 browse 选择器。装了 zenity 且有 DISPLAY 的
// 机器上 auto 后端解析为原生对话框（CDP 驱动不到）；临时绕法是给 App 进程一个
// 不含 zenity 所在目录的 PATH（如 PATH=/opt/node24/bin），环境变量只影响该进程、
// 退出即还原 —— 配 Xvfb 显示即可在本机全程驱动。
const WS = process.argv[2]
const PROJECT_DIR = process.argv[3] || `${process.env.HOME ?? '/tmp'}/project`
if (!WS) { console.log('FAIL: no wsUrl'); process.exit(1) }

const send = (id, method, params) => ws.send(JSON.stringify({ id, method, params }))
let ws
const results = []

function log(line) { console.log(line) }

async function evalPage(expr, waitMs = 0) {
  return new Promise((resolve) => {
    const id = Math.floor(Math.random() * 1e6)
    const onMsg = (m) => {
      const r = JSON.parse(m.data)
      if (r.id === id) { ws.removeEventListener('message', onMsg); resolve(r.result?.result?.value) }
    }
    ws.addEventListener('message', onMsg)
    if (waitMs) setTimeout(() => send(id, 'Runtime.evaluate', { expression: expr, returnByValue: true }), waitMs)
    else send(id, 'Runtime.evaluate', { expression: expr, returnByValue: true })
    setTimeout(() => { ws.removeEventListener('message', onMsg); resolve(undefined) }, 20000)
  })
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// 无障碍契约锚点值（插件词典里两种语言的实际取值；chip 未配置态的 aria-label）。
const CHIP_ARIA = ['未配置凭据', 'No credentials']
// browse 目录选择器的 path 输入框锚点：aria-label="Edit path"
// （dsh-client-ui-directory-picker-browse 词典 browser.editPath，中英同值）。
const PATH_INPUT_SEL = 'input[aria-label="Edit path"]'

ws = new WebSocket(WS)
ws.onopen = async () => {
  // 等页面就绪（boot ready）
  for (let i = 0; i < 30; i++) {
    const ok = await evalPage('!!window.__DSH_BOOT__')
    if (ok) break
    await sleep(1000)
  }
  await sleep(2000)

  // 阶段1: 若停在 welcome 屏，驱动导入 workspace（browse 选择器全程页面内）
  const hasChooser = await evalPage(`(() => {
    const b = [...document.querySelectorAll('button')]
    return !!b.find(x => x.getAttribute('aria-label') === 'Choose workspace')
  })()`)
  if (hasChooser) {
    await evalPage(`(() => {
      [...document.querySelectorAll('button')].find(x => x.getAttribute('aria-label') === 'Choose workspace')?.click()
      return 1
    })()`)
    // add-only 菜单自动进入目录选择流。browse 对话框默认渲染目录列表 + 面包屑，
    // path 输入框要先点面包屑栏右侧的 Edit-path 按钮（aria-label 同名）才展开。
    const editBtn = await evalPage(`(() => {
      const btn = [...document.querySelectorAll('button[aria-label="Edit path"]')]
        .find(b => b.offsetParent !== null && !b.disabled)
      if (!btn) return 'NO_EDIT_BTN'
      btn.click()
      return 'OK'
    })()`)
    let input = null
    for (let i = 0; i < 6 && !input; i++) {
      input = await evalPage(`!!document.querySelector('${PATH_INPUT_SEL}')`)
      if (!input) await sleep(800)
    }
    log(`  browse 选择器 Edit-path 按钮: ${editBtn}, path 输入框: ${input ? 'FOUND' : 'NOT_FOUND'}`)
    // 填路径 + Enter 提交。打字只挂起草稿（Open 保持 disabled），Enter 才触发
    // land(closeEditor) —— 结算目录、清 draftPending、点亮 Open。真实用户的
    // 提交手势就是回车，这里走同一条路。
    const typed = await evalPage(`(() => {
      const inp = document.querySelector('${PATH_INPUT_SEL}')
      if (!inp) return 'NO_INPUT'
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(inp, ${JSON.stringify(PROJECT_DIR)})
      inp.dispatchEvent(new Event('input', { bubbles: true }))
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))
      return 'OK'
    })()`)
    log(`  路径填入+Enter: ${typed}`)
    // 草稿目录要经防抖扫描落地（draftPending 清空、targetPath 就位）Open 才亮。
    // 死等不如轮询按钮态：disabled=false 即结算完成。
    let openReady = false
    for (let i = 0; i < 12 && !openReady; i++) {
      openReady = await evalPage(`(() => {
        const open = [...document.querySelectorAll('button')]
          .find(b => b.offsetParent !== null && b.innerText.trim() === 'Open')
        return open ? !open.disabled : false
      })()`) === true
      if (!openReady) await sleep(1000)
    }
    log(`  Open 就绪: ${openReady}`)
    const opened = await evalPage(`(() => {
      const open = [...document.querySelectorAll('button')]
        .find(b => b.offsetParent !== null && b.innerText.trim() === 'Open' && !b.disabled)
      if (!open) return 'NO_OPEN'
      open.click()
      return 'OK'
    })()`)
    log(`  Open 点击: ${opened}`)
    await sleep(8000) // 等 workspace 采纳 + 主界面渲染
  } else {
    log('  (已有 workspace,跳过选择)')
  }

  // 阶段2: 驱动凭据 chip — aria-label 契约锚点（未配置态词典值），点击弹表单
  const chipState = await evalPage(`(() => {
    const aria = ${JSON.stringify(CHIP_ARIA)}
    const chip = [...document.querySelectorAll('button')]
      .find(x => aria.includes(x.getAttribute('aria-label') || '') && x.offsetParent !== null)
    return chip ? 'unconfigured' : 'absent'
  })()`)
  const clicked = await evalPage(`(() => {
    const aria = ${JSON.stringify(CHIP_ARIA)}
    const chip = [...document.querySelectorAll('button')]
      .find(x => aria.includes(x.getAttribute('aria-label') || '') && x.offsetParent !== null)
    if (!chip) return 'NO_CHIP'
    chip.click()
    return 'OK'
  })()`)
  log(`  凭据 chip 状态: ${chipState}, 点击: ${clicked}`)
  await sleep(2500)

  // 阶段3: 断言（A/B 认无障碍契约；C 认展示串，见头部"已知例外"）。
  // B 必须在关表单前取证；表单开着会接管输入区（C 读不到模型前缀），
  // 所以 B 取证 → Cancel 关表单 → C 再读普通输入区。
  const B = await evalPage(`(() => {
    const ak = [...document.querySelectorAll('input[aria-label="Access Key"]')].filter(i => i.offsetParent !== null).length > 0
    const sk = [...document.querySelectorAll('input[aria-label="Secret Key"]')].filter(i => i.offsetParent !== null).length > 0
    const group = [...document.querySelectorAll('[role="group"]')].some(g => g.offsetParent !== null && g.contains(document.querySelector('input[aria-label="Access Key"]')))
    return ak && sk && group
  })()`) === true
  await evalPage(`(() => {
    const cancel = [...document.querySelectorAll('button')]
      .find(b => b.offsetParent !== null && /Cancel|取消/.test(b.innerText.trim()))
    cancel?.click()
    return 1
  })()`)
  await sleep(1500)
  const A = chipState === 'unconfigured'
  const text = await evalPage('document.body.innerText') || ''
  const flat = text.replace(/\n/g, ' | ')
  const C = /aishell\//.test(flat)
  results.push(['A. 输入区凭据 chip 存在（aria-label 契约）', A])
  results.push(['B. 点击 chip 弹出凭据表单（role=group + AK/SK aria-label）', B])
  results.push(['C. aishell/ 模型前缀(llm 网关，文案匹配)（脆）', C])

  for (const [name, ok] of results) log(`${ok ? 'PASS' : 'FAIL'}: ${name}`)
  const failed = results.filter(r => !r[1]).length
  log(failed === 0 ? '== ui-gate: ALL PASS ==' : `== ui-gate: ${failed} FAILED ==`)
  log('  页面文本样本: ' + flat.slice(0, 400))
  process.exit(failed === 0 ? 0 : 1)
}
ws.onerror = (e) => { console.log('FAIL: ws error', e.message || ''); process.exit(1) }
setTimeout(() => { console.log('FAIL: gate timeout'); process.exit(1) }, 180000)
