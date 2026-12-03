import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { listDirScript, listLocalDir, parseListDir } from '../../src/main/file-tree';
import { cssRefs, htmlRefs, inlineAssets } from '../../src/main/html-assets';
import { parseNotebook } from '../../src/renderer/components/FilePreview';

function folder(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'amw-tree-')));
  execFileSync('git', ['init', '-q'], { cwd: dir });
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'a10.md'), '');
  writeFileSync(join(dir, 'a2.md'), '');
  writeFileSync(join(dir, '.env.example'), '');
  writeFileSync(join(dir, 'build.log'), '');
  writeFileSync(join(dir, 'with space.txt'), '');
  writeFileSync(join(dir, '.gitignore'), 'node_modules\n*.log\n');
  return dir;
}

const expected = [
  { name: 'node_modules', dir: true, ignored: true },
  { name: 'src', dir: true },
  { name: 'a2.md', dir: false },
  { name: 'a10.md', dir: false },
  { name: 'build.log', dir: false, ignored: true },
  { name: 'with space.txt', dir: false },
  { name: '.env.example', dir: false },
  { name: '.gitignore', dir: false },
];

describe.runIf(process.platform !== 'win32')('the agent’s folder as a tree', () => {
  it('lists one level, folders first, natural order, git-ignored entries flagged (here and through the host script)', async () => {
    const dir = folder();
    expect(await listLocalDir(dir)).toEqual(expected);
    expect(parseListDir(execFileSync('/bin/sh', ['-c', listDirScript(dir)], { encoding: 'utf8' }))).toEqual(expected);
    expect(parseListDir(execFileSync('/bin/sh', ['-c', listDirScript(join(dir, 'missing'))], { encoding: 'utf8' }))).toBeNull();
    expect(await listLocalDir(join(dir, 'missing'))).toBeNull();
  });
});

describe('an HTML page’s own files', () => {
  it('finds relative stylesheets, scripts and images below the page’s folder only', () => {
    const html = '<link rel="stylesheet" href="css/site.css?v=2"><link rel="icon" href="x.ico"><script src="app.js"></script><script src="https://cdn/x.js"></script><img src="img/a.png"><img src="../secret.png"><img src="/abs.png"><img src="data:image/png;base64,AA">';
    expect(htmlRefs(html, '/p/site/index.html')).toEqual(['/p/site/css/site.css', '/p/site/app.js', '/p/site/img/a.png']);
    expect(cssRefs('a{background:url(../img/b.png)} b{background:url("https://x/y.png")}', '/p/site/css/site.css', '/p/site')).toEqual(['/p/site/img/b.png']);
  });

  it('puts them inside the page; anything it could not read stays as it was', async () => {
    const files = new Map<string, Buffer>([
      ['/p/site/css/site.css', Buffer.from('body{background:url(../img/b.png)}')],
      ['/p/site/app.js', Buffer.from('console.log("</script>")')],
      ['/p/site/img/a.png', Buffer.from([1, 2, 3])],
      ['/p/site/img/b.png', Buffer.from([4])],
    ]);
    const read = async (want: string[]) => new Map(want.filter((f) => files.has(f)).map((f) => [f, files.get(f)!]));
    const out = await inlineAssets('<link rel="stylesheet" href="css/site.css"><script src="app.js"></script><img src="img/a.png"><img src="img/missing.png">', '/p/site/index.html', read);
    expect(out).toContain('<style data-from="site.css">');
    expect(out).toContain('url("data:image/png;base64,BA==")');
    expect(out).toContain('console.log("<\\/script>")');
    expect(out).toContain('src="data:image/png;base64,AQID"');
    expect(out).toContain('src="img/missing.png"');
  });
});

describe('notebooks', () => {
  it('reads cells and what their outputs show', () => {
    const nb = JSON.stringify({
      metadata: { language_info: { name: 'python' } },
      cells: [
        { cell_type: 'markdown', source: ['# Title\n', 'text'] },
        { cell_type: 'code', execution_count: 3, source: 'print(1)', outputs: [{ output_type: 'stream', text: ['1\n'] }, { output_type: 'display_data', data: { 'image/png': 'iVBOR\nw0K', 'text/plain': '<Figure>' } }] },
        { cell_type: 'code', execution_count: 4, source: '1/0', outputs: [{ output_type: 'error', ename: 'ZeroDivisionError', evalue: 'division by zero' }] },
      ],
    });
    expect(parseNotebook(nb)).toEqual({
      lang: 'python',
      cells: [
        { kind: 'markdown', source: '# Title\ntext', count: undefined, outputs: [] },
        { kind: 'code', source: 'print(1)', count: 3, outputs: [{ text: '1\n' }, { image: 'data:image/png;base64,iVBORw0K' }] },
        { kind: 'code', source: '1/0', count: 4, outputs: [{ error: 'ZeroDivisionError: division by zero' }] },
      ],
    });
    expect(parseNotebook('{"not":"a notebook"}')).toBeNull();
    expect(parseNotebook('nope')).toBeNull();
  });
});
