/**
 * CogniVein (智脉) Sidebar Panel — Main controller, live RPC bridge & frame entrypoint.
 * Subscribes to Agent Loft theme changes and worker `cognivein.updated` pushes while preserving
 * user tab, filters, archive search, and open inline form drafts.
 */

import {
  applyHydration,
  applySandboxUpsert,
  applyStoreUpdate,
  createEmptyArchiveConfirmDraft,
  createEmptyForkDraft,
  createEmptyNewMainNodeDraft,
  createEmptyNewSandboxDraft,
  createInitialState,
  deriveBranchGateSummary,
  dismissToast,
  getCurrentSandbox,
  getDefaultBotName,
  getDefaultGateTargetBranchId,
  getDefaultParentMainNodeId,
  getEligibleBlindReviewBots,
  getSandboxById,
  isLiveMissionSandbox,
  isSelfApprovalCandidate,
  parseMultilineList,
  parseTagList,
  pickNextLaneColor,
  pushToast,
  toggleStringInList,
  type PanelState
} from './state.ts'
import { PANEL_STYLE_ID, PANEL_STYLES } from './styles.ts'
import {
  createRpcClient,
  type DisposableHandle,
  type PanelHostBridge,
  type SidebarTab,
  type ThemeScheme
} from './types.ts'
import { renderPanel, type ViewActions } from './views.ts'

export interface MountSidebarOptions {
  doc?: Document
  initialTheme?: ThemeScheme
}

export interface SidebarPanelController {
  getState(): PanelState
  refresh(): Promise<void>
  selectTab(tab: SidebarTab): void
  readonly actions: ViewActions
  destroy(): void
}

function detectInitialTheme(doc: Document, explicit?: ThemeScheme): ThemeScheme {
  if (explicit) return explicit
  const rootClass = doc.documentElement?.className ?? ''
  if (/\blight\b/.test(rootClass)) return 'light'
  return 'dark'
}

function ensureStylesInjected(doc: Document, container: HTMLElement): void {
  if (typeof doc.getElementById === 'function' && doc.getElementById(PANEL_STYLE_ID)) {
    return
  }
  const style = doc.createElement('style')
  style.id = PANEL_STYLE_ID
  style.textContent = PANEL_STYLES
  if (doc.head && typeof doc.head.appendChild === 'function') {
    doc.head.appendChild(style)
  } else {
    container.appendChild(style)
  }
}

function formatErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object') {
    const errObj = error as { code?: unknown; message?: unknown }
    const code = typeof errObj.code === 'string' && errObj.code.trim() ? errObj.code.trim() : ''
    const message =
      typeof errObj.message === 'string' && errObj.message.trim() ? errObj.message.trim() : ''
    if (code && message && !message.includes(code)) {
      return `${code}: ${message}`
    }
    if (message) return message
    if (code) return code
  }
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

export function mountSidebarPanel(
  container: HTMLElement,
  bridge: PanelHostBridge,
  options: MountSidebarOptions = {}
): SidebarPanelController {
  const doc = options.doc ?? container.ownerDocument ?? document
  const rpc = createRpcClient(bridge)
  const initialTheme = detectInitialTheme(doc, options.initialTheme)

  ensureStylesInjected(doc, container)

  let state: PanelState = createInitialState(initialTheme)
  let destroyed = false
  let pendingHydrateOnVisible = false
  let refreshInFlight: Promise<void> | null = null
  let refreshQueued = false
  let stateSeq = 0
  let latestAppliedStateSeq = 0
  const disposables: DisposableHandle[] = []

  const render = () => {
    if (destroyed) return
    renderPanel(doc, container, state, actions)
  }

  const setState = (updater: (prev: PanelState) => PanelState, shouldRender = true) => {
    if (destroyed) return
    state = updater(state)
    if (shouldRender) render()
  }

  const notify = (tone: 'info' | 'success' | 'warning' | 'error', text: string) => {
    setState((prev) => pushToast(prev, tone, text), true)
  }

  const runBusy = async (busyKey: string, task: () => Promise<void>, errorFallback: string) => {
    if (destroyed) return
    setState((prev) => ({ ...prev, busyAction: busyKey, error: null }), true)
    try {
      await task()
    } catch (err) {
      const msg = formatErrorMessage(err, errorFallback)
      setState((prev) => pushToast({ ...prev, error: null }, 'error', msg), true)
    } finally {
      setState((prev) => ({ ...prev, busyAction: null }), true)
    }
  }

  const hydrate = async (silent = false): Promise<void> => {
    if (destroyed) return
    if (refreshInFlight) {
      refreshQueued = true
      return refreshInFlight
    }

    const execute = async () => {
      const seq = ++stateSeq
      if (!silent) {
        setState((prev) => ({ ...prev, busyAction: prev.loading ? null : 'refresh' }), true)
      }
      try {
        const res = await rpc.request('cognivein.state.get', {})
        if (destroyed) return
        if (seq < latestAppliedStateSeq) {
          setState(
            (prev) => ({
              ...prev,
              busyAction: prev.busyAction === 'refresh' ? null : prev.busyAction
            }),
            false
          )
          return
        }
        latestAppliedStateSeq = seq
        setState((prev) => {
          const next = applyHydration(prev, res)
          return { ...next, busyAction: prev.busyAction === 'refresh' ? null : prev.busyAction }
        }, true)
      } catch (err) {
        if (destroyed) return
        if (seq < latestAppliedStateSeq) {
          setState(
            (prev) => ({
              ...prev,
              busyAction: prev.busyAction === 'refresh' ? null : prev.busyAction
            }),
            false
          )
          return
        }
        const msg = formatErrorMessage(err, '无法读取智脉状态，请确认插件 Worker 已运行')
        setState(
          (prev) => ({
            ...prev,
            loading: false,
            busyAction: prev.busyAction === 'refresh' ? null : prev.busyAction,
            error: msg
          }),
          true
        )
      } finally {
        refreshInFlight = null
        if (refreshQueued && !destroyed) {
          refreshQueued = false
          void hydrate(true)
        }
      }
    }

    refreshInFlight = execute()
    return refreshInFlight
  }

  const actions: ViewActions = {
    onSelectTab(tab) {
      setState((prev) => ({ ...prev, tab }), true)
    },

    onRefresh() {
      void hydrate(false)
    },

    onRefreshLiveMissions() {
      const seq = ++stateSeq
      void runBusy(
        'live.refresh',
        async () => {
          const res = await rpc.request('cognivein.refreshLiveMissions', { force: true })
          if (seq < latestAppliedStateSeq) return
          latestAppliedStateSeq = seq
          setState((prev) => applyHydration(prev, res), false)
          const count = res.liveMeta?.activeMissionsCount ?? 0
          notify(
            res.liveMeta?.error ? 'warning' : 'info',
            res.liveMeta?.error
              ? `实时任务同步受限：${res.liveMeta.error}`
              : count > 0
                ? `已同步 ${count} 个 Agent Loft 实时任务`
                : '暂无进行中的实时任务'
          )
        },
        '刷新实时任务失败'
      )
    },

    onPromoteLiveMission(sandboxId) {
      const seq = ++stateSeq
      latestAppliedStateSeq = Math.max(latestAppliedStateSeq, seq)
      const expectedItemUid = getSandboxById(state, sandboxId)?.liveMission?.itemUid
      void runBusy(
        'live.promote',
        async () => {
          const res = await rpc.request('cognivein.promoteLiveMission', {
            sandboxId,
            ...(expectedItemUid ? { expectedItemUid } : {})
          })
          if (res.ok === false || !res.sandbox) {
            notify('error', res.error || '另存为可编辑沙盘失败')
            return
          }
          const promoted = res.sandbox
          if (seq >= latestAppliedStateSeq) {
            setState((prev) => {
              const nextStore = res.state
                ? res.state
                : {
                    ...prev.store,
                    activeSandboxId: promoted.id,
                    sandboxes: [
                      promoted,
                      ...prev.store.sandboxes.filter((s) => s.id !== promoted.id)
                    ],
                    updatedAt: Math.max(prev.store.updatedAt, promoted.updatedAt)
                  }
              return {
                ...applyStoreUpdate(prev, nextStore),
                selectedItem: null,
                detailBranchId: null,
                detailBriefOpen: false,
                detailAuditBriefOpen: false
              }
            }, false)
          }
          // Always surface user-initiated promote feedback even if a concurrent push-triggered
          // state.get updated the store list before this RPC returned.
          const persistWarning = res.pathPersistWarning || res.openError
          if (res.opened === false) {
            notify(
              'warning',
              `已另存为本地沙盘「${promoted.title}」，但打开新文件失败：${res.openError || '无法打开编辑器'}`
            )
          } else if (persistWarning) {
            notify(
              'warning',
              `已另存为可编辑本地沙盘「${promoted.title}」（提示：${persistWarning}）`
            )
          } else {
            notify('success', `已另存为可编辑本地沙盘「${promoted.title}」`)
          }
        },
        '另存为可编辑沙盘失败'
      )
    },

    onRefreshBots() {
      void runBusy(
        'bots.list',
        async () => {
          const res = await rpc.request('cognivein.bots.list', { refresh: true })
          setState(
            (prev) => ({
              ...prev,
              bots: res.bots,
              botsSource: res.source
            }),
            false
          )
          notify(
            res.error ? 'warning' : 'info',
            res.error
              ? `Bot 列表刷新使用兜底：${res.error}`
              : `已同步 ${res.bots.length} 位可用 Bot`
          )
        },
        '刷新 Bot 列表失败'
      )
    },

    onOpenInEditor(sandboxId) {
      void runBusy(
        'sandbox.openInEditor',
        async () => {
          const res = await rpc.request('cognivein.sandbox.openInEditor', { sandboxId })
          if (res.opened) {
            notify(
              'success',
              res.filePath ? `已在全屏沙盘打开：${res.filePath}` : '已在全屏可视化编辑器打开'
            )
          } else {
            notify('warning', res.error || '未能打开全屏编辑器')
          }
        },
        '打开全屏可视化沙盘失败'
      )
    },

    onSelectSandbox(sandboxId) {
      const seq = ++stateSeq
      latestAppliedStateSeq = Math.max(latestAppliedStateSeq, seq)
      void runBusy(
        'sandbox.select',
        async () => {
          const res = await rpc.request('cognivein.sandbox.select', { sandboxId })
          if (seq < latestAppliedStateSeq) return
          setState(
            (prev) => ({
              ...applyStoreUpdate(prev, res.state),
              selectedItem: null,
              detailBranchId: null,
              detailBriefOpen: false,
              detailAuditBriefOpen: false,
              forkDraft: createEmptyForkDraft(),
              lockDraft: null,
              manualReplyDraft: null,
              workItemDraft: null,
              artifactDraft: null,
              followupDraft: null,
              mergeDraft: null,
              gateRunDraft: null,
              blindVerifyDraft: null,
              verifyVerdictDraft: null,
              archiveConfirmDraft: createEmptyArchiveConfirmDraft()
            }),
            true
          )
        },
        '切换脉络失败'
      )
    },

    onDismissToast(toastId) {
      setState((prev) => dismissToast(prev, toastId), true)
    },

    onSelectGraphItem(item) {
      setState((prev) => ({ ...prev, selectedItem: item }), true)
    },

    onJumpToBranch(branchId) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      setState(
        (prev) => ({
          ...prev,
          tab: 'forks',
          forkFilter: 'all',
          expandedBranchId: branchId,
          detailBranchId: branchId,
          detailBriefOpen: false,
          followupDraft: {
            branchId,
            content: prev.followupDraft?.branchId === branchId ? prev.followupDraft.content : '',
            sendToBot: Boolean(branch?.dispatch)
          },
          selectedItem: { kind: 'branch', id: branchId }
        }),
        true
      )
    },

    onOpenBranchDetail(branchId) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      setState(
        (prev) => ({
          ...prev,
          tab: 'forks',
          expandedBranchId: branchId,
          detailBranchId: branchId,
          detailBriefOpen: false,
          workItemDraft: null,
          artifactDraft: null,
          followupDraft: {
            branchId,
            content: prev.followupDraft?.branchId === branchId ? prev.followupDraft.content : '',
            sendToBot: Boolean(branch?.dispatch)
          },
          selectedItem: { kind: 'branch', id: branchId }
        }),
        true
      )
    },

    onCloseBranchDetail() {
      setState(
        (prev) => ({
          ...prev,
          detailBranchId: null,
          workItemDraft: null,
          artifactDraft: null
        }),
        true
      )
    },

    onToggleDetailBrief() {
      setState((prev) => ({ ...prev, detailBriefOpen: !prev.detailBriefOpen }), true)
    },

    onToggleWorkItem(branchId, workItemId, status) {
      const current = getCurrentSandbox(state)
      if (!current) return
      void runBusy(
        `toggleWork:${workItemId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.toggleWorkItem', {
            sandboxId: current.id,
            branchId,
            workItemId,
            status
          })
          setState(
            (prev) => pushToast(applySandboxUpsert(prev, res.sandbox), 'info', '已更新工作项状态'),
            true
          )
        },
        '更新工作项状态失败'
      )
    },

    onOpenWorkItemForm(branchId) {
      setState(
        (prev) => ({
          ...prev,
          workItemDraft: {
            branchId,
            kind: 'research',
            status: 'done',
            title: '',
            detail: '',
            evidence: ''
          }
        }),
        true
      )
    },

    onCloseWorkItemForm() {
      setState((prev) => ({ ...prev, workItemDraft: null }), true)
    },

    onUpdateWorkItemDraft(patch, rerender = false) {
      setState(
        (prev) =>
          prev.workItemDraft
            ? { ...prev, workItemDraft: { ...prev.workItemDraft, ...patch } }
            : prev,
        rerender
      )
    },

    onSubmitWorkItem() {
      const current = getCurrentSandbox(state)
      const draft = state.workItemDraft
      if (!current || !draft) return
      const title = draft.title.trim()
      if (!title) {
        notify('warning', '请填写进展标题')
        return
      }
      void runBusy(
        `addWork:${draft.branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.addWorkItem', {
            sandboxId: current.id,
            branchId: draft.branchId,
            kind: draft.kind,
            status: draft.status,
            title,
            detail: draft.detail.trim() || undefined,
            evidence: draft.evidence.trim() || undefined,
            actor: '我'
          })
          setState(
            (prev) =>
              pushToast(
                { ...applySandboxUpsert(prev, res.sandbox), workItemDraft: null },
                'success',
                `已记录进展「${res.workItem.title}」`
              ),
            true
          )
        },
        '记录执行进展失败'
      )
    },

    onOpenArtifactForm(branchId) {
      setState(
        (prev) => ({
          ...prev,
          artifactDraft: {
            branchId,
            kind: 'file',
            label: '',
            ref: '',
            note: ''
          }
        }),
        true
      )
    },

    onCloseArtifactForm() {
      setState((prev) => ({ ...prev, artifactDraft: null }), true)
    },

    onUpdateArtifactDraft(patch, rerender = false) {
      setState(
        (prev) =>
          prev.artifactDraft
            ? { ...prev, artifactDraft: { ...prev.artifactDraft, ...patch } }
            : prev,
        rerender
      )
    },

    onSubmitArtifact() {
      const current = getCurrentSandbox(state)
      const draft = state.artifactDraft
      if (!current || !draft) return
      const label = draft.label.trim()
      const ref = draft.ref.trim()
      if (!label || !ref) {
        notify('warning', '请填写产出名称与路径/引用')
        return
      }
      void runBusy(
        `addArtifact:${draft.branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.addArtifact', {
            sandboxId: current.id,
            branchId: draft.branchId,
            kind: draft.kind,
            label,
            ref,
            note: draft.note.trim() || undefined
          })
          setState(
            (prev) =>
              pushToast(
                { ...applySandboxUpsert(prev, res.sandbox), artifactDraft: null },
                'success',
                `已添加关联产出「${res.artifact.label}」`
              ),
            true
          )
        },
        '添加关联产出失败'
      )
    },

    onUpdateFollowupDraft(branchId, patch, rerender = false) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      setState((prev) => {
        const base =
          prev.followupDraft && prev.followupDraft.branchId === branchId
            ? prev.followupDraft
            : { branchId, content: '', sendToBot: Boolean(branch?.dispatch) }
        return { ...prev, followupDraft: { ...base, ...patch } }
      }, rerender)
    },

    onSubmitFollowup(branchId) {
      const current = getCurrentSandbox(state)
      const draft = state.followupDraft?.branchId === branchId ? state.followupDraft : null
      if (!current || !draft) return
      const content = draft.content.trim()
      if (!content) {
        notify('warning', '请输入追问内容')
        return
      }
      void runBusy(
        `followup:${branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.sendFollowup', {
            sandboxId: current.id,
            branchId,
            content,
            sendToBot: draft.sendToBot
          })
          const tone = res.sendError ? 'warning' : 'success'
          const msg = res.sendError
            ? `已记录追问，但发送 Bot 提示：${res.sendError}`
            : res.sent
              ? `已向 @${res.branch.assigneeBot} 发送分支内追问`
              : '已在分支内记录追问'
          setState(
            (prev) =>
              pushToast(
                {
                  ...applySandboxUpsert(prev, res.sandbox),
                  followupDraft: { branchId, content: '', sendToBot: draft.sendToBot }
                },
                tone,
                msg
              ),
            true
          )
        },
        '发送分支内追问失败'
      )
    },

    /* ---------------- New Sandbox ---------------- */
    onToggleNewSandbox(open) {
      setState(
        (prev) => ({
          ...prev,
          newSandboxDraft: open
            ? {
                ...createEmptyNewSandboxDraft(getDefaultBotName(prev.bots, 'neon4')),
                open: true
              }
            : createEmptyNewSandboxDraft()
        }),
        true
      )
    },

    onUpdateNewSandboxDraft(patch, rerender = false) {
      setState(
        (prev) => ({
          ...prev,
          newSandboxDraft: { ...prev.newSandboxDraft, ...patch }
        }),
        rerender
      )
    },

    onSubmitNewSandbox() {
      const title = state.newSandboxDraft.title.trim()
      const goal = state.newSandboxDraft.goal.trim()
      if (!title) {
        notify('warning', '请填写脉络标题')
        return
      }
      const tags = parseTagList(state.newSandboxDraft.tagsText)
      const mainBot = state.newSandboxDraft.mainBot.trim() || undefined
      const seq = ++stateSeq
      latestAppliedStateSeq = Math.max(latestAppliedStateSeq, seq)
      void runBusy(
        'sandbox.create',
        async () => {
          const res = await rpc.request('cognivein.sandbox.create', {
            title,
            goal: goal || title,
            mainBot,
            tags: tags.length > 0 ? tags : undefined
          })
          if (seq < latestAppliedStateSeq) return
          setState(
            (prev) =>
              pushToast(
                {
                  ...applyStoreUpdate(prev, res.state),
                  newSandboxDraft: createEmptyNewSandboxDraft(),
                  selectedItem: res.sandbox.mainNodes[0]
                    ? { kind: 'main', id: res.sandbox.mainNodes[0].id }
                    : null
                },
                'success',
                `已新建脉络「${res.sandbox.title}」`
              ),
            true
          )
        },
        '新建脉络失败'
      )
    },

    /* ---------------- New Main Node ---------------- */
    onToggleNewMainNode(open) {
      setState(
        (prev) => ({
          ...prev,
          newMainNodeDraft: open
            ? { ...createEmptyNewMainNodeDraft(), open: true }
            : createEmptyNewMainNodeDraft()
        }),
        true
      )
    },

    onUpdateNewMainNodeDraft(patch, rerender = false) {
      setState(
        (prev) => ({
          ...prev,
          newMainNodeDraft: { ...prev.newMainNodeDraft, ...patch }
        }),
        rerender
      )
    },

    onSubmitNewMainNode() {
      const current = getCurrentSandbox(state)
      if (!current) return
      const title = state.newMainNodeDraft.title.trim()
      const summary = state.newMainNodeDraft.summary.trim()
      if (!title) {
        notify('warning', '请填写主线节点标题')
        return
      }
      const refs = parseMultilineList(state.newMainNodeDraft.refsText)
      void runBusy(
        'main.addNode',
        async () => {
          const res = await rpc.request('cognivein.main.addNode', {
            sandboxId: current.id,
            kind: state.newMainNodeDraft.kind,
            title,
            summary: summary || title,
            refs: refs.length > 0 ? refs : undefined
          })
          setState(
            (prev) =>
              pushToast(
                {
                  ...applySandboxUpsert(prev, res.sandbox),
                  newMainNodeDraft: createEmptyNewMainNodeDraft(),
                  selectedItem: { kind: 'main', id: res.node.id }
                },
                'success',
                `已添加主线节点「${res.node.title}」`
              ),
            true
          )
        },
        '添加主线节点失败'
      )
    },

    /* ---------------- Horizontal Fork ---------------- */
    onOpenForkForm(parentMainNodeId) {
      setState((prev) => {
        const current = getCurrentSandbox(prev)
        const resolvedParent =
          parentMainNodeId || getDefaultParentMainNodeId(current, prev.selectedItem)
        const defaultBot = getDefaultBotName(prev.bots)
        const nextColor = pickNextLaneColor(current)
        return {
          ...prev,
          forkDraft: {
            ...createEmptyForkDraft(resolvedParent, defaultBot, nextColor),
            open: true
          }
        }
      }, true)
    },

    onCloseForkForm() {
      setState((prev) => ({ ...prev, forkDraft: createEmptyForkDraft() }), true)
    },

    onUpdateForkDraft(patch, rerender = false) {
      setState(
        (prev) => ({
          ...prev,
          forkDraft: { ...prev.forkDraft, ...patch }
        }),
        rerender
      )
    },

    onPreviewForkBrief() {
      const current = getCurrentSandbox(state)
      if (!current) return
      const draft = state.forkDraft
      const parentMainNodeId =
        draft.parentMainNodeId || getDefaultParentMainNodeId(current, state.selectedItem)
      const title = draft.title.trim() || '未命名分叉'
      const question = draft.question.trim() || '请针对当前主线节点展开细节方案讨论'
      const assigneeBot = draft.assigneeBot.trim() || getDefaultBotName(state.bots)

      setState(
        (prev) => ({
          ...prev,
          forkDraft: { ...prev.forkDraft, briefLoading: true }
        }),
        true
      )

      void rpc
        .request('cognivein.branch.previewBrief', {
          sandboxId: current.id,
          parentMainNodeId,
          title,
          question,
          assigneeBot
        })
        .then((res) => {
          setState(
            (prev) => ({
              ...prev,
              forkDraft: {
                ...prev.forkDraft,
                briefLoading: false,
                previewBrief: res.brief,
                customBrief: res.brief
              }
            }),
            true
          )
        })
        .catch((err) => {
          setState(
            (prev) =>
              pushToast(
                {
                  ...prev,
                  forkDraft: { ...prev.forkDraft, briefLoading: false }
                },
                'error',
                formatErrorMessage(err, '编译前情提要失败')
              ),
            true
          )
        })
    },

    onSubmitFork() {
      const current = getCurrentSandbox(state)
      if (!current) return
      const draft = state.forkDraft
      const title = draft.title.trim()
      const question = draft.question.trim()
      if (!title || !question) {
        notify('warning', '请填写分支主题与深聊议题')
        return
      }
      const parentMainNodeId =
        draft.parentMainNodeId || getDefaultParentMainNodeId(current, state.selectedItem)
      const assigneeBot = draft.assigneeBot.trim() || getDefaultBotName(state.bots)
      const customBrief = draft.customBrief.trim() || undefined

      void runBusy(
        'branch.fork',
        async () => {
          const res = await rpc.request('cognivein.branch.fork', {
            sandboxId: current.id,
            parentMainNodeId,
            title,
            question,
            assigneeBot,
            laneColor: draft.laneColor,
            customBrief,
            dispatchNow: draft.dispatchNow,
            dispatchMode: draft.dispatchMode
          })
          const tone = res.dispatchError ? 'warning' : 'success'
          const msg = res.dispatchError
            ? `分支已创建，但派发提示：${res.dispatchError}`
            : res.dispatched
              ? `已拆分支并派发给 @${res.branch.assigneeBot}`
              : `已创建草稿分叉「${res.branch.title}」`

          setState(
            (prev) =>
              pushToast(
                {
                  ...applySandboxUpsert(prev, res.sandbox),
                  forkDraft: createEmptyForkDraft(),
                  selectedItem: { kind: 'branch', id: res.branch.id }
                },
                tone,
                msg
              ),
            true
          )
        },
        '创建横向分叉失败'
      )
    },

    /* ---------------- Archive Current Vein ---------------- */
    onToggleArchiveConfirm(open) {
      setState((prev) => {
        const current = getCurrentSandbox(prev)
        return {
          ...prev,
          archiveConfirmDraft: open
            ? {
                open: true,
                archiveSummary: '',
                tagsText: current?.tags.join(', ') ?? '',
                writeFile: true
              }
            : createEmptyArchiveConfirmDraft()
        }
      }, true)
    },

    onUpdateArchiveConfirmDraft(patch, rerender = false) {
      setState(
        (prev) => ({
          ...prev,
          archiveConfirmDraft: { ...prev.archiveConfirmDraft, ...patch }
        }),
        rerender
      )
    },

    onSubmitArchive() {
      const current = getCurrentSandbox(state)
      if (!current) return
      if (isLiveMissionSandbox(current)) {
        notify('warning', '实时任务镜像为只读，请先另存为可编辑沙盘后再归档')
        return
      }
      const draft = state.archiveConfirmDraft
      const archiveSummary = draft.archiveSummary.trim() || undefined
      const tags = parseTagList(draft.tagsText)
      const seq = ++stateSeq
      latestAppliedStateSeq = Math.max(latestAppliedStateSeq, seq)

      void runBusy(
        'sandbox.archive',
        async () => {
          const res = await rpc.request('cognivein.sandbox.archive', {
            sandboxId: current.id,
            archiveSummary,
            tags: tags.length > 0 ? tags : undefined,
            writeFile: draft.writeFile
          })
          if (seq < latestAppliedStateSeq) return
          setState(
            (prev) =>
              pushToast(
                {
                  ...applyStoreUpdate(prev, res.state),
                  archiveConfirmDraft: createEmptyArchiveConfirmDraft(),
                  tab: 'archive',
                  viewingArchiveId: res.sandbox.id,
                  selectedItem: null
                },
                'success',
                res.filePath
                  ? `已归档并写入报告：${res.filePath}`
                  : `已将「${res.sandbox.title}」冻结沉淀至归档库`
              ),
            true
          )
        },
        '归档当前脉络失败'
      )
    },

    /* ---------------- Forks Tab Lifecycle ---------------- */
    onSelectForkFilter(filter) {
      setState((prev) => ({ ...prev, forkFilter: filter }), true)
    },

    onToggleBriefPreview(branchId) {
      setState(
        (prev) => ({
          ...prev,
          briefOpenBranchIds: toggleStringInList(prev.briefOpenBranchIds, branchId)
        }),
        true
      )
    },

    onToggleRepliesList(branchId) {
      setState(
        (prev) => ({
          ...prev,
          repliesOpenBranchIds: toggleStringInList(prev.repliesOpenBranchIds, branchId)
        }),
        true
      )
    },

    onDispatchBranch(branchId) {
      const current = getCurrentSandbox(state)
      if (!current) return
      void runBusy(
        `dispatch:${branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.dispatch', {
            sandboxId: current.id,
            branchId
          })
          const tone = res.dispatchError ? 'warning' : 'success'
          const msg = res.dispatchError
            ? `派发返回提示：${res.dispatchError}`
            : `已派发至 @${res.branch.assigneeBot} 独立深聊`
          setState((prev) => pushToast(applySandboxUpsert(prev, res.sandbox), tone, msg), true)
        },
        '派发分支失败'
      )
    },

    onSyncBranchReply(branchId) {
      const current = getCurrentSandbox(state)
      if (!current) return
      void runBusy(
        `sync:${branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.syncReply', {
            sandboxId: current.id,
            branchId
          })
          const tone = res.error ? 'warning' : res.newReplyAdded ? 'success' : 'info'
          const msg = res.error
            ? `同步提示：${res.error}`
            : res.newReplyAdded
              ? `已同步 @${res.branch.assigneeBot} 的最新回复`
              : '暂无更新的 Bot 回复'
          setState((prev) => pushToast(applySandboxUpsert(prev, res.sandbox), tone, msg), true)
        },
        '同步 Bot 回复失败'
      )
    },

    onOpenManualReplyForm(branchId) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      setState(
        (prev) => ({
          ...prev,
          manualReplyDraft: {
            branchId,
            author: branch?.assigneeBot || '用户',
            content: ''
          }
        }),
        true
      )
    },

    onCloseManualReplyForm() {
      setState((prev) => ({ ...prev, manualReplyDraft: null }), true)
    },

    onUpdateManualReplyDraft(patch, rerender = false) {
      setState(
        (prev) =>
          prev.manualReplyDraft
            ? { ...prev, manualReplyDraft: { ...prev.manualReplyDraft, ...patch } }
            : prev,
        rerender
      )
    },

    onSubmitManualReply() {
      const current = getCurrentSandbox(state)
      const draft = state.manualReplyDraft
      if (!current || !draft) return
      const content = draft.content.trim()
      if (!content) {
        notify('warning', '请填写回复内容')
        return
      }
      void runBusy(
        `manualReply:${draft.branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.addManualReply', {
            sandboxId: current.id,
            branchId: draft.branchId,
            author: draft.author.trim() || '用户',
            content
          })
          setState(
            (prev) =>
              pushToast(
                { ...applySandboxUpsert(prev, res.sandbox), manualReplyDraft: null },
                'success',
                '已记录分叉讨论回复'
              ),
            true
          )
        },
        '记录回复失败'
      )
    },

    onOpenLockForm(branchId) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      if (branch) {
        const gateSummary = deriveBranchGateSummary(branch)
        if (!gateSummary.canLockOrMerge) {
          notify(
            'warning',
            gateSummary.lockOrMergeDisabledReason || 'Strike 3 熔断中，禁止拍板锁死'
          )
          return
        }
      }
      const latestReply = branch?.replies[branch.replies.length - 1]?.content ?? ''
      setState(
        (prev) => ({
          ...prev,
          lockDraft: {
            branchId,
            conclusion: branch?.decision?.conclusion ?? latestReply,
            constraintsText: branch?.decision?.constraints.join('\n') ?? '',
            rejectedText: branch?.decision?.rejectedOptions.join('\n') ?? '',
            lockedBy: branch?.decision?.lockedBy ?? '用户'
          }
        }),
        true
      )
    },

    onCloseLockForm() {
      setState((prev) => ({ ...prev, lockDraft: null }), true)
    },

    onUpdateLockDraft(patch, rerender = false) {
      setState(
        (prev) => (prev.lockDraft ? { ...prev, lockDraft: { ...prev.lockDraft, ...patch } } : prev),
        rerender
      )
    },

    onSubmitLock() {
      const current = getCurrentSandbox(state)
      const draft = state.lockDraft
      if (!current || !draft) return
      const branch = current.branches.find((b) => b.id === draft.branchId)
      if (branch) {
        const gateSummary = deriveBranchGateSummary(branch)
        if (!gateSummary.canLockOrMerge) {
          notify(
            'warning',
            gateSummary.lockOrMergeDisabledReason || 'Strike 3 熔断中，禁止拍板锁死'
          )
          return
        }
      }
      const conclusion = draft.conclusion.trim()
      if (!conclusion) {
        notify('warning', '请填写拍板结论后再锁死')
        return
      }
      const constraints = parseMultilineList(draft.constraintsText)
      const rejectedOptions = parseMultilineList(draft.rejectedText)
      const lockedBy = draft.lockedBy.trim() || undefined

      void runBusy(
        `lock:${draft.branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.lock', {
            sandboxId: current.id,
            branchId: draft.branchId,
            conclusion,
            constraints,
            rejectedOptions,
            lockedBy
          })
          setState(
            (prev) =>
              pushToast(
                { ...applySandboxUpsert(prev, res.sandbox), lockDraft: null },
                'success',
                `已拍板锁死（印章 #${res.branch.decision?.sealHash ?? 'sealed'}）`
              ),
            true
          )
        },
        '拍板锁死失败'
      )
    },

    onReopenBranch(branchId) {
      const current = getCurrentSandbox(state)
      if (!current) return
      void runBusy(
        `reopen:${branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.reopen', {
            sandboxId: current.id,
            branchId
          })
          setState(
            (prev) =>
              pushToast(
                applySandboxUpsert(prev, res.sandbox),
                'info',
                `已解锁分叉「${res.branch.title}」，可继续深聊`
              ),
            true
          )
        },
        '解锁分叉失败'
      )
    },

    onOpenMergeForm(branchId) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      if (branch) {
        const gateSummary = deriveBranchGateSummary(branch)
        if (!gateSummary.canLockOrMerge) {
          notify(
            'warning',
            gateSummary.lockOrMergeDisabledReason || 'Strike 3 熔断中，禁止合回主线'
          )
          return
        }
      }
      const defaultMainBot = current?.mainTarget?.botName || getDefaultBotName(state.bots, 'neon4')
      setState(
        (prev) => ({
          ...prev,
          mergeDraft: {
            branchId,
            deliverToMain: Boolean(current?.mainTarget?.botName),
            mainBot: defaultMainBot,
            mainChatId: current?.mainTarget?.chatId ?? '',
            chats: [],
            chatsLoading: false
          }
        }),
        true
      )
    },

    onCloseMergeForm() {
      setState((prev) => ({ ...prev, mergeDraft: null }), true)
    },

    onUpdateMergeDraft(patch, rerender = false) {
      setState(
        (prev) =>
          prev.mergeDraft ? { ...prev, mergeDraft: { ...prev.mergeDraft, ...patch } } : prev,
        rerender
      )
    },

    onLoadMergeBotChats(botName) {
      if (!botName.trim()) return
      setState(
        (prev) =>
          prev.mergeDraft
            ? { ...prev, mergeDraft: { ...prev.mergeDraft, chatsLoading: true } }
            : prev,
        true
      )
      void rpc
        .request('cognivein.bots.chats', { botName: botName.trim() })
        .then((res) => {
          setState((prev) => {
            if (!prev.mergeDraft) return prev
            const next: PanelState = {
              ...prev,
              mergeDraft: {
                ...prev.mergeDraft,
                chats: res.chats,
                chatsLoading: false
              }
            }
            return res.error ? pushToast(next, 'warning', res.error) : next
          }, true)
        })
        .catch((err) => {
          setState((prev) => {
            const next = prev.mergeDraft
              ? { ...prev, mergeDraft: { ...prev.mergeDraft, chatsLoading: false } }
              : prev
            return pushToast(next, 'error', formatErrorMessage(err, '拉取主线聊天列表失败'))
          }, true)
        })
    },

    onSubmitMerge() {
      const current = getCurrentSandbox(state)
      const draft = state.mergeDraft
      if (!current || !draft) return
      const branch = current.branches.find((b) => b.id === draft.branchId)
      if (branch) {
        const gateSummary = deriveBranchGateSummary(branch)
        if (!gateSummary.canLockOrMerge) {
          notify(
            'warning',
            gateSummary.lockOrMergeDisabledReason || 'Strike 3 熔断中，禁止合回主线'
          )
          return
        }
      }

      void runBusy(
        `merge:${draft.branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.merge', {
            sandboxId: current.id,
            branchId: draft.branchId,
            deliverToMain: draft.deliverToMain,
            mainBot: draft.deliverToMain ? draft.mainBot || undefined : undefined,
            mainChatId: draft.deliverToMain ? draft.mainChatId || undefined : undefined
          })
          const tone = res.deliveryError ? 'warning' : 'success'
          const msg = res.deliveryError
            ? `已合回主线生成节点「${res.mergeNode.title}」，但推送主线 Bot 提示：${res.deliveryError}`
            : res.delivered
              ? `已合回主线并向主线 Bot 推送干净 Merge Digest`
              : `已合回主线，生成 Merge Commit「${res.mergeNode.title}」`

          setState(
            (prev) =>
              pushToast(
                {
                  ...applySandboxUpsert(prev, res.sandbox),
                  mergeDraft: null,
                  selectedItem: { kind: 'main', id: res.mergeNode.id }
                },
                tone,
                msg
              ),
            true
          )
        },
        '合回主线失败'
      )
    },

    /* ---------------- Archive Vault ---------------- */
    onUpdateArchiveSearch(patch) {
      setState(
        (prev) => ({
          ...prev,
          archiveSearch: { ...prev.archiveSearch, ...patch }
        }),
        true
      )
    },

    onResetArchiveSearch() {
      setState(
        (prev) => ({
          ...prev,
          archiveSearch: { keyword: '', tag: '', bot: '' }
        }),
        true
      )
    },

    onViewArchive(archiveId) {
      setState((prev) => ({ ...prev, viewingArchiveId: archiveId, deriveDraft: null }), true)
    },

    onExportArchiveMarkdown(sandboxId) {
      void runBusy(
        `export:${sandboxId}`,
        async () => {
          const exported = await rpc.request('cognivein.sandbox.exportMarkdown', { sandboxId })
          const saveRes = await rpc.saveMarkdownFile(exported.filename, exported.markdown)
          if (saveRes.status === 'saved') {
            notify('success', `已导出决策报告：${exported.filename}`)
          } else if (saveRes.status === 'cancelled') {
            notify('info', '已取消导出 Markdown')
          } else {
            notify('warning', '当前运行环境不支持本地另存为对话窗 (files.saveAs)')
          }
        },
        '导出 Markdown 决策报告失败'
      )
    },

    onOpenDeriveForm(archiveId) {
      const archive = getSandboxById(state, archiveId)
      if (!archive) return
      setState(
        (prev) => ({
          ...prev,
          deriveDraft: {
            archiveSandboxId: archive.id,
            newTitle: `${archive.title} · 续篇`,
            newGoal: archive.goal
          }
        }),
        true
      )
    },

    onCloseDeriveForm() {
      setState((prev) => ({ ...prev, deriveDraft: null }), true)
    },

    onUpdateDeriveDraft(patch, rerender = false) {
      setState(
        (prev) =>
          prev.deriveDraft ? { ...prev, deriveDraft: { ...prev.deriveDraft, ...patch } } : prev,
        rerender
      )
    },

    onSubmitDerive() {
      const draft = state.deriveDraft
      if (!draft) return
      const newTitle = draft.newTitle.trim()
      if (!newTitle) {
        notify('warning', '请填写新脉络标题')
        return
      }
      const newGoal = draft.newGoal.trim() || undefined
      const seq = ++stateSeq
      latestAppliedStateSeq = Math.max(latestAppliedStateSeq, seq)
      void runBusy(
        'sandbox.forkFromArchive',
        async () => {
          const res = await rpc.request('cognivein.sandbox.forkFromArchive', {
            archiveSandboxId: draft.archiveSandboxId,
            newTitle,
            newGoal
          })
          if (seq < latestAppliedStateSeq) return
          setState(
            (prev) =>
              pushToast(
                {
                  ...applyStoreUpdate(prev, res.state),
                  deriveDraft: null,
                  viewingArchiveId: null,
                  tab: 'vein',
                  selectedItem: res.sandbox.mainNodes[0]
                    ? { kind: 'main', id: res.sandbox.mainNodes[0].id }
                    : null
                },
                'success',
                `已从归档派生新脉络「${res.sandbox.title}」`
              ),
            true
          )
        },
        '从归档派生新脉络失败'
      )
    },

    /* ---------------- v0.3.0 Gate, 3-Strike & Cold-Start Blind Audit ---------------- */
    onRunBranchGate(branchId, opts) {
      const current = getCurrentSandbox(state)
      if (!current) return
      if (isLiveMissionSandbox(current)) {
        notify('warning', '实时任务镜像为只读，请先另存为可编辑沙盘后再运行门禁')
        return
      }
      void runBusy(
        `runGate:${branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.runGate', {
            sandboxId: current.id,
            branchId,
            targetPath: opts?.targetPath,
            baseRef: opts?.baseRef,
            requireTools: opts?.requireTools
          })
          const isHalted = res.strikeState.phase === 'strike_3_halted'
          const isBlocked = !isHalted && res.report.status === 'blocked'
          const tone =
            isHalted || isBlocked ? 'error' : res.report.status === 'pass' ? 'success' : 'warning'
          const trackLabel =
            res.report.reviewTrack === 'oracle_direct' ? 'Oracle-Direct' : '冷启动盲审'
          const msg = isHalted
            ? `已触发 Strike 3 熔断（3/3）：${res.strikeState.haltedReason || '自动修复与合入已拦截'}`
            : isBlocked
              ? `0-Token 门禁受阻（${res.report.totalViolations} 项阻断）· Strike ${res.strikeState.count}/3`
              : res.report.status === 'pass'
                ? `0-Token 门禁通过 · ${trackLabel}（${res.report.durationMs}ms）`
                : `门禁未通过（${res.report.totalViolations} 项违规）· Strike ${res.strikeState.count}/3`
          setState((prev) => pushToast(applySandboxUpsert(prev, res.sandbox), tone, msg), true)
        },
        '运行 0-Token 质检门禁失败'
      )
    },

    onRunSandboxGate() {
      const current = getCurrentSandbox(state)
      const branchId = getDefaultGateTargetBranchId(current, state.selectedItem)
      if (!branchId) {
        notify('warning', '当前脉络暂无可质检的分叉')
        return
      }
      actions.onRunBranchGate(branchId)
    },

    onDispatchRepair(branchId, mode, escalateBotName) {
      const current = getCurrentSandbox(state)
      if (!current) return
      if (isLiveMissionSandbox(current)) {
        notify('warning', '实时任务镜像为只读，请先另存为可编辑沙盘后再派发修复')
        return
      }
      const branch = current.branches.find((b) => b.id === branchId)
      if (branch && deriveBranchGateSummary(branch).isHalted) {
        notify('error', 'STRIKE_3_HALTED: 分支已熔断（3/3），禁止自动派发修复，请人工解除熔断')
        return
      }
      void runBusy(
        `repair:${branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.dispatchRepair', {
            sandboxId: current.id,
            branchId,
            mode,
            escalateBotName,
            expectedWorkspacePath:
              branch?.workspacePath?.trim() || branch?.gateReport?.targetPath?.trim() || '',
            expectedHasGateReport: Boolean(branch?.gateReport),
            ...(branch?.gateReport?.checkedAt !== undefined && {
              expectedCheckedAt: branch.gateReport.checkedAt
            }),
            ...(branch?.gateReport?.commitSha !== undefined && {
              expectedCommitSha: branch.gateReport.commitSha
            }),
            ...(branch?.strikeState?.phase && { expectedStage: branch.strikeState.phase })
          })
          const tone = res.dispatched ? 'success' : 'warning'
          const msg =
            res.note ||
            (res.dispatched
              ? `已向 @${res.targetBot} 派发 ${mode === 'strike2_cold_escalate' ? 'Strike 2 冷启动升级' : 'Strike 1 局部自愈'}`
              : '修复派发未送达')
          setState((prev) => pushToast(applySandboxUpsert(prev, res.sandbox), tone, msg), true)
        },
        '派发自愈/升级任务失败'
      )
    },

    onResetBranchStrike(branchId, reason) {
      const current = getCurrentSandbox(state)
      if (!current) return
      if (isLiveMissionSandbox(current)) {
        notify('warning', '实时任务镜像为只读，请先另存为可编辑沙盘后再解除熔断')
        return
      }
      void runBusy(
        `resetStrike:${branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.resetStrike', {
            sandboxId: current.id,
            branchId,
            reason: reason?.trim() || '侧边栏人工解除 Strike 熔断'
          })
          setState(
            (prev) =>
              pushToast(
                applySandboxUpsert(prev, res.sandbox),
                'success',
                '已解除 Strike 熔断（复位为 0/3），可重新运行门禁与合入'
              ),
            true
          )
        },
        '解除 Strike 熔断失败'
      )
    },

    onGenerateAuditBrief(branchId) {
      const current = getCurrentSandbox(state)
      if (!current) return
      if (isLiveMissionSandbox(current)) {
        notify('warning', '实时任务镜像为只读，请先另存为可编辑沙盘后再生成盲审简报')
        return
      }
      const branch = current.branches.find((b) => b.id === branchId)
      const baseRef = branch?.gateReport?.baseRef?.trim() || branch?.auditBrief?.baseRef?.trim()
      const targetPath = branch?.workspacePath?.trim()
      void runBusy(
        `auditBrief:${branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.generateAuditBrief', {
            sandboxId: current.id,
            branchId,
            ...(targetPath ? { targetPath } : {}),
            ...(baseRef ? { baseRef } : {})
          })
          setState(
            (prev) =>
              pushToast(
                {
                  ...applySandboxUpsert(prev, res.sandbox),
                  detailAuditBriefOpen: true
                },
                'success',
                '已生成冷启动盲审简报 AUDIT_INDEX.md（已剥离试错对话噪音）'
              ),
            true
          )
        },
        '生成冷启动盲审简报失败'
      )
    },

    onToggleDetailAuditBrief() {
      setState((prev) => ({ ...prev, detailAuditBriefOpen: !prev.detailAuditBriefOpen }), true)
    },

    onCopyAuditBrief(branchId) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      const markdown = branch?.auditBrief?.briefMarkdown
      if (!markdown) {
        notify('warning', '请先生成 AUDIT_INDEX.md 盲审简报')
        return
      }
      const clipboard = (
        globalThis as unknown as {
          navigator?: { clipboard?: { writeText?: (text: string) => Promise<void> } }
        }
      ).navigator?.clipboard
      if (clipboard && typeof clipboard.writeText === 'function') {
        void clipboard
          .writeText(markdown)
          .then(() => notify('success', '已复制 AUDIT_INDEX.md 盲审简报到剪贴板'))
          .catch(() => notify('warning', '剪贴板写入受限，请直接展开简报框复制'))
      } else {
        setState((prev) => ({ ...prev, detailAuditBriefOpen: true }), false)
        notify('info', '已展开 AUDIT_INDEX.md 简报预览，可直接全选复制')
      }
    },

    onOpenBlindVerifyForm(branchId) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      const eligible = branch ? getEligibleBlindReviewBots(branch, state.bots) : []
      setState(
        (prev) => ({
          ...prev,
          blindVerifyDraft: {
            branchId,
            verifierBot: eligible[0]?.name ?? ''
          }
        }),
        true
      )
    },

    onCloseBlindVerifyForm() {
      setState((prev) => ({ ...prev, blindVerifyDraft: null }), true)
    },

    onUpdateBlindVerifyDraft(patch, rerender = false) {
      setState((prev) => {
        const base =
          prev.blindVerifyDraft &&
          (!patch.branchId || prev.blindVerifyDraft.branchId === patch.branchId)
            ? prev.blindVerifyDraft
            : { branchId: patch.branchId ?? prev.detailBranchId ?? '', verifierBot: '' }
        return { ...prev, blindVerifyDraft: { ...base, ...patch } }
      }, rerender)
    },

    onSubmitBlindVerify(branchId) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      if (!current || !branch) return
      if (isLiveMissionSandbox(current)) {
        notify('warning', '实时任务镜像为只读，请先另存为可编辑沙盘后再派发盲审')
        return
      }

      const eligible = getEligibleBlindReviewBots(branch, state.bots)
      const verifierBot = (
        (state.blindVerifyDraft?.branchId === branchId ? state.blindVerifyDraft.verifierBot : '') ||
        eligible[0]?.name ||
        ''
      ).trim()

      if (!verifierBot) {
        notify('warning', '请选择一位与作者不同的独立盲审 Bot')
        return
      }
      if (isSelfApprovalCandidate(branch, verifierBot)) {
        notify(
          'error',
          `SELF_APPROVAL_BLOCKED: 作者 @${branch.assigneeBot} 不得审批自己的分支，请选择其他独立 Bot`
        )
        return
      }

      void runBusy(
        `blindVerify:${branchId}`,
        async () => {
          const expectedCommit = branch.auditBrief?.commitSha ?? branch.gateReport?.commitSha
          const res = await rpc.request('cognivein.branch.dispatchBlindVerify', {
            sandboxId: current.id,
            branchId,
            verifierBot,
            expectedWorkspacePath:
              branch.workspacePath?.trim() || branch.gateReport?.targetPath?.trim() || '',
            expectedHasGateReport: Boolean(branch.gateReport),
            ...(branch.gateReport?.checkedAt !== undefined && {
              expectedCheckedAt: branch.gateReport.checkedAt
            }),
            ...(expectedCommit !== undefined && { expectedCommitSha: expectedCommit }),
            ...(branch.auditBrief?.generatedAt !== undefined && {
              expectedBriefGeneratedAt: branch.auditBrief.generatedAt
            })
          })
          const tone = res.dispatched ? 'success' : 'warning'
          const msg =
            res.note ||
            (res.dispatched
              ? `已通过 --chat new 向独立盲审 Bot @${verifierBot} 派发盲审`
              : '盲审派发未送达')
          setState(
            (prev) =>
              pushToast(
                { ...applySandboxUpsert(prev, res.sandbox), blindVerifyDraft: null },
                tone,
                msg
              ),
            true
          )
        },
        '派发冷启动盲审失败'
      )
    },

    onOpenVerifyVerdictForm(branchId) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      if (!current || !branch) return
      const eligible = getEligibleBlindReviewBots(branch, state.bots)
      const preferredVerifier =
        branch.auditBrief?.verifierBot &&
        !isSelfApprovalCandidate(branch, branch.auditBrief.verifierBot)
          ? branch.auditBrief.verifierBot
          : (eligible[0]?.name ?? '')
      setState(
        (prev) => ({
          ...prev,
          verifyVerdictDraft: {
            sandboxId: current.id,
            branchId,
            commitSha: branch.auditBrief?.commitSha ?? '',
            verifierDispatchId: branch.auditBrief?.verifierDispatchId ?? '',
            verifierBot: preferredVerifier,
            verdict: 'passed',
            summary: ''
          }
        }),
        true
      )
    },

    onCloseVerifyVerdictForm() {
      setState((prev) => ({ ...prev, verifyVerdictDraft: null }), true)
    },

    onUpdateVerifyVerdictDraft(patch, rerender = false) {
      setState(
        (prev) =>
          prev.verifyVerdictDraft
            ? { ...prev, verifyVerdictDraft: { ...prev.verifyVerdictDraft, ...patch } }
            : prev,
        rerender
      )
    },

    onSubmitVerifyVerdict(branchId) {
      const current = getCurrentSandbox(state)
      const branch = current?.branches.find((b) => b.id === branchId)
      const draft =
        state.verifyVerdictDraft?.branchId === branchId ? state.verifyVerdictDraft : null
      if (!current || !branch || !draft) return
      if (isLiveMissionSandbox(current)) {
        notify('warning', '实时任务镜像为只读，请先另存为可编辑沙盘后再记录盲审裁决')
        return
      }

      const verifierBot = draft.verifierBot.trim()
      const summary = draft.summary.trim()
      if (!verifierBot) {
        notify('warning', '请选择盲审官 Bot')
        return
      }
      if (isSelfApprovalCandidate(branch, verifierBot)) {
        notify('error', `SELF_APPROVAL_BLOCKED: 作者 @${branch.assigneeBot} 不得提交自审裁决`)
        return
      }
      if (!summary) {
        notify('warning', '请填写盲审裁决说明')
        return
      }

      if (!branch.auditBrief || branch.auditBrief.verifierStatus !== 'dispatched') {
        setState((prev) => ({ ...prev, verifyVerdictDraft: null }), true)
        notify('error', '请先通过宿主派发冷启动盲审（dispatched）再提交独立盲审裁决')
        return
      }

      // Enforce draft pinning to (sandboxId, branchId, commitSha, verifierDispatchId)
      const pinnedDispatchId = (draft.verifierDispatchId ?? '').trim()
      const currentDispatchId = (branch.auditBrief.verifierDispatchId ?? '').trim()
      const pinnedCommit = draft.commitSha ?? ''
      const currentCommit = branch.auditBrief.commitSha ?? ''
      if (
        (draft.sandboxId && draft.sandboxId !== current.id) ||
        !pinnedDispatchId ||
        pinnedDispatchId !== currentDispatchId ||
        pinnedCommit !== currentCommit
      ) {
        setState((prev) => ({ ...prev, verifyVerdictDraft: null }), true)
        notify('warning', '盲审目标提交或派发回执已变更，旧草稿已自动失效，请核对新简报后重新填写')
        return
      }

      void runBusy(
        `verdict:${branchId}`,
        async () => {
          const res = await rpc.request('cognivein.branch.recordVerifyVerdict', {
            sandboxId: current.id,
            branchId,
            verifierBot,
            verdict: draft.verdict,
            summary,
            verifierDispatchId: pinnedDispatchId
          })
          const tone = draft.verdict === 'passed' ? 'success' : 'warning'
          const msg =
            draft.verdict === 'passed'
              ? `已记录 @${verifierBot} 的盲审通过裁决`
              : `已记录 @${verifierBot} 的退回修订意见`
          setState((prev) => {
            const nextVerified = { ...prev.verifiedAuditBranches }
            if (draft.verdict === 'passed') {
              nextVerified[`${current.id}/${branchId}`] = true
            } else {
              delete nextVerified[`${current.id}/${branchId}`]
            }
            return pushToast(
              {
                ...applySandboxUpsert(prev, res.sandbox),
                verifyVerdictDraft: null,
                verifiedAuditBranches: nextVerified
              },
              tone,
              msg
            )
          }, true)
        },
        '记录盲审裁决失败'
      )
    }
  }

  // Subscribe to Agent Loft theme changes
  disposables.push(
    rpc.onTheme((colorScheme) => {
      setState((prev) => ({ ...prev, theme: colorScheme }), true)
    })
  )

  // Subscribe to real-time worker pushes (`cognivein.updated`)
  disposables.push(
    rpc.onUpdated((evt) => {
      setState(
        (prev) => ({
          ...prev,
          lastEventAt: evt.updatedAt,
          lastGateEventSummary:
            evt.gateFailedBranches !== undefined ||
            evt.haltedBranches !== undefined ||
            evt.pendingBlindAudits !== undefined
              ? {
                  gateFailedBranches: evt.gateFailedBranches,
                  haltedBranches: evt.haltedBranches,
                  pendingBlindAudits: evt.pendingBlindAudits
                }
              : prev.lastGateEventSummary
        }),
        false
      )
      const isHidden =
        typeof doc !== 'undefined' &&
        (doc as { visibilityState?: string }).visibilityState === 'hidden'
      if (isHidden) {
        pendingHydrateOnVisible = true
        return
      }
      void hydrate(true)
    })
  )

  if (typeof doc?.addEventListener === 'function') {
    const onVisibilityChange = () => {
      if (destroyed || !pendingHydrateOnVisible) return
      const isHidden = (doc as { visibilityState?: string }).visibilityState === 'hidden'
      if (!isHidden) {
        pendingHydrateOnVisible = false
        void hydrate(true)
      }
    }
    doc.addEventListener('visibilitychange', onVisibilityChange)
    disposables.push({
      dispose() {
        doc.removeEventListener?.('visibilitychange', onVisibilityChange)
      }
    })
  }

  // Initial render + hydration
  render()
  void hydrate(false)

  return {
    getState() {
      return state
    },
    refresh() {
      return hydrate(false)
    },
    selectTab(tab) {
      actions.onSelectTab(tab)
    },
    actions,
    destroy() {
      destroyed = true
      for (const d of disposables) {
        try {
          d.dispose()
        } catch {
          // Ignore disposal errors during teardown
        }
      }
      disposables.length = 0
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Auto-bootstrap in Agent Loft HTML Panel Frame                             */
/* -------------------------------------------------------------------------- */

function bootstrapInFrame(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const maybeLoft = (globalThis as unknown as { loft?: PanelHostBridge }).loft
  if (!maybeLoft || !maybeLoft.plugin) return

  const mount = () => {
    let root = document.getElementById('cognivein-panel-root')
    if (!root) {
      root = document.createElement('div')
      root.id = 'cognivein-panel-root'
      document.body.appendChild(root)
    }
    mountSidebarPanel(root, maybeLoft, { doc: document })
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true })
  } else {
    mount()
  }
}

bootstrapInFrame()
