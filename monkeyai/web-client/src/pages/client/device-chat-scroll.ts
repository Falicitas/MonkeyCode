type ScrollArea = Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">

export function atChatBottom(el: ScrollArea) {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 1
}

export function followChatBottom(el: ScrollArea, wasAtBottom: boolean) {
  if (wasAtBottom && !atChatBottom(el)) el.scrollTop = el.scrollHeight - el.clientHeight
}

export function chatBottomAnchor() {
  let pinnedTop: number | undefined = 0
  let openingMeasured = false
  function jump(el: ScrollArea) {
    followChatBottom(el, true)
    pinnedTop = el.scrollTop
  }
  return {
    get pinned() { return pinnedTop !== undefined },
    // 每次打开只判断一次，补完仍不满一屏也不继续追读。
    takeOpeningPrefill(el: ScrollArea) {
      if (openingMeasured || !el.clientHeight) return false
      openingMeasured = true
      return pinnedTop !== undefined && el.scrollHeight <= el.clientHeight + 1
    },
    release() { pinnedTop = undefined },
    jump,
    // 只有用户点“回到最新”才平滑滚动。途中仍能上翻，真正到达底部后再恢复跟随。
    latest(el: HTMLElement) {
      if (atChatBottom(el) || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
        jump(el)
        return
      }
      pinnedTop = undefined
      el.scrollTo({ top: el.scrollHeight - el.clientHeight, behavior: "smooth" })
    },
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

// 首屏贴底完成后再量目标行。旧导航取消时，不能把新会话滚到同编号的消息。
export function revealRunMessage(el: HTMLElement, id: string, done: (found: boolean) => void) {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      const row = el.querySelector<HTMLElement>('[data-message-id="' + CSS.escape(id) + '"]')
      if (row) {
        const top = el.scrollTop + row.getBoundingClientRect().top - el.getBoundingClientRect().top - 12
        el.scrollTo({ top: Math.max(0, top), behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" })
      }
      done(!!row)
    })
  })
  return () => cancelAnimationFrame(frame)
}
