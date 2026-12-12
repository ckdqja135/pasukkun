import { IsString, MaxLength, MinLength } from 'class-validator';

export class LocalStatusDto {
  /** 서버 설정에 LOCAL_PROJECTS_ROOT 가 있어 폴더를 연결할 수 있는지 */
  enabled: boolean;
  /** 연결할 수 있는 최상위 폴더 */
  root: string | null;
  /** 연결된 폴더를 확인하는 주기 (분) */
  syncMinutes: number;
}

export class LocalLinkInputDto {
  /** 프로젝트 폴더의 전체 경로 (LOCAL_PROJECTS_ROOT 안) */
  @IsString()
  @MinLength(1)
  @MaxLength(1000)
  path: string;
}

export class ProjectLocalDto {
  /** 연결한 폴더 (실제 경로) */
  path: string;
  /** 마지막으로 읽은 lockfile 이름 */
  lockfileName: string | null;
  /** 폴더에서 읽은 Node.js 버전 */
  nodeVersion: string | null;
  /** 그 버전을 읽은 파일 (.nvmrc, .node-version) */
  nodeVersionFile: string | null;
  /** OK / ERROR(이번 확인 실패, 다음에 다시 시도) */
  status: 'OK' | 'ERROR';
  error: string | null;
  lastCheckedAt: string | null;
  lastChangedAt: string | null;
}
