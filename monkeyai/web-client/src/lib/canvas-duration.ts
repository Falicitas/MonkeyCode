// 仅转换完整的片长表达式；包含剧情取舍等要求的回答必须保留原文。
function normalizeNumericInput(value: string) {
  return value.normalize("NFKC").replace(/[\u061c\u200e\u200f]/g, "")
    .replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6f0))
}

function productionDurationAnswer(value: string) {
  const match = /^(?:(\d+(?:\.\d{1,3})?)\s*(?:分(?:钟)?|minutes?|min|m)\s*)?(\d+(?:\.\d{1,3})?)?\s*(?:秒(?:钟)?|seconds?|sec|s)?$/i.exec(value.trim())
  if (!match || !match[1] && !match[2]) return
  const ms = Math.round((Number(match[1] ?? 0) * 60 + Number(match[2] ?? 0)) * 1000)
  if (ms > 0 && ms <= 86_400_000) return ms
}

const quantity = String.raw`\d+(?:[.,٫٬ ]\d+)*`
const minuteUnit = String.raw`分钟|分鐘|分間?|분|minutes?|minutos?|minuten?|mins?\.?|m|мин(?:\.|ут(?:а|ы|у)?)?|دقيقة|دقائق|دق|د`
const secondUnit = String.raw`秒钟|秒鐘|秒間?|초|seconds?|secondes?|segundos?|sekunden?|secs?\.?|seg\.?|sek\.?|s|секунд(?:а|ы|у)?|сек\.?|с|ثانية|ثوانٍ?|ثواني|ث`
// 仅整句匹配分钟、秒或两者组合。修改意见和带条件的数字交给会话继续讨论。
const explicitDuration = new RegExp(
  `^(?:(?<minutes>${quantity})\\s*(?:${minuteUnit})(?:\\s*(?:and|et|und|y|и|و)?\\s*(?<seconds>${quantity})\\s*(?:${secondUnit})?)?|(?<secondsOnly>${quantity})(?:\\s*(?:${secondUnit}))?)$`,
  'iu',
)

function decimalQuantity(value: string, group: string, decimal: string): string | undefined {
  const separator = value.includes('٬') ? '٬' : group
  const pieces = separator ? value.split(separator) : [value]
  if (pieces.length > 1 && /^[1-9]\d{0,2}$/.test(pieces[0]!) &&
      pieces.slice(1, -1).every(piece => /^\d{3}$/.test(piece)) &&
      /^\d{3}(?:[.,٫]\d{1,3})?$/.test(pieces.at(-1)!)) {
    value = pieces.join('')
  }
  // 三位分组按输入时的语言解释。键盘输入的小数点和阿拉伯小数符也可使用。
  value = value.replace('٫', '.').replace(decimal, '.')
  if (decimal !== ',' && /^\d+,\d{1,2}$/.test(value)) value = value.replace(',', '.')
  return /^\d+(?:\.\d{1,3})?$/.test(value) ? value : undefined
}

export function durationForProvider(value: string, language: string | undefined): string {
  const text = normalizeNumericInput(value).trim()
  const parts = explicitDuration.exec(text)?.groups
  if (!parts) return value
  const format = new Intl.NumberFormat(language ?? 'zh-CN').formatToParts(12345.6)
  const group = format.find(part => part.type === 'group')?.value.normalize('NFKC') ?? ''
  const decimal = format.find(part => part.type === 'decimal')?.value ?? '.'
  const minutes = decimalQuantity(parts.minutes ?? '0', group, decimal)
  const seconds = decimalQuantity(parts.seconds ?? parts.secondsOnly ?? '0', group, decimal)
  if (minutes === undefined || seconds === undefined) return value
  const normalized = `${minutes} min ${seconds} s`
  const ms = productionDurationAnswer(normalized)
  if (ms === productionDurationAnswer(value)) return value
  // 超限的本地分组值也交给旧执行端按同一范围判定，避免将分组点误读为小数点。
  return ms === undefined ? normalized : `${ms / 1000} s`
}
