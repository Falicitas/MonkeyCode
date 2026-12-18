import { useId, useState, type ComponentProps } from "react"

// Retain the browser's constraint checks and localized messages. Compound
// controls and fields with their own validation keep their existing behavior.
export function useFieldValidation<T extends "input" | "textarea">(
  props: ComponentProps<T>
) {
  const errorId = useId()
  const [message, setMessage] = useState("")
  const handlers = {
    onInvalid(
      event: React.InvalidEvent<HTMLInputElement | HTMLTextAreaElement>
    ) {
      const input = event.currentTarget
      if (
        event.defaultPrevented ||
        !input.closest("[data-form-body]") ||
        !input.parentElement?.matches('[data-slot="field"]:not(.contents)') ||
        props["aria-invalid"] != null
      )
        return
      event.preventDefault()
      setMessage(input.validationMessage)
      if (
        input.form?.querySelector(
          "input:invalid, textarea:invalid, select:invalid"
        ) === input
      ) {
        requestAnimationFrame(() => {
          if (!input.isConnected || input.validity.valid) return
          input.focus({ preventScroll: true })
          input.scrollIntoView({ block: "center", inline: "nearest" })
        })
      }
    },
    onInput(event: React.FormEvent<HTMLInputElement | HTMLTextAreaElement>) {
      if (message) setMessage(event.currentTarget.validationMessage)
    },
  }
  const feedback = message
    ? {
        "aria-invalid": true,
        "aria-describedby": [props["aria-describedby"], errorId]
          .filter(Boolean)
          .join(" "),
      }
    : {}
  return { errorId, message, handlers, feedback }
}
