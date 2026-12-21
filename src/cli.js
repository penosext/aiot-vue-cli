#!/usr/bin/env node

const { program } = require('commander');
const pkgJson = require('../package.json');
const color = require('./libs/color');
const AppInfo = require('./libs/appinfo');

const actionCreate = require('./cli-actions/create');
const actionSimulator = require('./cli-actions/simulator');
const deviceBuild = require('./cli-actions/build');
const actionPlugin = require('./cli-actions/plugin');
const upload = require('./cli-actions/upload.js');
const adb = require('./cli-actions/adb.js');

// 预览链路已移除，按需加载以给出友好提示
const webPreview = (...args) => require('./cli-actions/web').webPreview(...args);
const webBuild = (...args) => require('./cli-actions/web').webBuild(...args);

let globalResult;

/**
 * 是否需要初始化应用目录。
 * create 不需要；upload 带 -n/--noPath 时也不需要（直接给安装路径）。
 */
function shouldInitApp(cmdName, actionCommand) {
  if (cmdName === 'create' || cmdName === 'c') {
    return false;
  }
  if (cmdName === 'plugin' || cmdName === 'pl') {
    // plugin init 用于创建插件模板，不应要求当前目录已经是小程序工程
    return !(actionCommand.args && actionCommand.args[0] === 'init');
  }
  if (cmdName === 'upload' || cmdName === 'u') {
    return !actionCommand.opts().noPath;
  }
  return true;
}

program
  .version(pkgJson.version)
  .option('-d, --dir <type>', '打包工程所在目录', './')
  .option('-s, --silent', '静默无提示', false)
  .hook('preAction', async (thisCommand, actionCommand) => {
    const cmdName = actionCommand.name();
    const opts = thisCommand.opts();
    console.info(`cli版本: ${pkgJson.name}@${pkgJson.version}`);
    console.info(`正在执行 ${cmdName}`);
    if (shouldInitApp(cmdName, actionCommand)) {
      if (!(await AppInfo.init(opts.dir))) {
        return;
      }
    }
  });

//创建小程序命令
for (const command of ['create', 'c']) {
  program
    .command(command)
    .arguments('[name]', '小程序名称')
    .description('创建小程序')
    .action(async (...args) => (globalResult = await actionCreate(...args)));
}

for (const name of ['simulator', 's']) {
  program
    .command(name)
    .description('模拟器预览小程序')
    .option('--simpath <simulator>', '模拟器路径', '')
    .option('-p, --page <page>', '预览页面', '')
    .action(async (...args) => (globalResult = await actionSimulator(...args)));
}

for (const name of ['preview', 'p']) {
  program
    .command(name)
    .description('浏览器预览应用（已移除）')
    .action(async (...args) => (globalResult = await webPreview(...args)));
}

for (const name of ['build-web', 'w']) {
  program
    .command(name)
    .description('构建 web（已移除）')
    .action(async (...args) => (globalResult = await webBuild(...args)));
}

for (const name of ['upload', 'u']) {
  program
    .command(name)
    .description('上传小程序')
    .option('-h, --host <ip>', '主机IP', '127.0.0.1')
    .option('--port <port>', '端口号', '5556')
    .option('-p, --page <page>', '启动页面', 'index')
    .option('-n, --noPath', '是否传入安装路径', false)
    .argument('[path]', '安装路径')
    .action(async (...args) => (globalResult = await upload(...args)));
}

for (const name of ['adb', 'a']) {
  program
    .command(name)
    .description('adb命令')
    .option('-p, --page <page>', '启动页面', 'index')
    .argument('[path]', '安装路径')
    .action(async (...args) => (globalResult = await adb(...args)));
}

for (const name of ['build', 'b']) {
  program
    .command(name, { isDefault: true })
    .description('构建应用')
    .option('-c, --compress', '是否压缩脚本', false)
    .option('-q, --qjsc', '是否使用qjsc预编译', false)
    .option('-p, --pack', '是否打包', false)
    .option('-m, --mock', '是否模拟 JSAPI', false)
    .option('-t, --ts', '启用 TypeScript 源码（默认仅支持 JS）', false)
    .option('--vue3', '启用 Vue 3 SFC 编译（默认 Vue 2）', false)
    .option('--obfuscate', '混淆页面入口名（产物文件名不变）', false)
    .option('-e, --env <var...>', '加入环境变量')
    .action(async (...args) => (globalResult = await deviceBuild(...args)));
}

for (const name of ['plugin', 'pl']) {
  program
    .command(name)
    .description('单独编译插件入口并生成补丁安装包')
    .argument('[action]', 'init 创建插件模板；省略则编译插件')
    .argument('[dir]', 'plugin init 的目标目录（默认当前目录）')
    .option('-c, --compress', '是否压缩脚本', false)
    .option('-t, --ts', '启用 TypeScript 源码', false)
    .option('--vue3', '启用 Vue 3 SFC 编译（默认 Vue 2）', false)
    .option('-e, --env <var...>', '加入环境变量')
    .option('-o, --out <dir>', '输出目录（默认 dist）', '')
    .action(async (...args) => (globalResult = await actionPlugin(...args)));
}

program.showHelpAfterError();

process.on('uncaughtException', (err) => {
  console.error(color.red(err && err.stack ? err.stack : String(err)));
  process.exitCode = -1;
});

(async function () {
  try {
    await program.parseAsync(process.argv);
    if (typeof globalResult === 'number') {
      process.exit(globalResult);
    }
  } catch (e) {
    console.error(e);
    process.exit(-1);
  }
})();
