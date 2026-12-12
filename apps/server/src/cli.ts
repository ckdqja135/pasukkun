import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { valid } from 'semver';
import { CatalogService } from './catalog/catalog.service.js';
import { CoreModule } from './core.module.js';
import type { ScheduledSource } from './ingestion/context.js';
import { IngestionService } from './ingestion/ingestion.service.js';
import { LocalModule } from './local/local.module.js';
import { LocalSourceService } from './local/local-source.service.js';
import { VulnerabilityUpsertService } from './ingestion/upsert.service.js';
import { PrismaService } from './db/prisma.service.js';
import { ProjectModule } from './project/project.module.js';
import { ProjectService } from './project/project.service.js';

/**
 * 운영 보조 명령.
 *   node dist/cli.js ingest <GHSA|NVD|KEV|EPSS|KISA|AWS|NODEJS>   소스 하나를 지금 수집
 *   node dist/cli.js status                        소스별 수집 상태
 *   node dist/cli.js retag                         기술 태그 전체 재계산
 *   node dist/cli.js user:list                      계정 목록 (계정은 GitHub 로그인으로만 만들어진다)
 *   node dist/cli.js project:runtime <GitHub ID> [프로젝트ID=버전 ...]   Node.js 실행 버전 조회·저장
 *   node dist/cli.js project:folder <GitHub ID> [프로젝트ID=폴더 ...]    맥 폴더 연결 조회·연결 (폴더를 비우면 해제)
 */
@Module({ imports: [CoreModule, ProjectModule, LocalModule] })
class CliModule {}

const [command, argument, ...assignments] = process.argv.slice(2);
const app = await NestFactory.createApplicationContext(CliModule, { logger: ['warn', 'error'] });

/** 계정 목록. 계정은 GitHub 로 처음 로그인할 때 만들어지므로 여기서는 보기만 한다. */
async function listUsers(prisma: PrismaService): Promise<string> {
  const users = await prisma.user.findMany({
    orderBy: { createdAt: 'asc' },
    select: { githubLogin: true, name: true, createdAt: true, lastLoginAt: true, _count: { select: { projects: true } } },
  });
  if (users.length === 0) return '계정이 없습니다. GitHub 로 처음 로그인하면 계정이 만들어집니다.';
  return users
    .map((u) => `@${u.githubLogin}${u.name ? ` (${u.name})` : ''}\t가입 ${u.createdAt.toISOString().slice(0, 10)}\t최근 로그인 ${u.lastLoginAt.toISOString().slice(0, 10)}\t프로젝트 ${u._count.projects}개`)
    .join('\n');
}

/** 프로젝트마다 맥 폴더를 연결한다. 연결하면 worker 가 바로 lockfile 과 Node.js 버전을 확인한다. */
async function linkFolders(prisma: PrismaService, local: LocalSourceService, login: string, folders: string[]) {
  const users = await prisma.user.findMany({ where: { githubLogin: login }, select: { id: true }, take: 2 });
  if (users.length !== 1) throw new Error(`GitHub 계정을 하나로 확인할 수 없습니다. pnpm user:list 로 계정을 확인하세요 (${login}).`);
  const { id: userId } = users[0]!;
  if (folders.length === 0) {
    const projects = await prisma.project.findMany({
      where: { userId },
      select: { id: true, name: true, localSource: { select: { path: true, status: true } } },
      orderBy: { name: 'asc' },
    });
    console.table(projects.map((p) => ({ id: p.id, name: p.name, folder: p.localSource?.path ?? '', status: p.localSource?.status ?? '' })));
    return;
  }
  for (const assignment of folders) {
    const at = assignment.indexOf('=');
    if (at <= 0) throw new Error(`프로젝트ID=폴더 형식으로 입력하세요 (${assignment}).`);
    const [id, path] = [assignment.slice(0, at), assignment.slice(at + 1).trim()];
    if (path) await local.link(userId, id, path);
    else await local.disconnect(userId, id);
    console.log(`${id}\t${path || '연결 해제'}`);
  }
}

async function updateRuntimeVersions(prisma: PrismaService, projects: ProjectService, login: string, assignments: string[]) {
  const users = await prisma.user.findMany({ where: { githubLogin: login }, select: { id: true }, take: 2 });
  if (users.length !== 1) throw new Error(`GitHub 계정을 하나로 확인할 수 없습니다. pnpm user:list 로 계정을 확인하세요 (${login}).`);
  const { id: userId } = users[0]!;
  const ownedProjects = await prisma.project.findMany({
    where: { userId },
    select: { id: true, name: true, runtimeVersion: true },
    orderBy: { name: 'asc' },
  });
  if (assignments.length === 0) {
    console.table(ownedProjects);
    return;
  }

  const versions = new Map<string, string>();
  for (const assignment of assignments) {
    const [id, input, extra] = assignment.split('=');
    const exactVersion = (input ?? '').trim();
    const version = exactVersion.replace(/^v/, '');
    // "프로젝트ID=" 처럼 버전을 비우면 등록된 버전을 지운다 (실행 버전을 확인할 수 없을 때).
    if (!id || input === undefined || (exactVersion !== '' && !valid(exactVersion)) || version.length > 60 || extra !== undefined) {
      throw new Error(`프로젝트ID=버전 형식의 정확한 버전을 입력하세요 (${assignment}).`);
    }
    if (versions.has(id)) throw new Error(`프로젝트 ID가 중복되었습니다 (${id}).`);
    versions.set(id, version);
  }

  const projectsById = new Map(ownedProjects.map((project) => [project.id, project]));
  for (const id of versions.keys()) {
    if (!projectsById.has(id)) throw new Error(`계정에서 프로젝트를 찾을 수 없습니다 (${id}).`);
  }

  for (const [id, runtimeVersion] of versions) {
    const project = projectsById.get(id)!;
    if (project.runtimeVersion !== runtimeVersion) await projects.update(userId, id, { runtimeVersion });
    console.log(`${project.name} (${id})\t${project.runtimeVersion || '미입력'} → ${runtimeVersion || '미입력'}`);
  }
}

try {
  if (command === 'user:list') {
    console.log(await listUsers(app.get(PrismaService)));
  } else if (command === 'project:runtime') {
    if (!argument || argument === '--help') {
      console.log('사용법: pnpm project:runtime <GitHub ID> [프로젝트ID=버전 ...]');
      console.log('버전을 생략하면 프로젝트 ID와 현재 등록된 버전을 조회합니다.');
      console.log('"프로젝트ID=" 처럼 버전을 비우면 등록된 버전을 지웁니다.');
      if (!argument) process.exitCode = 2;
    } else {
      await updateRuntimeVersions(app.get(PrismaService), app.get(ProjectService), argument, assignments);
    }
  } else if (command === 'project:folder') {
    if (!argument || argument === '--help') {
      console.log('사용법: pnpm project:folder <GitHub ID> [프로젝트ID=폴더 ...]');
      console.log('폴더를 생략하면 프로젝트별 연결 상태를 조회하고, "프로젝트ID=" 처럼 비우면 연결을 해제합니다.');
      if (!argument) process.exitCode = 2;
    } else {
      await linkFolders(app.get(PrismaService), app.get(LocalSourceService), argument, assignments);
    }
  } else {
    const ingestion = app.get(IngestionService);
    await app.get(CatalogService).syncCatalog();
    await ingestion.ensureSources();
    if (command === 'ingest' && ['GHSA', 'NVD', 'KEV', 'EPSS', 'KISA', 'AWS', 'NODEJS'].includes(argument ?? '')) {
      await ingestion.run(argument as ScheduledSource);
    } else if (command === 'status') {
      console.table(
        (await ingestion.status()).map((s) => ({
          소스: s.key,
          상태: s.status,
          지연: s.lagging,
          '마지막 성공': s.lastSuccessAt?.toISOString() ?? '-',
          오류: s.lastError ?? '',
        })),
      );
    } else if (command === 'retag') {
      console.log(`재계산한 취약점: ${await app.get(VulnerabilityUpsertService).retagAll()}`);
    } else {
      console.error('사용법: cli.js ingest <GHSA|NVD|KEV|EPSS|KISA|AWS|NODEJS> | status | retag | user:list | project:runtime | project:folder');
      process.exitCode = 2;
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await app.close();
}
