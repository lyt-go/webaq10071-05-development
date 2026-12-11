import type { EntryRow } from '@/data/types'

// 发布试跑（限速试跑）：按素材字节额度验证候选发布，并复核阻塞清单的等待改善。
export const MODULE = 'trial'
export const ENTITY = '发布试跑'
export const NAME = '发布试跑'
export const OPERATION_TERM = '启动试跑'

// 所有限速试跑中「提前取得」的素材总量硬性上限（字节）。
export const QUOTA_LIMIT = 8192
// 本次候选发布涉及的两份生产素材实际体积（字节）。
export const IMAGE_BYTES = 6144 // 普通图
export const STYLE_BYTES = 5120 // 阅读样式
export const MATERIAL_TOTAL = IMAGE_BYTES + STYLE_BYTES // 实际素材共 11264 字节

export const RESOURCE_IMAGE = '普通图'
export const RESOURCE_STYLE = '阅读样式'

export const FIELDS = [
  '试跑编号', '候选发布', '提前传输额度', '实际提前额度', '入口指向',
  '冲突次序', '等待改善', '复核结论', '登记编号', '负责人', '生效版本', '附注',
]
export const REQUIRED_FIELDS = ['试跑编号', '候选发布', '提前传输额度']
export const STATUS_ORDER = ['候选待跑', '试跑中', '已结束', '已复核归档', '已撤回']
export const ACTION_RULES: Record<string, string> = {
  启动试跑: '试跑中',
  转换入口: '试跑中',
  结束试跑: '已结束',
  补办取得: '已结束',
  复核归档: '已复核归档',
  撤回记录: '已撤回',
}

export type ResourceKind = '普通图' | '阅读样式'
export type ResourceStatus = '候选未取' | '提前传输' | '已开始传输' | '进入后等待' | '正式取得'

export interface TrialResource {
  name: string
  path: string
  kind: ResourceKind
  bytes: number
  priority: string
  order: number
  // 是否计入「提前取得（提前传输）」额度。
  early: boolean
  // 进入目标入口后才发生等待的素材为 true。
  waitedAfterEntry: boolean
  status: ResourceStatus
  waitMs: number
  note: string
}

export interface ProductionRequest {
  path: string
  kind: ResourceKind
  bytes: number
  phase: '提前传输' | '进入后取得'
  early: boolean
  waitedAfterEntry: boolean
  waitMs: number
  status: ResourceStatus
  blockEvidenceMs: number | null
}

export interface ConflictPair {
  order: number
  resources: string[]
  source: '加载优先级清单' | '本次试跑素材'
  detail: string
}

export function validate(values: Record<string, string>): string[] {
  const errors: string[] = []
  for (const field of REQUIRED_FIELDS) {
    if (!values[field]?.trim()) errors.push(field)
  }
  const quota = Number(values['提前传输额度'])
  if (values['提前传输额度']?.trim() && (isNaN(quota) || quota < 0)) {
    errors.push('提前传输额度必须为非负整数(字节)')
  }
  if (values['等待改善']?.trim() && isNaN(Number(values['等待改善']))) {
    errors.push('等待改善必须为数字(毫秒)')
  }
  const code = values['试跑编号']?.trim()
  if (code && code.length < 3) errors.push('试跑编号过短')
  return errors
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}

export interface TrialStats {
  totalRuns: number
  activeRuns: number
  archivedRuns: number
  quotaLimit: number
  quotaUsed: number
  quotaRemaining: number
  quotaRatio: number
}

export function isRunning(row: EntryRow): boolean {
  return row.status === '试跑中'
}

export function isFinished(row: EntryRow): boolean {
  return row.status === '已结束' || row.status === '已复核归档'
}

export function parseResources(row: EntryRow): TrialResource[] {
  const raw = row['素材明细']
  if (!raw) return []
  try {
    const parsed = JSON.parse(String(raw))
    return Array.isArray(parsed) ? (parsed as TrialResource[]) : []
  } catch {
    return []
  }
}

export function parseRequests(row: EntryRow): ProductionRequest[] {
  const raw = row['生产资源请求记录']
  if (!raw) return []
  try {
    const parsed = JSON.parse(String(raw))
    return Array.isArray(parsed) ? (parsed as ProductionRequest[]) : []
  } catch {
    return []
  }
}

// 一次试跑里真正「提前取得」所占用的字节额度。
// 仅有提前意图但仍停在「候选未取」（额度判定被阻塞）的素材不计入。
const EARLY_TRANSFER_STATUSES: ResourceStatus[] = ['已开始传输', '提前传输', '正式取得']

export function usedQuotaOf(row: EntryRow): number {
  return parseResources(row)
    .filter((item) => item.early && EARLY_TRANSFER_STATUSES.includes(item.status))
    .reduce((sum, item) => sum + (Number(item.bytes) || 0), 0)
}

// 全部限速试跑累计已动用的提前传输额度。
// 候选待跑尚未发生传输、已撤回的试跑作废，都不计入；只统计真正跑起来的试跑。
const QUOTA_COUNTED_STATUS = ['试跑中', '已结束', '已复核归档']

export function cumulativeQuotaUsed(rows: EntryRow[]): number {
  return rows
    .filter((row) => QUOTA_COUNTED_STATUS.includes(String(row.status)))
    .reduce((sum, row) => sum + usedQuotaOf(row), 0)
}

export function quotaAllows(rows: EntryRow[], incomingBytes: number, limit: number = QUOTA_LIMIT): boolean {
  return cumulativeQuotaUsed(rows) + incomingBytes <= limit
}

export function calculateStats(rows: EntryRow[]): TrialStats {
  const quotaUsed = cumulativeQuotaUsed(rows)
  return {
    totalRuns: rows.length,
    activeRuns: rows.filter(isRunning).length,
    archivedRuns: rows.filter((row) => row.status === '已复核归档').length,
    quotaLimit: QUOTA_LIMIT,
    quotaUsed,
    quotaRemaining: Math.max(0, QUOTA_LIMIT - quotaUsed),
    quotaRatio: QUOTA_LIMIT > 0 ? Math.round((quotaUsed / QUOTA_LIMIT) * 100) : 0,
  }
}

// 检测加载优先级清单（priority 模块）里获取次序相同的冲突优先次序。
export function detectPriorityConflicts(priorityRows: EntryRow[]): ConflictPair[] {
  const map = new Map<number, string[]>()
  for (const row of priorityRows) {
    const order = Number(row['获取次序'])
    if (isNaN(order) || order < 1) continue
    const path = String(row['资源路径'] ?? '')
    const bucket = map.get(order) ?? []
    bucket.push(path)
    map.set(order, bucket)
  }
  const conflicts: ConflictPair[] = []
  for (const [order, resources] of Array.from(map.entries()).sort((a, b) => a[0] - b[0])) {
    if (resources.length > 1) {
      conflicts.push({
        order,
        resources,
        source: '加载优先级清单',
        detail: `获取次序 ${order} 同时被 ${resources.join('、')} 占用，资源优先次序冲突`,
      })
    }
  }
  return conflicts
}

// 检测同一次发布试跑内部素材的获取次序冲突。
export function detectTrialConflicts(row: EntryRow): ConflictPair[] {
  const map = new Map<number, string[]>()
  for (const item of parseResources(row)) {
    const bucket = map.get(item.order) ?? []
    bucket.push(item.name)
    map.set(item.order, bucket)
  }
  const conflicts: ConflictPair[] = []
  for (const [order, resources] of Array.from(map.entries()).sort((a, b) => a[0] - b[0])) {
    if (resources.length > 1) {
      conflicts.push({
        order,
        resources,
        source: '本次试跑素材',
        detail: `同一次发布试跑中 ${resources.join('、')} 的获取次序均为 ${order}，优先次序冲突`,
      })
    }
  }
  return conflicts
}

export interface BlockCrossCheckRow {
  resource: string
  blockType: string
  // 阻塞清单里固化的原始等待证据（入口变更前）。
  originalBlockMs: number
  requestPath: string
  phase: string
  early: boolean
  // 试跑实测的进入后等待。
  measuredWaitMs: number | null
  // 等待改善 = 原始阻塞 - 实测等待。
  improvementMs: number | null
  usedEarlyQuota: boolean
}

// 阻塞清单 × 生产资源请求记录交叉核对。阻塞清单记录不会被试跑改动，原等待证据保持。
export function crossCheckBlockList(blockRows: EntryRow[], trialRows: EntryRow[]): BlockCrossCheckRow[] {
  const requests: ProductionRequest[] = trialRows.flatMap(parseRequests)
  return blockRows.map((row) => {
    const resource = String(row['阻塞资源'] ?? '')
    const originalBlockMs = Number(row['阻塞时长']) || 0
    const request = requests.find((item) => item.path === resource)
    const measured = request ? Number(request.waitMs) || 0 : null
    return {
      resource,
      blockType: String(row['阻塞类型'] ?? ''),
      originalBlockMs,
      requestPath: request?.path ?? '',
      phase: request?.phase ?? '未在试跑中请求',
      early: request?.early ?? false,
      measuredWaitMs: measured,
      improvementMs: measured === null ? null : originalBlockMs - measured,
      usedEarlyQuota: request?.early ?? false,
    }
  })
}

// 复核视角：哪项动用了实际用掉的提前传输额度，哪项只是进入后才需要等。
export function quotaAttribution(row: EntryRow): { early: ProductionRequest[]; onDemand: ProductionRequest[] } {
  const requests = parseRequests(row)
  return {
    early: requests.filter((item) => item.early),
    onDemand: requests.filter((item) => !item.early),
  }
}
