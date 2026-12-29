import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { ActivityBodyEditor } from '@/features/manage/ActivityBodyEditor';
import * as media from '@/features/manage/activity-media';

vi.mock('vditor', () => { throw Error('offline'); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function Editor() {
  const [text, set] = useState('前文后文  ');
  return <ActivityBodyEditor id="body" activityId="draft" value={text} onChange={set} />;
}
it('工具栏不可用时在光标插图，保留后文、末尾空格和下一次输入位置', async () => {
  vi.spyOn(media, 'uploadActivityImage').mockResolvedValue('img01');
  render(<QueryClientProvider client={new QueryClient()}><Editor /></QueryClientProvider>);
  await screen.findByText(/正文工具栏加载失败/);
  const field = screen.getByRole('textbox') as HTMLTextAreaElement;
  field.focus();
  field.setSelectionRange(2, 2);
  fireEvent.change(screen.getByLabelText('插入正文图片'), {
    target: { files: [new File(['x'], 'one.png', {type:'image/png'})] },
  });
  const before = '前文\n![](attachment:img01)\n';
  await waitFor(() => expect(field).toHaveValue(before + '后文  '));
  await waitFor(() => expect(field.selectionStart).toBe(before.length));
});
