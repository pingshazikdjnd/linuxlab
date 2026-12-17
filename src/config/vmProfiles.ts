export interface VmProfile {
  id: string
  name: string
  description: string
  memoryMB: number
  vgaMemoryMB: number
  wasmPath: string
  libPath: string
  biosPath: string
  vgaBiosPath: string
  cdromPath: string
  snapshotPath: string
  shell: 'ash' | 'bash'
  defaultUser: string
  capabilities: readonly string[]
}

export function resolveAssetUrl(relativePath: string): string {
  const base = import.meta.env.BASE_URL || './'
  const normalizedBase = base.endsWith('/') ? base : `${base}/`
  const cleanedPath = relativePath.replace(/^\/+/, '')
  return `${normalizedBase}${cleanedPath}`
}

export const VM_PROFILES: Record<string, VmProfile> = {
  'buildroot-busybox-v1': {
    id: 'buildroot-busybox-v1',
    name: 'Buildroot + BusyBox（极速轻量镜像）',
    description: 'Linux 2.6.34 + BusyBox 1.21.1 + ash，5.4MB 镜像，快照恢复 < 1 秒',
    memoryMB: 32,
    vgaMemoryMB: 2,
    wasmPath: 'v86/v86.wasm',
    libPath: 'v86/libv86.js',
    biosPath: 'v86/seabios.bin',
    vgaBiosPath: 'v86/vgabios.bin',
    cdromPath: 'v86/linux.iso',
    snapshotPath: 'v86/vm.state-v1.bin.zst',
    shell: 'ash',
    defaultUser: 'root',
    capabilities: [
      'busybox',
      'ash',
      'pwd',
      'ls',
      'cd',
      'touch',
      'mkdir',
      'cp',
      'mv',
      'rm',
      'chmod',
      'chown',
      'ln',
      'find',
      'grep',
      'egrep',
      'sed',
      'awk',
      'sort',
      'uniq',
      'wc',
      'cut',
      'diff',
      'head',
      'tail',
      'cat',
      'more',
      'less',
      'tar',
      'gzip',
      'gunzip',
      'vi',
      'ps',
      'top',
      'kill',
      'free',
      'df',
      'du',
      'dmesg',
      'lsof',
      'ip',
      'ifconfig',
      'netstat',
      'ping',
      'wget',
      'date',
      'adduser',
      'deluser',
      'passwd',
      'su',
      'env',
      'export',
      'alias',
      'xargs',
      'chattr',
      'lsattr',
      'which',
    ],
  },
}

export const DEFAULT_VM_PROFILE_ID = 'buildroot-busybox-v1'

export interface VmBootOptions {
  profile: VmProfile
  useSnapshot: boolean
}

export function resolveBootOptions(search: string = window.location.search): VmBootOptions {
  const params = new URLSearchParams(search)
  const requestedProfile = params.get('profile') || DEFAULT_VM_PROFILE_ID
  const profile = VM_PROFILES[requestedProfile] || VM_PROFILES[DEFAULT_VM_PROFILE_ID]
  const useSnapshot = !params.has('fresh')
  return { profile, useSnapshot }
}
