// Generate fixtures with Node's built-in JSON implementation. No files,
// clipboard contents, application data or network access are involved.
import assert from 'node:assert/strict';

function reference(input, indent = 2) {
  try {
    const value = JSON.parse(input);
    return {
      input, indent, ok: true,
      compact: JSON.stringify(value),
      pretty: JSON.stringify(value, null, indent),
    };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return {input, indent, ok: false};
  }
}

const values = [
  null, true, false, 0, -175, 1e-7, Number.MAX_SAFE_INTEGER, 1.25,
  '', '引号 " 与反斜线 \\', '换行\n\t回车\r\u0000', '👩🏽‍💻 e\u0301',
  [], {}, [null, ['中文', [true, false]]], {'': '空键', '键\n名': '"\\'},
];
// Vary field count, argument types, nesting and escaped content independently.
for (let i = 0; i < 144; i++) {
  const args = Array.from({length: i % 9}, (_, j) => values[(i + j * 3) % 16]);
  const record = {
    id: i, 城市: ['杭州', '北京', 'São Paulo', 'Zürich'][i % 4],
    ['字段\t' + i]: args, enabled: i % 3 === 0,
    nested: [{price: (i - 80) / 8, tags: [args.slice(0, 2)]}],
    encoded: JSON.stringify({args, path: '目录\\中文\n文件' + i}),
  };
  if (i % 2) record.extra = null;
  values.push(i % 3 === 0 ? [i, record] : record);
}
const valid = values.map((value, i) => {
  const source = JSON.stringify(value, null, [0, 1, '\t', 4][i % 4]);
  return reference(' \n' + source + '\r\n', i % 2 ? 2 : 4);
});

const invalid = [
  '', ' ', '[', '{', ']', '}', '[1,]', '{"a":1,}',
  '[1 2]', '{"a" 2}', '{x:1}', "{'x':1}", '{"x":}', '{"a":1 "b":2}', '[,]', '[[]',
  '01', '-01', '.5', '1.', '+1', '1e', 'NaN', 'Infinity',
  'undefined', 'true false', 'null//x', '/*x*/{}', '"未结束', '"\\x41"', '"\\u12"', '"\n"',
].map(input => reference(input));
assert.equal(valid.length, 160);
assert.equal(invalid.length, 32);
assert(valid.every(c => c.ok));
assert(invalid.every(c => !c.ok));

// The Rust test supplies the expected Trio behavior separately.
const differences = [
  '9007199254740993', '-0', '1.00E+09', '{"a":1,"\\u0061":2}',
  '{"5":"z","2":"a"}', '"\\u4e2d\\u6587"', '\uFEFF{"ok":true}', '"\\ud800"',
].map(input => reference(input));
process.stdout.write(JSON.stringify({engine: process.version, valid, invalid, differences}));
