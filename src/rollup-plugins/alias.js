/**
 * 极简 alias 插件。
 *
 * 替代 @rollup/plugin-alias：该包自 v6 起只提供 ESM 入口，CJS 的 CLI 无法 require。
 * 这里只实现本项目用到的两个语义：
 *   - 字符串 find：精确匹配，或匹配 `find + '/'` 前缀
 *   - 正则 find：直接 replace
 */
function alias(entries) {
  const list = entries || [];
  return {
    name: 'alias',
    resolveId(source) {
      for (const entry of list) {
        const { find } = entry;
        const replacement = entry.replacement;
        if (typeof find === 'string') {
          if (source === find) {
            return replacement;
          }
          if (source.startsWith(find + '/')) {
            return replacement + source.slice(find.length);
          }
        } else if (find instanceof RegExp) {
          if (find.test(source)) {
            return source.replace(find, replacement);
          }
        }
      }
      return null;
    },
  };
}

module.exports = alias;
