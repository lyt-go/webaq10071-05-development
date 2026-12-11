import { listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow } from '@/data/types'
import {
  ACTION_RULES,
  IMAGE_BYTES,
  MATERIAL_TOTAL,
  QUOTA_LIMIT,
  RESOURCE_IMAGE,
  RESOURCE_STYLE,
  STYLE_BYTES,
  cumulativeQuotaUsed,
  detectTrialConflicts,
  isFinished,
  isRunning,
  parseResources,
  quotaAllows,
  usedQuotaOf,
  validate,
  type ProductionRequest,
  type ResourceKind,
  type TrialResource,
} from '@/domain/trial'

const MODULE_KEY = 'trial'

export interface CreateTrialInput {
  trialCode: string
  release: string
  // 候选发布是否打算把普通图放进提前传输。
  preloadImage: boolean
  preloadStyle: boolean
  owner: string
  version: string
  note: string
}

function defaultResources(): TrialResource[] {
  return [
    {
      name: RESOURCE_IMAGE,
      path: '/assets/article-hero.jpg',
      kind: '普通图',
      bytes: IMAGE_BYTES,
      priority: 'High',
      order: 3,
      early: false,
      waitedAfterEntry: false,
      status: '候选未取',
      waitMs: 0,
      note: '生产浏览器实测普通图 6144 字节',
    },
    {
      name: RESOURCE_STYLE,
      path: '/assets/reading-mode.css',
      kind: '阅读样式',
      bytes: STYLE_BYTES,
      priority: 'Highest',
      order: 3,
      early: false,
      waitedAfterEntry: false,
      status: '候选未取',
      waitMs: 0,
      note: '生产浏览器实测阅读样式 5120 字节',
    },
  ]
}

function nextId(rows: EntryRow[]): number {
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

export function listTrials(): EntryRow[] {
  return listRows(MODULE_KEY)
}

// 登记候选发布试跑。登记阶段不做额度扣减，真正启动时才判定。
export function createTrial(input: CreateTrialInput): ActionResult {
  const values: Record<string, string> = {
    试跑编号: input.trialCode,
    候选发布: input.release,
    提前传输额度: String(QUOTA_LIMIT),
    等待改善: '',
  }
  const errors = validate(values)
  if (errors.length) return { ok: false, message: `校验未通过：${errors.join('、')}` }

  const rows = listTrials()
  const resources = defaultResources().map((item) => ({
    ...item,
    early: item.kind === '普通图' ? input.preloadImage : input.preloadStyle,
  }))
  const wantedBytes = resources.filter((item) => item.early).reduce((sum, item) => sum + item.bytes, 0)
  const entry: EntryRow = {
    id: nextId(rows),
    status: '候选待跑',
    pending: true,
    abnormal: false,
    试跑编号: input.trialCode.trim(),
    候选发布: input.release.trim(),
    提前传输额度: String(QUOTA_LIMIT),
    实际提前额度: '0',
    入口指向: '文章落地页',
    冲突次序: '',
    等待改善: '',
    复核结论: '',
    登记编号: input.trialCode.trim(),
    负责人: input.owner.trim() || '值班人',
    生效版本: input.version.trim() || 'v2.4.0',
    附注: input.note.trim() || `候选计划提前传输 ${wantedBytes} 字节，素材合计 ${MATERIAL_TOTAL} 字节`,
    素材明细: JSON.stringify(resources),
    生产资源请求记录: '[]',
    入口变更记录: '[]',
  }
  saveRows(MODULE_KEY, [...rows, entry])
  return { ok: true, message: `候选发布试跑 ${input.trialCode} 已登记，等待额度判定` }
}

function saveTrial(rows: EntryRow[], id: number, updated: EntryRow): EntryRow[] {
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return rows
  const next = [...rows]
  next[index] = updated
  saveRows(MODULE_KEY, next)
  return next
}

function findTrial(id: number): { row: EntryRow; rows: EntryRow[] } | { error: string } {
  const rows = listTrials()
  const row = rows.find((item) => Number(item.id) === id)
  if (!row) return { error: `没有找到编号为 ${id} 的发布试跑` }
  return { row, rows }
}

function withResources(row: EntryRow, resources: TrialResource[]): EntryRow {
  return { ...row, 素材明细: JSON.stringify(resources) }
}

function requestsOf(row: EntryRow): ProductionRequest[] {
  try {
    const parsed = JSON.parse(String(row['生产资源请求记录'] ?? '[]'))
    return Array.isArray(parsed) ? (parsed as ProductionRequest[]) : []
  } catch {
    return []
  }
}

function withRequests(row: EntryRow, requests: ProductionRequest[]): EntryRow {
  return { ...row, 生产资源请求记录: JSON.stringify(requests) }
}

// 启动限速试跑：按素材字节额度验证候选发布。超额度的候选直接阻塞，不产生提前传输。
export function startTrial(id: number): ActionResult {
  const found = findTrial(id)
  if ('error' in found) return { ok: false, message: found.error }
  const { row, rows } = found
  if (row.status !== '候选待跑') {
    return { ok: false, message: `试跑 ${row['试跑编号']} 当前为「${row.status}」，只有候选待跑可以启动` }
  }

  const resources = parseResources(row)
  const wanted = resources
    .filter((item) => item.early)
    .reduce((sum, item) => sum + item.bytes, 0)
  const usedBefore = cumulativeQuotaUsed(rows)

  if (!quotaAllows(rows, wanted)) {
    const blocked: EntryRow = {
      ...withResources(
        row,
        resources.map((item) =>
          item.early
            ? { ...item, status: '候选未取' as const, note: `${item.note}；额度不足，候选被阻塞，未提前传输` }
            : item,
        ),
      ),
      status: '候选待跑',
      冲突次序: `额度阻塞：需提前 ${wanted} 字节，已用 ${usedBefore}/${QUOTA_LIMIT} 字节，剩余 ${QUOTA_LIMIT - usedBefore} 字节`,
      附注: `额度判定未通过，候选发布被阻塞；素材合计 ${MATERIAL_TOTAL} 字节，计划提前 ${wanted} 字节`,
    }
    saveTrial(rows, id, blocked)
    return {
      ok: false,
      message: `额度判定未通过：本次需提前 ${wanted} 字节，累计已用 ${usedBefore} 字节，超出 ${QUOTA_LIMIT} 字节上限，候选发布已阻塞`,
    }
  }

  // 额度通过：提前传输的素材开始进入传输队列；普通图已开始传输。
  const started = resources.map((item) =>
    item.early ? { ...item, status: '已开始传输' as const } : item,
  )
  const conflicts = detectTrialConflicts({ ...row, 素材明细: JSON.stringify(started) })
  const updated: EntryRow = {
    ...withResources(row, started),
    status: ACTION_RULES['启动试跑'],
    pending: true,
    实际提前额度: String(started.filter((item) => item.early).reduce((sum, item) => sum + item.bytes, 0)),
    冲突次序: conflicts.map((item) => item.detail).join('；'),
  }
  saveTrial(rows, id, updated)
  return {
    ok: true,
    message: `试跑已启动并通过额度判定：提前传输 ${wanted} 字节（累计 ${usedBefore + wanted}/${QUOTA_LIMIT}），普通图已开始传输`,
  }
}

// 转换入口：普通图已经开始传输时，值班人转到真正需要阅读样式的入口。
export function switchEntry(id: number, targetEntry: string): ActionResult {
  const found = findTrial(id)
  if ('error' in found) return { ok: false, message: found.error }
  const { row, rows } = found
  if (!isRunning(row)) return { ok: false, message: '只有试跑中的发布才能转换入口' }

  const resources = parseResources(row)
  const image = resources.find((item) => item.kind === RESOURCE_IMAGE)
  if (!image || image.status !== '已开始传输') {
    return { ok: false, message: '普通图尚未开始传输，需等普通图开始传输后才能转换入口' }
  }

  // 原入口证据先固化，再转到阅读入口；入口变更不抹掉任何已发生的请求证据。
  const entryLog: { from: string; to: string; at: string; reason: string }[] = (() => {
    try {
      const parsed = JSON.parse(String(row['入口变更记录'] ?? '[]'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  })()
  const from = String(row['入口指向'] ?? '')
  entryLog.push({
    from,
    to: targetEntry,
    at: new Date().toISOString(),
    reason: '同一次试跑出现获取次序冲突，值班人转到真正需要阅读样式的入口',
  })

  // 阅读样式没有提前额度，进入后才需要，进入后发生等待；普通图已在提前传输中，不等待。
  const switched = resources.map((item) => {
    if (item.kind === RESOURCE_STYLE && !item.early) {
      return { ...item, waitedAfterEntry: true, status: '进入后等待' as const }
    }
    return item
  })

  const updated: EntryRow = {
    ...withResources(row, switched),
    入口指向: targetEntry,
    入口变更记录: JSON.stringify(entryLog),
  }
  saveTrial(rows, id, updated)
  return { ok: true, message: `入口已由「${from}」转换到「${targetEntry}」，阅读样式未提前取得，进入后等待` }
}

// 结束试跑：提前传输的素材记账，进入后才需要的素材记录等待，生成生产资源请求记录。
export function finishTrial(id: number, styleWaitMs: number): ActionResult {
  const found = findTrial(id)
  if ('error' in found) return { ok: false, message: found.error }
  const { row, rows } = found
  if (!isRunning(row)) return { ok: false, message: '只有试跑中的发布可以结束试跑' }

  const resources = parseResources(row)
  const requests: ProductionRequest[] = resources.map((item) => {
    const waited = item.waitedAfterEntry || !item.early
    return {
      path: item.path,
      kind: item.kind as ResourceKind,
      bytes: item.bytes,
      phase: item.early ? '提前传输' : '进入后取得',
      early: item.early,
      waitedAfterEntry: waited,
      waitMs: item.early ? 0 : Math.max(0, styleWaitMs),
      status: item.early ? '提前传输' : '进入后等待',
      blockEvidenceMs: null,
    }
  })

  const finished = resources.map((item) =>
    item.early
      ? { ...item, status: '提前传输' as const }
      : { ...item, status: '进入后等待' as const, waitMs: Math.max(0, styleWaitMs) },
  )

  const used = usedQuotaOf({ ...row, 素材明细: JSON.stringify(finished) })
  const updated: EntryRow = {
    ...withRequests(withResources(row, finished), requests),
    status: ACTION_RULES['结束试跑'],
    pending: true,
    实际提前额度: String(used),
  }
  saveTrial(rows, id, updated)
  return {
    ok: true,
    message: `试跑已结束：实际提前取得 ${used} 字节；阅读样式进入后等待 ${Math.max(0, styleWaitMs)}ms，可在真正办理时补办取得`,
  }
}

// 补办取得：放弃提前传输的那一项，在真正办理时被正常取得。
export function fulfillOnDemand(id: number, kind: ResourceKind): ActionResult {
  const found = findTrial(id)
  if ('error' in found) return { ok: false, message: found.error }
  const { row, rows } = found
  if (!isFinished(row)) return { ok: false, message: '试跑结束后才能补办取得素材' }

  const resources = parseResources(row).map((item) =>
    item.kind === kind ? { ...item, status: '正式取得' as const, waitedAfterEntry: item.waitedAfterEntry } : item,
  )
  const target = resources.find((item) => item.kind === kind)
  if (!target) return { ok: false, message: `本次试跑没有名为「${kind}」的素材` }
  if (target.early) return { ok: false, message: `${kind}已走提前传输，不需要补办` }

  const requests = requestsOf(row).map((item) =>
    item.kind === kind ? { ...item, status: '正式取得' as const } : item,
  )
  const updated: EntryRow = {
    ...withRequests(withResources(row, resources), requests),
    附注: `${row['附注'] ?? ''}；${kind}在真正办理时已正常取得（${target.bytes} 字节，未占用提前额度）`,
  }
  saveTrial(rows, id, updated)
  return { ok: true, message: `${kind}（${target.bytes} 字节）已在真正办理时正常取得，未动用提前传输额度` }
}

// 复核归档：交叉核对阻塞清单与生产资源请求记录，给出等待改善和额度占用结论。
export function reviewTrial(
  id: number,
  crossCheck: { resource: string; originalBlockMs: number; measuredWaitMs: number | null; early: boolean }[],
): ActionResult {
  const found = findTrial(id)
  if ('error' in found) return { ok: false, message: found.error }
  const { row, rows } = found
  if (row.status !== '已结束') return { ok: false, message: '只有已结束的试跑可以复核归档' }

  const used = usedQuotaOf(row)
  const lines = crossCheck.map((item) => {
    const improvement = item.measuredWaitMs === null ? null : item.originalBlockMs - item.measuredWaitMs
    const quotaText = item.early ? '动用提前传输额度' : '未占用提前额度，进入后才等待'
    const improveText = improvement === null ? '无试跑请求记录' : `等待改善 ${improvement}ms（原阻塞 ${item.originalBlockMs}ms → 实测 ${item.measuredWaitMs}ms）`
    return `${item.resource}：${quotaText}，${improveText}`
  })
  const updated: EntryRow = {
    ...row,
    status: ACTION_RULES['复核归档'],
    pending: false,
    复核结论: `实际提前 ${used}/${QUOTA_LIMIT} 字节；${lines.join('；')}`,
  }
  saveTrial(rows, id, updated)
  return { ok: true, message: `试跑已复核归档，实际动用提前额度 ${used} 字节，阻塞清单原等待证据保持不变` }
}

export function withdrawTrial(id: number): ActionResult {
  const found = findTrial(id)
  if ('error' in found) return { ok: false, message: found.error }
  const { row, rows } = found
  const updated: EntryRow = { ...row, status: ACTION_RULES['撤回记录'], pending: false, abnormal: true }
  saveTrial(rows, id, updated)
  return { ok: true, message: `试跑 ${row['试跑编号']} 已撤回，已发生的提前额度随之释放` }
}

export function resetTrials(): EntryRow[] {
  resetRows(MODULE_KEY)
  return listTrials()
}
