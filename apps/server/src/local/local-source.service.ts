import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { sha256 } from '../common/crypto.js';
import type { AppEnv } from '../config/env.js';
import { APP_ENV } from '../db/db.module.js';
import { PrismaService } from '../db/prisma.service.js';
import { LOCKFILE_NAMES, LockfileError } from '../domain/lockfile.js';
import { JobService } from '../jobs/job.service.js';
import { ProjectService } from '../project/project.service.js';
import { LocalFolderError, readProjectFolder, resolveProjectFolder } from './local-folder.js';
import type { LocalStatusDto } from './local.dto.js';

const MAX_ENQUEUE_PER_TICK = 200;

export type LocalSyncOutcome = 'CREATED' | 'UNCHANGED' | 'ERROR' | 'SKIPPED';

export const localSyncJobKey = (projectId: string) => `local-sync:${projectId}`;

/**
 * 맥의 프로젝트 폴더와 연결된 프로젝트를 확인한다.
 * - lockfile 이 바뀌었으면 새 구성으로 등록하고 검사한다.
 * - .nvmrc, .node-version 에 정확한 Node.js 버전이 있으면 실행 버전을 그 값으로 맞춘다.
 */
@Injectable()
export class LocalSourceService {
  private readonly logger = new Logger(LocalSourceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectService,
    private readonly jobs: JobService,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  status(): LocalStatusDto {
    return { enabled: this.env.localProjectsRoot !== null, root: this.env.localProjectsRoot, syncMinutes: this.env.localSyncMinutes };
  }

  /** 폴더를 연결(또는 바꿈)하고 바로 확인한다. */
  async link(userId: string, projectId: string, path: string): Promise<void> {
    await this.projects.findOwned(userId, projectId);
    const root = this.env.localProjectsRoot;
    if (!root) throw new BadRequestException('서버 설정에 LOCAL_PROJECTS_ROOT 가 없어 폴더를 연결할 수 없습니다.');
    if (await this.prisma.projectRepoSource.findUnique({ where: { projectId }, select: { projectId: true } })) {
      throw new BadRequestException('GitHub 저장소와 연결된 프로젝트입니다. GitHub 연결을 해제한 뒤 폴더를 연결하세요.');
    }
    let folder: string;
    try {
      folder = await resolveProjectFolder(root, path);
    } catch (error) {
      if (error instanceof LocalFolderError) throw new BadRequestException(error.message);
      throw error;
    }
    const reset = { path: folder, lockfileName: null, lockfileSha: null, nodeVersion: null, nodeVersionFile: null, status: 'OK', error: null, lastCheckedAt: null, lastChangedAt: null };
    await this.prisma.projectLocalSource.upsert({ where: { projectId }, create: { projectId, path: folder }, update: reset });
    await this.enqueue(projectId);
  }

  /** [지금 확인] */
  async requestSync(userId: string, projectId: string): Promise<void> {
    await this.projects.findOwned(userId, projectId);
    const source = await this.prisma.projectLocalSource.findUnique({ where: { projectId }, select: { projectId: true } });
    if (!source) throw new BadRequestException('맥 폴더와 연결된 프로젝트가 아닙니다.');
    await this.enqueue(projectId);
  }

  /** 연결 해제. 프로젝트와 지금까지의 구성·분석 결과는 그대로 둔다. */
  async disconnect(userId: string, projectId: string): Promise<void> {
    await this.projects.findOwned(userId, projectId);
    await this.prisma.projectLocalSource.deleteMany({ where: { projectId } });
  }

  /** 확인할 때가 된 연결을 대기열에 넣는다. */
  async enqueueDue(now = new Date()): Promise<number> {
    if (!this.env.localProjectsRoot) return 0;
    const due = new Date(now.getTime() - this.env.localSyncMinutes * 60_000);
    const sources = await this.prisma.projectLocalSource.findMany({
      where: { OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: due } }] },
      orderBy: { lastCheckedAt: 'asc' },
      take: MAX_ENQUEUE_PER_TICK,
      select: { projectId: true },
    });
    for (const { projectId } of sources) await this.enqueue(projectId);
    return sources.length;
  }

  async sync(projectId: string): Promise<LocalSyncOutcome> {
    const source = await this.prisma.projectLocalSource.findUnique({ where: { projectId } });
    if (!source) return 'SKIPPED';
    const now = new Date();
    const mark = (data: { status: string; error: string | null }) =>
      this.prisma.projectLocalSource.update({ where: { projectId }, data: { ...data, lastCheckedAt: now } });

    const root = this.env.localProjectsRoot;
    if (!root) {
      await mark({ status: 'ERROR', error: '서버 설정에 LOCAL_PROJECTS_ROOT 가 없어 확인하지 못했습니다.' });
      return 'ERROR';
    }
    try {
      // 연결한 뒤 폴더가 옮겨지거나 심볼릭 링크로 바뀌었을 수 있으니 매번 다시 확인한다.
      const folder = await resolveProjectFolder(root, source.path);
      const files = await readProjectFolder(folder, this.env.uploadMaxBytes);
      const node = { nodeVersion: files.node?.version ?? null, nodeVersionFile: files.node?.file ?? null };
      if (files.node) await this.applyNodeVersion(projectId, files.node.version);
      if (!files.lockfile) {
        await this.prisma.projectLocalSource.update({
          where: { projectId },
          data: { ...node, status: 'ERROR', error: `폴더에 lockfile(${Object.values(LOCKFILE_NAMES).join(', ')})이 없습니다.`, lastCheckedAt: now },
        });
        return 'ERROR';
      }
      const sha = sha256(files.lockfile.content);
      // 처음 확인할 때 이미 올려 둔 것과 같은 lockfile 이면 다시 등록하지 않는다.
      const known =
        source.lockfileSha ??
        (await this.prisma.projectSnapshot.findFirst({ where: { projectId, isCurrent: true }, select: { fileSha256: true } }))?.fileSha256 ??
        null;
      const changed = sha !== known;
      if (changed) {
        await this.projects.createSnapshotFromSource(projectId, {
          content: files.lockfile.content,
          packageJson: files.packageJson,
          fileName: files.lockfile.name,
          sourceRef: null,
          source: 'LOCAL',
        });
      }
      await this.prisma.projectLocalSource.update({
        where: { projectId },
        data: { ...node, lockfileName: files.lockfile.name, lockfileSha: sha, status: 'OK', error: null, lastCheckedAt: now, ...(changed ? { lastChangedAt: now } : {}) },
      });
      return changed ? 'CREATED' : 'UNCHANGED';
    } catch (error) {
      if (error instanceof LocalFolderError) {
        await mark({ status: 'ERROR', error: error.message });
        return 'ERROR';
      }
      if (error instanceof LockfileError) {
        await mark({ status: 'ERROR', error: `lockfile 을 해석하지 못했습니다: ${error.message}` });
        return 'ERROR';
      }
      this.logger.warn(`폴더 확인 실패 (${projectId}): ${error instanceof Error ? error.message : String(error)}`);
      await mark({ status: 'ERROR', error: '확인 중 오류가 났습니다. 다음 확인 때 다시 시도합니다.' });
      return 'ERROR';
    }
  }

  /** 폴더에 적힌 버전과 다르면 화면에서 저장할 때와 같은 경로로 바꾼다 (우선순위 재계산 포함). */
  private async applyNodeVersion(projectId: string, version: string): Promise<void> {
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { userId: true, runtime: true, runtimeVersion: true } });
    if (project.runtimeVersion === version) return;
    await this.projects.update(project.userId, projectId, { runtimeVersion: version, ...(project.runtime.trim() ? {} : { runtime: 'Node.js' }) });
  }

  private enqueue(projectId: string) {
    return this.jobs.enqueue('local-sync', { projectId }, { dedupeKey: localSyncJobKey(projectId), maxAttempts: 1 });
  }
}
