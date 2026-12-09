import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isApiError } from '@/api/errors';
import type { RegistrationAttachmentDto } from '@/api/generated/app/types';
import { downloadBlob, transport, withSignal } from '@/api/transport';
import { Button, Card, Section } from '@/ui';

export function RegistrationAttachments({ registrationId, activityId }: {
  registrationId: string;
  activityId?: string;
}) {
  const id = encodeURIComponent(registrationId);
  const path = activityId
    ? '/api/admin/v1/activities/' + encodeURIComponent(activityId) + '/registrations/' + id + '/attachments'
    : '/api/app/v1/my/registrations/' + id + '/attachments';
  const [downloading, setDownloading] = useState<string>();
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  const files = useQuery({
    queryKey: ['registration-attachments', path],
    queryFn: ({ signal }) => withSignal(signal,
      () => transport().json<RegistrationAttachmentDto[]>({ method: 'GET', path }).then((reply) => reply.data)),
    retry: (count, error) => !(isApiError(error) && error.isNotFound) && count < 1,
    staleTime: 0,
    gcTime: 0,
  });

  async function download(answerId: string, originalName: string) {
    if (pending.current) return;
    const task = new AbortController();
    pending.current = task;
    setDownloading(answerId);
    setFailed(false);
    try {
      const blob = await downloadBlob(path + '/' + encodeURIComponent(answerId) + '/download', task.signal);
      if (task.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = originalName;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      if (!task.signal.aborted) setFailed(true);
    } finally {
      pending.current = undefined;
      if (!task.signal.aborted) setDownloading(undefined);
    }
  }

  if (files.isSuccess && files.data.length === 0) return null;
  if (activityId && isApiError(files.error) && files.error.isNotFound) return null;
  return (
    <Section title="报名附件">
      <Card>
        {files.isPending && <p role="status" className="text-sm text-ink-2">正在读取附件…</p>}
        {files.isError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
            <span>暂时无法读取报名附件。</span>
            <Button variant="ghost" onClick={() => void files.refetch()}>重试</Button>
          </div>
        )}
        {files.isSuccess && (
          <ul className="divide-y divide-hairline">
            {files.data.map((file) => (
              <li key={file.id} className="flex items-center justify-between gap-3 py-2">
                <div className="min-w-0">
                  <div className="text-sm text-ink-2">{file.label}</div>
                  <div className="break-all text-sm font-medium text-ink">{file.originalName}</div>
                </div>
                <Button variant="secondary" className="shrink-0" disabled={downloading !== undefined}
                  aria-label={'下载 ' + file.originalName}
                  onClick={() => void download(file.id, file.originalName)}>
                  {downloading === file.id ? '下载中…' : '下载'}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {failed && <p role="alert" className="mt-2 text-sm text-ink-2">下载失败，请重新打开报名详情后重试。</p>}
      </Card>
    </Section>
  );
}
