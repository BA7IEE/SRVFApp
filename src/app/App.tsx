import { QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router-dom';
import { queryClient } from '@/api/query';
import { ToastViewport } from '@/ui/Toast';
import { ErrorBoundary } from './ErrorBoundary';
import { router } from './router';
import { ThemeSync } from './ThemeSync';

export function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <ThemeSync />
        <ToastViewport />
        <RouterProvider router={router} />
      </QueryClientProvider>
    </ErrorBoundary>
  );
}
