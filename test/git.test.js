'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { parseGitStatus, gitStatus } = require('../lib/common');

test('tolker git status --porcelain=v2 --branch', () => {
  assert.deepStrictEqual(parseGitStatus([
    '# branch.oid abc', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 a b server.js', '? ny.txt', '! ignorert.log', '',
  ].join('\n')), { branch: 'main', upstream: true, ahead: 2, behind: 1, dirty: 2 });
  assert.deepStrictEqual(parseGitStatus('# branch.oid abc\n# branch.head (detached)\n'), { branch: '(detached)', upstream: false, ahead: 0, behind: 0, dirty: 0 });
});

test('git-status for et ekte repo, undefined utenfor', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ab-git-'));
  assert.strictEqual(gitStatus(dir), undefined);
  assert.strictEqual(gitStatus(undefined), undefined);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
  assert.deepStrictEqual(gitStatus(dir), { branch: 'main', upstream: false, ahead: 0, behind: 0, dirty: 1 });
});
