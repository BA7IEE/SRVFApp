import { Fragment } from 'react';

export const ACTIVITY_MARKDOWN_LIMIT = 50_000;

export function markdownBody(content: unknown): string {
  if (!content || typeof content !== 'object') return '';
  const input = content as { format?: unknown; body?: unknown };
  return input.format === 'markdown' && typeof input.body === 'string' ? input.body : '';
}

export function markdownContent(body: string) {
  return { format: 'markdown', body } as const;
}

function webUrl(value: string): string | null {
  try {
    const url = new URL(value, 'https://activity.invalid');
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? value : null;
  } catch {
    return null;
  }
}

/** Keep receiver-side Markdown as React elements: HTML stays literal, executable links are discarded. */
function renderInline(text: string, imageUrls?: ReadonlySet<string>) {
  const fragments = text.split(
    /(!?\[[^\]\n]*\]\([^\s)]+\)|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\x60[^\x60\n]+\x60)/gu,
  );
  return fragments.map((fragment, index) => {
    const format = /^(!?)\[([^\]\n]*)\]\(([^\s)]+)\)$/u.exec(fragment);
    if (format) {
      const [, image, label, value] = format;
      const url = webUrl(value);
      if (!url || value.startsWith('attachment:') || (image && imageUrls && !imageUrls.has(url)))
        return <Fragment key={index}>{label}</Fragment>;
      return image ? (
        <img key={index} src={url} alt={label} loading="lazy" className="my-2 max-w-full rounded-control" />
      ) : (
        <a key={index} href={url} rel="noreferrer" target="_blank" className="text-brand underline">
          {label}
        </a>
      );
    }
    if (fragment.startsWith('**') && fragment.endsWith('**'))
      return <strong key={index}>{fragment.slice(2, -2)}</strong>;
    if (fragment.startsWith('*') && fragment.endsWith('*'))
      return <em key={index}>{fragment.slice(1, -1)}</em>;
    if (fragment.charCodeAt(0) === 96 && fragment.charCodeAt(fragment.length - 1) === 96)
      return (
        <code key={index} className="rounded-control bg-surface-2 px-1">
          {fragment.slice(1, -1)}
        </code>
      );
    return <Fragment key={index}>{fragment}</Fragment>;
  });
}

export function ActivityMarkdown({ body, imageUrls }: { body: string; imageUrls?: ReadonlySet<string> }) {
  const inline = (text: string) => renderInline(text, imageUrls);
  return (
    <div className="space-y-3 break-words text-base leading-relaxed text-ink">
      {body
        .split(/\n\s*\n/u)
        .filter((block) => block.trim())
        .map((block, index) => {
          const lines = block.trim().split(/\r?\n/u);
          const heading = /^(#{1,6})\s+(.+)$/u.exec(lines[0]);
          if (heading && lines.length === 1)
            return (
              <h3 key={index} className="font-semibold">
                {inline(heading[2])}
              </h3>
            );
          if (lines.every((line) => /^[-*+]\s+/u.test(line)))
            return (
              <ul key={index} className="list-disc pl-5">
                {lines.map((line, row) => (
                  <li key={row}>{inline(line.replace(/^[-*+]\s+/u, ''))}</li>
                ))}
              </ul>
            );
          if (lines.every((line) => /^\d+\.\s+/u.test(line)))
            return (
              <ol key={index} className="list-decimal pl-5">
                {lines.map((line, row) => (
                  <li key={row}>{inline(line.replace(/^\d+\.\s+/u, ''))}</li>
                ))}
              </ol>
            );
          if (lines.every((line) => /^>\s?/u.test(line)))
            return (
              <blockquote key={index} className="whitespace-pre-line border-l-2 border-hairline-strong pl-3">
                {inline(lines.map((line) => line.replace(/^>\s?/u, '')).join('\n'))}
              </blockquote>
            );
          return (
            <div key={index} className="whitespace-pre-line">
              {inline(lines.join('\n'))}
            </div>
          );
        })}
    </div>
  );
}
