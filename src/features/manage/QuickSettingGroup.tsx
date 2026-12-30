import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

export function QuickSettingGroup({
  label,
  summary,
  children,
}: {
  label: string;
  summary?: string;
  children: ReactNode;
}) {
  return (
    <details className="group border-t border-hairline">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-2">
        <span className="min-w-0">
          <span className="font-medium">{label}</span>
          {summary && <span className="block text-sm wrap-anywhere text-ink-2">{summary}</span>}
        </span>
        <ChevronDown size={17} aria-hidden className="shrink-0 text-ink-2 group-open:rotate-180" />
      </summary>
      <div className="space-y-4 pt-1 pb-4">{children}</div>
    </details>
  );
}
