import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { HugeiconsIcon } from "@hugeicons/react"
import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  HelpCircleIcon,
} from "@hugeicons/core-free-icons"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import type { PendingQuestion } from "@/lib/device-interactions"
import "./device-question-card.css"

export function DeviceQuestionCard({
  ask,
  atBottom,
  details,
  recovering = false,
}: {
  ask: PendingQuestion
  atBottom: boolean
  details?: ReactNode
  recovering?: boolean
}) {
  const { t, i18n } = useTranslation("schedule")
  const [step, setStep] = useState(0)
  const [picked, setPicked] = useState<Record<number, string[]>>({})
  const [custom, setCustom] = useState<Record<number, string>>({})
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<"question.tooLarge" | "failedWrite" | "">("")
  const card = useRef<HTMLDivElement>(null)
  const attempted = useMemo(() => ask.attemptedAnswer(), [ask])
  const submitting = pending || !!ask.submitting
  const locked = submitting || !!attempted
  const skipped = attempted && "cancelled" in attempted
  const failure = !submitting && (attempted ? "failedWrite" : error)
  const lock = useRef(false),
    composing = useRef(false),
    compositionEnterUntil = useRef(0)
  const titleId = useId(),
    title = useRef<HTMLParagraphElement>(null),
    input = useRef<HTMLTextAreaElement>(null)
  const previous = useRef(0)
  const items = ask.questions,
    q = items?.[step]
  useEffect(() => {
    if (previous.current !== step) {
      composing.current = false
      compositionEnterUntil.current = 0
      ;(q?.options.length ? title.current : input.current)?.focus()
    }
    previous.current = step
  }, [step, q])
  const answered = (i: number) =>
    custom[i] ? !!custom[i].trim() : !!picked[i]?.length
  const complete = items?.every((_, i) => answered(i))
  const submit = async (action: "answer" | "skip" | "retry") => {
    if (lock.current || submitting || !card.current?.isConnected || ask.connectorAccess) return
    if (action === "retry" ? !attempted : !!attempted) return
    if (action === "answer" && (!items || !complete)) return
    if (action === "skip" && recovering) return
    lock.current = true
    setPending(true)
    setError("")
    try {
      if (attempted) await ask.answer(attempted)
      else if (action === "skip") await ask.answer({ cancelled: true })
      else if (items) await ask.answer({
        answers: items.map((item, i) => {
          const extra = details || recovering ? custom[i] : custom[i]?.trim()
          const choices = picked[i] ?? []
          return {
            header: item.header,
            question: item.question,
            selected: extra ? [...choices, extra] : choices,
            ...(extra && { custom: true }),
          }
        }),
      })
    } catch (e) {
      setError(e instanceof Error && e.message === "interaction_answer_too_large" ? "question.tooLarge" : "failedWrite")
    } finally {
      lock.current = false
      setPending(false)
    }
  }
  const retry = attempted && (
    <Button type="button" size="sm" className="question-submit ms-auto" disabled={submitting} onClick={() => void submit("retry")}>
      {submitting && <Spinner small />}
      {t(submitting ? "submitting" : skipped ? "question.retrySkip" : "question.retryAnswer")}
    </Button>
  )
  if (!q || !items)
    return (
      <div ref={card} data-interaction="question" className="question-card" aria-busy={submitting || !ask.error}>
        <div className="question-card-content">
          <div className="text-sm font-medium">{t("question.title")}</div>
          {attempted ? <div className="question-actions">{retry}</div> : ask.error ? (
            <>
              <div role="alert" className="text-sm text-destructive">{t("question.readFailed")}</div>
              <div className="question-actions">
                <Button type="button" size="sm" variant="outline" disabled={submitting || recovering} onClick={() => void submit("skip")}>
                  {t("question.skip")}
                </Button>
                <Button type="button" size="sm" className="question-submit" disabled={submitting} onClick={() => {
                  setError("")
                  ask.load?.()
                }}>
                  {t("retry")}
                </Button>
              </div>
            </>
          ) : (
            <div role="status" className="mt-2 flex items-center gap-2 text-sm">
              <Spinner />
              {t("loading")}
            </div>
          )}
          {failure && (
            <p role="alert" className="text-sm text-destructive">
              {t(failure)}
            </p>
          )}
        </div>
      </div>
    )
  // 重新进入会话时仅还原已投递的原答复。自定义项总在最后，不占用任何真实选项值。
  const saved = attempted && "answers" in attempted ? attempted.answers[step] : undefined
  const sel = saved ? (saved.custom ? saved.selected.slice(0, -1) : saved.selected) : picked[step] ?? []
  const value = saved ? (saved.custom ? saved.selected.at(-1) : "") : custom[step]
  const match = q.question.match(/^「([^」\n]+)」\n([\s\S]+)$/)
  const context = [q.header, match?.[1]].filter(Boolean).join(" · ")
  const last = step === items.length - 1
  const toggle = (label: string) => {
    if (locked) return
    setError("")
    if (!q.multiSelect) setCustom((c) => ({ ...c, [step]: "" }))
    setPicked((p) => {
      const before = p[step] ?? []
      return {
        ...p,
        [step]: !q.multiSelect
          ? [label]
          : before.includes(label)
            ? before.filter((x) => x !== label)
            : [...before, label],
      }
    })
  }
  const options = q.options.map((o, index) => {
    const described = !!o.description?.trim()
    return (
      <Label
        key={index}
        className={[
          "question-option flex min-w-0 gap-3 rounded-lg px-2 py-2 font-normal",
          locked ? "cursor-default" : "cursor-pointer",
          described ? "items-start" : "items-center",
          sel.includes(o.label) && "question-option-selected",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {q.multiSelect ? (
          <Checkbox
            disabled={locked}
            checked={sel.includes(o.label)}
            onCheckedChange={() => toggle(o.label)}
            className={described ? "mt-0.5" : ""}
          />
        ) : (
          <RadioGroupItem
            value={o.label}
            className={described ? "mt-0.5" : ""}
          />
        )}
        <span className="flex min-w-0 flex-col gap-0.5 break-words">
          <span dir="auto" className="text-sm leading-snug">{o.label}</span>
          {described && (
            <span dir="auto" className="whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
              {o.description}
            </span>
          )}
        </span>
      </Label>
    )
  })
  return (
    <div
      ref={card}
      role="group"
      className="question-card"
      data-interaction="question"
      aria-label={t("question.title")}
      aria-busy={submitting}
    >
      <HugeiconsIcon
        icon={HelpCircleIcon}
        size={18}
        strokeWidth={1.5}
        className="question-card-icon"
        aria-hidden="true"
      />
      <div className="question-card-content">
        <div key={step} className="question-step flex min-w-0 flex-col gap-2.5">
          <div className="question-heading">
            <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
              {context && (
                <p dir="auto" className="question-context m-0 text-xs text-muted-foreground">
                  {context}
                </p>
              )}
              <p
                ref={title}
                dir="auto"
                id={titleId}
                tabIndex={-1}
                className="question-title m-0 select-text whitespace-pre-wrap break-words text-sm font-medium leading-6"
              >
                {match?.[2] ?? q.question}
              </p>
            </div>
            {items.length > 1 && (
              <span className="question-counter" dir="ltr" aria-hidden="true">
                {(step + 1).toLocaleString(i18n.language)}/{items.length.toLocaleString(i18n.language)}
              </span>
            )}
          </div>
          {details}
          {options.length > 0 &&
            (q.multiSelect ? (
              <div
                role="group"
                aria-labelledby={titleId}
                className="grid gap-0.5"
              >
                {options}
              </div>
            ) : (
              <RadioGroup
                aria-labelledby={titleId}
                disabled={locked}
                className="gap-0.5"
                value={sel[0] ?? null}
                onValueChange={(v) => toggle(String(v))}
              >
                {options}
              </RadioGroup>
            ))}
          <Textarea
            ref={input}
            rows={1}
            autoFocus={atBottom && !options.length && !locked}
            disabled={locked}
            dir="auto"
            className="question-custom"
            aria-label={t("question.otherPlaceholder")}
            aria-describedby={titleId}
            placeholder={t("question.otherPlaceholder")}
            value={value ?? ""}
            onChange={(e) => {
              if (locked) return
              setError("")
              const value = e.target.value
              setCustom((c) => ({ ...c, [step]: value }))
              if (value && !q.multiSelect)
                setPicked((p) => ({ ...p, [step]: [] }))
            }}
            onCompositionStart={() => {
              composing.current = true
              compositionEnterUntil.current = 0
            }}
            onCompositionEnd={() => {
              composing.current = false
              compositionEnterUntil.current = Date.now() + 500
            }}
            onKeyDown={(e) => {
              if (
                locked || e.defaultPrevented || e.key !== "Enter" ||
                e.shiftKey ||
                composing.current ||
                e.nativeEvent.isComposing ||
                e.nativeEvent.keyCode === 229
              )
                return
              e.preventDefault()
              // 中文选字结束后的第一次回车不翻页、不提交。
              const selecting = Date.now() < compositionEnterUntil.current
              compositionEnterUntil.current = 0
              if (selecting) return
              if (last) void submit("answer")
              else if (answered(step)) setStep(step + 1)
            }}
          />
        </div>
        {failure && (
          <p role="alert" className="text-sm text-destructive">
            {t(failure)}
          </p>
        )}
        <div className="question-actions">
          {items.length > 1 && (
            <>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                className="question-nav"
                aria-label={t("question.previous")}
                disabled={submitting || step === 0}
                onClick={() => setStep(step - 1)}
              >
                <HugeiconsIcon
                  icon={ArrowLeft01Icon}
                  className="rtl:rotate-180"
                  size={16}
                  aria-hidden="true"
                />
              </Button>
              <span className="question-progress" role="status">
                <span className="sr-only">
                  {t("question.progress", { current: step + 1, total: items.length })}
                </span>
                {items.map((_, i) => (
                  <span
                    key={i}
                    aria-hidden="true"
                    className={
                      i === step
                        ? "question-dot question-dot-current"
                        : "question-dot"
                    }
                  />
                ))}
              </span>
            </>
          )}
          {!attempted && <Button
            type="button"
            size="sm"
            variant="ghost"
            className="question-skip"
            disabled={submitting || recovering}
            onClick={() => void submit("skip")}
          >
            {t("question.skip")}
          </Button>}
          {retry}
          {last && !attempted && (
            <Button
              type="button"
              size="sm"
              className="question-submit"
              disabled={!complete || submitting}
              onClick={() => void submit("answer")}
            >
              {submitting && <Spinner small />}{recovering ? "核对原回答" : t("question.submit")}
            </Button>
          )}
          {!last && (
            <Button
              type="button"
              size="icon-sm"
              className="question-submit question-nav"
              aria-label={t("question.next")}
              disabled={(!attempted && !answered(step)) || submitting}
              onClick={() => setStep(step + 1)}
            >
              <HugeiconsIcon
                icon={ArrowRight01Icon}
                className="rtl:rotate-180"
                size={16}
                aria-hidden="true"
              />
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
