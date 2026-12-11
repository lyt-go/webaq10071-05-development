<template>
  <section class="page" data-module="trial">
    <header class="page-head">
      <div>
        <h2>发布试跑</h2>
        <p class="page-desc">
          按素材字节额度验证候选发布：限速试跑提前取得总量上限
          {{ stats.quotaLimit }} 字节，素材实测普通图 6144 字节、阅读样式 5120 字节，合计 11264 字节。
        </p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create-trial" type="button" @click="openCreate">登记候选试跑</button>
        <button class="btn" type="button" @click="reload">刷新读数</button>
        <button class="btn" type="button" @click="resetTrialsAndReload">重置试跑数据</button>
      </div>
    </header>

    <!-- 额度总览：所有限速试跑累计提前取得不超过 8192 字节 -->
    <div class="stat-row">
      <article class="stat-card">
        <span class="stat-label">提前传输额度上限</span>
        <strong class="stat-value" data-testid="quota-limit">{{ stats.quotaLimit }} B</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">累计实际提前取得</span>
        <strong class="stat-value" :class="stats.quotaUsed > stats.quotaLimit ? 'fail-tag' : 'pass-tag'" data-testid="quota-used">
          {{ stats.quotaUsed }} B
        </strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">剩余额度</span>
        <strong class="stat-value warn-tag" data-testid="quota-remaining">{{ stats.quotaRemaining }} B</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">额度占用比例</span>
        <strong class="stat-value">{{ stats.quotaRatio }}%</strong>
      </article>
      <article class="stat-card">
        <span class="stat-label">试跑中 / 已归档</span>
        <strong class="stat-value">{{ stats.activeRuns }} / {{ stats.archivedRuns }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span class="legend-item">提前取得总量恒不超过 8192 字节：{{ stats.quotaUsed }} / {{ stats.quotaLimit }}</span>
      <span class="legend-item">放弃提前传输的素材在真正办理时仍可正常取得，不占额度</span>
    </p>

    <!-- 加载优先级清单的冲突次序 -->
    <div class="tr-summary" style="padding: 12px 16px; border-radius: 10px; margin-bottom: 14px;" data-testid="conflict-panel">
      <strong>加载优先级清单冲突次序</strong>
      <p v-if="!priorityConflicts.length" style="margin: 6px 0 0; font-size: 13px;">未发现获取次序冲突。</p>
      <ul v-else style="margin: 6px 0 0; padding-left: 18px; font-size: 13px;">
        <li v-for="conflict in priorityConflicts" :key="conflict.order" :data-testid="`conflict-order-${conflict.order}`">
          获取次序 {{ conflict.order }} 同时被 {{ conflict.resources.join('、') }} 占用
        </li>
      </ul>
    </div>

    <div v-if="message" class="tr-summary" :class="messageOk ? 'pass-tag' : 'fail-tag'" style="padding: 10px 14px; border-radius: 8px; margin-bottom: 12px;" data-testid="trial-message">
      {{ message }}
    </div>

    <!-- 试跑清单 -->
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>试跑编号</th><th>候选发布</th><th>状态</th><th>入口指向</th>
            <th>计划提前额度</th><th>实际提前额度</th><th>冲突次序</th><th>等待改善</th><th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="trial in trials" :key="trial.id" :data-testid="`trial-row-${trial.id}`" :data-status="String(trial.status)">
            <td>{{ trial['试跑编号'] }}</td>
            <td>{{ trial['候选发布'] }}</td>
            <td><span :class="statusClass(trial.status)">{{ trial.status }}</span></td>
            <td data-testid="entry-point">{{ trial['入口指向'] }}</td>
            <td>{{ trial['提前传输额度'] }} B</td>
            <td data-testid="actual-quota">{{ trial['实际提前额度'] }} B</td>
            <td style="max-width: 260px;">{{ trial['冲突次序'] || '—' }}</td>
            <td>{{ trial['等待改善'] ? `${trial['等待改善']} ms` : '—' }}</td>
            <td class="row-actions">
              <button
                v-if="trial.status === '候选待跑'"
                class="link" type="button" :data-testid="`start-${trial.id}`" @click="start(trial.id)"
              >启动试跑</button>
              <button
                v-if="trial.status === '试跑中'"
                class="link" type="button" :data-testid="`switch-${trial.id}`" @click="switchEntry(trial.id)"
              >转换入口</button>
              <button
                v-if="trial.status === '试跑中'"
                class="link" type="button" :data-testid="`finish-${trial.id}`" @click="finish(trial.id)"
              >结束试跑</button>
              <button
                v-if="trial.status === '已结束'"
                class="link" type="button" :data-testid="`fulfill-${trial.id}`" @click="fulfill(trial.id)"
              >补办取得阅读样式</button>
              <button
                v-if="trial.status === '已结束'"
                class="link" type="button" :data-testid="`review-${trial.id}`" @click="review(trial.id)"
              >复核归档</button>
              <button
                v-if="trial.status !== '已复核归档' && trial.status !== '已撤回'"
                class="link" type="button" :data-testid="`withdraw-${trial.id}`" @click="withdraw(trial.id)"
              >撤回</button>
            </td>
          </tr>
          <tr v-if="!trials.length">
            <td colspan="9" class="empty-state">暂无发布试跑，可先登记候选发布</td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 单条试跑明细：素材与生产资源请求记录 -->
    <template v-for="trial in trials" :key="`detail-${trial.id}`">
      <h3 style="margin-top: 22px;">{{ trial['试跑编号'] }} · 素材与生产资源请求记录</h3>
      <div class="table-scroll">
        <table class="data-table" :data-testid="`resource-table-${trial.id}`">
          <thead>
            <tr>
              <th>素材</th><th>资源路径</th><th>字节</th><th>获取次序</th><th>传输阶段</th>
              <th>是否提前取得</th><th>进入后等待</th><th>状态</th><th>额度归属</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="res in resourcesOf(trial)" :key="res.path" :data-testid="`res-${trial.id}-${res.kind}`">
              <td>{{ res.name }}</td>
              <td>{{ res.path }}</td>
              <td>{{ res.bytes }}</td>
              <td>{{ res.order }}</td>
              <td>{{ res.early ? '提前传输' : '进入后取得' }}</td>
              <td :data-testid="`early-flag-${res.kind}`">{{ res.early ? '是（动用提前额度）' : '否' }}</td>
              <td>{{ res.waitedAfterEntry ? `${res.waitMs} ms` : '—' }}</td>
              <td>{{ res.status }}</td>
              <td>
                <span :class="res.early ? 'pass-tag' : 'warn-tag'">
                  {{ res.early ? '计入提前传输额度' : '不占提前额度' }}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="entryLogOf(trial).length" style="font-size: 12px; color: var(--muted);" :data-testid="`entry-log-${trial.id}`">
        <strong>入口变更记录（原等待证据保持）：</strong>
        <span v-for="(log, idx) in entryLogOf(trial)" :key="idx">
          「{{ log.from }}」→「{{ log.to }}」（{{ log.reason }}）；
        </span>
      </p>
    </template>

    <!-- 阻塞清单 × 生产资源请求记录 交叉核对 -->
    <h3 style="margin-top: 26px;">阻塞清单交叉核对（两页面读数对账，原等待证据保持）</h3>
    <div class="table-scroll">
      <table class="data-table" data-testid="cross-check-table">
        <thead>
          <tr>
            <th>阻塞资源</th><th>阻塞类型</th><th>阻塞清单原始等待(入口变更前)</th>
            <th>试跑生产请求阶段</th><th>是否动用提前额度</th><th>试跑实测等待</th><th>等待改善</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in crossCheck" :key="row.resource" :data-testid="`cross-${row.resource}`">
            <td>{{ row.resource }}</td>
            <td>{{ row.blockType }}</td>
            <td data-testid="original-block">{{ row.originalBlockMs }} ms</td>
            <td>{{ row.phase }}</td>
            <td :data-testid="`quota-flag-${row.resource}`">
              <span :class="row.usedEarlyQuota ? 'pass-tag' : 'warn-tag'">
                {{ row.usedEarlyQuota ? '动用提前传输额度' : '进入后才等待' }}
              </span>
            </td>
            <td>{{ row.measuredWaitMs === null ? '无试跑请求' : `${row.measuredWaitMs} ms` }}</td>
            <td :data-testid="`improve-${row.resource}`">
              {{ row.improvementMs === null ? '—' : `${row.improvementMs} ms` }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- 登记候选试跑 -->
    <div v-if="showCreate" class="modal-backdrop" data-testid="create-trial-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记候选发布试跑</h3>
        <label class="create-field">
          <span>试跑编号</span>
          <input v-model="form.trialCode" data-testid="form-code" required />
        </label>
        <label class="create-field">
          <span>候选发布</span>
          <input v-model="form.release" data-testid="form-release" required />
        </label>
        <label class="create-field">
          <span>提前取得普通图（6144 字节）</span>
          <input v-model="form.preloadImage" type="checkbox" data-testid="form-preload-image" />
        </label>
        <label class="create-field">
          <span>提前取得阅读样式（5120 字节，两项同时提前将超 8192 上限被阻塞）</span>
          <input v-model="form.preloadStyle" type="checkbox" data-testid="form-preload-style" />
        </label>
        <label class="create-field">
          <span>负责人</span>
          <input v-model="form.owner" data-testid="form-owner" />
        </label>
        <label class="create-field">
          <span>生效版本</span>
          <input v-model="form.version" data-testid="form-version" />
        </label>
        <p class="page-desc">本次计划提前 {{ plannedBytes }} 字节，素材合计 11264 字节，启动时按剩余额度判定。</p>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-trial" type="submit">确认登记</button>
        </div>
      </form>
    </div>

    <footer class="page-foot">
      <span>共 {{ trials.length }} 条发布试跑；数据与阻塞清单、加载优先级清单同在本机浏览器持久化</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  crossCheckBlockList,
  cumulativeQuotaUsed,
  detectPriorityConflicts,
  parseResources,
  calculateStats,
  type TrialResource,
  type ConflictPair,
  type BlockCrossCheckRow,
} from '@/domain/trial'
import {
  createTrial,
  finishTrial,
  fulfillOnDemand,
  listTrials,
  resetTrials,
  reviewTrial,
  startTrial,
  switchEntry as switchEntryService,
  withdrawTrial,
  type CreateTrialInput,
} from '@/api/trial-service'

const trials = ref<EntryRow[]>([])
const blockRows = ref<EntryRow[]>([])
const priorityRows = ref<EntryRow[]>([])
const showCreate = ref(false)
const message = ref('')
const messageOk = ref(true)

const emptyForm = (): CreateTrialInput => ({
  trialCode: `TRIAL-${String(Date.now()).slice(-4)}`,
  release: '',
  preloadImage: true,
  preloadStyle: false,
  owner: '值班人',
  version: 'v2.4.1',
  note: '',
})
const form = ref<CreateTrialInput>(emptyForm())

const stats = computed(() => calculateStats(trials.value))
const priorityConflicts = computed<ConflictPair[]>(() => detectPriorityConflicts(priorityRows.value))
const crossCheck = computed<BlockCrossCheckRow[]>(() => crossCheckBlockList(blockRows.value, trials.value))
const plannedBytes = computed(() =>
  (form.value.preloadImage ? 6144 : 0) + (form.value.preloadStyle ? 5120 : 0),
)

function resourcesOf(row: EntryRow): TrialResource[] {
  return parseResources(row)
}

function entryLogOf(row: EntryRow): { from: string; to: string; reason: string }[] {
  try {
    const parsed = JSON.parse(String(row['入口变更记录'] ?? '[]'))
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function statusClass(status: string): string {
  if (status === '已复核归档') return 'pass-tag'
  if (status === '已撤回') return 'fail-tag'
  if (status === '试跑中') return 'warn-tag'
  return 'warn-tag'
}

function notify(result: { ok: boolean; message: string }) {
  messageOk.value = result.ok
  message.value = result.message
}

function reload() {
  trials.value = listTrials()
  blockRows.value = listRows('block')
  priorityRows.value = listRows('priority')
  // 不变量自检：任何时候累计提前取得都不得超过 8192 字节。
  if (cumulativeQuotaUsed(trials.value) > 8192) {
    notify({ ok: false, message: '不变量被破坏：累计提前取得超过 8192 字节' })
  }
}

function openCreate() {
  form.value = emptyForm()
  message.value = ''
  showCreate.value = true
}

function submitCreate() {
  const result = createTrial(form.value)
  notify(result)
  if (result.ok) showCreate.value = false
  reload()
}

function start(id: number) {
  notify(startTrial(id))
  reload()
}

function switchEntry(id: number) {
  const target = window.prompt('转到真正需要阅读样式的入口：', '阅读模式页')
  if (!target) return
  notify(switchEntryService(id, target))
  reload()
}

function finish(id: number) {
  const input = window.prompt('阅读样式进入阅读入口后的实测等待毫秒：', '450')
  if (input === null) return
  const waitMs = Number(input)
  if (isNaN(waitMs) || waitMs < 0) {
    notify({ ok: false, message: '等待毫秒必须为非负数字' })
    return
  }
  notify(finishTrial(id, waitMs))
  reload()
}

function fulfill(id: number) {
  notify(fulfillOnDemand(id, '阅读样式'))
  reload()
}

function review(id: number) {
  const checkRows = crossCheckBlockList(blockRows.value, listTrials()).map((item) => ({
    resource: item.resource,
    originalBlockMs: item.originalBlockMs,
    measuredWaitMs: item.measuredWaitMs,
    early: item.usedEarlyQuota,
  }))
  notify(reviewTrial(id, checkRows))
  reload()
}

function withdraw(id: number) {
  if (!confirm('确定撤回该试跑？已动用的提前额度将释放。')) return
  notify(withdrawTrial(id))
  reload()
}

function resetTrialsAndReload() {
  if (!confirm('确定重置发布试跑为初始示例数据吗？')) return
  resetTrials()
  reload()
}

onMounted(reload)
</script>
