// settings-gate.mjs — 用户路径级验证门：驱动真实 UI，断言 aishell 插件在页面生效
// 用法: node settings-gate.mjs <wsUrl>
// 断言（全部满足才 PASS）:
//   A. 会话输入区上方的凭据 chip 存在（"未配置凭据"/"No credentials" 或账号名 hint）
//   B. 点击 chip 后凭据表单弹出，含 Access Key / Secret Key 字段（credentials 插件生效）
//   C. 会话输入区出现 aishell/ 模型前缀（llm 插件生效）
// 0.0.1-alpha.26 起 Settings 侧栏不再有 AI Shell 节（chip 开表单取代区块），
// 断言 A/B 随之改到 chip 路径；表单本体（IAM 引导文案）作为 B 的一部分。
const WS = process.argv[2]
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

ws = new WebSocket(WS)
ws.onopen = async () => {
  // 等页面就绪（boot ready）
  for (let i = 0; i < 30; i++) {
    const ok = await evalPage('!!window.__DSH_BOOT__')
    if (ok) break
    await sleep(1000)
  }
  await sleep(2000)

  // 阶段1: 若停在 welcome 屏，驱动选 workspace
  const hasChooser = await evalPage(`(() => {
    const b = [...document.querySelectorAll('button, [role=button]')]
    return !!b.find(x => /choose workspace/i.test(x.innerText))
  })()`)
  if (hasChooser) {
    await evalPage(`(() => {
      const b = [...document.querySelectorAll('button, [role=button]')]
      b.find(x => /choose workspace/i.test(x.innerText))?.click()
      return 1
    })()`)
    await sleep(2500)
    // 目录选择器: 双击 project
    const sel = await evalPage(`(() => {
      const nodes = [...document.querySelectorAll('[role=treeitem], [role=option], li, [class*=node], [class*=row], [class*=item]')]
      const proj = nodes.find(n => n.innerText?.trim() === 'project' && n.offsetParent !== null)
      if (!proj) return 'NO_PROJECT'
      proj.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      proj.click()
      return 'OK'
    })()`)
    log(`  workspace 选择: ${sel}`)
    await sleep(1500)
    const opened = await evalPage(`(() => {
      const b = [...document.querySelectorAll('button')]
      const open = b.find(x => x.innerText.trim() === 'Open' && x.offsetParent !== null && !x.disabled)
      if (!open) return 'NO_OPEN'
      open.click()
      return 'OK'
    })()`)
    log(`  Open 点击: ${opened}`)
    await sleep(8000) // 等 application 批加载 + 主界面渲染
  } else {
    log('  (已有 workspace,跳过选择)')
  }

  // 阶段2: 驱动凭据 chip — 找到输入区上方的 chip 并点击，弹出凭据表单
  // chip 的稳定特征是它的可见文案（未配置态的警告词或已配置态的 AK hint）；
  // 表单弹出后 body 会出现 Access Key / Secret Key 字段与 IAM 引导。
  const chipState = await evalPage(`(() => {
    const els = [...document.querySelectorAll('button, [role=button], span')]
    const unconfigured = els.find(x => /未配置凭据|No credentials/i.test(x.innerText || '') && x.offsetParent !== null)
    return unconfigured ? 'unconfigured' : 'configured-or-absent'
  })()`)
  const clicked = await evalPage(`(() => {
    const els = [...document.querySelectorAll('button, [role=button]')]
    const chip = els.find(x => /未配置凭据|No credentials/i.test(x.innerText || '') && x.offsetParent !== null)
      ?? els.find(x => x.getAttribute('title')?.length > 0 && /AK|HW|huawei/i.test(x.getAttribute('title') || '') && x.offsetParent !== null)
    if (!chip) return 'NO_CHIP'
    chip.click()
    return 'OK'
  })()`)
  log(`  凭据 chip 状态: ${chipState}, 点击: ${clicked}`)
  await sleep(2500)

  // 阶段3: 断言
  const text = await evalPage('document.body.innerText') || ''
  const flat = text.replace(/\n/g, ' | ')
  const A = chipState === 'unconfigured' || clicked !== 'NO_CHIP'
  const B = /Access Key/.test(flat) && /Secret Key/.test(flat) && /IAM|API Explorer/i.test(flat)
  const C = /aishell\//.test(flat)
  results.push(['A. 输入区凭据 chip 存在', A])
  results.push(['B. 点击 chip 弹出凭据表单（AK/SK + IAM 引导）', B])
  results.push(['C. aishell/ 模型前缀(llm 网关)', C])

  for (const [name, ok] of results) log(`${ok ? 'PASS' : 'FAIL'}: ${name}`)
  const failed = results.filter(r => !r[1]).length
  log(failed === 0 ? '== settings-gate: ALL PASS ==' : `== settings-gate: ${failed} FAILED ==`)
  log('  页面文本样本: ' + flat.slice(0, 400))
  process.exit(failed === 0 ? 0 : 1)
}
ws.onerror = (e) => { console.log('FAIL: ws error', e.message || ''); process.exit(1) }
setTimeout(() => { console.log('FAIL: gate timeout'); process.exit(1) }, 120000)
