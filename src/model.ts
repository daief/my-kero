import { tr } from './language';
import type { Host } from './host';
import type { Pane, Project, Session } from './connection';

export interface Entry { session: Session; pane: Pane; title: string; dir: string; status: string; unread: boolean }
export interface Summary extends Project { key: string; entries: Entry[]; count: number; running: number }

export function hostLabel(host: Host) {
  return host.alias || host.address;
}

export function hostTarget(host: Host) {
  return `${host.address}:${host.port}`;
}

export function trustKey(host: Host) {
  return `kero.trust:${host.address}:${host.port}`;
}

// 与桌面端 CleanTitle 一致：去掉 agent 写在标题前的状态字符（盲文转圈、星形、圆点、箭头）。
const titleGlyphs = /^[\s\u2800-\u28FF\u2700-\u27BF\u25A0-\u25FF\u2600-\u26FF·•*✦✧⏺⏵>»]+/;

export function cleanTitle(title: string) {
  return title.replace(titleGlyphs, '').trim();
}

export function sessionTitle(session: Session) {
  return cleanTitle(session.name || session.title || session.id);
}

export function sessionStatus(status = '') {
  return ({ working: tr('运行中', 'Running'), waiting: tr('等待输入', 'Waiting for input'), error: tr('出错', 'Error'), exited: tr('已退出', 'Exited'), idle: tr('空闲', 'Idle') } as Record<string, string>)[status] || tr('空闲', 'Idle');
}

export function terminalEntries(sessions: Session[]): Entry[] {
  return sessions.flatMap(session => {
    const panes: Pane[] = session.panes?.length ? session.panes.filter(pane => !pane.url) : [{ id: session.id }];
    return panes.map(pane => ({ session, pane, title: pane.title ? cleanTitle(pane.title) : sessionTitle(session),
      dir: pane.dir || session.dir || '', status: pane.status || session.status || 'idle',
      unread: !!pane.unread }));
  });
}

function groups(projects: Project[], sessions: Session[]) {
  const list = projects.map(project => ({ ...project, sessions: [] as Session[] }));
  const byID = new Map(list.map(group => [group.id, group]));
  const ungrouped = { id: '', name: tr('未分组', 'Ungrouped'), dir: '', sessions: [] as Session[], ungrouped: true };
  for (const session of sessions) ((session.project ? byID.get(session.project) : undefined) || ungrouped).sessions.push(session);
  return { list, ungrouped };
}

export function projectSummaries(projects: Project[], sessions: Session[]): Summary[] {
  const { list, ungrouped } = groups(projects, sessions);
  return [...list, ungrouped]
    .filter(group => !('ungrouped' in group) || group.sessions.length)
    .map(group => {
      const entries = terminalEntries(group.sessions);
      return { id: group.id, name: group.name, dir: group.dir, key: group.id,
        entries, count: entries.length, running: entries.filter(entry => entry.status === 'working').length };
    });
}

export function projectName(projects: Project[], key: string) {
  return projects.find(project => project.id === key)?.name || tr('未分组', 'Ungrouped');
}

export function projectDir(projects: Project[], key: string) {
  return projects.find(project => project.id === key)?.dir || '';
}
