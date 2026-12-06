const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..')
const vendor = join(root, 'web/vendor')
for (const name of ['cloudbase-licenses.txt', 'sheetjs-license.txt']) {
  const text = readFileSync(join(vendor, name), 'utf8')
  assert.match(text, /Apache License|Apache-2\.0/i, name)
}
const legal = readFileSync(join(vendor, 'cloudbase.full.js.LEGAL.txt'), 'utf8')
assert.ok(legal.trim().length > 0, 'CloudBase bundle has its legal comments')
const notice = readFileSync(join(root, 'web/third-party-notices.md'), 'utf8')
for (const name of ['cloudbase-licenses.txt', 'cloudbase.full.js.LEGAL.txt', 'sheetjs-license.txt']) {
  assert.ok(notice.includes(name), 'Published notice references ' + name)
}
const template = readFileSync(join(vendor, '题库导入模板.xlsx'))
assert.deepEqual(template, readFileSync(join(root, 'templates/题库导入模板.xlsx')))

const XLSX = require(join(vendor, 'xlsx.full.min.js'))
const book = XLSX.read(template)
const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 })
assert.deepEqual(rows, [
  ['题目', '选项A', '选项B', '选项C', '选项D', '正确答案'],
  ['【示例】正方形有几条边？', '三条', '四条', '五条', '六条', 'B'],
])
console.log('Prepared web dependencies carry their notices and the template matches the single-example source.')
