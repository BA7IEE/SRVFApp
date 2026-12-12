import { useQuery } from '@tanstack/react-query';
import { api } from '@/api/client';
import { withSignal } from '@/api/transport';
import { Button, Card, Section } from '@/ui';

export function RegistrationAnswers({ activityId, registrationId, accountId, refreshedAt }: {
  activityId: string;
  registrationId: string;
  accountId: string;
  refreshedAt: number;
}) {
  const answers = useQuery({
    queryKey: ['managed-registration-answers', accountId, activityId, registrationId, refreshedAt],
    queryFn: ({ signal }) => withSignal(signal, () =>
      api.app.AppManagedActivityRegistrationsControllerAnswers(activityId, registrationId)
    ).then((reply) => reply.data),
    enabled: !!accountId,
    retry: false,
    gcTime: 0,
  });
  if (!accountId || (answers.isSuccess && !answers.isFetching && !answers.data.length)) return null;
  return (
    <Section title="报名回答">
      <Card>
        {answers.isFetching || answers.isPending ? <p role="status">正在读取回答…</p> :
          answers.isError ? (
            <div role="alert">
              未能读取报名回答，请重试或核对审核权限。
              <Button size="sm" variant="secondary" onClick={() => void answers.refetch()}>重新读取回答</Button>
            </div>
          ) : (
            <dl className="divide-y divide-hairline">
              {answers.data.map(({ label, displayValue }, index) => (
                <div key={index} className="break-words py-2">
                  <dt className="text-sm text-ink-2">{label}</dt>
                  <dd className="whitespace-pre-wrap text-ink">{displayValue}</dd>
                </div>
              ))}
            </dl>
          )}
      </Card>
    </Section>
  );
}
