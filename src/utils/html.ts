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
