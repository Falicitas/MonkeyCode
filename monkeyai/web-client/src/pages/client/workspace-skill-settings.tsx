import { useContext, useEffect, useRef, useState } from "react"
import { DeviceSkillContext } from "./device-skill-context"
import { HugeiconsIcon } from "@hugeicons/react"
import { BookOpen01Icon, PlusSignIcon, RefreshIcon } from "@hugeicons/core-free-icons"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { useAuth } from "@/hooks/use-auth"
import { beginDeviceAuthorization, restoreDeviceGrant } from "@/lib/workspace-oauth"
import { importPersonalSkill, SkillAuthorizationError, SkillImportUnconfirmedError, skillPackageIssue, skillPageSize, type SkillPage, type SkillSource } from "@/lib/workspace-skills"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Checkbox } from "@/components/ui/checkbox"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { List, LayoutGrid, ListFilter, MoreHorizontal } from "lucide-react"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { failedSkillPackages, skillDisplayText, localSkillRows, skillPageReader, defaultSkillIds, listFilteredSkills, listSkillTags, untaggedSkillFilter, type SkillTag } from "@/lib/workspace-skills"
import { deletePersonalSkill, readPersonalSkillContent, saveSkillContent } from "@/lib/workspace-skills"
import { UserMarkdownBody } from "./user-markdown-body"
import { SkillSharingDialog } from "./skill-sharing-dialog"
import { skillFirstPages } from "@/lib/skill-first-pages"
import { folderSkillPackage, manualSkillPackage } from "@/lib/manual-skill-package"
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover"

const sources = { team: "团队", mine: "我创建的", shared: "他人分享" } as const

function SkillDetails({ user, skill, personal, canWrite, close, saved }: { user: string; skill: SkillPage["skills"][number]; personal: boolean; canWrite: boolean; close(): void; saved(receipt: string): void }) {
  const device = useContext(DeviceSkillContext)
  const [body, setBody] = useState<Awaited<ReturnType<typeof readPersonalSkillContent>>>()
  const [error, setError] = useState("")
  const [attempt, retry] = useState(0)
  const [edit, setEdit] = useState<string | null>(null)
  const [name, setName] = useState(""), [description, setDescription] = useState("")
  const canSave = !!body && edit !== null && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name.trim()) && !!description.trim() &&
    (edit !== body.content || name.trim() !== (body.name ?? skill.name) || description !== (body.description ?? skill.description ?? ""))
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState("")
  const [confirmDelete, setConfirmDelete] = useState(false)
  const packagePicker = useRef<HTMLInputElement>(null)
  const [replacement, setReplacement] = useState<File | null>(null)
  const lock = useRef(false)
  async function replace() {
    if (!personal || !canWrite || lock.current || !replacement || skillPackageIssue(replacement) || !body?.etag) return
    const grant = restoreDeviceGrant(user)
    if (!grant) { setSaveError("工作台授权已失效。"); return }
    lock.current = true; setSaving(true); setSaveError("")
    try { saved(await importPersonalSkill(grant.token, replacement, { id: skill.id, etag: body.etag })) }
    catch (reason) { setSaveError(message(reason, "替换结果未确认，请重新打开详情核对。")) }
    finally { lock.current = false; setSaving(false) }
  }
  async function remove() {
    if (lock.current || !confirmDelete || !body?.etag) return
    const grant = restoreDeviceGrant(user)
    if (!grant) { setSaveError("工作台授权已失效。"); return }
    lock.current = true; setSaving(true); setSaveError("")
    try { await deletePersonalSkill(grant.token, skill.id, body.etag); saved("技能已删除。") }
    catch (reason) { setSaveError(message(reason, "删除结果未确认，请关闭详情并刷新技能库核对。")) }
    finally { lock.current = false; setSaving(false) }
  }
  async function save() {
    if (lock.current || !canWrite || !canSave || !body || edit === null) return
    const grant = restoreDeviceGrant(user)
    if (!grant) { setSaveError("工作台授权已失效。"); return }
    lock.current = true; setSaving(true); setSaveError("")
    try { saved(await saveSkillContent(grant.token, skill.id, body, edit, { name: name.trim(), description })) }
    catch (reason) { setSaveError(message(reason, "保存结果未确认，请重新打开详情核对。")) }
    finally { lock.current = false; setSaving(false) }
  }
  useEffect(() => {
    const controller = new AbortController()
    const grant = restoreDeviceGrant(user)
    setError(""); setBody(undefined)
    if (!grant) { setError("工作台授权已失效，请重新授权。"); return }
    const reading = personal ? readPersonalSkillContent(grant.token, skill.id, controller.signal)
      : device?.skillContent ? device.skillContent(skill.id, controller.signal).then(content => ({ content, draft: false }))
      : Promise.reject(new Error("请在已授权使用技能的设备工作区查看正文。"))
    void reading.then(value => {
      if (!controller.signal.aborted) setBody(value)
    }).catch(reason => { if (!controller.signal.aborted) setError(message(reason, "未能读取技能正文。")) })
    return () => controller.abort()
  }, [attempt, user, skill.id, personal, device])
  return <Dialog open onOpenChange={(next, details) => { if (lock.current) details.cancel(); else if (!next) close() }}><DialogContent closeLabel="关闭技能详情" showCloseButton={!saving} className="max-h-[85dvh] skill-scroll overflow-y-auto">
    <DialogHeader><DialogTitle className="break-words">{skill.name}</DialogTitle><DialogDescription>{skill.description || "技能详情"}</DialogDescription></DialogHeader>
    {error ? <div role="alert">{error} <Button variant="outline" size="sm" onClick={() => retry(n => n + 1)}>重试</Button></div>
      : !body ? <p role="status">正在读取正文…</p>
      : replacement ? <><p className="break-all">使用「{replacement.name}」替换完整技能包？已有分享和默认启用状态不变。</p>
        {(saveError || skillPackageIssue(replacement)) && <p role="alert">{saveError || skillPackageIssue(replacement)}</p>}
        <DialogFooter><Button variant="outline" disabled={saving} onClick={() => { setReplacement(null); setSaveError("") }}>取消</Button><Button loading={saving} disabled={!canWrite || !!saveError || !!skillPackageIssue(replacement)} onClick={() => void replace()}>确认替换</Button></DialogFooter></>
      : confirmDelete ? <><p>删除「{skill.name}」？已获得分享的成员也将无法再使用这项技能。</p>
        {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
        <DialogFooter><Button autoFocus variant="outline" disabled={saving} onClick={() => { setConfirmDelete(false); setSaveError("") }}>取消</Button><Button variant="destructive" disabled={!!saveError} loading={saving} onClick={() => void remove()}>确认删除</Button></DialogFooter></>
      : edit !== null ? <><label className="grid gap-1 text-sm">名称<Input maxLength={64} disabled={saving} value={name} onChange={e => setName(e.target.value)} /></label>
        <label className="grid gap-1 text-sm">描述<Input disabled={saving} value={description} onChange={e => setDescription(e.target.value)} /></label>
        <label className="grid gap-2 text-sm">技能指令<textarea className="min-h-52 rounded-md border bg-background p-3" value={edit} disabled={saving} onChange={e => setEdit(e.target.value)} /></label>
        {saveError && <p role="alert" className="text-sm text-destructive">{saveError}</p>}
        <DialogFooter><Button variant="outline" disabled={saving} onClick={() => { setEdit(null); setSaveError("") }}>取消</Button><Button loading={saving} disabled={!canWrite || !canSave} onClick={() => void save()}>保存修改</Button></DialogFooter></>
      : <>{body.draft && <Badge variant="outline">审核草稿</Badge>}<div className="min-w-0 whitespace-pre-wrap break-words text-sm"><UserMarkdownBody text={body.content || "暂无正文。"} /></div>
        {personal && canWrite && body.etag && <><input type="file" hidden ref={packagePicker} accept=".zip,application/zip" aria-label="选择替换技能包" onChange={e => { setReplacement(e.target.files?.[0] ?? null); e.target.value = ""; setSaveError("") }} /><Button variant="outline" size="sm" onClick={() => packagePicker.current?.click()}>替换技能包</Button></>}
        {(body.etag || body.unpublished) && <DialogFooter>{body.etag && <Button variant="ghost" className="text-destructive" onClick={() => setConfirmDelete(true)}>删除技能</Button>}<Button variant="outline" disabled={!canWrite} onClick={() => { setName(body.name ?? skill.name); setDescription(body.description ?? skill.description ?? ""); setEdit(body.content) }}>编辑技能</Button></DialogFooter>}</>}
  </DialogContent></Dialog>
}

function message(reason: unknown, fallback: string) {
  return reason instanceof Error && !(reason instanceof TypeError) ? reason.message : fallback
}

export function SkillSettingsPanel() {
  const { user } = useAuth()
  return user ? <PersonalSkills key={user.id} user={user.id} /> : null
}

function PersonalSkills({ user }: { user: string }) {
  const device = useContext(DeviceSkillContext)
  const picker = useRef<HTMLInputElement>(null)
  const folderPicker = useRef<HTMLInputElement>(null)
  const [packing, setPacking] = useState(false)
  const [chooseCreate, setChooseCreate] = useState<"choose" | "import" | null>(null)
  const [folderSummary, setFolderSummary] = useState<{name: string; count: number} | null>(null)
  const selection = useRef(0)
  function closeChooser() { ++selection.current; setChooseCreate(null); setPacking(false); setImportError("") }
  const opener = useRef<HTMLButtonElement>(null)
  const sending = useRef(false)
  const [page, setPage] = useState(1)
  const [viewing, setViewing] = useState<SkillPage["skills"][number]>()
  const [sharing, setSharing] = useState<SkillPage["skills"][number]>()
  const [source, setSource] = useState<SkillSource>("team")
  const [layout, setLayout] = useState<"cards" | "list">("cards")
  const [search, setSearch] = useState("")
  const [tags, setTags] = useState<string[]>([])
  const [tagMenu, setTagMenu] = useState(false)
  const [tagQuery, setTagQuery] = useState("")
  const [options, setOptions] = useState<SkillTag[] | null>(null)
  const [tagError, setTagError] = useState("")
  const [tagRetry, setTagRetry] = useState(0)
  useEffect(() => {
    if (!tagMenu || source !== "team") return
    setTagQuery("")
    const controller = new AbortController()
    const grant = restoreDeviceGrant(user)
    setOptions(null); setTagError("")
    if (!grant) { setTagError("请先授权工作台。"); return }
    void listSkillTags(grant.token, controller.signal).then(value => {
      if (!controller.signal.aborted) setOptions(value)
    }).catch(reason => { if (!controller.signal.aborted) setTagError(message(reason, "无法读取标签。")) })
    return () => controller.abort()
  }, [user, source, tagMenu, tagRetry])
  function toggleTag(id: string) {
    setTags(current => current.includes(id) ? current.filter(value => value !== id) : [...current, id]); setPage(1)
  }
  const [revision, setRevision] = useState(0)
  const grant = restoreDeviceGrant(user)
  const overview = grant ? skillFirstPages(user, grant) : null
  const [loaded, setLoaded] = useState<{ scope: typeof overview; device: typeof device; key: string; data: SkillPage } | null>(null)
  const [listError, setListError] = useState("")
  const [needsAuth, setNeedsAuth] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [extraFiles, setExtraFiles] = useState<File[]>([])
  const [uploadNumber, setUploadNumber] = useState(0)
  const [manual, setManual] = useState<{ name: string; description: string; instructions: string } | null>(null)
  const [importError, setImportError] = useState("")
  const [receipt, setReceipt] = useState("")
  const [busy, setBusy] = useState(false)
  const refresh = () => setRevision(n => n + 1)
  const [policy, setPolicy] = useState<{ write: string; share: string } | "loading" | "unknown">("loading")
  useEffect(() => {
    const c = new AbortController(), grant = restoreDeviceGrant(user)
    setPolicy("loading")
    if (!grant) return
    void fetch("/api/v1/settings/member_resource_policy", { signal: c.signal, credentials: "omit", redirect: "error", cache: "no-store", headers: { Authorization: "Bearer " + grant.token } }).then(async r => {
      if (!r.ok) throw new Error()
      const rule = (await r.json())?.value?.skill
      if (![rule?.write, rule?.share].every(mode => ["allow", "approval", "deny"].includes(mode))) throw new Error()
      if (!c.signal.aborted) setPolicy(rule)
    }).catch(() => { if (!c.signal.aborted) setPolicy("unknown") })
    return () => c.abort()
  }, [user, revision])
  const canWrite = policy !== "loading" && (policy === "unknown" || policy.write !== "deny")
  const canShare = policy !== "loading" && (policy === "unknown" || policy.share !== "deny")
  const [defaults, setDefaults] = useState<Set<string>>()
  // 面板打开时的默认值只决定排序；开关与筛选始终读取设备最新状态。
  const defaultOrder = useRef<{ device: typeof device; ids: Set<string> } | null>(null)
  const [local, setLocal] = useState<SkillPage["skills"]>([])
  const [onlyDefaults, setOnlyDefaults] = useState(false)
  const [prefIssue, setPrefIssue] = useState("")
  const [changing, setChanging] = useState(false)
  const prefLock = useRef(false)
  const [failedPackages, setFailedPackages] = useState<Set<string>>(new Set())
  const [retrying, setRetrying] = useState("")
  const retryLock = useRef(false)
  async function retryPackage(id: string) {
    if (retryLock.current || !device?.skillConfig || !defaults?.has(id) || !failedPackages.has(id)) return
    retryLock.current = true; setRetrying(id)
    try {
      await device.request("_monkeyai/resources/skills/retry", { id })
      if (!device.connectionSignal?.aborted) { setReceipt("已请求设备重新准备技能包。"); refresh() }
    } catch { if (!device.connectionSignal?.aborted) setReceipt("未确认重试结果，请刷新核对。") }
    finally { retryLock.current = false; setRetrying("") }
  }
  useEffect(() => {
    const c = new AbortController()
    setDefaults(undefined); setPrefIssue(""); setLocal([]); setFailedPackages(new Set())
    if (!device?.skillConfig) { setOnlyDefaults(false); return }
    void device.skillConfig(false, c.signal).then(config => { if (!c.signal.aborted) {
      const ids = defaultSkillIds(config)
      if (defaultOrder.current?.device !== device) defaultOrder.current = { device, ids }
      setDefaults(ids); setLocal(localSkillRows(config)); setFailedPackages(failedSkillPackages(config))
    } }).catch(() => {
      if (!c.signal.aborted) setPrefIssue("未能读取默认技能，请刷新。")
    })
    return () => c.abort()
  }, [device, revision])
  async function changeDefault(id: string, enabled: boolean) {
    if (prefLock.current || !device?.skillConfig || !device.canWrite || !defaults) return
    prefLock.current = true; setChanging(true); setPrefIssue("")
    try {
      await device.request("_monkeyai/resources/preferences/change", { change: { kind: "resource", id: id.startsWith("skill/local/") ? id : "skill/server/" + id, enabled } })
      const values = defaultSkillIds(await device.skillConfig(false))
      if (device.connectionSignal?.aborted) return
      setDefaults(values)
      if (values.has(id) !== enabled) setPrefIssue("设备尚未确认此次修改，请刷新核对。")
    } catch { if (!device.connectionSignal?.aborted) { setDefaults(undefined); setPrefIssue("未确认默认设置，请刷新核对。") } }
    finally { prefLock.current = false; setChanging(false) }
  }

  const directoryToken = grant?.token
  const readers = useRef<Partial<Record<SkillSource, ReturnType<typeof skillPageReader>>>>({})
  const [counts, setCounts] = useState<Partial<Record<SkillSource, number>>>(() => Object.fromEntries((Object.keys(sources) as SkillSource[]).map(key => [key, overview?.peek(key)?.total_count])))
  const queryKey = JSON.stringify([source, page, search, tags, onlyDefaults])
  const firstPage = !onlyDefaults && !search.trim() && !tags.length && page === 1 ? overview?.peek(source) : null
  const catalog = overview && loaded?.scope === overview && loaded.device === device && loaded.key === queryKey ? loaded.data : firstPage
  useEffect(() => {
    const lifetime = new AbortController()
    setCounts(Object.fromEntries((Object.keys(sources) as SkillSource[]).map(key => [key, overview?.peek(key)?.total_count])))
    if (directoryToken && overview) for (const key of Object.keys(sources) as SkillSource[]) {
      const read = skillPageReader(directoryToken, key, lifetime.signal, () => overview.read(key, true))
      readers.current[key] = read
      void read(1, []).then(data => { if (!lifetime.signal.aborted) setCounts(prev => ({ ...prev, [key]: data.total_count })) }).catch(() => { if (!lifetime.signal.aborted) setCounts(prev => ({ ...prev, [key]: undefined })) })
    }
    return () => { lifetime.abort(); readers.current = {} }
  }, [directoryToken, overview, revision])

  useEffect(() => {
    const controller = new AbortController()
    setListError("")
    const grant = restoreDeviceGrant(user)
    setNeedsAuth(!grant)
    if (!grant) {
      setListError("请先完成工作台授权，再使用技能库。")
      return
    }
    if (onlyDefaults && !defaults) return
    const reading = listFilteredSkills(grant.token, page, controller.signal, source, search, tags, onlyDefaults ? defaults : undefined, readers.current[source], local, defaultOrder.current?.device === device ? defaultOrder.current?.ids : undefined)
    void reading.then(data => {
      if (controller.signal.aborted) return
      const lastPage = Math.max(1, Math.ceil(data.total_count / skillPageSize))
      if (page > lastPage) setPage(lastPage)
      else setLoaded({ scope: overview, device, key: queryKey, data })
    }).catch(reason => {
      if (controller.signal.aborted) return
      setLoaded(null); setNeedsAuth(reason instanceof SkillAuthorizationError)
      setListError(message(reason, "无法读取技能，请刷新后重试。"))
    })
    return () => controller.abort()
  }, [user, directoryToken, overview, queryKey, page, revision, source, search, tags, onlyDefaults, defaults, local, device])

  async function confirmImport() {
    if (sending.current || !canWrite) return
    let upload = file
    if (manual) {
      try { upload = manualSkillPackage(manual.name, manual.description, manual.instructions) }
      catch (reason) { setImportError(message(reason, "无法创建技能包。")); return }
    }
    if (!upload || [upload, ...extraFiles].some(f => skillPackageIssue(f))) return
    const grant = restoreDeviceGrant(user)
    if (!grant) { setFile(null); setManual(null); refresh(); return }
    sending.current = true
    setBusy(true)
    setImportError("")
    try {
      const batch = [upload, ...extraFiles], results: string[] = []
      for (const [index, item] of batch.entries()) {
        setUploadNumber(index + 1)
        try {
          if (restoreDeviceGrant(user)?.token !== grant.token) throw new SkillAuthorizationError("授权已变化，未提交。")
          const outcome = await importPersonalSkill(grant.token, item)
          results.push(batch.length === 1 ? outcome : item.name + "：" + outcome)
        } catch (reason) {
          if (batch.length === 1) throw reason
          results.push(item.name + "：" + message(reason, "未确认导入结果，请刷新核对。"))
          results.push(...batch.slice(index + 1).map(f => f.name + "：未提交。"))
          break
        }
      }
      setReceipt(results.join("\n")); setExtraFiles([])
      setManual(null)
      setSource("mine"); setSearch("")
      setFile(null)
      setPage(1)
      refresh()
    } catch (reason) {
      if (reason instanceof SkillAuthorizationError) {
        setManual(null)
        setFile(null); setLoaded(null); setNeedsAuth(true); setListError(reason.message)
      } else if (reason instanceof SkillImportUnconfirmedError) {
        setManual(null)
        setFile(null); setReceipt(reason.message); setSource("mine"); setSearch(""); setPage(1); refresh()
      } else setImportError(message(reason, "连接中断，无法确认是否导入。请先刷新技能库查看结果。"))
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  const invalidFile = file && [file, ...extraFiles].find(f => skillPackageIssue(f))
  const fileIssue = invalidFile ? invalidFile.name + "：" + skillPackageIssue(invalidFile) : ""
  const tagNeedle = tagQuery.trim().toLocaleLowerCase()
  const matchingTags = options?.filter(tag => tag.name.toLocaleLowerCase().includes(tagNeedle))
  const showUntagged = "无标签".includes(tagNeedle)
  const pages = catalog ? Math.ceil(catalog.total_count / skillPageSize) : 0
  return <section className="flex min-w-0 flex-col gap-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-2xl font-semibold">技能库</h2>
      <div className="flex gap-1.5">
        <Button variant="ghost" size="icon-sm" aria-label="刷新技能库" title="刷新技能库" onClick={refresh}>
          <HugeiconsIcon icon={RefreshIcon} size={16} aria-hidden="true" />
        </Button>
        <input ref={node => { folderPicker.current = node; node?.setAttribute("webkitdirectory", "") }} type="file" hidden multiple aria-label="选择技能文件夹" onChange={async e => {
          const files = Array.from(e.target.files ?? []); e.target.value = ""
          if (!files.length) return
          const version = ++selection.current
          setPacking(true); setReceipt(""); setImportError("")
          try {
            const archive = await folderSkillPackage(files)
            if (version !== selection.current) return
            setFolderSummary({name: files[0].webkitRelativePath.split("/")[0], count: files.length}); setChooseCreate(null); setFile(archive)
          } catch (reason) { if (version === selection.current) setImportError(message(reason, "无法打包所选文件夹。")) }
          finally { if (version === selection.current) setPacking(false) }
        }} />
        <Button ref={opener} size="sm" disabled={!catalog || !canWrite || packing} onClick={() => { setExtraFiles([]); setChooseCreate("choose"); setImportError(""); setReceipt(""); setFolderSummary(null) }}>
          <HugeiconsIcon icon={PlusSignIcon} size={16} aria-hidden="true" />新建技能
        </Button>
        <input ref={picker} type="file" hidden multiple accept=".zip,application/zip" aria-label="选择 ZIP 技能包" onChange={event => {
          const [picked, ...rest] = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ""
          if (picked) { setExtraFiles(rest); setFolderSummary(null); setChooseCreate(null); setFile(picked); setImportError(""); setReceipt("") }
        }} />
      </div>
    </header>
    {policy === "unknown" && <p role="status" className="text-xs text-muted-foreground">未能读取操作策略，提交时由服务端确认。<Button size="xs" variant="ghost" onClick={refresh}>重试</Button></p>}
    {typeof policy === "object" && policy.write !== "allow" && <p role="status" className="text-xs text-muted-foreground">{policy.write === "deny" ? "团队限制创建或编辑个人技能。" : "创建或修改技能后需审核。"}</p>}
    {receipt && <p role="status" className="whitespace-pre-line break-words text-sm">{receipt}</p>}
    <section aria-label="技能目录" className="space-y-3">
      <Tabs value={source} onValueChange={value => { if (value !== "mine" && value !== "team" && value !== "shared") return; setSource(value); setPage(1); setSearch(""); setTags([]); setTagMenu(false) }}>
        <div className="flex flex-wrap items-center gap-2">
          <TabsList aria-label="技能来源">{(Object.keys(sources) as SkillSource[]).map(key => <TabsTrigger key={key} value={key} aria-label={sources[key]}>{sources[key]}{counts[key] !== undefined && <small className="tabular-nums text-muted-foreground">{counts[key] + (key === "mine" ? local.length : 0)}</small>}</TabsTrigger>)}</TabsList>
          <div role="group" aria-label="技能显示方式" className="ms-auto flex items-center gap-0.5">{(["list", "cards"] as const).map(v => <Button key={v} size="icon-sm" variant={layout === v ? "secondary" : "ghost"} aria-pressed={layout === v} aria-label={v === "list" ? "列表视图" : "卡片视图"} title={v === "list" ? "列表视图" : "卡片视图"} onClick={() => setLayout(v)}>{v === "list" ? <List /> : <LayoutGrid />}</Button>)}</div>
        </div>
      </Tabs>
      <div className="flex items-center gap-2"><Input type="search" aria-label="搜索技能" placeholder={source === "team" ? "搜索名称、描述或标签" : "搜索名称或描述"} value={search} onChange={e => { setSearch(e.target.value); setPage(1) }} />
        {(source === "team" || device?.skillConfig) && <Popover open={tagMenu} onOpenChange={setTagMenu}><PopoverTrigger render={<Button variant="ghost" size="icon-sm" aria-label="筛选技能" title="筛选技能" className="relative" />}><ListFilter />{(tags.length > 0 || onlyDefaults) && <span className="absolute end-1 top-1 size-1.5 rounded-full bg-primary" />}</PopoverTrigger>
          <PopoverContent align="end" aria-label="筛选技能" className="max-h-72 w-64 gap-2 skill-scroll overflow-y-auto">
            {device?.skillConfig && <label className="flex items-center justify-between gap-2 text-sm">仅看默认启用<Switch size="sm" disabled={!defaults && !onlyDefaults} checked={onlyDefaults} onCheckedChange={v => { setOnlyDefaults(v); setPage(1) }} /></label>}
            {source === "team" && <><Input type="search" aria-label="搜索标签" placeholder="搜索标签" value={tagQuery} onChange={e => setTagQuery(e.target.value)} />
            {showUntagged && <label className="flex items-center gap-2"><Checkbox checked={tags.includes(untaggedSkillFilter)} onCheckedChange={() => toggleTag(untaggedSkillFilter)} />无标签</label>}
            {tagError ? <div role="alert">{tagError}<Button size="xs" variant="ghost" onClick={() => setTagRetry(n => n + 1)}>重试</Button></div> : !matchingTags ? <span role="status">正在读取标签…</span> : matchingTags.length ? matchingTags.map(tag => <label key={tag.id} className="flex items-center gap-2"><Checkbox checked={tags.includes(tag.id)} onCheckedChange={() => toggleTag(tag.id)} />{tag.name}</label>) : !showUntagged ? <span role="status">没有匹配的标签。</span> : null}</>}
          </PopoverContent></Popover>}
      </div>
      {(search || tags.length > 0 || onlyDefaults) && <Button variant="ghost" size="xs" onClick={() => { setSearch(""); setTags([]); setOnlyDefaults(false); setPage(1) }}>清除筛选</Button>}
      {prefIssue && <p role="alert" className="text-xs text-destructive">{prefIssue}</p>}
      {listError ? <div className="space-y-2">
        <p role="alert" className="text-sm text-destructive">{listError}</p>
        {needsAuth && <Button variant="outline" size="sm" onClick={async () => {
          try { window.location.assign(await beginDeviceAuthorization(user)) }
          catch { setListError("无法发起工作台授权，请刷新后重试。") }
        }}>授权工作台</Button>}
      </div> : !catalog ? null
        : !catalog.skills.length ? <p role="status" className="rounded-lg border border-dashed p-6 text-sm text-muted-foreground">{search.trim() || (source === "team" && tags.length > 0) ? "没有匹配的技能。" : onlyDefaults ? "没有默认启用的技能。" : source === "mine" ? "还没有个人技能。" : source === "team" ? "暂无团队技能。" : "暂无他人分享的技能。"}</p>
        : <ul aria-label="技能列表" className={layout === "cards" ? "grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3" : "divide-y"}>{catalog.skills.map(skill => <li key={skill.id} className={"flex min-w-0 flex-wrap items-start gap-2 px-3 py-3 " + (layout === "cards" ? "rounded-xl border bg-card" : "")}>
          <HugeiconsIcon icon={BookOpen01Icon} size={18} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0 flex-1"><p className="break-words text-sm font-medium">{!skill.id.startsWith("skill/local/") && (source === "mine" || device?.skillContent) ? <button type="button" className="rounded-sm text-left hover:underline focus-visible:ring-2" onClick={() => setViewing(skill)}>{skillDisplayText(skill).title}</button> : skillDisplayText(skill).title}{skillDisplayText(skill).title !== skill.name && <small className="ms-1 text-muted-foreground">/{skill.name}</small>}{skill.id.startsWith("skill/local/") && <Badge variant="outline" className="ms-1">设备本地</Badge>}</p>
            {skillDisplayText(skill).description && <p className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground" title={skillDisplayText(skill).description}>{skillDisplayText(skill).description}</p>}
            {source === "team" && !!skill.tags?.length && <div className="mt-1 flex flex-wrap items-center gap-1">
              {skill.tags.slice(0, 3).map(tag => <Button key={tag.id} type="button" size="xs" variant="secondary" className="max-w-full rounded-full" aria-pressed={tags.includes(tag.id)} onClick={() => toggleTag(tag.id)}><span className="truncate">{tag.name}</span></Button>)}
              {skill.tags.length > 3 && <span className="text-xs text-muted-foreground">+{skill.tags.length - 3}</span>}
            </div>}</div>
          {defaults?.has(skill.id) && failedPackages.has(skill.id) && <div className="flex items-center gap-1 text-xs"><span>技能包准备失败</span><Button size="xs" variant="outline" disabled={!!retrying} onClick={() => void retryPackage(skill.id)}>重试</Button></div>}
          {source === "mine" && !skill.id.startsWith("skill/local/") && <DropdownMenu modal={false}>
            <DropdownMenuTrigger aria-label={"管理「" + skillDisplayText(skill).title + "」"} render={<Button variant="ghost" size="icon-xs" />}><MoreHorizontal /></DropdownMenuTrigger>
            <DropdownMenuContent align="end"><DropdownMenuItem onClick={() => setViewing(skill)}>技能详情</DropdownMenuItem><DropdownMenuItem onClick={() => setSharing(skill)}>分享技能</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>}
          {defaults && skill.has_effective_content !== false && <Switch size="sm" className="self-center" aria-label={"默认启用「" + skill.name + "」"} title="在此设备的新会话中默认启用" disabled={changing} checked={defaults.has(skill.id)} onCheckedChange={v => void changeDefault(skill.id, v)} />}
          {skill.review_status === "pending" && <Badge variant="outline">{skill.has_effective_content ? "更新待审核" : "待审核"}</Badge>}
          {skill.review_status === "rejected" && <Badge variant="outline">{skill.has_effective_content ? "更新未通过" : "审核未通过"}</Badge>}
        </li>)}</ul>}
      {pages > 1 && <nav aria-label="技能分页" className="flex items-center justify-end gap-2">
        <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>上一页</Button>
        <span className="text-xs text-muted-foreground">{page} / {pages}</span>
        <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>下一页</Button>
      </nav>}
    </section>
    {sharing && <SkillSharingDialog key={sharing.id} user={user} canExpand={canShare} approval={typeof policy === "object" && policy.share === "approval"} skill={sharing} close={() => { setSharing(undefined); refresh() }} />}
    {viewing && <SkillDetails key={viewing.id} user={user} skill={viewing} canWrite={canWrite} personal={source === "mine"} close={() => setViewing(undefined)} saved={result => { setViewing(undefined); setReceipt(result); refresh() }} />}
    <Dialog open={!!chooseCreate} onOpenChange={next => { if (!next) closeChooser() }}><DialogContent closeLabel="取消">
      <DialogHeader><DialogTitle>{chooseCreate === "import" ? "导入技能包" : "新建技能"}</DialogTitle></DialogHeader>
      {chooseCreate === "import" ? <>
        <Button disabled={packing} onClick={() => picker.current?.click()}>选择 ZIP 文件</Button>
        {typeof HTMLInputElement !== "undefined" && "webkitdirectory" in HTMLInputElement.prototype && <Button variant="ghost" disabled={packing} onClick={() => folderPicker.current?.click()}>选择技能文件夹</Button>}
        {packing && <p role="status">正在整理文件，尚未上传。</p>}{importError && <p role="alert">{importError}</p>}
      </> : <>
        <Button variant="outline" onClick={() => { closeChooser(); setManual({ name: "", description: "", instructions: "" }) }}>手动创建</Button>
        <Button variant="outline" onClick={() => setChooseCreate("import")}>导入技能包</Button>
      </>}
    </DialogContent></Dialog>
    <Dialog open={!!file || !!manual} onOpenChange={(open, details) => {
      if (sending.current) details.cancel()
      else if (!open) { setFile(null); setManual(null) }
    }}>
      <DialogContent closeLabel="关闭" showCloseButton={!busy} finalFocus={opener} className="max-h-[85dvh] skill-scroll overflow-y-auto">
        <DialogHeader><DialogTitle>{manual ? "新建技能" : "导入技能"}</DialogTitle>
          <DialogDescription>{manual ? "创建当前账号的个人技能。" : "每个 ZIP 技能包须包含 SKILL.md，且不超过 500 MiB。"}</DialogDescription></DialogHeader>
        {manual ? <fieldset disabled={busy} className="grid gap-3 text-sm">
          <label>名称<Input value={manual.name} maxLength={64} onChange={e => setManual({ ...manual, name: e.target.value })} /></label>
          <label>描述<Input value={manual.description} onChange={e => setManual({ ...manual, description: e.target.value })} /></label>
          <label className="grid gap-1">技能指令<textarea className="min-h-32 rounded-md border bg-background p-2" value={manual.instructions} onChange={e => setManual({ ...manual, instructions: e.target.value })} /></label>
        </fieldset> : <div className="rounded-md bg-muted p-3 text-sm"><p className="break-all">{folderSummary ? folderSummary.name + " · " + folderSummary.count + " 个文件" : file?.name}</p>
          {extraFiles.map((f,i) => <p className="break-all" key={i}>{f.name}</p>)}
          <p className="text-xs text-muted-foreground">{busy ? "正在上传 " + uploadNumber + "/" + (extraFiles.length + 1) : "尚未上传"}</p>
          <Button size="xs" variant="link" disabled={busy} onClick={() => { setFile(null); setExtraFiles([]); setFolderSummary(null); setImportError(""); setChooseCreate("import") }}>重新选择</Button></div>}
        {(fileIssue || importError) && <p role="alert" className="break-words text-sm text-destructive">{fileIssue || importError}</p>}
        <DialogFooter><Button variant="outline" disabled={busy} onClick={() => { setFile(null); setManual(null) }}>取消</Button>
          <Button loading={busy} disabled={manual ? !manual.name.trim() || !manual.description.trim() || !manual.instructions.trim() : !file || !!fileIssue} onClick={() => void confirmImport()}>{manual ? "创建技能" : "确认导入"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </section>
}
