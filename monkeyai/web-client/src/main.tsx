import "@/lib/browser-compat"
import { StrictMode, useEffect } from "react"
import { createRoot } from "react-dom/client"
import { createBrowserRouter, RouterProvider } from "react-router-dom"

import "./index.css"
import "@/i18n"
import App from "./App.tsx"
import { AnimatedToastProvider } from "@/components/animated-toast-provider"
import { BrandingProvider } from "@/components/branding-provider"
import { AuthProvider } from "@/components/auth-provider"
import { ThemeProvider } from "@/components/theme-provider.tsx"
import { TooltipProvider } from "@/components/ui/tooltip"

function Application() {
  useEffect(() => {
    const timers = new Map<Element, number>()
    function onScroll(event: Event) {
      const el = event.target === document ? document.scrollingElement : event.target
      if (!(el instanceof Element)) return
      el.toggleAttribute("data-scroll-active", true)
      window.clearTimeout(timers.get(el))
      timers.set(el, window.setTimeout(() => {
        el.removeAttribute("data-scroll-active")
        timers.delete(el)
      }, 600))
    }
    // scroll 不冒泡；捕获可同时覆盖嵌套滚动区与 portal，且只标记实际滚动的元素。
    document.addEventListener("scroll", onScroll, { capture: true, passive: true })
    return () => {
      document.removeEventListener("scroll", onScroll, true)
      for (const [el, timer] of timers) {
        window.clearTimeout(timer)
        el.removeAttribute("data-scroll-active")
      }
    }
  }, [])
  return (
    <AuthProvider>
      <ThemeProvider>
        <BrandingProvider>
          <AnimatedToastProvider>
            <TooltipProvider>
              <App />
            </TooltipProvider>
          </AnimatedToastProvider>
        </BrandingProvider>
      </ThemeProvider>
    </AuthProvider>
  )
}

if (location.pathname === "/client/") {
  history.replaceState(history.state, "", "/client" + location.search + location.hash)
}

const router = createBrowserRouter([{ path: "/client/*", element: <Application /> }])

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>
)
