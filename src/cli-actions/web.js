/**
 * 浏览器预览 / 构建 web 端点。
 *
 * 原实现依赖 webpack 3 + webpack-dev-server 2，其底层 spdy/http-deceiver 调用了
 * Node.js 已移除的 process.binding('http_parser')，在 Node 17+ 无法启动。
 *
 * 该能力已从本 CLI 移除（与上游 langningchen/miniapp 的做法一致）：
 * 真机验证请使用 `aiot-cli build -q -p` 产出 .amr 后装机，比浏览器预览更接近真实环境。
 */
const NODE_HINT =
  '浏览器预览已移除：原链路依赖 webpack3/webpack-dev-server2，无法在现代 Node 上运行。\n' +
  '请使用 `aiot-cli build -q -p` 打包后安装到设备验证。';

function removed() {
  const e = new Error(NODE_HINT);
  throw e;
}

module.exports.webPreview = async function () {
  removed();
};

module.exports.webBuild = async function () {
  removed();
};
