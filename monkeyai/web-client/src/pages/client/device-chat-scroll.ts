type ScrollArea = Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">

export function atChatBottom(el: ScrollArea) {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 1
}

export function followChatBottom(el: ScrollArea, wasAtBottom: boolean) {
  if (wasAtBottom && !atChatBottom(el)) el.scrollTop = el.scrollHeight - el.clientHeight
}

export function chatBottomAnchor() {
  let pinnedTop: number | undefined = 0
  function jump(el: ScrollArea) {
    followChatBottom(el, true)
    pinnedTop = el.scrollTop
  }
  return {
    get pinned() { return pinnedTop !== undefined },
    release() { pinnedTop = undefined },
    jump,
    follow(el: ScrollArea) {
      if (pinnedTop === undefined) return
      // 卡片提交布局时，用户的上翻可能已生效但 scroll 尚未送达。内容缩短时则仍在底部。
      if (el.scrollTop < pinnedTop && !atChatBottom(el)) return
      jump(el)
    },
    onScroll(el: ScrollArea) {
      // 贴底触发的 scroll 可能晚于卡片展开、早于 ResizeObserver。位置没动就不是上翻。
      if (el.scrollTop === pinnedTop) return
      const pinned = atChatBottom(el)
      pinnedTop = pinned ? el.scrollTop : undefined
      return pinned
    },
  }
}

// 首屏先贴底，再等两帧校准消息列和输入区高度。切走时取消尚未完成的交接。
export function revealChatHistory(align: () => void, reveal: () => void) {
  align()
  let frame = requestAnimationFrame(() => {
    align()
    frame = requestAnimationFrame(() => {
      align()
      reveal()
    })
  })
  return () => cancelAnimationFrame(frame)
}
