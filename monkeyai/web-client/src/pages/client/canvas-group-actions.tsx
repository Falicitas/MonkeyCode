import { useState } from "react"
import { Copy, Ellipsis, FolderOpen, LayoutGrid, Pencil, Trash2, Ungroup } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { arrangeGroup, dissolveGroup, transferMembers } from "@/lib/canvas-groups"
import { deleteCanvasItems, duplicateCanvasItems, type CanvasDuplicate, type CanvasEdit, type CanvasItem, type CanvasSnapshot } from "@/lib/device-canvas"

export function CanvasGroupActions({ snapshot, item, menu, setMenu, onEnter, onRename, onDelete, onEdit, onDuplicate }: {
  snapshot: CanvasSnapshot; item: CanvasItem; menu?: { id: string; point?: DOMRect }
  setMenu: (menu?: { id: string; point?: DOMRect }) => void
  onEnter: () => void; onRename: () => void; onDelete: () => void
  onEdit?: (edit: CanvasEdit) => void; onDuplicate?: (edit: CanvasDuplicate) => void
}) {
  const open = menu?.id === item.id
  const arrange = open && onEdit && arrangeGroup(snapshot, item.id)
  const dissolve = open && onEdit && dissolveGroup(snapshot, item.id)
  const deletion = open && onEdit && deleteCanvasItems(snapshot, [item.id])
  const copy = open && onDuplicate && duplicateCanvasItems(snapshot, [item.id])
  return <DropdownMenu modal={false} open={open} onOpenChange={value => {
    if (value) setMenu({ id: item.id })
    else if (open) setMenu()
  }}>
    <DropdownMenuTrigger aria-label={"分组操作：" + item.title} onPointerDown={e => e.stopPropagation()}
      render={<Button type="button" variant="ghost" size="icon-sm" />}><Ellipsis /></DropdownMenuTrigger>
    <DropdownMenuContent className="w-48" aria-label="分组操作" align="start" finalFocus={false}
      anchor={open && menu.point ? { getBoundingClientRect: () => menu.point! } : undefined}>
      <DropdownMenuItem onClick={onEnter}><FolderOpen />进入分组</DropdownMenuItem>
      {onEdit && <>
        <DropdownMenuItem disabled={!arrange} onClick={() => { if (arrange) onEdit(arrange) }}><LayoutGrid />分组排布</DropdownMenuItem>
        <DropdownMenuItem disabled={item.locked || item.busy} onClick={onRename}><Pencil />重命名</DropdownMenuItem>
      </>}
      {onDuplicate && <DropdownMenuItem disabled={!copy} onClick={() => { if (copy) onDuplicate(copy) }}><Copy />创建副本</DropdownMenuItem>}
      {onEdit && <>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!dissolve} onClick={() => { if (dissolve) onEdit(dissolve) }}><Ungroup />解散分组</DropdownMenuItem>
        <DropdownMenuItem variant="destructive" disabled={!deletion} onClick={onDelete}><Trash2 />删除分组及作品</DropdownMenuItem>
      </>}
    </DropdownMenuContent>
  </DropdownMenu>
}

export type GroupMove = { ids: string[]; from?: string; revision: number }

export function GroupMoveDialog({ snapshot, move, onClose, onEdit }: {
  snapshot: CanvasSnapshot; move: GroupMove; onClose: () => void; onEdit?: (edit: CanvasEdit) => void
}) {
  const [target, setTarget] = useState<string | null>(null)
  const current = move.revision === snapshot.revision
  const options = snapshot.items.filter(node => node.type === "group" && node.id !== move.from)
  const edit = current && onEdit && target && transferMembers(snapshot, move.ids, move.from, target)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent showCloseButton={false}>
      <DialogTitle>{current ? "将 " + move.ids.length + " 个作品移入分组" : "画布已变化"}</DialogTitle>
      {current && <Select value={target} onValueChange={setTarget}>
        <SelectTrigger aria-label="目标分组" className="w-full min-w-0">
          <SelectValue placeholder="选择分组">{options.find(o => o.id === target)?.title}</SelectValue>
        </SelectTrigger>
        <SelectContent>{options.map(node => <SelectItem key={node.id} value={node.id}
          disabled={!transferMembers(snapshot, move.ids, move.from, node.id)}>
          <span className="truncate">{node.title}</span>
        </SelectItem>)}</SelectContent>
      </Select>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>取消</Button>
        {current && <Button type="button" disabled={!edit} onClick={() => {
          if (!edit) return
          onClose()
          onEdit?.(edit)
        }}>移入分组</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
