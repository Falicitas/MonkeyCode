import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { HugeiconsIcon } from "@hugeicons/react"
import { McpServerIcon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import type { PendingQuestion } from "@/lib/device-interactions"
import {
  connectorCreationStep,
  recoveryCandidates,
  type Connection,
  type ConnectorRecovery,
} from "@/lib/device-connectors"
import type { ChangeConnector, Library, View } from "./composer-connectors"
import { ChatSetupContext, type ChatSetup } from "./workspace-connector-settings"
import { WorkspaceSettings } from "./workspace-settings"

type CardSkip = { label?: string; disabled?: boolean; onClick(): void }

function ConnectorAccessCard({
  name,
  description,
  status,
  action,
  checked,
  disabled,
  onAction,
  secondaryAction,
  onSecondary,
  skip,
  actionDisabled = disabled,
}: {
  name: string
  description?: string
  status: string
  action?: string
  checked?: boolean
  disabled?: boolean
  onAction?: () => void
  secondaryAction?: string
  onSecondary?: () => void
  skip?: CardSkip
  actionDisabled?: boolean
}) {
  return (
    <section
      aria-label={name + "连接器"}
      className="connector-access-card relative mb-3 w-full min-w-0 max-w-[27rem] rounded-xl border bg-background p-4 text-sm"
    >
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-md bg-muted">
          <HugeiconsIcon icon={McpServerIcon} size={20} />
        </span>
        <h3 className="min-w-0 break-words font-semibold">{name}</h3>
      </div>
      {description && (
        <p className="mt-2 line-clamp-2 break-words text-muted-foreground" title={description}>
          {description}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
        <span role="status" className={"text-xs text-muted-foreground" + (checked === undefined ? " w-full" : "")}>
          {status}
        </span>
        {skip && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={skip.disabled ?? disabled}
            onClick={skip.onClick}
          >
            {skip.label ?? "跳过"}
          </Button>
        )}
        {action && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={actionDisabled}
            onClick={onAction}
          >
            {action}
          </Button>
        )}
        {secondaryAction && (
          <Button type="button" size="sm" disabled={disabled} onClick={onSecondary}>
            {secondaryAction}
          </Button>
        )}
        {checked !== undefined && (
          <Switch
            aria-label={"在本会话启用" + name}
            checked={checked}
            disabled={actionDisabled || checked}
            onCheckedChange={(next) => {
              if (next) onAction?.()
            }}
          />
        )}
      </div>
    </section>
  )
}

function CreateConnectorCard({
  name,
  label,
  status,
  disabled,
  skip,
  onAction,
}: {
  name: string
  label: string
  status: string
  disabled?: boolean
  skip?: CardSkip
  onAction(): void
}) {
  return (
    <section
      aria-label={"创建 " + name + " 连接器"}
      className="mb-3 w-full min-w-0 max-w-[27rem] rounded-xl border bg-background px-5 py-4"
    >
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <h3 className="mt-1 break-words text-lg font-semibold">{"创建 " + name + " 连接器"}</h3>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{status}</p>
      <div className="mt-4 flex flex-wrap justify-end gap-2">
        {skip && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={skip.disabled ?? disabled}
            onClick={skip.onClick}
          >
            {skip.label ?? "跳过"}
          </Button>
        )}
        <Button type="button" size="sm" disabled={disabled} onClick={onAction}>
          创建连接器
        </Button>
      </div>
    </section>
  )
}

// 专用交互属于设备请求而不是组件：切换会话再回来不能重复创建或重复启用。
type Created = { id: string; name: string; step: ReturnType<typeof connectorCreationStep> }
const created = new WeakMap<PendingQuestion, Created>()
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
  plan,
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
  resume?: (onStart: () => void) => Promise<void>
  authorize: () => void
  scope: object
  plan?: boolean
}) {
  const { t } = useTranslation("schedule")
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
  function close(refetch = true) {
    liveSetup.current = undefined
    open(undefined)
    if (refetch) refresh()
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
    const saved = request && created.get(request)
    if (dialog || saved) await library.refreshConnectors(session)
    // 授权同步可能同时广播目录变更。等已有读取收敛，再按最新目录试连，不重复同步。
    if (dialog && plan && current()) await library.readSettings()
    if (!current()) throw new Error("请求已失效。")
    const item = library.connectors(session, "").connections.find((c) => c.key === key)
    if (!item) throw new Error("设备目录中没有此连接器，请刷新。")
    if (saved && (item.server !== saved.id || item.mode !== (account ? "independent" : "none")))
      throw new Error("连接器或认证方式已变化，请重新核对。")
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
    if (current() && dialog) close(!plan)
  }
  function configure(c?: Connection, account?: string, retry?: ConnectorRecovery) {
    if (c && !c.personal) {
      manage()
      return
    }
    openSetup(c?.server, account || c?.account?.id, retry)
  }
  function openSetup(id?: string, account?: string, retry?: ConnectorRecovery) {
    const dialog: ChatSetup = {
      id,
      account,
      create: id ? undefined : access?.setup,
      close,
      created: (result, auth, name) => {
        if (!request || id || !access?.setup) return
        const step = connectorCreationStep(result, auth)
        // 先记住已落库的服务，再尝试同步或启用。取消授权、同步失败均不能退回新建。
        created.set(request, { id: result.id, name, step })
        if (!active() || liveSetup.current !== dialog) return
        liveSetup.current = undefined
        open(undefined)
        if (step.kind === "pending") void run(() => answer("pending_approval"))
        else if (step.kind === "configure") openSetup(result.id)
        else if (step.kind === "enable") void run(() => enable(result.id, step.account))
        else refresh()
      },
      enable: async (key) => {
        try {
          if (!id || !active() || liveSetup.current !== dialog) throw new Error("会话已变化。")
          await enable(id, key, dialog, retry)
        } catch (error) {
          if (!plan) throw error
          if (!active() || liveSetup.current !== dialog) return
          throw new Error(t(error instanceof Error && error.message === "schedule_credential_unconfirmed"
            ? "connectorPicker.unconfirmed" : "connectorPicker.saveFailed"))
        }
      },
    }
    liveSetup.current = dialog
    open(dialog)
  }
  const blocked = disabled || busy || !!view?.writing || !!view?.loading
  const skipBlocked = busy || !!view?.writing
  const skipRequest: CardSkip | undefined = request && {
    label: "跳过",
    disabled: skipBlocked,
    onClick: () => void run(() => request.answer({ cancelled: true })),
  }
  function action(c: Connection, id: string, repairing = false, retry?: ConnectorRecovery, skip?: CardSkip) {
    const key = receipt?.step.kind === "enable" ? receipt.step.account : access?.credentialId || c.account?.id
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
    const name = c.name + (retry && matches.length > 1 ? (c.local ? " · 设备本地" : " · " + c.server) : "")
    const status = repairing ? "凭证需要更新" : c.authIssue || (c.issue && t("connectorPicker." + c.issue)) || (c.selected ? "已在本会话启用" : "在本会话启用")
    if (needs || c.authIssue || repairing)
      return (
        <ConnectorAccessCard
          key={id}
          name={name}
          description={c.description}
          status={status}
          disabled={blocked || c.restricted}
          action={repairing ? "已修复，重新验证" : undefined}
          actionDisabled={blocked}
          onAction={repairing ? () => void run(() => enable(id, key)) : undefined}
          secondaryAction={label}
          onSecondary={() =>
            needs || c.authIssue ? configure(c, key, retry) : void run(() => enable(id, key, undefined, retry))
          }
          skip={skip}
        />
      )
    return (
      <ConnectorAccessCard
        key={id}
        name={name}
        description={c.description}
        status={status}
        checked={c.selected}
        disabled={blocked || c.restricted}
        action={c.selected ? label : undefined}
        onAction={() => void run(() => enable(id, key, undefined, retry))}
        skip={skip}
      />
    )
  }
  const candidates = receipt ? [receipt] : (access?.candidates ?? [])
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
  const dismissedFailureSkip: CardSkip = {
    label: "跳过",
    disabled: skipBlocked,
    onClick: () => {
      if (failed) dismiss(failed.call)
      fail("")
    },
  }
  const repairedConnector = repaired ? connections.find((c) => c.key === repaired.key) : undefined
  const card =
    access && request ? (
      <div className="dw-feedback" data-interaction="question" role="group" aria-label="连接器接入">
        {access.evidence && <p className="mb-2 text-sm text-muted-foreground">{access.evidence}</p>}
        {!library ? (
          <ConnectorAccessCard
            name={access.name || "连接器"}
            description={access.setup?.description}
            status="请先授权读取设备资源"
            secondaryAction="授权读取设备资源"
            onSecondary={authorize}
            skip={skipRequest}
          />
        ) : receipt?.step.kind === "pending" ? (
          <ConnectorAccessCard
            name={receipt.name || access.name}
            status="已提交审核，等待确认"
            disabled={blocked}
            secondaryAction="已提交审核，告知助理"
            onSecondary={() => void run(() => answer("pending_approval"))}
            skip={skipRequest}
          />
        ) : receipt && receipt.step.kind !== "enable" ? (
          <ConnectorAccessCard
            name={receipt.name}
            status={
              receipt.step.kind === "review"
                ? "服务信息未确认，请在「我创建的」中核对。"
                : receipt.step.kind === "select"
                  ? "连接器已创建，请核对本次对话要使用的凭证。"
                  : "请先授权个人凭证，再验证并启用。"
            }
            disabled={blocked}
            secondaryAction={
              receipt.step.kind === "review" ? "管理连接器" : receipt.step.kind === "select" ? "核对凭证" : "配置凭证"
            }
            onSecondary={receipt.step.kind === "review" ? manage : () => openSetup(receipt.id)}
            skip={skipRequest}
          />
        ) : access.setup && !receipt ? (
          <CreateConnectorCard
            name={access.name}
            label="连接器"
            status="先创建连接器，再在本会话中使用。"
            disabled={blocked}
            onAction={() => configure()}
            skip={skipRequest}
          />
        ) : candidates.length ? (
          candidates.map(({ id, name }) => {
            const service = connections.find((c) => c.key === keyOf(id))
            return service ? (
              action(service, id, !!access.repair, undefined, skipRequest)
            ) : (
              <ConnectorAccessCard
                key={id}
                name={name}
                status={view?.loading ? "正在加载…" : "当前设备未确认此连接器"}
                disabled={blocked}
                action="刷新"
                onAction={refresh}
                skip={skipRequest}
              />
            )
          })
        ) : (
          <ConnectorAccessCard
            name={access.name || access.id || "连接器"}
            status="连接器暂不可用"
            disabled={blocked}
            skip={skipRequest}
          />
        )}
      </div>
    ) : repaired && resume ? (
      <div className="dw-feedback">
        <ConnectorAccessCard
          name={repairedConnector?.name || "连接器"}
          description={repairedConnector?.description}
          status={repaired.tool ? "已验证所需工具。" : "已确认连接器可用。"}
          disabled={blocked}
          action="关闭"
          actionDisabled={busy}
          onAction={dismissVerified}
          secondaryAction="继续原任务"
          onSecondary={() =>
            void run(async () => {
              const { key, tool, account } = repaired
              if (!library) throw new Error("请先重新连接设备。")
              await library.verifyConnector(session, key, active, tool, account)
              if (!active()) return
              // 选库等前置核对未通过时保留入口；一旦开始发送就关闭，避免重放。
              await resume(dismissVerified)
            })
          }
        />
      </div>
    ) : repair && repair.server ? (
      <div className="dw-feedback">
        {action(repair, repair.server, true, undefined, {
          label: "稍后处理",
          disabled: blocked,
          onClick: () => dismissFailure(repair.key, repairCall),
        })}
      </div>
    ) : failed ? (
      <div className="dw-feedback" role="group" aria-label="连接器接入未完成">
        {!library ? (
          <ConnectorAccessCard
            name={failed.label || "连接器"}
            status="请先授权读取设备资源"
            secondaryAction="授权读取设备资源"
            onSecondary={authorize}
            skip={dismissedFailureSkip}
          />
        ) : view?.error || !matches.length ? (
          <ConnectorAccessCard
            name={failed.label || "连接器"}
            status={view?.error || (view?.loading ? "正在核对连接器…" : "接入未完成，设备目录中未找到匹配的连接器。")}
            disabled={blocked}
            action="刷新"
            onAction={refresh}
            secondaryAction="管理连接器"
            onSecondary={manage}
            skip={dismissedFailureSkip}
          />
        ) : (
          <>
            <p className="mb-2 text-sm text-muted-foreground">接入未完成，请确认本次对话使用的连接器。</p>
            {matches.map((c) =>
              action(c, c.server ?? "local:" + c.key, false, failed, dismissedFailureSkip)
            )}
          </>
        )}
      </div>
    ) : unresolved.length ? (
      <div className="dw-feedback">{unresolved.map((c) => action(c, c.server ?? "local:" + c.key))}</div>
    ) : null
  return {
    configure,
    refresh,
    blocked: !session && !!unresolved.length,
    dialog: setup && (
      <ChatSetupContext.Provider value={setup}>
        <WorkspaceSettings key={setup.id ?? ""} startAt="connectors" onClose={close} />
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
