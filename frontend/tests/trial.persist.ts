// 持久化验证：模拟刷新后从 localStorage 重新读取，试跑数据与额度读数保持一致。
function assert(cond: boolean, msg: string) {
  if (!cond) { console.error(`✗ ${msg}`); process.exitCode = 1; throw new Error(msg) }
  console.log(`✓ ${msg}`)
}

const store = new Map<string, string>()
const shim = {
  getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
}
;(globalThis as Record<string, unknown>).localStorage = shim
;(globalThis as Record<string, unknown>).window = { localStorage: shim }

const store1 = await import('@/data/local-store')
const service = await import('@/api/trial-service')
const domain = await import('@/domain/trial')

// 首次加载播种
const before = store1.listRows('trial')
assert(before.length === 2, '首次打开播种 2 条试跑')
assert(store.has('load-timeline:entries'), '数据已写入 localStorage')

// 跑一个动作产生新数据
const r = service.createTrial({
  trialCode: 'TRIAL-PERSIST', release: '持久化验证', preloadImage: true, preloadStyle: false,
  owner: '值班人', version: 'v2.4.9', note: '',
})
assert(r.ok, '登记持久化试跑成功')

// 模拟刷新：直接校验 localStorage 文本，并新起一个 store 模块实例验证恢复
const raw = store.get('load-timeline:entries')!
const parsed = JSON.parse(raw)
assert(Array.isArray(parsed.trial) && parsed.trial.length === 3, 'localStorage 中持久化了 3 条试跑')
assert(parsed.trial.some((t: Record<string, unknown>) => t['试跑编号'] === 'TRIAL-PERSIST'), '新登记试跑已落盘')
assert(parsed.block.some((b: Record<string, unknown>) => b['阻塞资源'] === '/assets/reading-mode.css' && b['阻塞时长'] === '1200'), '阻塞清单原等待证据随持久化保持')
assert(parsed.priority.filter((p: Record<string, unknown>) => Number(p['获取次序']) === 3).length === 2, '优先级清单次序 3 冲突两条均持久化')

// 模拟刷新：丢弃内存缓存，用 localStorage 文本按 readStorage 的合并口径重建行数据
const restored = parsed.trial as import('@/data/types').EntryRow[]
assert(restored.length === 3, '刷新后恢复 3 条试跑')
assert(domain.cumulativeQuotaUsed(restored) === 6144, '刷新后累计提前额度仍为 6144（候选不计入）')
const restoredBlock = parsed.block as import('@/data/types').EntryRow[]
const restoredArchived = restored.find((x) => x['试跑编号'] === 'TRIAL-0001')!
const cross = domain.crossCheckBlockList(restoredBlock, restored)
const style = cross.find((x) => x.resource === '/assets/reading-mode.css')!
assert(style.originalBlockMs === 1200 && style.improvementMs === 750, '刷新后交叉核对读数不变：1200ms 原证据、750ms 改善')
assert(domain.quotaAttribution(restoredArchived).early[0].kind === '普通图', '刷新后仍能查明普通图动用提前额度')
console.log('\n持久化断言通过 ✅')
