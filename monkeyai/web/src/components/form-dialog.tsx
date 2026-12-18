import {
  cloneElement,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react"
import { ChevronDownIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { FieldError, FieldGroup } from "@/components/ui/field"
import { ScrollArea } from "@/components/ui/scroll-area"
import { useFieldValidation } from "@/hooks/use-field-validation"
import { cn } from "@/lib/utils"

export function DialogFormBody({
  children,
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <ScrollArea
      data-form-scroll=""
      className="-mx-6 -my-2 flex min-h-0 min-w-0 flex-col"
    >
      <FieldGroup
        data-form-body=""
        className={cn("px-6 py-2", className)}
        onInvalidCapture={(event) => {
          if (!(event.target instanceof HTMLElement) || event.defaultPrevented)
            return
          const section = event.target.closest("details")
          if (section) section.open = true
        }}
        {...props}
      >
        {children}
      </FieldGroup>
    </ScrollArea>
  )
}

export function FieldDisclosure({
  title,
  children,
  className,
  defaultOpen = false,
}: {
  title: string
  children: ReactNode
  className?: string
  defaultOpen?: boolean
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className={cn("min-w-0", className)}
      onInvalidCapture={() => setOpen(true)}
    >
      <CollapsibleTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-between"
          />
        }
      >
        {title}
        <ChevronDownIcon
          aria-hidden="true"
          className={open ? "rotate-180" : undefined}
        />
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted>
        <FieldGroup className="pt-3">{children}</FieldGroup>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function ValidatedControl({
  children,
}: {
  children: ReactElement<ComponentProps<"input"> | ComponentProps<"textarea">>
}) {
  const { errorId, message, handlers, feedback } = useFieldValidation(
    children.props
  )
  return (
    <>
      {cloneElement(children, { ...handlers, ...children.props, ...feedback })}
      {message && <FieldError id={errorId}>{message}</FieldError>}
    </>
  )
}
