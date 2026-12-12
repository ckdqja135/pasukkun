import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { LOCKFILE_NAMES } from '../domain/lockfile.js';

/** 사용자에게 그대로 보여 줄 수 있는 폴더 확인 오류 */
export class LocalFolderError extends Error {}

const SMALL_FILE_MAX_BYTES = 2 * 1024 * 1024;
/** Node.js 버전을 읽는 파일. 앞에 있는 파일을 먼저 본다. */
export const NODE_VERSION_FILES = ['.nvmrc', '.node-version'] as const;
const EXACT_VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

export interface ProjectFolderFiles {
  lockfile: { name: string; content: string } | null;
  packageJson: string | null;
  node: { version: string; file: (typeof NODE_VERSION_FILES)[number] } | null;
}

/** 폴더가 최상위 폴더 안에 있는지 심볼릭 링크를 풀어서 확인하고, 실제 경로를 준다. */
export async function resolveProjectFolder(root: string, input: string): Promise<string> {
  const value = input.trim();
  if (!isAbsolute(value)) throw new LocalFolderError('폴더는 / 로 시작하는 전체 경로로 입력하세요.');
  const realRoot = await realpath(root).catch(() => {
    throw new LocalFolderError(`LOCAL_PROJECTS_ROOT 폴더를 찾을 수 없습니다: ${root}`);
  });
  const real = await realpath(value).catch(() => {
    throw new LocalFolderError(`폴더를 찾을 수 없습니다: ${value}`);
  });
  if (!real.startsWith(realRoot + sep)) throw new LocalFolderError(`${root} 안의 폴더만 연결할 수 있습니다.`);
  if (!(await stat(real)).isDirectory()) throw new LocalFolderError(`폴더가 아닙니다: ${value}`);
  return real;
}

/** 폴더 바로 아래의 일반 파일만 읽는다. 없거나 심볼릭 링크·폴더면 null. */
async function readFolderFile(dir: string, name: string, maxBytes: number): Promise<string | null> {
  const file = join(dir, name);
  const info = await lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  });
  if (!info?.isFile()) return null;
  if (info.size > maxBytes) throw new LocalFolderError(`${name} 이 너무 큽니다 (최대 ${Math.floor(maxBytes / 1024 / 1024)}MB).`);
  return readFile(file, 'utf8');
}

/** .nvmrc, .node-version: 첫 줄이 정확한 버전(24.24.0, v24.24.0)일 때만 */
export function versionFileValue(text: string): string | null {
  const line = text
    .split(/\r?\n/)
    .map((row) => row.trim())
    .find((row) => row !== '' && !row.startsWith('#'));
  const version = line?.replace(/^v/, '');
  return version && EXACT_VERSION.test(version) ? version : null;
}

/** 연결된 폴더에서 lockfile, package.json, Node.js 버전을 읽는다. 정해진 파일 이름만 본다. */
export async function readProjectFolder(dir: string, lockfileMaxBytes: number): Promise<ProjectFolderFiles> {
  let lockfile: ProjectFolderFiles['lockfile'] = null;
  for (const name of Object.values(LOCKFILE_NAMES)) {
    const content = await readFolderFile(dir, name, lockfileMaxBytes);
    if (content !== null) {
      lockfile = { name, content };
      break;
    }
  }
  const packageJson = lockfile ? await readFolderFile(dir, 'package.json', SMALL_FILE_MAX_BYTES).catch(() => null) : null;

  let node: ProjectFolderFiles['node'] = null;
  for (const file of NODE_VERSION_FILES) {
    const text = await readFolderFile(dir, file, SMALL_FILE_MAX_BYTES);
    const version = text === null ? null : versionFileValue(text);
    if (version) {
      node = { version, file };
      break;
    }
  }
  return { lockfile, packageJson, node };
}
