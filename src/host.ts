export interface Host {
  id: string;
  alias: string;
  address: string;
  port: string;
  windows: boolean;
  binary: string;
  auto: boolean;
}

export function emptyHost(): Host {
  return { id: '', alias: '', address: '', port: '22', windows: false, binary: '', auto: false };
}

export function validateHost(host: Host): string {
  if (!/^[^\s@\x00]+@[^\s@/\x00]+$/.test(host.address.trim())) return '地址格式：用户名@主机';
  if (!/^\d+$/.test(host.port) || Number(host.port) < 1 || Number(host.port) > 65535) return '端口应为 1–65535';
  if (/[\x00\r\n]/.test(host.binary)) return 'Kero 路径包含无效字符';
  return '';
}

export function parseHosts(raw: string | null): Host[] {
  if (raw === null) return [];
  const hosts: unknown = JSON.parse(raw);
  if (!Array.isArray(hosts) || hosts.some(host =>
    !host || typeof host !== 'object' ||
    ['id', 'alias', 'address', 'port', 'binary'].some(key => typeof host[key] !== 'string') ||
    typeof host.windows !== 'boolean' || typeof host.auto !== 'boolean' || !host.id || validateHost(host)
  )) throw new Error('主机配置损坏，已保留原始数据');
  if (new Set(hosts.map(host => host.id)).size !== hosts.length) throw new Error('主机 ID 重复，已保留原始数据');
  return hosts;
}
