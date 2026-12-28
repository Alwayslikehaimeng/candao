import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { join, parse } from 'path'

const EXEC_OPTS = { windowsHide: true, stdio: 'pipe' as const, timeout: 15000 }

/**
 * 获取当前 Windows 登录用户名
 */
function getCurrentUsername(): string {
  return process.env.USERNAME || ''
}

function buildWindowsPowerShellEnv(): NodeJS.ProcessEnv {
  const systemRoot = process.env.SystemRoot || process.env.windir || 'C:\\Windows'
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files'
  const modulePaths: string[] = []
  if (process.env.USERPROFILE) {
    modulePaths.push(join(process.env.USERPROFILE, 'Documents', 'WindowsPowerShell', 'Modules'))
  }
  modulePaths.push(join(programFiles, 'WindowsPowerShell', 'Modules'))
  modulePaths.push(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'))
  return {
    ...process.env,
    // pwsh 7 的 PSModulePath 会被 Windows PowerShell 5.1 继承，导致 Get-Acl/Set-Acl 无法加载内置模块
    PSModulePath: modulePaths.join(';')
  }
}

function runPowerShell(script: string): string {
  // 通过 Base64 EncodedCommand 彻底避免中文路径、空格和引号转义问题
  const encoded = Buffer.from(script, 'utf16le').toString('base64')
  return execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { ...EXEC_OPTS, encoding: 'utf8', env: buildWindowsPowerShellEnv() }
  )
}

function escapePsSingleQuoted(str: string): string {
  return str.replace(/'/g, "''")
}

const ntfsDriveCache = new Map<string, boolean>()

/**
 * 检测指定路径所在盘符是否为 NTFS 文件系统（按盘符缓存，避免重复同步拉起 fsutil/powershell）
 */
export function isNtfsDrive(targetPath: string): boolean {
  if (process.platform !== 'win32' || !targetPath) return false
  const root = parse(targetPath).root
  const driveLetter = root.replace(/[^A-Za-z]/g, '').toUpperCase()
  if (!driveLetter) return false

  const cached = ntfsDriveCache.get(driveLetter)
  if (cached !== undefined) return cached

  let result = false
  try {
    const out = execFileSync(
      'fsutil',
      ['fsinfo', 'volumeinfo', `${driveLetter}:\\`],
      { ...EXEC_OPTS, encoding: 'utf8' }
    )
    result = /NTFS/i.test(out)
  } catch {
    try {
      const out = runPowerShell(`(Get-Volume -DriveLetter '${driveLetter}').FileSystem`)
      result = out.trim().toUpperCase() === 'NTFS'
    } catch {
      result = false
    }
  }
  ntfsDriveCache.set(driveLetter, result)
  return result
}

/**
 * 精确设置纯 Deny Delete（绝不包含 Synchronize，避免破坏读取和目录遍历）
 */
function setExactDenyDeleteAcl(targetPath: string, includeDeleteChild: boolean): void {
  const user = getCurrentUsername()
  if (!user) return
  const p = escapePsSingleQuoted(targetPath)
  const u = escapePsSingleQuoted(user)
  const rightsExpr = includeDeleteChild
    ? '([System.Security.AccessControl.FileSystemRights]::Delete -bor [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles)'
    : '[System.Security.AccessControl.FileSystemRights]::Delete'

  const script = `
$ErrorActionPreference = 'Stop'
$path = '${p}'
$user = '${u}'
$acl = Get-Acl -LiteralPath $path
$identity = [System.Security.Principal.NTAccount]$user
$sid = $identity.Translate([System.Security.Principal.SecurityIdentifier])
# 先清除该用户旧的显式 Deny 规则（防止残留 icacls 写入的 Synchronize）
foreach ($r in @($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))) {
  if ($r.IdentityReference -eq $sid -and $r.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Deny) {
    $acl.RemoveAccessRuleSpecific($r)
  }
}
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
  $sid,
  ${rightsExpr},
  [System.Security.AccessControl.InheritanceFlags]::None,
  [System.Security.AccessControl.PropagationFlags]::None,
  [System.Security.AccessControl.AccessControlType]::Deny
)
$acl.AddAccessRule($rule)
Set-Acl -LiteralPath $path -AclObject $acl
`
  runPowerShell(script)
}

/**
 * 移除当前用户在目标路径上的显式 Deny 规则
 */
function removeExactDenyAcl(targetPath: string): void {
  const user = getCurrentUsername()
  if (!user) return
  const p = escapePsSingleQuoted(targetPath)
  const u = escapePsSingleQuoted(user)
  const script = `
$ErrorActionPreference = 'Stop'
$path = '${p}'
$user = '${u}'
$acl = Get-Acl -LiteralPath $path
$identity = [System.Security.Principal.NTAccount]$user
$sid = $identity.Translate([System.Security.Principal.SecurityIdentifier])
$changed = $false
foreach ($r in @($acl.GetAccessRules($true, $false, [System.Security.Principal.SecurityIdentifier]))) {
  if ($r.IdentityReference -eq $sid -and $r.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Deny) {
    $acl.RemoveAccessRuleSpecific($r)
    $changed = $true
  }
}
if ($changed) {
  Set-Acl -LiteralPath $path -AclObject $acl
}
`
  runPowerShell(script)
}

/**
 * 给加密文件加上防删除保护（精确 NTFS Deny Delete + 只读属性；完全保留读取权限）
 */
export function lockFile(filePath: string, enableAcl = true): void {
  if (process.platform !== 'win32' || !existsSync(filePath)) return
  try {
    execFileSync('attrib', ['+R', filePath], EXEC_OPTS)
  } catch (err: any) {
    console.warn('[Vault ACL] attrib +R 失败:', filePath, err?.message)
  }
  if (!enableAcl) return
  try {
    setExactDenyDeleteAcl(filePath, false)
  } catch (err: any) {
    console.warn('[Vault ACL] 锁定文件失败:', filePath, err?.message)
  }
}

/**
 * 解除文件的防删除保护（移除 Deny 规则 + 去除只读属性）
 */
export function unlockFile(filePath: string): void {
  if (process.platform !== 'win32' || !existsSync(filePath)) return
  try {
    removeExactDenyAcl(filePath)
  } catch (err: any) {
    console.warn('[Vault ACL] 解锁文件失败:', filePath, err?.message)
  }
  try {
    execFileSync('attrib', ['-R', '-H', '-S', filePath], EXEC_OPTS)
  } catch (err: any) {
    console.warn('[Vault ACL] attrib -R 失败:', filePath, err?.message)
  }
}

/**
 * 给伪装子目录加上防删除保护（精确拒绝 D + DC，保留目录遍历和新建文件能力）
 */
export function lockDirectory(dirPath: string, enableAcl = true): void {
  if (process.platform !== 'win32' || !enableAcl || !existsSync(dirPath)) return
  try {
    setExactDenyDeleteAcl(dirPath, true)
  } catch (err: any) {
    console.warn('[Vault ACL] 锁定目录失败:', dirPath, err?.message)
  }
}

/**
 * 解除伪装子目录的防删除保护
 */
export function unlockDirectory(dirPath: string): void {
  if (process.platform !== 'win32' || !existsSync(dirPath)) return
  try {
    removeExactDenyAcl(dirPath)
  } catch (err: any) {
    console.warn('[Vault ACL] 解锁目录失败:', dirPath, err?.message)
  }
}

/**
 * 将隐藏恢复清单文件设为隐藏 + 系统 + 只读，并加防删 ACL
 */
export function hideAndLockManifest(filePath: string, enableAcl = true): void {
  if (process.platform !== 'win32' || !existsSync(filePath)) return
  try {
    execFileSync('attrib', ['+H', '+S', '+R', filePath], EXEC_OPTS)
  } catch {}
  if (enableAcl) {
    try {
      setExactDenyDeleteAcl(filePath, false)
    } catch {}
  }
}

/**
 * 在安全上下文中临时解锁目录执行回调，并在 finally 中恢复锁定
 */
export function withUnlockedDirectory<T>(dirPath: string, enableAcl: boolean, fn: () => T): T {
  unlockDirectory(dirPath)
  try {
    return fn()
  } finally {
    if (enableAcl && existsSync(dirPath)) {
      lockDirectory(dirPath, true)
    }
  }
}
