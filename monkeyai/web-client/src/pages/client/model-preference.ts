export function createModelPreference(user: string, machine: string) {
  const key = "device:last-chat-model:" + JSON.stringify([user, machine])
  let issued = 0
  let saved = 0
  let fallback: string | undefined

  function read() {
    if (fallback !== undefined) return fallback
    try {
      return localStorage.getItem(key) ?? undefined
    } catch {
      return undefined
    }
  }

  function select(model: string) {
    const order = ++issued
    return () => {
      if (order <= saved) return
      saved = order
      try {
        localStorage.setItem(key, model)
        fallback = undefined
      } catch {
        fallback = model
      }
    }
  }

  return { read, select }
}

export type ModelPreference = ReturnType<typeof createModelPreference>
