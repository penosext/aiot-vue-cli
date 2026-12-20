/**
 * 负责app.js文件
 */
const path = require('path');
const _ = require('lodash');
const crypto = require('crypto');
const appInfo = require('../libs/appinfo');
const helper = require('../libs/helper');

// 原始app.js后缀
const ORIGIN_APP_JS_SUFFIX = '?from=originapp.js';

/**
 * 生成页面混淆名与文件名映射。
 * 页面逻辑名改成 p_<hash>，但产物文件名仍使用 app.json 的原始页面 key，
 * 因此 index.js.bin 等入口文件名保持不变。
 */
function createPageAliasMap(pages, buildSalt) {
  const pageAlias = {};
  const pageFile = {};
  const used = new Set();
  for (const page of Object.keys(pages || {})) {
    // index 是框架默认启动页，保留原名；只混淆其它页面入口名。
    if (page === 'index') {
      pageAlias[page] = page;
      pageFile[page] = page;
      continue;
    }
    const hash = crypto.createHash('md5').update(`${buildSalt || ''}:${page}`).digest('hex');
    let alias = 'p_' + hash.slice(0, 10);
    let salt = 0;
    while (used.has(alias)) {
      salt += 1;
      alias = 'p_' + hash.slice(0, 8) + salt;
    }
    used.add(alias);
    pageAlias[page] = alias;
    pageFile[alias] = page;
  }
  return { pageAlias, pageFile };
}

/**
 * TypeScript 入口（app.ts）的原始内容需要先转译，
 * 否则注入的 `?from=originapp.js` 虚拟模块会把 TS 语法直接交给 rollup 解析而报错。
 */
function transpileIfTs(content, fileId) {
  if (!/\.tsx?$/.test(fileId)) {
    return content;
  }
  const ts = require('typescript');
  return ts.transpileModule(content, {
    fileName: fileId,
    compilerOptions: {
      target: ts.ScriptTarget.ES2017,
      module: ts.ModuleKind.ESNext,
      isolatedModules: true,
      importHelpers: false,
    },
  }).outputText;
}
/**
 * 生成页面的import
 */
function generatePagesImports(pageAlias) {
  const isSingle = appInfo.isSingleJsbundle();
  if (!isSingle) {
    return '';
  }
  let strResult = '\nApp.__pages = {};';
  const meta = appInfo.getAppMeta();
  const pages = meta.pages
  for (const p in pages) {
    const pageKey = pageAlias ? (pageAlias[p] || p) : p;
    const page = "_" + _.camelCase(pageKey);  //加前缀,防止页面名称和保留关键字冲突
    strResult += `
import ${page} from './${pages[p]}';
App.__pages['${pageKey}'] = ${page};
    `;
  }
  return strResult;
}

function appPreprocess(opts = {}) {
  const appFileId = appInfo.getAppEntryFile();
  // 每次构建生成新的盐：同一页面的混淆名每次打包都会变化（仅当显式开启 obfuscate）。
  const buildSalt = opts.obfuscatePages ? crypto.randomBytes(6).toString('hex') : '';
  return {
    name: 'app',
    // 把 `./app.js?from=originapp.js`（或其 .ts 变体）稳定解析到真实入口文件，
    // 否则 TS 工程里 app.js 不存在会导致解析失败、被当成 external 留在产物里。
    resolveId(source) {
      if (source.endsWith(ORIGIN_APP_JS_SUFFIX)) {
        return appFileId + ORIGIN_APP_JS_SUFFIX;
      }
    },
    async load(id) {
      if (id.endsWith(ORIGIN_APP_JS_SUFFIX)) {
        return transpileIfTs(helper.getContent(appFileId), appFileId);
      }
    },
    async transform(code, id) {
      if (id !== appFileId) {
        return;
      }
      const meta = appInfo.getAppMeta();
      const packageInfo = appInfo.getAppPackageInfo();
      const obfuscatePages = !!(opts.obfuscatePages && meta.pages && Object.keys(meta.pages).length > 0);

      let pageAlias = null;
      let pageFile = null;
      let appMeta = meta;
      if (obfuscatePages) {
        const maps = createPageAliasMap(meta.pages, buildSalt);
        pageAlias = maps.pageAlias;
        pageFile = maps.pageFile;
        appMeta = Object.assign({}, meta, {
          pages: Object.keys(meta.pages).reduce((acc, page) => {
            acc[pageAlias[page]] = meta.pages[page];
            return acc;
          }, {}),
        });
      }

      const pagesImports = generatePagesImports(pageAlias);
      const aliasCode = pageAlias ? `
const __pageAlias = ${JSON.stringify(pageAlias)};
const __pageFile = ${JSON.stringify(pageFile)};
` : '';

      const loadModuleCode = pageAlias ? `
$falcon.__loadModuleDefault = async function (fileName) {
  if(App.__pages && App.__pages[fileName]){
    return App.__pages[fileName];
  } else {
    try{
      // 只接受混淆后的页面名：原页面名（如 index）不再作为兼容别名放行
      const file = __pageFile[fileName];
      if (!file) {
        throw new Error('unknown page: ' + fileName);
      }
      const pagePath = './' + file + '.js';
      let mod = await import(pagePath);
      return mod.default;
    } catch(e){
      console.log(e.message, e.stack);
    }
  }
};` : `
$falcon.__loadModuleDefault = async function (fileName) {
  if(App.__pages && App.__pages[fileName]){
    return App.__pages[fileName];
  } else {
    try{
      const pagePath = './' + fileName + '.js';
      let mod = await import(pagePath);
      return mod.default;
    } catch(e){
      console.log(e.message, e.stack);
    }
  }
};`;

      const navCode = pageAlias ? `
try{
  if ($falcon && typeof $falcon.navTo === 'function' && !$falcon.__pageAliasNavWrapped) {
    const __navTo = $falcon.navTo.bind($falcon);
    $falcon.navTo = function (target) {
      const args = Array.prototype.slice.call(arguments);
      if (typeof target === 'string' && target.indexOf('://') === -1 && __pageAlias[target]) {
        args[0] = __pageAlias[target];
      }
      return __navTo.apply($falcon, args);
    };
    $falcon.__pageAliasNavWrapped = true;
  }
}catch(e){ console.warn('page alias navTo wrap skipped:', e.message); }

try{
  if ($falcon && typeof $falcon.closePageByName === 'function' && !$falcon.__pageAliasCloseWrapped) {
    const __closePageByName = $falcon.closePageByName.bind($falcon);
    $falcon.closePageByName = function (pageName) {
      const mapped = (typeof pageName === 'string' && __pageAlias[pageName]) ? __pageAlias[pageName] : pageName;
      return __closePageByName(mapped);
    };
    $falcon.__pageAliasCloseWrapped = true;
  }
}catch(e){ console.warn('page alias closePageByName wrap skipped:', e.message); }
` : '';

      const resultCode = `
import App from './app.js${ORIGIN_APP_JS_SUFFIX}';
${aliasCode}App.meta = ${JSON.stringify(appMeta, null, 2)};
App.meta.name = '${packageInfo.name}';
App.meta.version = '${packageInfo.version}';
App.meta.isSingleJsBundle = ${packageInfo['single-js-bundle'] === true ? true : false};
$falcon.__AppClazz = App;
${loadModuleCode}${pagesImports}${navCode}`;
      return resultCode;
    }
  };
}

module.exports = appPreprocess;
