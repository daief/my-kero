import { terminalTheme } from './terminal-theme';

// shortcut: NSH f81b965 lacks mouse modes and OSC colors; remove when its Terminal implements them.
export class TerminalProtocol {
  private state: 'text' | 'escape' | 'csi' | 'osc' | 'string' = 'text';
  private sequence = '';
  private escaped = false;
  private tracking = new Set<number>();
  private sgrMouse = false;

  get mouseEnabled() { return this.tracking.size > 0; }

  constructor(private reply: (data: string) => void, private frame: () => number[] = terminalTheme) {}

  feed(data: string) {
    for (const ch of data) {
      if (this.state === 'text') {
        if (ch === '\x1b') this.state = 'escape';
        continue;
      }
      if (this.state === 'escape') {
        this.sequence = '';
        this.escaped = false;
        if (ch === '[') this.state = 'csi';
        else if (ch === ']') this.state = 'osc';
        else if ('P_X^'.includes(ch)) this.state = 'string';
        else {
          if (ch === 'c') { this.tracking.clear(); this.sgrMouse = false; }
          this.state = ch === '\x1b' ? 'escape' : 'text';
        }
        continue;
      }
      if (this.state === 'csi') {
        if (ch >= '@' && ch <= '~') {
          if ((ch === 'h' || ch === 'l') && /^\?\d+(;\d+)*$/.test(this.sequence)) {
            for (const mode of this.sequence.slice(1).split(';').map(Number)) {
              if ([9, 1000, 1002, 1003].includes(mode)) {
                if (ch === 'h') this.tracking.add(mode); else this.tracking.delete(mode);
              }
              if (mode === 1006) this.sgrMouse = ch === 'h';
            }
          }
          this.state = 'text';
        } else if (ch === '\x1b') this.state = 'escape';
        else if (ch === '\x18' || ch === '\x1a') this.state = 'text';
        else if (this.sequence.length < 256) this.sequence += ch;
        else this.state = 'text';
        continue;
      }
      if ((this.escaped && ch === '\\') || (this.state === 'osc' && ch === '\x07')) {
        if (this.state === 'osc') this.colorQuery(this.sequence);
        this.state = 'text';
        continue;
      }
      if (this.state === 'osc' && this.sequence.length < 4096) this.sequence += ch;
      this.escaped = ch === '\x1b';
    }
  }

  private colorQuery(sequence: string) {
    const query = /^(10|11|12);\?\x1b?$/.exec(sequence);
    if (!query) return;
    const offset = (Number(query[1]) - 10) * 4;
    const rgb = this.frame().slice(offset, offset + 3).map(value => value.toString(16).padStart(2, '0').repeat(2)).join('/');
    this.reply(`\x1b]${query[1]};rgb:${rgb}\x1b\\`);
  }

  wheel(up: boolean, col: number, row: number) {
    if (!this.mouseEnabled) return '';
    const button = up ? 64 : 65;
    col = Math.max(1, Math.floor(col));
    row = Math.max(1, Math.floor(row));
    return this.sgrMouse ? `\x1b[<${button};${col};${row}M`
      : '\x1b[M' + String.fromCharCode(button + 32, Math.min(223, col) + 32, Math.min(223, row) + 32);
  }
}
