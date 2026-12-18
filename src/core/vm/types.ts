export type VmStatusKind =
  | 'idle'
  | 'loading'
  | 'booting'
  | 'ready'
  | 'resetting'
  | 'error'

export interface VmStatusEvent {
  kind: VmStatusKind
  message: string
  progress?: number
  /** 一次性终端提示信息（例如降级原因），不会在后续新订阅回放时重复触发 */
  notice?: string
}

export interface V86Config {
  wasm_path: string
  memory_size: number
  vga_memory_size: number
  screen_container: HTMLElement
  autostart: boolean
  disable_keyboard: boolean
  disable_mouse: boolean
  disable_speaker: boolean
  initial_state?: { url?: string; buffer?: ArrayBuffer }
  bios?: { url: string }
  vga_bios?: { url: string }
  cdrom?: { url: string }
}

export interface V86Instance {
  add_listener(event: string, cb: (...args: any[]) => void): void
  remove_listener(event: string, cb: (...args: any[]) => void): void
  serial0_send(text: string): void
  serial_send_bytes?(serial: number, bytes: Uint8Array): void
  stop(): Promise<void> | void
  run(): Promise<void> | void
  restore_state(state: ArrayBuffer): Promise<void>
  save_state(): Promise<ArrayBuffer>
  is_running?(): boolean
  destroy?(): Promise<void>
}

declare global {
  interface Window {
    V86?: new (config: V86Config) => V86Instance
  }
}
