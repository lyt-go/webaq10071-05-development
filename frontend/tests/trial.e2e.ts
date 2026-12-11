// 发布试跑端到端逻辑验证（Node 内存环境，不依赖浏览器）。
// 用内存 localStorage 模拟浏览器持久化，跑通额度判定、阻塞、入口转换、补办、复核与 8192 不变量。
function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error(`✗ ${msg}`)
    process.exitCode = 1
    throw new Error(msg)
  } else {
    console.log(`✓ ${msg}`)
  }
}

const store = new Map<string, string>()
const localStorageShim = {
  getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
}
;(globalThis as Record<string, unknown>).localStorage = localStorageShim
;(globalThis as Record<string, unknown>).window = { localStorage: localStorageShim }

const { SEED_ROWS } = await import('@/data/seed')
const { listRows, resetRows } = await import('@/data/local-store')
const trialDomain = await import('@/domain/trial')
const service = await import('@/api/trial-service')

// ---------- 场景 0：种子数据自检 ----------
const seedTrials = listRows('trial')
assert(seedTrials.length === 2, '种子数据含 2 条发布试跑')
const archived = seedTrials.find((r) => r['试跑编号'] === 'TRIAL-0001')!
assert(trialDomain.usedQuotaOf(archived) === 6144, 'TRIAL-0001 实际提前额度为 6144（仅普通图）')
assert(trialDomain.cumulativeQuotaUsed(seedTrials) === 6144, '候选待跑不计入，累计已用额度 6144')
assert(trialDomain.cumulativeQuotaUsed(seedTrials) <= 8192, '累计提前取得不超过 8192 字节')
assert(trialDomain.IMAGE_BYTES === 6144 && trialDomain.STYLE_BYTES === 5120, '素材体积：普通图 6144、阅读样式 5120')
assert(trialDomain.MATERIAL_TOTAL === 11264, '素材合计 11264 字节')

// 加载优先级清单冲突（普通图与阅读样式同为次序 3）
const conflicts = trialDomain.detectPriorityConflicts(listRows('priority'))
assert(conflicts.some((c) => c.order === 3 && c.resources.length === 2), '加载优先级清单检测到次序 3 的两项冲突')

// 阻塞清单 × 生产资源请求记录交叉核对（已归档试跑）
const cross = trialDomain.crossCheckBlockList(listRows('block'), seedTrials)
const styleRow = cross.find((r) => r.resource === '/assets/reading-mode.css')!
assert(styleRow.originalBlockMs === 1200, '阻塞清单保留阅读样式原等待证据 1200ms（入口变更前）')
assert(styleRow.early === false, '阅读样式未动用提前传输额度')
assert(styleRow.measuredWaitMs === 450, '生产资源请求记录实测阅读样式等待 450ms')
assert(styleRow.improvementMs === 750, '阅读样式等待改善 1200-450=750ms')
const imageRow = cross.find((r) => r.resource === '/assets/article-hero.jpg')
assert(!imageRow, '普通图不在阻塞清单（仅阻塞清单内资源逐行对账）')

// 复核视角的额度归属
const attribution = trialDomain.quotaAttribution(archived)
assert(attribution.early.length === 1 && attribution.early[0].kind === '普通图', '动用提前额度的是普通图')
assert(attribution.onDemand.length === 1 && attribution.onDemand[0].kind === '阅读样式', '进入后才等待的是阅读样式')

// ---------- 场景 1：剩余额度不足 → 候选被阻塞，不产生提前传输 ----------
const blocked = service.startTrial(2) // 种子里的 TRIAL-0002（候选待跑，计划提前 6144）
assert(blocked.ok === false, '6144+6144=12288 超 8192，候选发布被阻塞')
const stillPending = listRows('trial').find((r) => Number(r.id) === 2)!
assert(stillPending.status === '候选待跑', '被阻塞的试跑保持候选待跑，未进入试跑中')
assert(trialDomain.usedQuotaOf(stillPending) === 0, '被阻塞试跑没有动用任何提前额度')
assert(trialDomain.cumulativeQuotaUsed(listRows('trial')) === 6144, '阻塞不改变累计额度（仍为 6144）')

// ---------- 场景 2：从种子状态撤回全部试跑后，完整跑通一次成功试跑 ----------
// resetRows 回到种子数据；把种子试跑全部撤回，腾出一个干净的 8192 额度环境。
resetRows('trial')
for (const seed of listRows('trial')) service.withdrawTrial(Number(seed.id))
let rows = listRows('trial')
assert(rows.every((r) => r.status === '已撤回'), '种子试跑全部撤回')
assert(trialDomain.cumulativeQuotaUsed(rows) === 0, '撤回后累计提前额度归零')

const created = service.createTrial({
  trialCode: 'TRIAL-E2E',
  release: '阅读入口排版优化 v2.4.1',
  preloadImage: true,
  preloadStyle: false,
  owner: '值班人',
  version: 'v2.4.1',
  note: '',
})
assert(created.ok, '登记候选试跑成功')
rows = listRows('trial')
const id = rows.find((r) => r['试跑编号'] === 'TRIAL-E2E')!.id
assert(rows.find((r) => Number(r.id) === id)!.status === '候选待跑', '新试跑初始为候选待跑')
assert(trialDomain.cumulativeQuotaUsed(rows) === 0, '候选待跑阶段额度为 0（启动才判定）')

const started = service.startTrial(id)
assert(started.ok, '额度判定通过并启动（6144 ≤ 8192）')
rows = listRows('trial')
const runningRow = rows.find((r) => Number(r.id) === id)!
assert(runningRow.status === '试跑中', '试跑进入试跑中')
assert(trialDomain.usedQuotaOf(runningRow) === 6144, '普通图提前传输占用 6144 字节')
const resAfterStart = trialDomain.parseResources(runningRow)
assert(resAfterStart.find((r) => r.kind === '普通图')!.status === '已开始传输', '普通图已经开始传输')

// 同一次试跑内两项获取次序均为 3 的冲突已登记
assert(String(runningRow['冲突次序']).includes('获取次序均为 3'), '试跑内记录了次序 3 的冲突优先次序')

// 普通图未开始传输时不允许转入口（新试跑先验证守卫：构造一个未启动素材场景）
const guardTrial = service.createTrial({
  trialCode: 'TRIAL-GUARD', release: '守卫测试', preloadImage: false, preloadStyle: false,
  owner: '值班人', version: 'v2.4.1', note: '',
})
assert(guardTrial.ok, '守卫试跑登记成功')
const guardId = listRows('trial').find((r) => r['试跑编号'] === 'TRIAL-GUARD')!.id
const guardStart = service.startTrial(guardId)
assert(guardStart.ok, '零提前额度试跑也可启动')
const guardSwitch = service.switchEntry(guardId, '阅读模式页')
assert(guardSwitch.ok === false, '普通图未开始传输时禁止转换入口')

// 正式转换入口
const switched = service.switchEntry(id, '阅读模式页')
assert(switched.ok, '普通图已开始传输，值班人成功转到阅读入口')
rows = listRows('trial')
assert(rows.find((r) => Number(r.id) === id)!['入口指向'] === '阅读模式页', '入口指向已变更为阅读模式页')
const resAfterSwitch = trialDomain.parseResources(rows.find((r) => Number(r.id) === id)!)
assert(resAfterSwitch.find((r) => r.kind === '阅读样式')!.waitedAfterEntry === true, '阅读样式进入后才需要等')
assert(resAfterSwitch.find((r) => r.kind === '阅读样式')!.early === false, '阅读样式未提前取得')

// 结束试跑
const finished = service.finishTrial(id, 450)
assert(finished.ok, '试跑结束')
rows = listRows('trial')
const finishedRow = rows.find((r) => Number(r.id) === id)!
assert(finishedRow.status === '已结束', '状态流转到已结束')
const requests = trialDomain.parseRequests(finishedRow)
assert(requests.find((r) => r.kind === '普通图')!.phase === '提前传输', '生产请求记录：普通图为提前传输')
assert(requests.find((r) => r.kind === '阅读样式')!.phase === '进入后取得', '生产请求记录：阅读样式为进入后取得')
assert(requests.find((r) => r.kind === '阅读样式')!.waitMs === 450, '阅读样式记录进入后等待 450ms')
assert(finishedRow['实际提前额度'] === '6144', '实际提前额度记账 6144 字节')

// 累计额度：主试跑 6144 + 守卫试跑 0 = 6144，仍 ≤ 8192
assert(trialDomain.cumulativeQuotaUsed(listRows('trial')) === 6144, '两试跑累计提前 6144，未超 8192')

// 放弃提前传输的阅读样式，在真正办理时正常取得
const fulfilled = service.fulfillOnDemand(id, '阅读样式')
assert(fulfilled.ok, '阅读样式在真正办理时补办取得成功')
const resAfterFulfill = trialDomain.parseResources(listRows('trial').find((r) => Number(r.id) === id)!)
assert(resAfterFulfill.find((r) => r.kind === '阅读样式')!.status === '正式取得', '阅读样式状态为正式取得')
assert(trialDomain.cumulativeQuotaUsed(listRows('trial')) === 6144, '补办取得不增加提前额度')

// 提前传输的素材不能补办
const doubleFulfill = service.fulfillOnDemand(id, '普通图')
assert(doubleFulfill.ok === false, '已提前传输的普通图无需补办，服务拒绝')

// 复核归档：交叉核对阻塞清单
const checkRows = trialDomain.crossCheckBlockList(listRows('block'), listRows('trial')).map((item) => ({
  resource: item.resource,
  originalBlockMs: item.originalBlockMs,
  measuredWaitMs: item.measuredWaitMs,
  early: item.usedEarlyQuota,
}))
const reviewed = service.reviewTrial(id, checkRows)
assert(reviewed.ok, '复核归档成功')
const archivedRow = listRows('trial').find((r) => Number(r.id) === id)!
assert(archivedRow.status === '已复核归档', '状态流转到已复核归档')
assert(String(archivedRow['复核结论']).includes('等待改善'), '复核结论含等待改善读数')
assert(String(archivedRow['复核结论']).includes('6144'), '复核结论含实际提前额度 6144')

// 入口变更后阻塞清单原等待证据仍保持
const blockStyle = listRows('block').find((r) => r['阻塞资源'] === '/assets/reading-mode.css')!
assert(Number(blockStyle['阻塞时长']) === 1200, '入口变更后阻塞清单原等待证据仍为 1200ms')
const crossAfter = trialDomain.crossCheckBlockList(listRows('block'), listRows('trial'))
const styleAfter = crossAfter.find((r) => r.resource === '/assets/reading-mode.css')!
assert(styleAfter.improvementMs === 750 && styleAfter.usedEarlyQuota === false, '两页面交叉核对：改善 750ms、未占提前额度')

// ---------- 场景 3：撤回释放额度，再跑一次仍不超 8192 ----------
service.withdrawTrial(guardId)
assert(trialDomain.cumulativeQuotaUsed(listRows('trial')) === 6144, '撤回守卫试跑后额度仍为 6144（它本就为 0）')

const second = service.createTrial({
  trialCode: 'TRIAL-E2E-2', release: '第二次限速试跑', preloadImage: false, preloadStyle: true,
  owner: '值班人', version: 'v2.4.2', note: '',
})
const secondId = listRows('trial').find((r) => r['试跑编号'] === 'TRIAL-E2E-2')!.id
const secondStart = service.startTrial(secondId) // 6144 + 5120 = 11264 > 8192
assert(secondStart.ok === false, '再提前 5120 会使累计达 11264，超 8192 被阻塞')
assert(trialDomain.cumulativeQuotaUsed(listRows('trial')) === 6144, '被阻塞的第二次试跑不增加累计额度')

// 撤回第一次试跑后，额度释放，同样的第二次试跑可以启动
service.withdrawTrial(id)
assert(trialDomain.cumulativeQuotaUsed(listRows('trial')) === 0, '撤回主试跑后累计额度释放为 0')
const retryStart = service.startTrial(secondId)
assert(retryStart.ok, '额度释放后第二次试跑（5120）启动成功')
assert(trialDomain.cumulativeQuotaUsed(listRows('trial')) === 5120, '累计提前 5120，仍不超过 8192')

// ---------- 场景 4：两项都提前（11264）任何空额度下都被阻塞 ----------
service.withdrawTrial(secondId)
const both = service.createTrial({
  trialCode: 'TRIAL-BOTH', release: '两项同时提前', preloadImage: true, preloadStyle: true,
  owner: '值班人', version: 'v2.4.3', note: '',
})
const bothId = listRows('trial').find((r) => r['试跑编号'] === 'TRIAL-BOTH')!.id
const bothStart = service.startTrial(bothId)
assert(bothStart.ok === false, '普通图+阅读样式同时提前为 11264 字节，超 8192 上限被阻塞')
assert(trialDomain.cumulativeQuotaUsed(listRows('trial')) === 0, '阻塞不占用额度')

// 最终不变量
assert(trialDomain.cumulativeQuotaUsed(listRows('trial')) <= 8192, '最终不变量：所有限速试跑提前取得总量不超过 8192 字节')
console.log(`\nSEED 模块数: ${Object.keys(SEED_ROWS).length}，trial 已纳入种子与持久化体系`)
console.log('\n全部断言通过 ✅')
