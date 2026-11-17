/**
 * 极简终端颜色工具。
 *
 * 替代 chalk：chalk 5+ 只提供 ESM 入口，CJS 的 CLI 无法 require。
 * 这里只实现项目实际用到的几种颜色，API 与 chalk 对应方法一致。
 */
const CODES = {
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  blue: [34, 39],
  magenta: [35, 39],
  cyan: [36, 39],
  gray: [90, 39],
  yellowBright: [93, 39],
  greenBright: [92, 39],
  bold: [1, 22],
};

// 非 TTY 或设置了 NO_COLOR 时退化为纯文本
const enabled = process.env.NO_COLOR === undefined && process.env.TERM !== 'dumb';

const color = {};

for (const [name, [open, close]] of Object.entries(CODES)) {
  color[name] = (text) => (enabled ? `\u001b[${open}m${text}\u001b[${close}m` : String(text));
}

module.exports = color;
