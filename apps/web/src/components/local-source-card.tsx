import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FolderSync, RefreshCw, Unlink } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Pill } from '@/components/badges';
import { LOCKFILE_FORMAT_LABEL } from '@/components/github-import';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, unwrap, type Schemas } from '@/lib/api';
import { formatDateTime, formatRelative } from '@/lib/labels';

type Project = Schemas['ProjectDto'];

/** 맥의 프로젝트 폴더 연결: lockfile 과 Node.js 버전을 주기적으로 읽어 반영한다. */
export function LocalSourceCard({ project }: { project: Project }) {
  const local = project.local;
  const queryClient = useQueryClient();
  const status = useQuery({ queryKey: ['local-status'], queryFn: () => unwrap(api.GET('/api/v1/local/status')), staleTime: 5 * 60_000 });
  const [editing, setEditing] = useState(false);
  const [path, setPath] = useState('');
  const [confirming, setConfirming] = useState(false);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['project', project.id] });
  // 확인은 worker 에서 끝나므로 잠시 뒤 다시 읽는다.
  const refreshSoon = () => {
    for (const delay of [1_500, 5_000, 12_000]) setTimeout(refresh, delay);
  };

  const link = useMutation({
    mutationFn: (folder: string) => unwrap(api.PUT('/api/v1/projects/{id}/local', { params: { path: { id: project.id } }, body: { path: folder } })),
    onSuccess: () => {
      toast.success('폴더를 연결했습니다. lockfile 과 Node.js 버전을 확인합니다.');
      setEditing(false);
      setPath('');
      refresh();
      refreshSoon();
    },
    onError: (error) => toast.error(error.message),
  });
  const sync = useMutation({
    mutationFn: () => unwrap(api.POST('/api/v1/projects/{id}/local/sync', { params: { path: { id: project.id } } })),
    onSuccess: () => {
      toast.success('폴더를 확인합니다. lockfile 이 바뀌었으면 새 구성으로 검사합니다.');
      refreshSoon();
    },
    onError: (error) => toast.error(error.message),
  });
  const disconnect = useMutation({
    mutationFn: () => unwrap(api.DELETE('/api/v1/projects/{id}/local', { params: { path: { id: project.id } } })),
    onSuccess: () => {
      toast.success('폴더 연결을 해제했습니다. 지금까지의 구성과 분석 결과는 그대로 남습니다.');
      setConfirming(false);
      refresh();
    },
    onError: (error) => toast.error(error.message),
  });

  // GitHub 저장소와 연결된 프로젝트는 그쪽에서 lockfile 을 가져온다.
  if (project.github || !status.data) return null;
  const { enabled, root, syncMinutes } = status.data;
  const format = project.currentSnapshot?.lockfileFormat;

  const form = (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (path.trim()) link.mutate(path.trim());
      }}
    >
      <Label htmlFor="local-path">프로젝트 폴더 (lockfile 이 있는 폴더)</Label>
      <div className="flex flex-wrap gap-2">
        <Input id="local-path" className="min-w-64 flex-1 font-mono text-xs" placeholder={`${root ?? ''}/my-app`} value={path} onChange={(e) => setPath(e.target.value)} />
        <Button type="submit" size="sm" disabled={!path.trim() || link.isPending}>
          {local ? '바꾸기' : '연결'}
        </Button>
        {local ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
            취소
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-muted-foreground">{root} 안의 폴더만 연결할 수 있습니다.</p>
    </form>
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <FolderSync aria-hidden className="size-4" /> 맥 폴더
          {local ? (
            <Pill tone={local.status === 'OK' ? 'green' : 'amber'} icon={local.status === 'OK' ? CheckCircle2 : AlertTriangle}>
              {local.status === 'OK' ? '연결됨' : '확인 실패'}
            </Pill>
          ) : null}
        </CardTitle>
        <CardDescription>
          맥의 프로젝트 폴더를 {syncMinutes}분마다 확인합니다. lockfile 이 바뀌면 새 구성으로 검사하고, .nvmrc · .node-version 에 적힌 정확한 Node.js 버전으로 실행 버전을 맞춥니다.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!enabled ? (
          <p className="text-sm text-muted-foreground">서버 설정에 LOCAL_PROJECTS_ROOT 가 없어 폴더를 연결할 수 없습니다.</p>
        ) : !local ? (
          form
        ) : (
          <>
            <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
              <dt className="text-muted-foreground">폴더</dt>
              <dd className="font-mono text-xs leading-5 break-all">{local.path}</dd>
              <dt className="text-muted-foreground">lockfile</dt>
              <dd className="font-mono text-xs leading-5">
                {local.lockfileName ?? '-'}
                {local.lockfileName && format ? <span className="ml-2 font-sans text-muted-foreground">{LOCKFILE_FORMAT_LABEL[format]}</span> : null}
              </dd>
              <dt className="text-muted-foreground">Node.js 버전</dt>
              <dd>
                {local.nodeVersion ? (
                  <>
                    {local.nodeVersion}
                    <span className="ml-2 font-mono text-xs text-muted-foreground">{local.nodeVersionFile}</span>
                  </>
                ) : (
                  <span className="text-muted-foreground">폴더에 정확한 버전이 없습니다. .nvmrc 에 24.24.0 처럼 적어 두면 읽습니다.</span>
                )}
              </dd>
              <dt className="text-muted-foreground">마지막 확인</dt>
              <dd title={local.lastCheckedAt ? formatDateTime(local.lastCheckedAt) : undefined}>
                {local.lastCheckedAt ? formatRelative(local.lastCheckedAt) : '아직 확인 전'}
                {local.lastChangedAt ? <span className="text-muted-foreground"> · 마지막 변경 반영 {formatRelative(local.lastChangedAt)}</span> : null}
              </dd>
            </dl>
            {local.error ? <p className="text-sm text-amber-700 dark:text-amber-400">{local.error}</p> : null}
            {editing ? (
              form
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" disabled={sync.isPending} onClick={() => sync.mutate()}>
                  <RefreshCw aria-hidden /> 지금 확인
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setPath(local.path);
                    setEditing(true);
                  }}
                >
                  폴더 바꾸기
                </Button>
                <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setConfirming(true)}>
                  <Unlink aria-hidden /> 연결 해제
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>폴더 연결을 해제할까요?</DialogTitle>
            <DialogDescription>
              더 이상 폴더의 lockfile 과 Node.js 버전을 확인하지 않습니다. 프로젝트와 지금까지의 구성·분석 결과는 남고, 이후에는 lockfile 을 직접 올려 검사할 수 있습니다.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              취소
            </Button>
            <Button variant="destructive" disabled={disconnect.isPending} onClick={() => disconnect.mutate()}>
              연결 해제
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
