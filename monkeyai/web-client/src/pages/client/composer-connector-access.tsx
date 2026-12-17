import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { HugeiconsIcon } from "@hugeicons/react"
import { McpServerIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import type { PendingQuestion } from "@/lib/device-interactions"
import { recoveryCandidates, type Connection, type ConnectorRecovery } from "@/lib/device-connectors"
import type { ChangeConnector, Library, View } from "./composer-connectors"
import { ChatSetupContext, type ChatSetup } from "./workspace-connector-settings"
import { WorkspaceSettings } from "./workspace-settings"

// 专用交互属于设备请求而不是组件：切换会话再回来不能重复创建或重复启用。
const created = new WeakMap<PendingQuestion, { id: string; pending: boolean }>()
const applied = new WeakMap<PendingQuestion, { id: string; key: string; account?: string }>()
export function useConnectorAccess({
  library,
  view,
  session,
  request,
  recovery,
  change,
  disabled,
  manage,
  refreshExpert,
  resume,
  authorize,
  scope,
}: {
  library?: Library
  view?: View
  session: string
  request?: PendingQuestion
  recovery?: ConnectorRecovery
  change: ChangeConnector
  disabled: boolean
  manage: () => void
  refreshExpert: () => void
  resume: (onStart: () => void) => Promise<void>
  authorize: () => void
  scope: object
}) {
  const access = request?.connectorAccess
  const [setup, open] = useState<ChatSetup>(),
    [error, fail] = useState(""),
    [busy, working] = useState(false),
    [ignored, ignore] = useState<string[]>([])
  const [dismissed, dismiss] = useState<string>()
  const [repaired, setRepaired] = useState<{ key: string; account?: string; tool?: string; call?: string }>()
  const owner = useRef<object | undefined>(undefined),
    lock = useRef(false),
    liveSetup = useRef<ChatSetup | undefined>(undefined)
  const connections = view?.connections ?? []
  const receipt = request && created.get(request)
  const repair = connections.find(
    (c) => c.personal && c.failure?.reason === "credential" && !ignored.includes(c.key)
  )
  const failed = session && !request && recovery?.call !== dismissed ? recovery : undefined
  const matches = failed ? recoveryCandidates(failed, connections) : []
  const repairCall = matches.length === 1 && matches[0].key === repair?.key ? failed?.call : undefined
  const unresolved = connections.filter(
    (c) => (c.selected && c.authIssue && (!session || c.required)) || (c.required && !c.selected)
  )
  const keyOf = (id: string) => (id.startsWith("local:") ? id.slice(6) : "server/" + id)
  useLayoutEffect(() => {
    owner.current = scope
    open(undefined)
    liveSetup.current = undefined
    fail("")
    working(false)
    lock.current = false
    setRepaired(undefined)
    return () => {
      owner.current = undefined
      liveSetup.current = undefined
    }
  }, [scope, request])
  useEffect(() => {
    if (ignored.some((k) => !connections.some((c) => c.key === k && c.failure)))
      ignore((old) => old.filter((k) => connections.some((c) => c.key === k && c.failure)))
  }, [view, ignored])
  const active = () => owner.current === scope
  const refresh = () => {
    void library
      ?.refreshConnectors(session)
      .then(refreshExpert)
      .catch(() => {})
  }
  function close() {
    liveSetup.current = undefined
    open(undefined)
    refresh()
  }
  async function run(action: () => Promise<void>) {
    if (lock.current || !active() || disabled) return
    lock.current = true
    working(true)
    fail("")
    try {
      await action()
    } catch (e) {
      if (active()) fail(e instanceof Error ? e.message : "连接器操作未确认。")
    } finally {
      if (active()) {
        lock.current = false
        working(false)
      }
    }
  }
  const answer = (id: string) =>
    request!.answer({ answers: [{ header: "连接器接入", question: "请求连接器接入", selected: [id] }] })
  async function enable(id: string, account?: string, dialog?: ChatSetup, retry?: ConnectorRecovery) {
    if (!library) throw new Error("请先授权设备资源。")
    const current = () => active() && (!dialog || liveSetup.current === dialog)
    // 凭证更新后设备可能已清除故障。必须按发起修复时的工具核对，不能用新目录的任意工具替代。
    const key = keyOf(id)
    const original = connections.find((c) => c.key === key)?.failure
    const required = access?.requiredTool || original?.tool || retry?.requiredTool
    if (
      (original?.reason === "credential" && !original.tool && !access?.requiredTool) ||
      (access?.repair && !required)
    )
      throw new Error("未确认原失败工具，请刷新会话后核对。")
    if (dialog) await library.refreshConnectors(session)
    if (!current()) throw new Error("请求已失效。")
    const item = library.connectors(session, "").connections.find((c) => c.key === key)
    if (!item) throw new Error("设备目录中没有此连接器，请刷新。")
    if (retry && (item.restricted || !recoveryCandidates(retry, [item]).length))
      throw new Error("连接器或会话权限已变化，请重新核对。")
    const previous = request && applied.get(request)
    const sameSelection = item.selected && !item.authIssue && (!account || item.account?.id === account)
    // 失败记录没有请求回执。已经选中的服务只核对引擎快照，不重复写入会话配置。
    const checkOnly = sameSelection && (retry || (previous?.id === id && previous.account === account))
    if (!checkOnly) {
      await change(
        account && item.server
          ? { kind: "connector_credential", connectorId: item.server, credentialId: account }
          : item.change,
        required,
        current
      )
      if (request) applied.set(request, { id, key, account })
    }
    if (!current()) return
    if (request || retry || repair?.key === key) {
      await library.verifyConnector(session, key, current, required, account)
      if (!current()) return
      if (request) await answer(id)
      else setRepaired({ key, account, tool: required, call: retry?.call ?? repairCall })
    }
    if (current() && dialog) close()
  }
  function configure(c?: Connection, account?: string, retry?: ConnectorRecovery) {
    if (c && !c.personal) {
      manage()
      return
    }
    const dialog: ChatSetup = {
      id: c?.server,
      account: account || c?.account?.id,
      create: c ? undefined : access?.setup,
      created: (result) => {
        if (request) created.set(request, result)
        if (!active()) return
        close()
        if (result.pending && request) void run(() => answer("pending_approval"))
      },
      enable: async (key) => {
        if (!c?.server || !active() || liveSetup.current !== dialog) throw new Error("会话已变化。")
        await enable(c.server, key, dialog, retry)
      },
    }
    liveSetup.current = dialog
    open(dialog)
  }
  const blocked = disabled || busy || !!view?.writing || !!view?.loading
  const icon = <HugeiconsIcon icon={McpServerIcon} size={16} aria-hidden="true" />
  function action(c: Connection, id: string, repairing = false, retry?: ConnectorRecovery) {
    const key = access?.credentialId || c.account?.id
    const needs =
      c.personal &&
      (!!c.authIssue ||
        repairing ||
        (!!retry && c.choices.length > 1) ||
        !!access?.action.endsWith("_credential") ||
        (!!key && !c.choices.some((a) => a.id === key)))
    const label = needs
      ? repairing
        ? "修复凭证"
        : c.choices.length
          ? "选择凭证"
          : "配置凭证"
      : c.authIssue
        ? "管理连接器"
        : retry && c.selected
          ? "验证连接器"
          : c.selected
            ? "验证并继续"
            : "在本次对话启用"
    return (
      <div key={id} className="flex min-w-0 flex-wrap items-center gap-2">
        {icon}
        <span className="min-w-0 truncate font-medium" title={c.name}>
          {c.name}
          {retry && matches.length > 1 && (c.local ? " · 设备本地" : " · " + c.server)}
        </span>
        <span className="text-muted-foreground">
          {repairing ? "凭证需要更新" : c.issue || (!c.selected ? "尚未启用" : "已启用")}
        </span>
        <Button
          size="xs"
          type="button"
          variant="outline"
          disabled={blocked || c.restricted}
          onClick={() =>
            needs || c.authIssue ? configure(c, key, retry) : void run(() => enable(id, key, undefined, retry))
          }
        >
          {label}
        </Button>
        {repairing && (
          <Button
            type="button"
            variant="link"
            size="xs"
            disabled={blocked}
            onClick={() => void run(() => enable(id, key))}
          >
            已修复，重新验证
          </Button>
        )}
      </div>
    )
  }
  const candidates = receipt ? [{ id: receipt.id, name: access?.name }] : (access?.candidates ?? [])
  function dismissFailure(key: string, call?: string) {
    if (call) dismiss(call)
    if (connections.some((c) => c.key === key && c.failure)) ignore((old) => [...old, key])
    fail("")
  }
  function dismissVerified() {
    if (!repaired) return
    dismissFailure(repaired.key, repaired.call)
    setRepaired(undefined)
  }
  const card =
    access && request ? (
      <div className="dw-feedback grid gap-2" data-interaction="question" role="group" aria-label="连接器接入">
        {access.evidence && <span>{access.evidence}</span>}
        {!library ? (
          <Button type="button" size="xs" onClick={authorize}>
            授权读取设备资源
          </Button>
        ) : receipt?.pending ? (
          <Button
            type="button"
            size="xs"
            disabled={blocked}
            onClick={() => void run(() => answer("pending_approval"))}
          >
            已提交审核，告知助理
          </Button>
        ) : access.setup && !receipt ? (
          <div className="flex items-center gap-2">
            {icon}
            {access.name}
            <Button type="button" size="xs" variant="outline" disabled={blocked} onClick={() => configure()}>
              新建连接器
            </Button>
          </div>
        ) : candidates.length ? (
          candidates.map(({ id, name }) => {
            const service = connections.find((c) => c.key === keyOf(id))
            return service ? (
              action(service, id, !!access.repair)
            ) : (
              <div key={id}>
                {name} · {view?.loading ? "正在加载…" : "当前设备未确认此连接器"}
                <Button type="button" variant="link" size="xs" disabled={blocked} onClick={refresh}>
                  刷新
                </Button>
              </div>
            )
          })
        ) : (
          <span>当前没有可用的连接器。</span>
        )}
        <Button
          type="button"
          className="justify-self-start"
          variant="link"
          size="xs"
          disabled={busy || !!view?.writing}
          onClick={() => void run(() => request.answer({ cancelled: true }))}
        >
          跳过
        </Button>
      </div>
    ) : repaired ? (
      <div className="dw-feedback flex items-center gap-2">
        {repaired.tool ? "已验证所需工具。" : "已确认连接器可用。"}
        <Button
          type="button"
          size="xs"
          disabled={blocked}
          onClick={() =>
            void run(async () => {
              const { key, tool, account } = repaired
              if (!library) throw new Error("请先重新连接设备。")
              await library.verifyConnector(session, key, active, tool, account)
              if (!active()) return
              // 选库等前置核对未通过时保留入口；一旦开始发送就关闭，避免重放。
              await resume(dismissVerified)
            })
          }
        >
          继续原任务
        </Button>
        <Button type="button" size="xs" variant="link" disabled={busy} onClick={dismissVerified}>
          关闭
        </Button>
      </div>
    ) : repair && repair.server ? (
      <div className="dw-feedback flex flex-wrap gap-2">
        {action(repair, repair.server, true)}
        <Button
          type="button"
          variant="link"
          size="xs"
          disabled={blocked}
          onClick={() => dismissFailure(repair.key, repairCall)}
        >
          稍后处理
        </Button>
      </div>
    ) : failed ? (
      <div className="dw-feedback grid gap-2" role="group" aria-label="连接器接入未完成">
        {!library ? (
          <Button className="justify-self-start" type="button" size="xs" onClick={authorize}>
            授权读取设备资源
          </Button>
        ) : view?.error || !matches.length ? (
          <div className="flex flex-wrap items-center gap-2">
            {view?.error || (view?.loading ? "正在核对连接器…" : "接入未完成，设备目录中未找到匹配的连接器。")}
            <Button type="button" size="xs" variant="outline" disabled={blocked} onClick={manage}>
              管理连接器
            </Button>
            <Button type="button" size="xs" variant="link" disabled={blocked} onClick={refresh}>
              刷新
            </Button>
          </div>
        ) : (
          <>
            <span>接入未完成，请确认本次对话使用的连接器。</span>
            {matches.map((c) => action(c, c.server ?? "local:" + c.key, false, failed))}
          </>
        )}
        <Button
          type="button"
          className="justify-self-start"
          variant="link"
          size="xs"
          disabled={busy || !!view?.writing}
          onClick={() => {
            dismiss(failed.call)
            fail("")
          }}
        >
          跳过
        </Button>
      </div>
    ) : unresolved.length ? (
      <div className="dw-feedback grid gap-2">{unresolved.map((c) => action(c, c.server ?? "local:" + c.key))}</div>
    ) : null
  return {
    configure,
    refresh,
    blocked: !session && !!unresolved.length,
    dialog: setup && (
      <ChatSetupContext.Provider value={setup}>
        <WorkspaceSettings startAt="connectors" onClose={close} />
      </ChatSetupContext.Provider>
    ),
    feedback: (
      <>
        {card}
        {busy && (
          <p role="status" className="dw-feedback">
            正在核对连接器与工具…
          </p>
        )}
        {error && (
          <p role="alert" className="dw-feedback">
            {error}
          </p>
        )}
        {view?.unconfirmed && (
          <div role="alert" className="dw-feedback">
            会话连接器待确认，已暂停发送。
            <Button type="button" size="xs" variant="link" loading={view.loading} onClick={refresh}>
              重新确认
            </Button>
          </div>
        )}
      </>
    ),
  }
}
