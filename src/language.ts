import { locale, signal } from 'nsh';
import { setLocale } from 'nsh/i18n';

export type Language = 'system' | 'zh' | 'en';
export const language = signal<Language>('system');

export function applyLanguage(value: Language) {
  setLocale(value === 'system' ? null : value);
  language.set(value);
}

export function tr(zh: string, en: string) {
  return /^zh(?:-|$)/i.test(locale()) ? zh : en;
}

// 本地校验和 Rust 后端返回中文错误，未知的服务端消息保留原文。
const errors: Record<string, string> = {
  '地址格式：用户名@主机': 'Enter an address in the form user@host.',
  '端口应为 1–65535': 'Port must be between 1 and 65535.',
  '主机配置损坏，已保留原始数据': 'Host settings are damaged. The original data was preserved.',
  '主机 ID 重复，已保留原始数据': 'Duplicate host IDs. The original data was preserved.',
  '本机密钥文件超过大小限制': 'The local key file is too large.',
  '本机密钥文件损坏': 'The local key file is damaged.',
  '不支持带口令的私钥': 'Passphrase-protected keys are not supported.',
  '不支持的 Kero 压缩格式': 'Unsupported Kero compression format.',
  '服务器未返回 Kero mux 握手': 'The host did not complete the Kero mux handshake.',
  '服务器未返回有效图片路径': 'The host did not return a valid image path.',
  '服务器主机密钥已变化，上传已阻止': 'The host key has changed. Upload blocked.',
  '连接生命周期无效': 'Invalid connection generation.',
  '连接已切换': 'Connection changed.',
  '连接已取消': 'Connection canceled.',
  '密钥目录无效': 'Invalid key directory.',
  '请求超时': 'Request timed out.',
  '请先断开连接再更换密钥': 'Disconnect before replacing your key.',
  '请先连接终端再添加图片': 'Connect to a terminal before adding images.',
  '请先生成或导入 SSH 私钥': 'Generate or import an SSH key first.',
  '尚未连接主机': 'Not connected to a host.',
  '私钥内容超过大小限制': 'The private key is too large.',
  '图片分块超过大小限制': 'Image chunk too large.',
  '图片分块无效': 'Invalid image chunk.',
  '图片名称或大小无效，单张上限 32 MiB': 'Invalid image name or size. Maximum size is 32 MiB per image.',
  '图片内容不完整或格式无效': 'Incomplete image or invalid format.',
  '图片上传已取消': 'Image upload canceled.',
  '图片上传已取消或终端已切换': 'Image upload canceled or terminal changed.',
  '未知的 Kero 方法': 'Unknown Kero method.',
  '未知的密钥操作': 'Unknown key operation.',
  '未知的原生请求': 'Unknown native request.',
  '未知的终端操作': 'Unknown terminal operation.',
  '无法识别 SSH 远程 Shell': 'Could not identify the remote SSH shell.',
  '无效的终端尺寸': 'Invalid terminal size.',
  '无效的终端主题': 'Invalid terminal theme.',
  '应用私有目录不可用': 'App storage is unavailable.',
  '与 Kero 的连接已断开': 'Disconnected from Kero.',
  '正在上传图片': 'Uploading images…',
  '终端请求无效': 'Invalid terminal request.',
  '终端已断开': 'Terminal disconnected.',
  '终端已切换，图片路径未插入': 'Terminal changed. Image path was not inserted.',
  '终端已切换': 'Terminal changed.',
  '主机标识无效': 'Invalid host ID.',
  'Android 私有目录无效': 'Invalid Android app directory.',
  'Kero 路径包含无效字符': 'The Kero path contains invalid characters.',
  'Kero 通道已断开': 'Kero channel disconnected.',
  'Kero 消息超过大小限制': 'Kero message too large.',
  'Kero 协议版本不兼容': 'Incompatible Kero protocol version.',
  'Kero 终端帧超过大小限制': 'Kero terminal frame too large.',
  'Kero mux 协议不兼容': 'Incompatible Kero mux protocol.',
  'SSH 密钥认证失败': 'SSH key authentication failed.',
  'SSH 私钥不存在': 'SSH private key not found.',
  'SSH 用户名或端口无效': 'Invalid SSH username or port.',
  'SSH 主机无效': 'Invalid SSH host.',
};

export function errorText(message: string) {
  const detail = message.replace(/^Error: /, '');
  const english = Object.hasOwn(errors, detail) ? errors[detail] : detail.replace(/^请求字段 (\w+) 无效$/, 'Invalid request field: $1');
  return tr(message, english === detail ? message : english);
}
