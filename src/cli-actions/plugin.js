#!/usr/bin/env node
/**
 * 单独编译插件入口文件，并生成补丁安装包（.patch.zip）。
 * 插件工程只需要：plugin.json + src/entry.vue/entry.js + 图标；
 * src/app.js、src/app.json 仅用于满足 aiot-vue-cli 的 AppInfo 初始化（占位）。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const rollup = require('rollup');
const compressing = require('compressing');

const getConfig = require('../libs/rollup.config');
const info = require('../libs/appinfo');
const share = require('../libs/share');
const log = require('../libs/log');
const qjsCompile = require(path.resolve(__dirname, '../../cli-libs/index.js'))['aiot-qjsc-tool/libs/qjsc'].compileJs;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function validateId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new Error(`plugin.json: id 非法: ${JSON.stringify(id)}（只允许 [a-zA-Z0-9_-]）`);
  }
}

function validateVersion(version) {
  if (typeof version !== 'string' || !/^[0-9A-Za-z._+-]+$/.test(version)) {
    throw new Error(`plugin.json: version 非法: ${JSON.stringify(version)}`);
  }
}

function normalizeEntry(entry) {
  if (!entry) entry = 'entry.js';
  if (typeof entry !== 'string') throw new Error('plugin.json: entry 必须是字符串');
  let name = entry.replace(/\\/g, '/');
  if (!name.endsWith('.js')) name += '.js';
  const base = name.slice(0, -3);
  if (!/^[a-zA-Z0-9_-]+$/.test(base)) {
    throw new Error(`plugin.json: entry 非法: ${entry}（只允许文件名，不允许目录/路径穿越）`);
  }
  return { entry: name, base };
}

function resolveEntrySource(root, base, source) {
  const candidates = [];
  if (source) {
    if (typeof source !== 'string') throw new Error('plugin.json: source 必须是字符串');
    const p = path.resolve(root, source);
    if (!p.startsWith(path.resolve(root) + path.sep)) {
      throw new Error(`plugin.json: source 必须位于插件工程内: ${source}`);
    }
    candidates.push(p);
  }
  for (const ext of ['vue', 'js', 'ts', 'tsx']) {
    candidates.push(path.resolve(root, 'src', `${base}.${ext}`));
  }
  const found = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
  if (!found) {
    throw new Error(`找不到入口源文件：请提供 src/${base}.vue 或 src/${base}.js（也可以写 plugin.json.source）`);
  }
  return found;
}

function resolveIcon(root, icon) {
  if (!icon) return null;
  if (typeof icon !== 'string') throw new Error('plugin.json: icon 必须是字符串');
  const rel = icon.replace(/\\/g, '/').replace(/^\.?\//, '');
  if (!rel || path.isAbsolute(rel) || rel.split('/').includes('..')) {
    throw new Error(`plugin.json: icon 路径非法: ${icon}`);
  }
  const candidates = [
    path.resolve(root, 'src', rel),
    path.resolve(root, 'src', 'assets', rel),
    path.resolve(root, rel),
  ];
  const found = candidates.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
  if (!found) {
    throw new Error(`找不到图标文件: ${icon}（可放在 src/assets/${icon}）`);
  }
  return { src: found, rel: rel.split('/').join('/') };
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function copyFile(src, dest) {
  ensureDir(path.dirname(dest));
  fs.copyFileSync(src, dest);
}

/**
 * 生成插件模板。`aiot-cli plugin init [dir]`：
 * 目标目录不存在或为空时创建；不覆盖已有文件。
 */
function initPlugin(targetArg) {
  const target = targetArg
    ? path.resolve(process.cwd(), String(targetArg))
    : process.cwd();
  if (fs.existsSync(target)) {
    if (fs.statSync(target).isDirectory()) {
      if (fs.readdirSync(target).length > 0) {
        throw new Error(`目标目录已存在且非空: ${target}（可运行 aiot-cli plugin init <目录>）`);
      }
    } else {
      throw new Error(`目标路径不是目录: ${target}`);
    }
  } else {
    fs.mkdirSync(target, { recursive: true });
  }

  let id = String(path.basename(target) || 'my-plugin')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!/^[A-Za-z0-9_-]+$/.test(id)) id = 'my-plugin';

  const packageJson = {
    name: id,
    version: '1.0.0',
    private: true,
    scripts: {
      build: 'aiot-cli plugin --ts',
      package: 'aiot-cli plugin --ts -c',
    },
    devDependencies: {
      '@rollup/plugin-typescript': '^12.1.3',
      '@vue/compiler-sfc': '^3.5.17',
      typescript: '^5.8.3',
      vue: '^3.5.17',
    },
  };
  const pluginJson = {
    id,
    name: id,
    description: '插件模板',
    author: '',
    icon: 'icon.png',
    version: '1.0.0',
    entry: 'entry.js',
    quickjs: { version: '20200705', bigNum: false },
  };
  const files = {
    'package.json': JSON.stringify(packageJson, null, 2) + '\n',
    'plugin.json': JSON.stringify(pluginJson, null, 2) + '\n',
    'src/app.js': "// 占位文件：仅供 aiot-cli 的 AppInfo 初始化使用（不会进入补丁包）\nexport default class Stub {}\n",
    'src/app.json': JSON.stringify({ pages: { index: 'entry.vue' } }, null, 2) + '\n',
    'src/entry.vue': `<template>
  <div class="plugin-page">
    <text class="plugin-title">{{ message }}</text>
  </div>
</template>

<script>
import entry from './entry';
export default entry;
</script>

<style lang="less" scoped>
@import url('./entry.less');
</style>
`,
    'src/entry.ts': `export default {
  name: 'PluginEntry',
  data(): { message: string } {
    return { message: 'Hello plugin' };
  },
};
`,
    'src/entry.less': `.plugin-page {
  position: absolute;
  left: 0;
  top: 0;
  width: 100%;
  height: 100%;
  background-color: #0b0d10;
}

.plugin-title {
  padding: 16px;
  font-size: 32px;
  color: #ffffff;
}
`,
    'README.md': `# ${id}

插件工程模板。

- 逻辑与样式和 .vue 模板分开存放：\`src/entry.vue\` / \`src/entry.ts\` / \`src/entry.less\`
- 构建（需先确保 \`aiot-cli\` 在 PATH 中）：

\`\`\`bash
pnpm install
pnpm run build
pnpm run package
\`\`\`
`,
  };

  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(target, rel);
    ensureDir(path.dirname(full));
    fs.writeFileSync(full, content, 'utf8');
  }
  const iconSource = path.resolve(__dirname, '../../assets/plugin-icon.png');
  if (fs.existsSync(iconSource)) {
    copyFile(iconSource, path.join(target, 'src/assets/icon.png'));
  }

  log.success('插件模板已创建:', target);
  console.log('下一步: cd 到插件目录后执行 aiot-cli plugin --ts（或 pnpm run build / pnpm run package）');
  console.log('构建命令: aiot-cli plugin --ts');
  console.log('打包命令: aiot-cli plugin --ts -c');
  return 0;
}

/**
 * 编译插件入口并生成补丁包。
 * @param {Object} opts 命令行参数（compress/env/ts/vue3/out）
 */
async function buildPlugin(opts) {
  const root = info.getAppRoot();
  const pluginFile = path.join(root, 'plugin.json');
  if (!fs.existsSync(pluginFile)) {
    throw new Error(`找不到插件元数据: ${pluginFile}`);
  }

  const plugin = readJson(pluginFile);
  validateId(plugin.id);
  validateVersion(plugin.version);
  if (typeof plugin.name !== 'string' || !plugin.name.trim()) {
    throw new Error('plugin.json: name 必填');
  }
  const { entry, base } = normalizeEntry(plugin.entry);
  const sourcePath = resolveEntrySource(root, base, plugin.source);
  const icon = resolveIcon(root, plugin.icon);

  const quickjs = Object.assign({ version: '20200705', bigNum: false }, plugin.quickjs || {});
  const tempDir = path.join(root, '.falcon_plugin');
  const outRoot = path.resolve(root, opts.out || 'dist');
  const distDir = path.join(outRoot, plugin.id);
  const zipPath = path.join(outRoot, `${plugin.id}-${plugin.version}.patch.zip`);

  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.rmSync(zipPath, { force: true });
  ensureDir(tempDir);
  ensureDir(distDir);

  log.success('编译插件入口:', sourcePath);
  const { input, output } = await getConfig({
    minify: !!opts.compress,
    mock: false,
    ts: !!opts.ts,
    vue3: !!opts.vue3,
    env: opts.env,
  });
  // 只编译插件入口，不生成 app.js / 页面入口
  input.input = { [base]: sourcePath };
  output.dir = tempDir;
  delete output.manualChunks;
  output.inlineDynamicImports = true;

  const bundle = await rollup.rollup(input);
  await bundle.write(output);

  const jsFile = path.join(tempDir, `${base}.js`);
  if (!fs.existsSync(jsFile)) {
    throw new Error(`构建失败，未生成入口文件: ${jsFile}`);
  }
  const binFile = path.join(tempDir, `${base}.js.bin`);

  // 先保存 JS 版本（供检查，不打进补丁包）
  const distJs = path.join(distDir, `${base}.js`);
  copyFile(jsFile, distJs);

  const compiled = await qjsCompile(jsFile, binFile, {
    version: quickjs.version,
    bigNum: !!quickjs.bigNum,
    module: true,
    internal: share.internalModules || [],
  });
  if (!compiled || !fs.existsSync(binFile)) {
    throw new Error(`qjsc 编译失败: ${jsFile}`);
  }

  copyFile(binFile, path.join(distDir, `${base}.js.bin`));
  if (icon) copyFile(icon.src, path.join(distDir, icon.rel));

  // 生成包内元数据：只登记真正进入补丁包的文件（JS 版本不打包）
  const files = {};
  const addFile = (rel) => {
    const full = path.join(distDir, rel);
    if (!fs.existsSync(full)) throw new Error(`补丁包缺少文件: ${rel}`);
    files[rel] = {
      size: fs.statSync(full).size,
      sha256: sha256(full),
    };
  };
  addFile(`${base}.js.bin`);
  if (icon) addFile(icon.rel);

  const manifest = Object.assign({}, plugin, {
    formatVersion: 1,
    entry,
    quickjs: { version: quickjs.version, bigNum: !!quickjs.bigNum },
    createdAt: new Date().toISOString(),
    files,
  });
  // 不要把源工程里用于构建的 source 字段带进安装包
  delete manifest.source;
  fs.writeFileSync(path.join(distDir, 'plugin.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  // 补丁包里只放运行时文件（plugin.json + .js.bin + 图标），不放 JS 源码。
  const packageDir = path.join(tempDir, 'patch');
  fs.rmSync(packageDir, { recursive: true, force: true });
  ensureDir(packageDir);
  copyFile(path.join(distDir, 'plugin.json'), path.join(packageDir, 'plugin.json'));
  copyFile(path.join(distDir, `${base}.js.bin`), path.join(packageDir, `${base}.js.bin`));
  if (icon) copyFile(path.join(distDir, icon.rel), path.join(packageDir, icon.rel));
  await compressing.zip.compressDir(packageDir, zipPath, { ignoreBase: true });
  fs.rmSync(tempDir, { recursive: true, force: true });

  log.success('插件目录:', distDir);
  log.success('JS 版本:', distJs);
  log.success('补丁包:', zipPath);
  return 0;
}

module.exports = async function (action, dir, options) {
  if (action === 'init') {
    return initPlugin(dir);
  }
  if (action) {
    throw new Error(`未知的 plugin 子命令: ${action}（可用: init）`);
  }
  const opts = options && typeof options.opts === 'function' ? options.opts() : (options || {});
  return buildPlugin(opts);
};
