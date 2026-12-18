import { tr } from './language';

export const copyOptions = [
  { id: 'unix', get label() { return tr('Linux / macOS 命令', 'Linux / macOS command'); } },
  { id: 'windows', get label() { return tr('Windows PowerShell 命令', 'Windows PowerShell command'); } },
  { id: 'agent', get label() { return tr('Agent 提示词', 'Agent prompt'); } },
  { id: 'key', get label() { return tr('公钥', 'Public key'); } },
] as const;

export function setupText(publicKey: string, target: typeof copyOptions[number]['id']) {
  // 导入密钥的备注可以包含 Shell 语法，只取算法和公钥数据。
  const [algorithm, data] = publicKey.trim().split(/\s+/, 2);
  if (!/^(ssh-|ecdsa-|sk-)[\w.@+-]+$/.test(algorithm) || !data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
    throw new Error(tr('SSH 公钥格式无效', 'Invalid SSH public key format.'));
  }
  const key = `${algorithm} ${data}`;
  switch (target) {
    case 'key': return key;
    case 'agent': return tr(
      '请为 MyKero 配置 SSH 公钥登录。先核对目标登录账号和 OpenSSH 实际使用的 AuthorizedKeysFile。如需写入 Windows 管理员共享文件或提升权限，先说明影响并征得我确认。保留所有已有条目和限制，按公钥内容去重，仅追加下面这一行。检查文件权限并告知我登录用户名、主机地址和 SSH 端口。不要读取私钥或修改 sshd 配置。',
      'Set up SSH public key login for MyKero. Verify the target account and effective OpenSSH AuthorizedKeysFile first. Explain the impact and ask for my approval before elevating privileges or writing to the shared Windows administrators file. Preserve existing entries and restrictions. Append only the following line if the key is absent. Check permissions and tell me the username, host address and SSH port. Do not read private keys or edit sshd configuration.'
    ) + '\n' + key;
    case 'unix': return `(set -eu; umask 077; cd "$HOME"; mkdir -p .ssh; chmod 700 .ssh; f=.ssh/authorized_keys; touch "$f"; chmod 600 "$f"; if grep -Fq '${data}' "$f"; then echo 'Key already present'; else [ "$?" = 1 ] && printf '\\n%s\\n' '${key}' >> "$f"; fi)`;
    case 'windows': return [
      `& { $ErrorActionPreference='Stop';`,
      `$id=[Security.Principal.WindowsIdentity]::GetCurrent();`,
      `if ($id.Groups.Value -contains 'S-1-5-32-544') {`,
      `if (-not ([Security.Principal.WindowsPrincipal]::new($id)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run PowerShell as administrator' }`,
      `if ((Read-Host 'Authorize this key for ALL administrators? Type YES') -cne 'YES') { return }`,
      `$f=Join-Path $env:ProgramData 'ssh\\administrators_authorized_keys';`,
      `if (!(Test-Path -LiteralPath $f)) { New-Item -ItemType File -Path $f | Out-Null; icacls $f /inheritance:r /grant '*S-1-5-32-544:F' '*S-1-5-18:F'; if ($LASTEXITCODE) { throw 'Failed to secure authorized keys' } }`,
      `} else { $dir=Join-Path $HOME '.ssh'; [IO.Directory]::CreateDirectory($dir) | Out-Null; $f=Join-Path $dir 'authorized_keys' }`,
      `if (!(Test-Path -LiteralPath $f) -or !([IO.File]::ReadAllText($f).Contains('${data}'))) { [IO.File]::AppendAllText($f, [Environment]::NewLine + '${key}' + [Environment]::NewLine) } }`,
    ].join(' ');
  }
}
