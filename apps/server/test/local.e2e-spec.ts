import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppEnv } from '../src/config/env.js';
import { APP_ENV } from '../src/db/db.module.js';
import { PrismaService } from '../src/db/prisma.service.js';
import { OsvClient } from '../src/ingestion/adapters/osv.client.js';
import { LocalSourceService } from '../src/local/local-source.service.js';
import { createTestContext, jsonResponse, type TestClient, type TestContext } from './harness.js';

const npmLock = (version: string) =>
  JSON.stringify({
    name: 'app',
    lockfileVersion: 3,
    packages: {
      '': { name: 'app', dependencies: { 'local-pkg': '^1.0.0' } },
      'node_modules/local-pkg': { version, resolved: `https://registry.npmjs.org/local-pkg/-/local-pkg-${version}.tgz` },
    },
  });

describe('local folder link', () => {
  let ctx: TestContext;
  let prisma: PrismaService;
  let root: string;
  let erin: TestClient;
  let frank: TestClient;

  beforeAll(async () => {
    ctx = await createTestContext();
    prisma = ctx.get(PrismaService);
    root = (ctx.app.get(APP_ENV) as AppEnv).localProjectsRoot!;
    erin = await ctx.client('erin-gh');
    frank = await ctx.client('frank-gh');
    ctx.get(OsvClient).fetchImpl = async (_url, options) => {
      const body = JSON.parse(String(options?.body ?? '{"queries":[]}')) as { queries: unknown[] };
      return jsonResponse({ results: body.queries.map(() => ({})) });
    };
  });
  afterAll(() => ctx.close());

  const folder = (name: string) => {
    const dir = join(root, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const snapshots = (projectId: string) => prisma.projectSnapshot.findMany({ where: { projectId }, orderBy: { seq: 'asc' } });

  it('registers the lockfile and Node.js version from the folder, and follows later changes', async () => {
    const projectId = (await erin.post('/projects', { name: 'local-api' }).expect(201)).body.id as string;
    const dir = folder('local-api');
    writeFileSync(join(dir, 'package-lock.json'), npmLock('1.0.0'));
    writeFileSync(join(dir, '.nvmrc'), 'v24.24.0\n');

    await erin.put(`/projects/${projectId}/local`, { path: dir }).expect(200);
    await ctx.drain();
    const linked = (await erin.get(`/projects/${projectId}`).expect(200)).body;
    expect(linked.runtime).toBe('Node.js');
    expect(linked.runtimeVersion).toBe('24.24.0');
    expect(linked.currentSnapshot).toMatchObject({ source: 'LOCAL', fileName: 'package-lock.json', packageCount: 1 });
    expect(linked.local).toMatchObject({ status: 'OK', lockfileName: 'package-lock.json', nodeVersion: '24.24.0', nodeVersionFile: '.nvmrc' });
    expect(await prisma.scanRun.count({ where: { projectId } })).toBe(1);

    // 바뀐 게 없으면 다시 등록하지 않는다
    expect(await ctx.get(LocalSourceService).sync(projectId)).toBe('UNCHANGED');
    expect(await snapshots(projectId)).toHaveLength(1);

    // 패키지와 Node.js 버전을 올리면 새 구성과 새 실행 버전이 반영된다 (우선순위도 다시 계산)
    writeFileSync(join(dir, 'package-lock.json'), npmLock('1.0.1'));
    writeFileSync(join(dir, '.nvmrc'), '24.25.0\n');
    expect(await ctx.get(LocalSourceService).sync(projectId)).toBe('CREATED');
    await ctx.drain();
    const updated = (await erin.get(`/projects/${projectId}`).expect(200)).body;
    expect(updated.runtimeVersion).toBe('24.25.0');
    expect(await snapshots(projectId)).toHaveLength(2);
    const reprioritized = await prisma.job.findMany({ where: { type: 'reprioritize-project' }, select: { payload: true } });
    expect(reprioritized.filter((job) => (job.payload as { projectId?: string }).projectId === projectId).length).toBeGreaterThanOrEqual(1);

    // lockfile 이 없어지면 오류로 남기고 기존 구성은 그대로 둔다
    rmSync(join(dir, 'package-lock.json'));
    expect(await ctx.get(LocalSourceService).sync(projectId)).toBe('ERROR');
    const missing = (await erin.get(`/projects/${projectId}`).expect(200)).body;
    expect(missing.local.status).toBe('ERROR');
    expect(missing.local.error).toContain('lockfile');
    expect(missing.currentSnapshot.seq).toBe(2);

    await erin.delete(`/projects/${projectId}/local`).expect(200);
    expect((await erin.get(`/projects/${projectId}`).expect(200)).body.local).toBeNull();
    await erin.post(`/projects/${projectId}/local/sync`).expect(400);
  });

  it('does not register again when the folder has the lockfile that was already uploaded', async () => {
    const projectId = (await erin.post('/projects', { name: 'uploaded' }).expect(201)).body.id as string;
    const content = npmLock('2.0.0');
    await erin.post(`/projects/${projectId}/snapshots`, { inputType: 'LOCKFILE', lockfileContent: content, fileName: 'package-lock.json' }).expect(201);
    await ctx.drain();
    const dir = folder('uploaded');
    writeFileSync(join(dir, 'package-lock.json'), content);
    await erin.put(`/projects/${projectId}/local`, { path: dir }).expect(200);
    await ctx.drain();
    expect(await snapshots(projectId)).toHaveLength(1);
    expect((await erin.get(`/projects/${projectId}`).expect(200)).body.local.status).toBe('OK');
  });

  it('only links folders inside the root, and only for the owner', async () => {
    const projectId = (await erin.post('/projects', { name: 'guarded' }).expect(201)).body.id as string;
    const dir = folder('guarded');
    await erin.put(`/projects/${projectId}/local`, { path: join(root, '..') }).expect(400);
    await erin.put(`/projects/${projectId}/local`, { path: '/etc' }).expect(400);
    await erin.put(`/projects/${projectId}/local`, { path: 'guarded' }).expect(400);
    await frank.put(`/projects/${projectId}/local`, { path: dir }).expect(404);
    await frank.post(`/projects/${projectId}/local/sync`).expect(404);
    await frank.delete(`/projects/${projectId}/local`).expect(404);
    expect(await prisma.projectLocalSource.count({ where: { projectId } })).toBe(0);
  });
});
