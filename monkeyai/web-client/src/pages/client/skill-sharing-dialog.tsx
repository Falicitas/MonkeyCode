import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { restoreDeviceGrant } from "@/lib/workspace-oauth"
import { changeSkillShare, readSkillShares, recipientRows, searchRecipients, type Recipient, type SkillShare, type ShareReview } from "@/lib/workspace-skill-sharing"

const root = "00000000-0000-0000-0000-000000000000"
const label = (r: Recipient) => r.type === "group" ? r.id === root ? "全体成员" : "分组 · " + r.name : r.name + (r.email ? " · " + r.email : "")
const msg = (e: unknown) => e instanceof Error && !(e instanceof TypeError) ? e.message : "连接中断，请刷新核对。"

export function SkillSharingDialog({ user, skill, canExpand, approval, close }: { user: string; skill: { id: string; name: string; shared_groups?: { id: string; name: string }[] }; canExpand: boolean; approval: boolean; close(): void }) {
  const [type, setType] = useState<Recipient["type"]>("user"), [query, setQuery] = useState("")
  const [matches, setMatches] = useState<Recipient[]>([]), [shares, setShares] = useState<SkillShare[]>()
  const [history, setHistory] = useState<ShareReview[]>([])
  const [searchError, setSearchError] = useState(""), [error, setError] = useState(""), [notice, setNotice] = useState("")
  const [chosen, setChosen] = useState<Recipient[]>([])
  const [intent, setIntent] = useState<{ targets: Recipient[]; revoke: boolean }>(), [busy, setBusy] = useState(false)
  const same = (a: Recipient, b: Pick<Recipient, "type" | "id">) => a.type === b.type && a.id === b.id
  const [revision, refresh] = useState(0), lock = useRef(false)
  const token = restoreDeviceGrant(user)?.token
  useEffect(() => {
    const c = new AbortController(); setShares(undefined); setHistory([]); setError("")
    if (!token) { setError("请重新授权工作台。"); return }
    void readSkillShares(token, skill.id, c.signal).then(({ shares: rows, history }) => {
      if (c.signal.aborted) return
      const names = new Map(Array.isArray(skill.shared_groups) ? skill.shared_groups.filter(g => g && typeof g.name === "string").map(g => [g.id,g.name]) : [])
      setShares(rows.map(r => r.type === "group" && r.name === r.id ? { ...r, name: names.get(r.id) || r.id } : r))
      setHistory(history)
    }).catch(e => { if (!c.signal.aborted) setError(msg(e)) })
    return () => c.abort()
  }, [token, skill.id, skill.shared_groups, revision])
  useEffect(() => {
    const c = new AbortController(); setMatches([]); setSearchError("")
    if (!token) return
    const timer = setTimeout(() => { void searchRecipients(token, type, query, c.signal).then(rows => { if (!c.signal.aborted) setMatches(rows) }).catch(e => { if (!c.signal.aborted) setSearchError(msg(e)) }) }, 200)
    return () => { clearTimeout(timer); c.abort() }
  }, [token, type, query, revision])
  async function confirm() {
    if (!intent || (!intent.revoke && !canExpand) || !token || restoreDeviceGrant(user)?.token !== token || lock.current || !shares) return
    lock.current = true; setBusy(true)
    try { setNotice(await changeSkillShare(token, skill.id, intent.targets, intent.revoke)) }
    catch(e) { setNotice(msg(e)) }
    finally { setChosen([]); setIntent(undefined); setBusy(false); lock.current = false; refresh(n => n + 1) }
  }
  return <Dialog open onOpenChange={(open, d) => { if (lock.current) d.cancel(); else if (!open) close() }}><DialogContent closeLabel="关闭分享" showCloseButton={!busy} className="max-h-[85dvh] skill-scroll overflow-y-auto">
    <DialogHeader><DialogTitle>分享技能</DialogTitle><DialogDescription>{skill.name}</DialogDescription></DialogHeader>
    {(!canExpand || approval) && <p role="status" className="text-xs text-muted-foreground">{approval ? "新增分享需审核。" : "暂不可新增分享，已有分享仍可撤销。"}</p>}
    {notice && <p role="status" className="whitespace-pre-line break-words">{notice}</p>}
    {intent ? <><p>{intent.revoke ? "撤销分享" : "确认分享"}：{intent.targets.map(label).join("、")}？</p>
      {intent.targets.some(t => t.type === "group") && <p className="text-xs text-muted-foreground">分组授权覆盖其子组及后续加入的成员。</p>}
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={busy} onClick={() => setIntent(undefined)}>取消</Button><Button loading={busy} onClick={() => void confirm()}>{intent.revoke ? "确认撤销" : "确认分享"}</Button></div></> : <>
      <div className="flex gap-1">{(["user", "group"] as const).map(t => <Button key={t} size="sm" variant={type === t ? "secondary" : "ghost"} aria-pressed={type === t} onClick={() => { setType(t); setQuery("") }}>{t === "user" ? "成员" : "分组"}</Button>)}</div>
      <Input type="search" aria-label="搜索分享对象" placeholder={type === "user" ? "搜索姓名或邮箱" : "搜索分组"} value={query} onChange={e => setQuery(e.target.value)} />
      {searchError && <p role="alert">{searchError}</p>}
      <div className="max-h-40 skill-scroll overflow-y-auto">{recipientRows(matches, shares ?? []).map(({recipient: r, depth, inherited}) => {
        const checked = chosen.some(t => same(t, r))
        const direct = shares?.find(s => same(s,r))
        return <label key={r.id} style={{marginInlineStart: Math.min(depth, 6) * 12}} className="flex items-center gap-2 p-1.5 text-sm"><input type="checkbox" checked={checked} disabled={!canExpand || !shares || !!direct || (!checked && chosen.length >= 100)} onChange={() => setChosen(prev => checked ? prev.filter(t => !same(t,r)) : [...prev,r])} />{label(r)}
          {(direct || inherited) && <small className="text-muted-foreground">{direct ? direct.state === "effective" ? "已分享" : direct.state === "pending" ? "待审核" : "待内容发布" : "已随上级分享"}</small>}
        </label>
      })}</div>
      {!!chosen.length && <div className="flex flex-wrap gap-1">{chosen.map(r => <Button key={r.type+r.id} variant="secondary" size="xs" aria-label={"移除" + label(r)} onClick={() => setChosen(prev => prev.filter(t => !same(t,r)))}>{label(r)} ×</Button>)}<Button size="sm" disabled={!canExpand} onClick={() => setIntent({ targets: chosen, revoke: false })}>分享给所选对象（{chosen.length}）</Button></div>}
      <h3 className="text-sm font-medium">分享对象</h3>
      {error ? <p role="alert">{error} <Button size="xs" variant="outline" onClick={() => refresh(n => n + 1)}>刷新</Button></p> : !shares ? <p role="status">正在读取…</p> : !shares.length ? <p>尚未分享。</p> : shares.map(s => <div key={[s.type,s.id,s.state].join(":")} className="flex items-center gap-2 text-sm"><span className="min-w-0 flex-1 break-words">{label(s)}</span><small>{s.state === "effective" ? "已生效" : s.state === "pending" ? "待审核" : "待内容发布"}</small><Button variant="ghost" size="xs" onClick={() => setIntent({ targets:[s], revoke:true })}>撤销</Button></div>)}
      {!!history.length && <details><summary className="cursor-pointer text-sm">审核记录（{history.length}）</summary>
        <ul className="space-y-2 py-2 text-xs">{history.map(review => <li key={review.id} className="rounded-md border p-2">
          <strong>{{ pending: "待审核", approved: "审核通过", rejected: "审核未通过" }[review.status]}</strong>
          {review.targets.map(t => <p key={t.type + t.id} className="break-all">{label(shares?.find(s => same(s,t)) ?? matches.find(s => same(s,t)) ?? { ...t, name:t.id })}{t.withdrawn && " · 已撤回"}</p>)}
          {review.reason && <p>{review.reason}</p>}<p className="break-all text-muted-foreground">审核单号：{review.id}</p>
        </li>)}</ul></details>}
    </>}
  </DialogContent></Dialog>
}
