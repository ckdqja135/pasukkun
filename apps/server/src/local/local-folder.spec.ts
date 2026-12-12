import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalFolderError, readProjectFolder, resolveProjectFolder, versionFileValue } from './local-folder.js';

describe('versionFileValue', () => {
  it('reads only exact versions from the first meaningful line', () => {
    expect(versionFileValue('24.24.0\n')).toBe('24.24.0');
    expect(versionFileValue('# 운영 서버\nv22.24.0\n')).toBe('22.24.0');
    expect(versionFileValue('24\n')).toBeNull();
    expect(versionFileValue('lts/*\n')).toBeNull();
    expect(versionFileValue('24.24.0-rc.1\n')).toBeNull();
    expect(versionFileValue('')).toBeNull();
  });
});

describe('project folder', () => {
  let base: string;
  let root: string;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'pasukkun-local-'));
    root = join(base, 'projects');
    mkdirSync(join(root, 'app'), { recursive: true });
    mkdirSync(join(base, 'outside'));
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const rejects = async (input: string) => {
    const error = await resolveProjectFolder(root, input).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LocalFolderError);
  };

  it('accepts folders inside the root only', async () => {
    await expect(resolveProjectFolder(root, join(root, 'app'))).resolves.toMatch(/projects[/\\]app$/);
    await rejects('projects/app');
    await rejects(root);
    await rejects(join(base, 'outside'));
    await rejects(join(root, '..', 'outside'));
    await rejects(join(root, 'missing'));
    writeFileSync(join(root, 'file.txt'), 'x');
    await rejects(join(root, 'file.txt'));
  });

  it('does not follow a symlinked folder or file out of the root', async () => {
    symlinkSync(join(base, 'outside'), join(root, 'link'));
    await rejects(join(root, 'link'));
    // 폴더 안의 lockfile 이 바깥 파일을 가리키는 링크면 읽지 않는다
    writeFileSync(join(base, 'outside', 'package-lock.json'), '{"secret":true}');
    symlinkSync(join(base, 'outside', 'package-lock.json'), join(root, 'app', 'package-lock.json'));
    const files = await readProjectFolder(join(root, 'app'), 1024 * 1024);
    expect(files.lockfile).toBeNull();
  });

  it('reads the lockfile, package.json and the first exact Node.js version', async () => {
    const app = join(root, 'app');
    writeFileSync(join(app, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    writeFileSync(join(app, 'package.json'), '{"name":"app"}');
    writeFileSync(join(app, '.nvmrc'), 'lts/*\n');
    writeFileSync(join(app, '.node-version'), '24.24.0\n');
    const files = await readProjectFolder(app, 1024 * 1024);
    expect(files.lockfile?.name).toBe('pnpm-lock.yaml');
    expect(files.packageJson).toBe('{"name":"app"}');
    // .nvmrc 가 정확한 버전이 아니면 다음 파일을 본다
    expect(files.node).toEqual({ version: '24.24.0', file: '.node-version' });

    writeFileSync(join(app, '.nvmrc'), '22.24.0\n');
    expect((await readProjectFolder(app, 1024 * 1024)).node).toEqual({ version: '22.24.0', file: '.nvmrc' });
  });

  it('refuses an oversized lockfile', async () => {
    writeFileSync(join(root, 'app', 'package-lock.json'), 'x'.repeat(2048));
    await expect(readProjectFolder(join(root, 'app'), 1024)).rejects.toBeInstanceOf(LocalFolderError);
  });
});
