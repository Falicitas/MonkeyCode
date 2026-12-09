import { HugeiconsIcon } from "@hugeicons/react"
import { CircleArrowUp02Icon } from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cloudBillingDetails, cloudFailureReason, cloudOperationOutcome } from "@/lib/cloud-detail-display"
import { cloudOperationPageSize, environmentState, type CloudOperation, type CloudRuntime, type Environment } from "@/lib/workspace-cloud"

const operationNames: Record<string, string> = { running: "启动", stopped: "停止", deleted: "删除" }
const dayFormat = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "short", day: "numeric" })
const timeFormat = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
const paidFormat = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "short" })

function OperationTimeline({ operations }: { operations: CloudOperation[] }) {
  const rows = operations.map(op => {
    const date = Date.parse(op.created_at)
    return { op, day: Number.isFinite(date) ? dayFormat.format(date) : "", time: Number.isFinite(date) ? timeFormat.format(date) : "—" }
  })
  return <ol className="text-sm">{rows.map(({ op, day, time }, i) => {
    const failed = op.status === "failed"
    const reason = failed ? cloudFailureReason(op.reason) : null
    const action = op.kind === "runtime_upgrade" ? (op.target_version ? "更新至 " + op.target_version : "版本更新")
      : op.kind === "create" ? "创建" : operationNames[op.desired] ?? "操作"
    return <li key={op.id}>
      {day && rows[i - 1]?.day !== day && <h4 className="pb-1 pt-2 text-xs font-medium text-muted-foreground">{day}</h4>}
      <div className="relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-3 py-2.5 ps-4">
        {day && rows[i + 1]?.day === day && <span aria-hidden="true" className="absolute start-[3px] top-5 bottom-[-1.25rem] w-px bg-border" />}
        <span aria-hidden="true" className={"absolute start-0 top-[1.1rem] size-[7px] rounded-full ring-2 ring-popover " + (failed ? "bg-destructive" : "bg-muted-foreground/50")} />
        <time className="text-xs tabular-nums text-muted-foreground" dateTime={day ? op.created_at : undefined} aria-label={day ? day + " " + time : undefined}>{time}</time>
        <span className="font-medium">{action}</span>
        <span className={"max-w-28 text-end text-xs " + (failed ? "text-destructive" : "text-muted-foreground")}>{cloudOperationOutcome(op.status)}</span>
        {reason && <p className="col-span-full mt-1 text-xs text-destructive">{reason}</p>}
      </div>
    </li>
  })}</ol>
}

export function CloudDetailContent({ env, runtime, operations, page, changePage, onShowRuntime, error }: {
  env: Environment; runtime: CloudRuntime | null; operations: CloudOperation[] | null; page: number
  changePage(page: number): void; onShowRuntime(): void; error: string
}) {
  const resource = env.spec?.resource
  const version = runtime?.current_version || env.runtime_version
  const update = runtime?.update_available && runtime.operation?.status !== "pending" && env.desired !== "deleted" && runtime.latest_version
  const billing = cloudBillingDetails(env)
  const reason = environmentState(env) === "failed" ? cloudFailureReason(env.reason) : null
  const usage = [env.usage?.cpu_cores != null && Number(env.usage.cpu_cores.toFixed(2)) + " 核", env.usage?.memory_bytes != null && Number((env.usage.memory_bytes / 1024 ** 3).toFixed(2)) + " GiB"].filter(Boolean).join(" · ")
  return <>
    <section className="rounded-xl bg-muted/[.45] px-4 py-3.5">
      <dl className="grid grid-cols-2 gap-4">
        <div><dt className="text-xs text-muted-foreground">配置</dt><dd className="mt-1 font-medium">{resource ? resource.cpu_millis / 1000 + " 核 · " + Number((resource.memory_bytes / 1024 ** 3).toFixed(2)) + " GiB 内存" : "未确认"}</dd></div>
        {(version || runtime) && <div className="border-s border-border/70 ps-4"><dt className="text-xs text-muted-foreground">当前版本</dt>
          <dd className="mt-1 flex items-center gap-1 font-medium tabular-nums"><span className="min-w-0">{version || "未确认"}</span>
            {update && <Tooltip><TooltipTrigger render={<Button type="button" size="icon-xs" variant="ghost" className="-my-1 text-primary" onClick={onShowRuntime} aria-label={"查看“" + env.name + "”的版本更新（" + update + "）"} />}><HugeiconsIcon icon={CircleArrowUp02Icon} size={14} aria-hidden="true" /></TooltipTrigger><TooltipContent>可更新至 {update}</TooltipContent></Tooltip>}
          </dd></div>}
      </dl>
      {usage && <p className="mt-2 text-xs text-muted-foreground">最近用量 · {usage}{env.usage_stale && " · 采样已过期"}</p>}
    </section>
    {billing && <section className="space-y-3 text-sm" aria-label="计费">
      {billing.state && <h3 className="font-semibold">{billing.state}</h3>}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1.5 text-right tabular-nums">
        {billing.hourly !== null && <><dt className="text-left text-muted-foreground">小时单价</dt><dd>{billing.hourly} 积分</dd></>}
        {billing.settled !== null && <><dt className="text-left text-muted-foreground">累计已结算</dt><dd className="text-base font-semibold">{billing.settled} 积分</dd></>}
        {billing.paidUntil && <><dt className="text-left text-muted-foreground">已付费至</dt><dd><time dateTime={billing.paidUntil}>{paidFormat.format(Date.parse(billing.paidUntil))}</time></dd></>}
      </dl>
      {billing.lowBalance !== null && <p>余额 {billing.lowBalance} 积分，不足以为全部运行中的云电脑续付一小时。</p>}
      {billing.stopReason && <p>计费停止原因：{billing.stopReason}</p>}
    </section>}
    {reason && <p className="text-sm text-destructive">{reason}</p>}
    <section aria-label="操作记录" className="space-y-3 border-t border-border/60 pt-4">
      <h3 className="font-semibold">操作记录</h3>
      {operations === null ? (!error && <p role="status" className="py-2 text-xs text-muted-foreground">正在读取设备…</p>)
        : operations.length ? <OperationTimeline operations={operations} /> : <p className="py-2 text-xs text-muted-foreground">暂无操作记录</p>}
      {(page > 1 || (operations?.length ?? 0) >= cloudOperationPageSize) && <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" disabled={page === 1} onClick={() => changePage(page - 1)}>上一页</Button>
        <Button type="button" size="sm" variant="ghost" disabled={(operations?.length ?? 0) < cloudOperationPageSize} onClick={() => changePage(page + 1)}>下一页</Button>
      </div>}
    </section>
  </>
}
