import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import ContentDetailPage from '@/features/me/ContentDetailPage';
import { ActivityMarkdown } from '@/features/activities/ActivityMarkdown';

const current = vi.hoisted(() => ({ url: '', body: '' }));
vi.mock('@/features/me/feed-api', () => ({
  useContentDetail: () => ({
    data: {
      id: 'article-1',
      title: '读者核对',
      contentTypeCode: 'announcement',
      body: current.body,
      tags: [],
      createdAt: '2026-12-01T00:00:00Z',
      attachments: [
        { kind: 'image', originalName: 'reader.png', id: 'image-1', url: current.url, size: 223 },
        { kind: 'file', originalName: 'sheet.csv', id: 'file-1', url: '/sheet', size: 7 },
      ],
    },
  }),
}));
function view(url: string, body: string) {
  current.url = url;
  current.body = body;
  return <MemoryRouter><ContentDetailPage /></MemoryRouter>;
}

it('只显示本篇详情明确返回的图片，重新读取时采用当前地址', () => {
  const picture = (url: string) => '集合点\n\n![位置示意](' + url + ')';
  const before = '/uploads/route.png?expires=10';
  const after = '/uploads/route.png?expires=20';
  const { rerender } = render(view(before, picture(before)));
  expect(screen.getByRole('img', { name: '位置示意' })).toHaveAttribute('src', before);
  expect(screen.queryByText(/expires=/)).toBeNull();
  rerender(view(after, picture(after)));
  expect(screen.getByRole('img', { name: '位置示意' })).toHaveAttribute('src', after);
  expect(screen.queryByText(/expires=/)).toBeNull();
  expect(screen.getByText('集合点')).toBeInTheDocument();
});

it('残留占位、非本篇图片或普通文件不作为内嵌图片加载，原有段落与换行保留', () => {
  const text = '正文第一行\n下一行\n\n标题下方\n\n![旧图](attachment:unused) ![外部](https://example.invalid/none) ![表格](/sheet)';
  render(view('/uploads/current.png', text));
  expect(screen.queryAllByRole('img')).toHaveLength(0);
  expect(screen.getByText('正文第一行 下一行')).toBeInTheDocument();
  expect(screen.getByText('标题下方')).toBeInTheDocument();
  expect(screen.getByText('sheet.csv')).toBeInTheDocument();
  expect(screen.queryByText(/attachment:unused/)).toBeNull();
});

it('原活动详情仍按已有附件规则显示图片，普通文本和标题保留', () => {
  render(<ActivityMarkdown body={'# 时间表\n\n![集合图](/uploads/point.png)\n\n说明'} />);
  expect(screen.getByRole('img', { name: '集合图' })).toHaveAttribute('src', '/uploads/point.png');
  expect(screen.getByText('说明')).toBeInTheDocument();
});
