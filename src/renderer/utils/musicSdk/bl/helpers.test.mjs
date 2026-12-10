// 运行方式：node src/renderer/utils/musicSdk/bl/helpers.test.mjs
import assert from 'node:assert/strict'
import { parseDuration, cleanTitle, normPic, parseFavId, pickAudioStream, buildQualityTypes } from './helpers.js'

// parseDuration
assert.equal(parseDuration(141), 141)
assert.equal(parseDuration('4:30'), 270)
assert.equal(parseDuration('1:02:03'), 3723)
assert.equal(parseDuration('bad'), 0)
assert.equal(parseDuration(null), 0)

// cleanTitle
assert.equal(cleanTitle('<em class="keyword">晴天</em> - 周杰伦'), '晴天 - 周杰伦')
assert.equal(cleanTitle('Tom &amp; Jerry'), 'Tom & Jerry')
assert.equal(cleanTitle(null), '')

// normPic
assert.equal(normPic('//i0.hdslb.com/bfs/archive/a.jpg'), 'https://i0.hdslb.com/bfs/archive/a.jpg')
assert.equal(normPic('http://i2.hdslb.com/bfs/archive/a.jpg'), 'https://i2.hdslb.com/bfs/archive/a.jpg')
assert.equal(normPic(null), null)

// parseFavId
assert.equal(parseFavId('https://space.bilibili.com/2948946/favlist?fid=80156146&ftype=create'), '80156146')
assert.equal(parseFavId('80156146'), '80156146')
assert.equal(parseFavId('ml80156146'), '80156146')
assert.equal(parseFavId('https://example.com/nothing'), null)

// pickAudioStream
const dash = {
  audio: [
    { id: 30216, baseUrl: 'https://cdn/64k.m4s', bandwidth: 43962 },
    { id: 30232, baseUrl: 'https://cdn/128k.m4s', bandwidth: 102931 },
    { id: 30280, baseUrl: 'https://cdn/192k.m4s', bandwidth: 203786 },
  ],
}
assert.equal(pickAudioStream(dash, '128k').url, 'https://cdn/128k.m4s')
assert.equal(pickAudioStream(dash, '320k').url, 'https://cdn/192k.m4s')
// 只有低档时兜底取最低可用档而非失败
assert.equal(pickAudioStream({ audio: [dash.audio[0]] }, '320k').url, 'https://cdn/64k.m4s')
assert.equal(pickAudioStream(null, '128k'), null)

// buildQualityTypes（注入 sizeFormate 模拟）
const fakeFormat = (bytes) => `${(bytes / 1024).toFixed(2)} KB`
const { types, _types } = buildQualityTypes(270, fakeFormat)
assert.equal(types.length, 2)
assert.equal(types[0].type, '128k')
assert.ok(_types['128k'].size.endsWith('KB'))
assert.equal(types[1].size, fakeFormat(Math.round(270 * 40 * 1024)))

console.log('bl/helpers.test.mjs: all passed')
