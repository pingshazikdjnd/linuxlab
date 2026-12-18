const ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(input: string): string {
  return String(input).replace(/[&<>"']/g, (ch) => ESCAPE_MAP[ch] ?? ch)
}

export function encodeDataAttr(value: string): string {
  return encodeURIComponent(value)
}

export function decodeDataAttr(value: string | null | undefined): string {
  if (!value) return ''
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function splitScenarioTitle(rawTitle: string): {
  mainTitle: string
  cmdHint: string | null
} {
  const trimmed = rawTitle.trim()
  const match = trimmed.match(/^(.*?)\s*\(([A-Za-z0-9_./\s,-]+)\)\s*$/)
  if (!match || !match[1].trim()) {
    return { mainTitle: trimmed, cmdHint: null }
  }
  return {
    mainTitle: match[1].trim(),
    cmdHint: match[2].trim(),
  }
}
