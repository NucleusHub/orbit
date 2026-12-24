import test from 'node:test'; import assert from 'node:assert/strict'
const { render, parseCsv } = await import('./textView.js')
const { textExtension, previewUrl } = await import('./fileType.js')
test('html never comes through', () => {
  for (const ext of ['cs','html','nope','md','svelte','bat']) { const h = render('<script>alert(1)</script><img src=x onerror=a()>', ext).html; assert.ok(!/<script|<img/.test(h), ext + h) }
  assert.ok(!/href="javascript/.test(render('[a](javascript:alert(1))','md').html))
  assert.match(render('[a](https://x.y)','md').html, /target="_blank"/)
  assert.match(render('```js\nconst a=1\n```','md').html, /hljs-keyword/)
  assert.match(render('class A {}','cs').html, /hljs/)
})
test('csv', () => {
  assert.deepEqual(parseCsv('a;b\r\n"x;1";"q""q"\r\n').rows, [['a','b'],['x;1','q"q']])
  assert.deepEqual(parseCsv('a,b\n1,\n').rows, [['a','b'],['1','']])
  assert.deepEqual(parseCsv('one').rows, [['one']]); assert.deepEqual(parseCsv('').rows, [])
  assert.equal(parseCsv('a\n'.repeat(2000)).rows.length, 1000)
})
test('names', () => {
  for (const n of ['a.CS','.gitignore','Dockerfile','x.d.ts','README']) assert.ok(textExtension(n), n)
  for (const n of ['a.exe','zip','x.png','']) assert.equal(textExtension(n), null)
  assert.equal(previewUrl({url:'/api/orbit/files/1/raw?t=raw'}), '/api/orbit/files/1/preview?t=raw')
  assert.equal(previewUrl({url:'/api/orbit/drives/raw1/raw?path=%2Fraw%3F'}), '/api/orbit/drives/raw1/preview?path=%2Fraw%3F')
})
