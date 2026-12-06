import { Link } from 'react-router-dom';

/** Selection revision zero is an explicit unconfigured state, not a default policy. */
export function TimePolicyPublishWarning({
  checking,
  error,
  revision,
  setupPath,
  onClose,
}: {
  checking: boolean;
  error: boolean;
  revision: number | undefined;
  setupPath: string;
  onClose: () => void;
}) {
  const message = checking
    ? '正在核对时长政策…'
    : error || revision === undefined
      ? '暂时无法核对时长政策。请到活动设置查看；缺少政策可能导致分类时长无法结算。'
      : revision === 0
        ? '尚未选择时长政策，活动结束后可能无法完成分类时长结算。请先到活动设置查看。'
        : '请确认时长政策覆盖所有场次和岗位；缺少有效政策可能导致分类时长无法结算。';
  return (
    <span className="block">
      <span className="block text-warn-ink">{message}</span>
      <Link className="block underline" to={setupPath} onClick={onClose}>打开活动设置，选择「政策」</Link>
    </span>
  );
}
