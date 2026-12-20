/**
 * rollup打包配置生成
 */
const fs = require('fs')
const path = require('path');

const { nodeResolve } = require('@rollup/plugin-node-resolve');
const alias = require('../rollup-plugins/alias');
const replace = require('@rollup/plugin-replace');
const commonjs = require('@rollup/plugin-commonjs');
// @rollup/plugin-terser 1.x 的 CJS 入口导出的是函数本身（default），
// 不再提供旧版本里的命名导出 terser；两种情况都兼容。
const terserModule = require('@rollup/plugin-terser');
const terser = terserModule.terser || terserModule.default || terserModule;
const pluginJson = require('@rollup/plugin-json');
const pluginVirtual = require('@rollup/plugin-virtual')

const info = require('./appinfo');

const pluginVue = require('../rollup-plugins/falcon-vue');
const styleJson = require('../rollup-plugins/style-json');
const assetPlugin = require('../rollup-plugins/asset')
const pluginImage = require('../rollup-plugins/image');
const pluginApp = require('../rollup-plugins/app');
const pluginFalconModule = require('../rollup-plugins/falcon-module');
// const pluginVue = require('../rollup-plugins/vue');
// const pluginVue = require('rollup-plugin-vue');
const {getThemeImportSource, getMockApi} = require('./common.js')

/**
 * 剥离 defineComponent 调用（借鉴 langningchen/miniapp 的做法）。
 * 设备运行时是 Vue 2，没有 Vue 3 的 defineComponent；但 defineComponent 只是
 * 返回原对象的标识函数，去掉调用后 `defineComponent({...})` → `({...})` 语义不变，
 * 且 `import { defineComponent } from 'vue'` 变成未使用，会被 rollup 摇掉，
 * 于是产物不再依赖 vue，可被 qjsc 编译、可被设备执行。
 */
function stripDefineComponent() {
  return {
    name: 'strip-define-component',
    transform(code, id) {
      if (typeof code !== 'string') {
        return null;
      }
      // 只处理应用源码：vue 运行时自身包含 `function defineComponent(...)` 声明，
      // 一旦被替换成 `function (` 就是语法错误。
      if (id && id.includes('node_modules')) {
        return null;
      }
      if (!/\bdefineComponent\s*\(/.test(code) || /\bfunction\s+defineComponent\s*\(/.test(code)) {
        return null;
      }
      return { code: code.replace(/\bdefineComponent\s*\(/g, '('), map: null };
    },
  };
}

/**
 * 无扩展名解析：支持 `import x from './index'` / `import x from '@/utils/format'`
 * 这类写法落到 .ts/.tsx/.js 上（node-resolve 不认 .ts）。
 */
function resolveTsExtensions() {
  const candidates = ['.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js'];
  return {
    name: 'resolve-ts-extensions',
    resolveId(source, importer) {
      if (!importer) {
        return null;
      }
      if (path.extname(source)) {
        return null;
      }
      let base;
      if (source.startsWith('@/')) {
        base = path.resolve(info.getAppSourceDir(), source.slice(2));
      } else if (source.startsWith('.')) {
        base = path.resolve(path.dirname(importer.split('?')[0]), source);
      } else {
        return null;
      }
      for (const ext of candidates) {
        const candidate = base + ext;
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
      return null;
    },
  };
}

function getManualChunks(inputs) {
  return function (id, manualChunks) {
    //暂时不用处理
  }
}

/**
 * TypeScript 支持（仅在 --ts 时启用，保证默认 JS 工程零影响）
 * 使用内联 compilerOptions，避免要求工程必须提供 tsconfig.json。
 */
function createTypeScriptPlugin() {
  const typescript = require('@rollup/plugin-typescript');
  return typescript({
    tsconfig: false,
    tslib: require.resolve('tslib'),
    include: [path.resolve(info.getAppSourceDir(), '**/*.ts').replace(/\\/g, '/')],
    exclude: ['node_modules/**'],
    compilerOptions: {
      target: 'es2017',
      module: 'esnext',
      moduleResolution: 'node',
      lib: ['es2017', 'dom'],
      types: [],
      experimentalDecorators: true,
      allowJs: false,
      isolatedModules: true,
      skipLibCheck: true,
      declaration: false,
      declarationMap: false,
      sourceMap: false,
      inlineSourceMap: false,
      importHelpers: false,
      noEmitOnError: false,
    },
  });
}

/**
 * 判断工程里是否真的存在 .ts/.tsx 源码。
 * 纯 JS 工程即使误加 --ts 也不挂载插件（否则 @rollup/plugin-typescript 会报 TS18003 无输入）。
 */
function hasTypeScriptSources() {
  const srcDir = info.getAppSourceDir();
  const stack = [srcDir];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
        stack.push(full);
      } else if (/\.tsx?$/.test(ent.name) && !/\.d\.ts$/.test(ent.name)) {
        return true;
      }
    }
  }
  return false;
}

function generateCommonConfig(appMetaOptions, options) {
  let styleOpts = appMetaOptions.style || {}
  let mockSources = {}
  if (options.mock === true) {
    mockSources = getMockApi()
    for (let key of Object.keys(mockSources)) {
      mockSources[key] = fs.readFileSync(mockSources[key], 'utf8')
    }
  }
  const customAlias = []
  if (appMetaOptions.alias) {
    for (let key of Object.keys(appMetaOptions.alias)) {
      customAlias.push({find: key, replacement: path.resolve(info.getAppRoot(), appMetaOptions.alias[key])})
    }
  }
  const replaceValues = {}
  if (options.env) {
    for (const item of options.env) {
      const slist = item.split('=')
      if (slist.length === 1) {
        replaceValues[slist[0].trim()] = 'true'
      } else if (slist.length > 1) {
        replaceValues[slist[0].trim()] = JSON.stringify(slist[1].trim())
      }
    }
  }
  // Vue 3 模式下 vue 必须打进产物：qjsc 在编译期解析 import，
  // 若 vue 保持 external，产物里的 `import ... from 'vue'` 会导致
  // "could not load module filename 'vue'" 而编译失败。
  const isVue3 = !!(options && options.vue3);
  if (isVue3) {
    const appRoot = info.getAppRoot();
    let vueEntry;
    try {
      vueEntry = require.resolve('vue', { paths: [appRoot] });
    } catch (e) {
      throw new Error(
        `--vue3 需要在应用工程中安装 Vue 3 运行时：\n` +
        `  cd ${appRoot}\n  npm i vue@3\n` +
        `（Vue 3 会被打包进产物，设备端无需再提供）`
      );
    }
    // @rollup/plugin-node-resolve 15+ 对 vue 的 exports 映射解析不稳定，
    // 这里直接把 'vue' 精确映射到 ESM bundler 入口（避免落到 CJS 入口再 require 内部包）。
    const vuePkgDir = path.dirname(require.resolve('vue/package.json', { paths: [appRoot] }));
    const vueEsmBundler = path.join(vuePkgDir, 'dist', 'vue.runtime.esm-bundler.js');
    customAlias.push({
      find: /^vue$/,
      replacement: fs.existsSync(vueEsmBundler) ? vueEsmBundler : vueEntry,
    });

    // vue 的运行时分散在 @vue/* 子包里，它们的 exports 条件解析同样依赖环境，
    // 这里逐个精确映射到 esm-bundler 构建，保证全部被打进产物。
    for (const dep of [
      '@vue/runtime-dom', '@vue/runtime-core', '@vue/reactivity',
      '@vue/shared', '@vue/compiler-dom', '@vue/compiler-core',
    ]) {
      try {
        const depDir = path.dirname(require.resolve(`${dep}/package.json`, { paths: [appRoot] }));
        const esmFile = path.join(depDir, 'dist', `${dep.split('/').pop()}.esm-bundler.js`);
        if (fs.existsSync(esmFile)) {
          customAlias.push({ find: new RegExp(`^${dep.replace('/', '\\/')}$`), replacement: esmFile });
        }
      } catch (e) {
        // 该子包不存在就跳过
      }
    }
    // Vue 3 运行时依赖 process.env.NODE_ENV
    replaceValues['process.env.NODE_ENV'] = JSON.stringify('production');
  }
  // app.json 的 options.external：声明由设备运行时提供的原生模块（如自研 libjsapi_xxx.so）
  const appExternals = Array.isArray(appMetaOptions.external) ? appMetaOptions.external : [];
  const externals = (isVue3 ? ['falcon-vue-render'] : ['vue', 'falcon-vue-render']).concat(appExternals);

  const input = {
    external: externals,
    treeshake: {
      preset: 'smallest',
    },
    plugins: [
      pluginVirtual({
        ...getThemeImportSource(styleOpts),
        ...mockSources,
      }),
      nodeResolve({
        // Vue 3 的包用 exports 映射。若带 "node" 条件，会命中 CJS 入口
        // （runtime-dom/index.js），其内部 require 无法被打包；这里只保留
        // import/module，让它解析到 *esm-bundler.js。
        exportConditions: ['import', 'module', 'default'],
        mainFields: ['module', 'jsnext:main', 'jsnext', 'main'],
      }),
      resolveTsExtensions(),
      commonjs(),
      // --ts 且确实存在 .ts 源码时才挂载，默认 JS 工程（含误加 --ts）不受影响
      ...(options && options.ts && hasTypeScriptSources() ? [createTypeScriptPlugin()] : []),
      stripDefineComponent(),
      pluginApp({ obfuscatePages: !!(options && options.obfuscate) }),
      pluginImage(),
      assetPlugin(),
      styleJson(appMetaOptions, info.getAppRoot()),
      pluginJson(),
      pluginVue({  //{ template: { optimizeSSR: false }, needMap: false, css: true }
        vue3: !!(options && options.vue3),
        ts: !!(options && options.ts),
      }),
      alias([
          { find: '@', replacement: path.resolve(info.getAppRoot(), 'src') },
          ...customAlias,
      ]),
      replace({
        values: replaceValues,
        preventAssignment: true,
      }),

      pluginFalconModule() //把模块的插件放在最后,上面无法解析的import内容交给模块解析插件
    ]
  }

  const output = {
    format: 'es',
    dir: info.getFalconBuildDir(),
    exports: 'auto',
    assetFileNames: "assets/[name][extname]"
  }

  // Vue 3 会把 vue 运行时拆成公共块。设备侧的模块命名习惯是
  // `<name>-<hash>.js`（如 globalManager-3d6cf71e.js），而 rollup 默认会生成
  // `runtime-core.esm-bundler-14c0f373.js` 这种带多个点的名字，设备加载器解析易失败。
  // 这里统一成 chunk-<hash>.js。
  if (isVue3) {
    output.chunkFileNames = 'chunk-[hash].js';
  }

  return { input, output }
}

module.exports = async function getConfig(options) {
  const appMeta = info.getAppMeta();
  const appMetaOptions = appMeta.options || {}

  const { input, output } = generateCommonConfig(appMetaOptions, options);

  input.input = info.getInputs();

  // --ts：若存在 src/app.ts，则用其替换固定的 src/app.js 入口
  // 注意：输入 key 仍为 app，产物文件名保持 app.js（设备按此名加载）
  if (options && options.ts) {
    const tsEntry = path.resolve(info.getAppSourceDir(), 'app.ts');
    if (fs.existsSync(tsEntry)) {
      input.input.app = tsEntry;
    }
  }

  output.manualChunks = getManualChunks(input.input);

  if (options.minify) {
    input.plugins.push(terser());
  }

  return {
    input,
    output
  };
};

module.exports.generateCommonConfig = generateCommonConfig;
