// TODO: use weex-tempalte-compiler
const compiler = require('../../cli-libs/index.js')['vue-template-compiler']
const { LRUCache } = require('lru-cache')
var cache = new LRUCache({ max: 100 })
var hash = require('hash-sum')
var SourceMapGenerator = require('source-map').SourceMapGenerator

var splitRE = /\r?\n/g
var emptyRE = /^(?:\/\/)?\s*$/

/**
 * Vue 3 描述符 → Vue 2 形状的适配。
 * 保留原始 descriptor（__descriptor），供 <script setup> 调用 compileScript。
 */
function fromVue3Descriptor (descriptor, filename) {
  var sfc = require('@vue/compiler-sfc')
  var parsed = { __vue3: true, __descriptor: descriptor, __filename: filename }
  var script = descriptor.script || null
  var scriptSetup = descriptor.scriptSetup || null

  if (script) {
    parsed.script = {
      content: script.content,
      attrs: script.attrs || {},
      lang: script.lang || (script.attrs && script.attrs.lang) || 'js',
      src: script.src || null,
      loc: script.loc
    }
  } else if (scriptSetup) {
    // 只有 <script setup> 时，脚本模块由 compileScript 生成
    parsed.script = {
      content: '',
      attrs: Object.assign({ setup: true }, scriptSetup.attrs || {}),
      lang: scriptSetup.lang || (scriptSetup.attrs && scriptSetup.attrs.lang) || 'js',
      src: null,
      loc: scriptSetup.loc,
      __scriptSetup: true
    }
  }
  parsed.scriptSetup = scriptSetup

  parsed.template = descriptor.template
    ? {
        content: descriptor.template.content,
        attrs: descriptor.template.attrs || {},
        lang: descriptor.template.lang || 'html',
        src: descriptor.template.src || null,
        loc: descriptor.template.loc
      }
    : null

  parsed.styles = (descriptor.styles || []).map(function (style) {
    return {
      content: style.content,
      attrs: style.attrs || {},
      lang: style.lang || (style.attrs && style.attrs.lang) || 'css',
      src: style.src || null,
      scoped: !!style.scoped,
      loc: style.loc
    }
  })

  parsed.customBlocks = descriptor.customBlocks || []
  return parsed
}

module.exports = function (content, filename, needMap, options) {
  var vue3 = !!(options && options.vue3)
  var cacheKey = hash(filename + content + (vue3 ? '|vue3' : '|vue2'))
  // source-map cache busting for hot-reloadded modules
  var filenameWithHash = filename + '?' + cacheKey
  var output = cache.get(cacheKey)
  if (output) return output
  if (vue3) {
    var sfc = require('@vue/compiler-sfc')
    var result = sfc.parse(content, { filename: filename })
    if (result.errors && result.errors.length) {
      result.errors.forEach(function (e) {
        console.error('[vue3 parse]', filename, e.message || e)
      })
    }
    output = fromVue3Descriptor(result.descriptor, filename)
    cache.set(cacheKey, output)
    return output
  }
  // TODO: support to use "global" in <style>
  output = compiler.parseComponent(content, { pad: true })
  if (needMap) {
    if (output.script && !output.script.src) {
      output.script.map = generateSourceMap(
        filenameWithHash,
        content,
        output.script.content
      )
    }
    if (output.styles) {
      output.styles.forEach(style => {
        if (!style.src) {
          style.map = generateSourceMap(
            filenameWithHash,
            content,
            style.content
          )
        }
      })
    }
  }
  cache.set(cacheKey, output)
  return output
}

function generateSourceMap (filename, source, generated) {
  var map = new SourceMapGenerator()
  map.setSourceContent(filename, source)
  generated.split(splitRE).forEach((line, index) => {
    if (!emptyRE.test(line)) {
      map.addMapping({
        source: filename,
        original: {
          line: index + 1,
          column: 0
        },
        generated: {
          line: index + 1,
          column: 0
        }
      })
    }
  })
  return map.toJSON()
}
