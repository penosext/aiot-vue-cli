/**
 * 负责app.js文件
 */
const path = require('path');
const _ = require('lodash');
const appInfo = require('../libs/appinfo');
const helper = require('../libs/helper');

// 原始app.js后缀
const ORIGIN_APP_JS_SUFFIX = '?from=originapp.js';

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
function generatePagesImports() {
  const isSingle = appInfo.isSingleJsbundle();
  if (!isSingle) {
    return '';
  }
  let strResult = '\nApp.__pages = {};';
  const meta = appInfo.getAppMeta();
  const pages = meta.pages
  for (const p in pages) {
    const page = "_" + _.camelCase(p);  //加前缀,防止页面名称和保留关键字冲突
    strResult += `
import ${page} from './${pages[p]}';
App.__pages['${p}'] = ${page};
    `;
  }
  return strResult;
}

function appPreprocess() {
  const appFileId = appInfo.getAppEntryFile();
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
      const pagesImports = generatePagesImports();
      const packageInfo = appInfo.getAppPackageInfo();
      const resultCode = `
import App from './app.js${ORIGIN_APP_JS_SUFFIX}';
App.meta = ${JSON.stringify(meta, null, 2)};
App.meta.name = '${packageInfo.name}';
App.meta.version = '${packageInfo.version}';
App.meta.isSingleJsBundle = ${packageInfo['single-js-bundle'] === true ? true : false};
$falcon.__AppClazz = App;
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
}` + pagesImports;
      return resultCode;
    }
  };
}

module.exports = appPreprocess;