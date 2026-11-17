/**
 * .vue文件插件
 */
const path = require('path')
const { stringify, parse } = require('querystring');

const pluginUtils = require('@rollup/pluginutils');
const templateCompiler = require('../../cli-libs/index.js')['falcon-template-compiler']
const transpile = require('vue-template-es2015-compiler')
const beautify = require('js-beautify').js_beautify || require('js-beautify')

const helper = require('../libs/helper');
const info = require('../libs/appinfo');

const vueParse = require('../libs/parser');
const genId = require('../libs/gen-id');

const PACKAGE_NAME = 'aiot-vue-cli';

async function _transform(parts, id) {
  let scopeId = 'data-v-' + genId(path.relative(process.cwd(), id));
  const isFunctional = parts.template && parts.template.attrs && parts.template.attrs.functional
  let template = ''
  if (parts.template) {
    template = transformRequireToImport(_template(parts.template, id, isFunctional));
  }
  let styleInfo = _createStyleString(parts.styles, id, scopeId);
  let scriptString = _createScriptString(parts.script, id, scopeId, isFunctional);
  let code = `
${scriptString}
${styleInfo.importString}
${template}
const __file = '${info.pathToRootUnix(id)}';
const _scopeId = '${scopeId}';

const _exports = script;
${isFunctional ? '_exports.functional = true':''}
${parts.template?'_exports.render = render;\n_exports.staticRenderFns = staticRenderFns;\n_exports._compiled = true': ''}
_exports._scopeId = _scopeId;
_exports.themes = ${styleInfo.themesString || '{}'};
_exports.style = ${styleInfo.styleString ? styleInfo.styleString :
  (styleInfo.themesString ? "_exports.themes['_']" : "{}")};
_exports.__file = __file;

export default _exports;
`;
  return code;
}

/**
 * Vue 3 模式：用 @vue/compiler-sfc 编译模板与 <script setup>。
 * 产物以 Options API 形式挂到默认导出上（_exports.render = render），
 * 供设备侧 Vue 3 运行时渲染。
 */
async function _transformVue3(parts, id, options) {
  const sfc = require('@vue/compiler-sfc');
  const scopeId = 'data-v-' + genId(path.relative(process.cwd(), id));
  const hasScoped = (parts.styles || []).some(s => s.scoped);
  const hasScript = !!(parts.script || parts.scriptSetup);

  let template = '';
  if (parts.template) {
    const result = sfc.compileTemplate({
      source: parts.template.content,
      filename: id,
      id: scopeId,
      scoped: hasScoped,
      compilerOptions: { mode: 'module', prefixIdentifiers: true },
    });
    if (result.errors && result.errors.length) {
      result.errors.forEach(e => console.error('[vue3 compileTemplate]', id, e.message || e));
    }
    template = result.code;
  }

  const styleInfo = _createStyleString(parts.styles, id, scopeId);
  const lang = (parts.script && parts.script.lang) || (parts.scriptSetup && parts.scriptSetup.lang) || 'js';
  const scriptString = hasScript
    ? `import script from '${path.basename(id)}?scopeId=${scopeId}&${PACKAGE_NAME}=script.${lang}'`
    : `const script = {};`;

  return `
${scriptString}
${styleInfo.importString}
${template}
const __file = '${info.pathToRootUnix(id)}';
const _scopeId = '${scopeId}';

const _exports = script || {};
${parts.template ? `_exports.render = function (_ctx, _cache) {
  // 设备运行时调用 render 时可能只传 _ctx，而 Vue 3 编译产物会访问 _cache[i]。
  // 这里补一个按实例缓存数组，避免 "cannot read property '0' of undefined"。
  var target = this || _ctx;
  if (!target) {
    return render(_ctx, _cache || []);
  }
  if (!target.__falconV3Cache) {
    try {
      Object.defineProperty(target, '__falconV3Cache', { value: [], enumerable: false, configurable: true });
    } catch (e) {
      target.__falconV3Cache = [];
    }
  }
  return render(_ctx, _cache || target.__falconV3Cache);
};
` : ''}
_exports._scopeId = _scopeId;
_exports.__scopeId = _scopeId;
_exports.__file = __file;
_exports.themes = ${styleInfo.themesString || '{}'};
_exports.style = ${styleInfo.styleString ? styleInfo.styleString :
  (styleInfo.themesString ? "_exports.themes['_']" : "{}")};

export default _exports;
`;
}

function _createStyleString(styles, fileName, scopeId) {
  const appMeta = info.getAppMeta();
  const appMetaOptions = appMeta.options || {}
  const styleOpts = appMetaOptions.style || {}
  const themeKeys = ['_', ].concat(styleOpts.themes || [])

  if (!styles || styles.length === 0) {
    return {
      importString: '',
      styleTarget: '{}'
    }
  }

  let importString = '';
  let styleNames = [];
  styles.forEach((style, index) => {
    importString += `import style_${index} from '${path.basename(fileName)}?scopeId=${scopeId}&${PACKAGE_NAME}=styles.${index}.${style.lang ? style.lang : 'css'}'\n`;
    styleNames.push(`style_${index}`);
  });
  let themesString, styleString
  if ((styleOpts.themes || []).length == 0) {
    themesString = ''
    styleString = `Object.assign({}, ${styleNames.map(item => `${item}['_']`).join(' ,')})`
  } else {
    const joinStr = `Object.assign({}, ${styleNames.map(item => `${item}[cur]`).join(' ,')})`
    themesString = `${JSON.stringify(themeKeys)}.reduce(function(acc, cur) { acc[cur] = ${joinStr}; return acc; }, {})`
    styleString = ''
  }

  return {
    importString,
    themesString,
    styleString,
  }
}

function _createScriptString(script, fileName, scopeId, isFunctional) {
  if (!script) {
    return `const script = {}`;
  }
  // 支持 <script lang="ts">：query 里带出 lang，供 load() 判断是否需要转译
  const lang = (script.attrs && script.attrs.lang) || 'js';
  return `import script from '${path.basename(fileName)}?scopeId=${scopeId}&${PACKAGE_NAME}=script.${lang}'`;
}

/**
 * 把 <script lang="ts"> 的内容转译成 ES Module。
 * 用 transpileModule 做纯语法级转译（不生成类型声明、不做跨文件类型检查），
 * 与 rollup 的打包流程解耦，产物仍是设备可执行的普通 JS。
 */
function transpileTs(code, fileName) {
  const ts = require('typescript');
  const out = ts.transpileModule(code, {
    fileName: /\.(ts|tsx)$/.test(fileName) ? fileName : `${fileName}.ts`,
    compilerOptions: {
      target: ts.ScriptTarget.ES2017,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.NodeJs,
      experimentalDecorators: true,
      jsx: ts.JsxEmit.Preserve,
      isolatedModules: true,
      sourceMap: false,
      inlineSourceMap: false,
      importHelpers: false,
    },
  });
  return out.outputText;
}

function transformRequireToImport(code) {
  const imports = {};
  let strImports = '';
  code = code.replace(/require\(("(?:[^"\\]|\\.)+"|'(?:[^'\\]|\\.)+')\)/g, (_, name) => {
    // let realName = name.replace(/^[\'|\"]/, '').replace(/[\'|\"]$/, '');
    // const imgInfo = image.getImageInfo(realName);
    // let importFrom = name;
    // //线上地址,没有base64,也没有下载到本地的标记,直接使用原来的
    // if (imgInfo.isHttp && !imgInfo.needDownload) {
    //   return `"${realName}"`;
    // }

    if (!(name in imports)) {
      imports[name] = `__$_require_${name
        .replace(/[^a-z0-9]/ig, '_')
        .replace(/_{2,}/g, '_')
        .replace(/^_|_$/g, '')}__`;
      strImports += 'import ' + imports[name] + ' from ' + name + '\n';
    }
    return imports[name];
  });
  // console.log(strImports + code);
  return strImports + code;
}

function _template(template, id, isFunctional) {
  let content = template.content;
  let compiled = templateCompiler.compile(content);
  let $render = compiled['@render'] ? `"@render":${toFunction(compiled['@render'])},` : '';
  function toFunction(code) {
    return 'function ('+(isFunctional?'_h,_vm':'')+'){\n' + beautify(code, { indent_size: 2 }) + '}'
  }
  let code = `
let render = ${toFunction(compiled.render)};
${$render}
let staticRenderFns=[${compiled.staticRenderFns.map(toFunction).join(',')}];
render._withStripped = true;
  `;

  const finalTranspileOptions = {
    transforms: {
      stripWithFunctional: isFunctional
    }
  }
  return transpile(code, finalTranspileOptions);
}

const GET_QUERY = /\.vue(\.[a-z]+?)?\?(.+)$/i;

// rollup 4 在不同环节会混用 / 与 \ 分隔符，缓存 key 必须归一化，
// 否则 load() 查不到 transform() 存下的 SFC 内容。
function normalizeId(id) {
  return String(id).split('?')[0].replace(/\\/g, '/');
}

function parseVueQueryString(id) {
  const match = GET_QUERY.exec(id);
  if (!match) {
    return null;
  }

  const query = parse(match[2]);
  if (PACKAGE_NAME in query) {
    const data = (Array.isArray(query[PACKAGE_NAME])
      ? query[PACKAGE_NAME][0]
      : query[PACKAGE_NAME]);
    const [type, index, lang] = data.split('.');
    return (lang
      ? { type, lang, index: parseInt(index) } // styles.0.css
      : { type, lang: index }); // script.js
  }
}


function VueTemplate(options) {
  options = options || {};
  const isVue3 = options.vue3 === true;
  var filter = pluginUtils.createFilter(['**/*.vue']);
  const COMPILE_CACHE = new Map();
  return {
    name: 'vue',
    resolveId(id, importer) {
      const meta = parseVueQueryString(id);
      if (!meta) {
        //不是一个vue文件
        return;
      }
      let newId = path.resolve(path.dirname(importer), id);
      let parts = COMPILE_CACHE.get(normalizeId(importer));
      if (parts) {
        let src;
        if (meta.type == 'styles') {
          src = parts.styles[meta.index].src;
        } else if (meta.type == 'script') {
          src = parts.src;
        }
        if (src) {
          // console.log('src:', src);
          if (src.startsWith('.')) {
            newId = path.resolve(path.dirname(importer), src);
          } else if (src.startsWith('@')) {
            newId = path.resolve(path.dirname(importer), src.replace('@', path.resolve(info.getAppRoot(), 'src')));
          } else {
            newId = require.resolve(src, {
              paths: [path.dirname(importer)]
            });
          }
        }

        // console.log(`resolveId from:${id} to${newId}`);
        return newId;
      } else {  //永远不会为空
        console.error('error! parts in cache is empty!!!!!!!');
      }
    },
    load(id) {
      const meta = parseVueQueryString(id);
      let importer = id.split('?')[0];
      let parts = COMPILE_CACHE.get(normalizeId(importer));
      if (!meta || !parts) {
        return null;
      }

      let code;
      if (meta.type == 'styles') {
        let style = parts.styles[meta.index];
        if (style.src) {
          let filePath = path.resolve(path.dirname(id), style.src);
          code = helper.getContent(filePath);
        } else {
          code = parts.styles[meta.index].content;
        }
      } else {
        if (parts.__vue3 && parts.scriptSetup) {
          // Vue 3：<script setup>（含与普通 <script> 混用）交给 compileScript 生成组件
          const sfc = require('@vue/compiler-sfc');
          const query = parse(id.split('?')[1] || '');
          const scopeIdForScript = (query.scopeId && query.scopeId[0]) ||
            ('data-v-' + genId(path.relative(process.cwd(), importer)));
          const compiledScript = sfc.compileScript(parts.__descriptor, {
            id: scopeIdForScript,
            inlineTemplate: false,
          });
          code = compiledScript.content;
        } else if (parts.script) {
          if (parts.script.src) {
            let filePath = path.resolve(path.dirname(id), parts.script.src);
            code = helper.getContent(filePath);
          } else {
            code = parts.script.content;
          }
        }

        if (!code) {
          code = `export default {};`;
        }
        // <script lang="ts"> 在这里转译，避免依赖 rollup 插件对虚拟模块 id 的匹配
        if (meta.lang === 'ts' || meta.lang === 'tsx') {
          code = transpileTs(code, importer);
        }
      }
      return transformRequireToImport(code);
    },
    async transform(code, id) {
      if (!filter(id)) {
        return;
      }

      let parts = vueParse(code, id, false, { vue3: isVue3 });
      COMPILE_CACHE.set(normalizeId(id), parts);

      let compiled = isVue3
        ? await _transformVue3(parts, id, options)
        : await _transform(parts, id);
      // console.log('transform:', id, 'compiled:', compiled);
      return compiled;
    }
  };
}

module.exports = VueTemplate;
