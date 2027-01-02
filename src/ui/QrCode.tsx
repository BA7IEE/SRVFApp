import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { cn } from '@/lib/cn';

/**
 * 二维码展示。
 * - svg：后端受保护渲染返回的 SVG 文本（成员凭证、场次签到码），按 data URL 放进 <img>，脚本被沙箱隔离。
 * - value：本地生成（仅用于非敏感内容）。
 */
export function QrCode({
  value,
  svg,
  size = 220,
  className,
}: {
  value?: string;
  svg?: string | null;
  size?: number;
  className?: string;
}) {
  const [generated, setGenerated] = useState<{ value: string; svg: string } | null>(null);

  useEffect(() => {
    if (svg || !value) return;
    let alive = true;
    QRCode.toString(value, {
      type: 'svg',
      errorCorrectionLevel: 'M',
      margin: 1,
      color: { dark: '#0A1426', light: '#FFFFFF' },
    }).then(
      (text) => {
        if (alive) setGenerated({ value, svg: text });
      },
      () => {
        if (alive) setGenerated(null);
      },
    );
    return () => {
      alive = false;
    };
  }, [value, svg]);

  // 只有对应当前 value 的生成结果才有效，切换内容时不会闪现旧码。
  const source = svg ?? (generated && generated.value === value ? generated.svg : null);
  if (!source) {
    return (
      <div
        aria-hidden
        style={{ width: size, height: size }}
        className={cn('animate-pulse rounded-[12px] bg-surface-3', className)}
      />
    );
  }
  return (
    <img
      alt="二维码"
      src={`data:image/svg+xml;utf8,${encodeURIComponent(source)}`}
      width={size}
      height={size}
      className={cn('rounded-[16px] bg-white p-3 shadow-xs ring-1 ring-black/8', className)}
    />
  );
}
