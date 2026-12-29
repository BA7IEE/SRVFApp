import DutyRoute from '@/features/manage/DutyRoute';
import { createBrowserRouter, createHashRouter, type RouteObject } from 'react-router-dom';
import { AppLayout, BootScreen, NotFoundPage, RequireAuth } from './AppLayout';
import { RouteFailure } from './ErrorBoundary';
import { captureWecomReturn } from '@/features/auth/wecom-flow';
import { restoreEncodedScanHash } from './scan-hash-compat';

/**
 * 路由表（唯一处）。页面按路由懒加载；各 feature 只负责导出 default 页面组件，不改这里。
 * 一级页（底部导航）：/ · /activities · /ledger · /manage · /me，其余为二级页。
 */
const lazy = (loader: () => Promise<{ default: React.ComponentType }>) => ({
  lazy: async () => ({ Component: (await loader()).default }),
});

const memberRoutes: RouteObject[] = [
  { index: true, ...lazy(() => import('@/features/home/HomePage')) },

  { path: 'activities', ...lazy(() => import('@/features/activities/ActivitiesPage')) },
  { path: 'activities/:activityId', ...lazy(() => import('@/features/activities/ActivityDetailPage')) },
  { path: 'activities/:activityId/register', ...lazy(() => import('@/features/activities/RegisterPage')) },
  { path: 'activities/:activityId/scan', ...lazy(() => import('@/features/activities/ScanPunchPage')) },
  { path: 'attendance/scan', ...lazy(() => import('@/features/activities/DirectScanPage')) },
  { path: 'my/activities', ...lazy(() => import('@/features/activities/MyActivitiesPage')) },
  { path: 'my/activities/:activityId/feedback', ...lazy(() => import('@/features/activities/FeedbackPage')) },
  { path: 'my/registrations', ...lazy(() => import('@/features/activities/MyRegistrationsPage')) },
  {
    path: 'my/registrations/:registrationId',
    ...lazy(() => import('@/features/activities/MyRegistrationDetailPage')),
  },
  { path: 'my/credential', ...lazy(() => import('@/features/activities/MemberCredentialPage')) },

  { path: 'ledger', ...lazy(() => import('@/features/ledger/LedgerPage')) },
  { path: 'ledger/proof', ...lazy(() => import('@/features/ledger/TimeProofPage')) },
  { path: 'my/group-rosters', ...lazy(() => import('@/features/me/GroupRosterPage')) },
  { path: 'my/certificates', ...lazy(() => import('@/features/ledger/CertificatesPage')) },
  { path: 'my/insurances', ...lazy(() => import('@/features/ledger/InsurancesPage')) },

  { path: 'notifications', ...lazy(() => import('@/features/me/NotificationsPage')) },
  { path: 'notifications/:notificationId', ...lazy(() => import('@/features/me/NotificationDetailPage')) },
  { path: 'contents', ...lazy(() => import('@/features/me/ContentsPage')) },
  { path: 'contents/:contentId', ...lazy(() => import('@/features/me/ContentDetailPage')) },
  { path: 'me', ...lazy(() => import('@/features/me/MePage')) },
  { path: 'me/profile', ...lazy(() => import('@/features/me/ProfilePage')) },
  { path: 'me/account', ...lazy(() => import('@/features/me/AccountPage')) },
  { path: 'me/settings', ...lazy(() => import('@/features/me/SettingsPage')) },
  { path: 'me/team-join', ...lazy(() => import('@/features/me/TeamJoinPage')) },

  { path: 'manage', ...lazy(() => import('@/features/manage/ManageHomePage')) },
  { path: 'manage/activities/new', ...lazy(() => import('@/features/manage/CreateActivityPage')) },
  { path: 'manage/activities/:activityId', ...lazy(() => import('@/features/manage/ManagedActivityPage')) },
  {
    path: 'manage/activities/:activityId/setup',
    ...lazy(() => import('@/features/manage/ActivitySetupPage')),
  },
  {
    path: 'manage/activities/:activityId/registrations',
    element: <DutyRoute kind="registration" />,
    children: [{ index: true, ...lazy(() => import('@/features/manage-people/ManagedRegistrationsPage')), }],
  },
  {
    path: 'manage/activities/:activityId/guests',
    element: <DutyRoute kind="registration" />,
    children: [{ index: true, ...lazy(() => import('@/features/manage-people/GuestsPage')), }],
  },
  {
    path: 'manage/activities/:activityId/allocation',
    element: <DutyRoute kind="registration" />,
    children: [{ index: true, ...lazy(() => import('@/features/manage-people/AllocationPage')), }],
  },
  {
    path: 'manage/activities/:activityId/onsite',
    element: <DutyRoute kind="attendance" />,
    children: [{ index: true, ...lazy(() => import('@/features/manage-people/OnsitePage')), }],
  },
  {
    path: 'manage/activities/:activityId/settlement',
    element: <DutyRoute kind="settlement" />,
    children: [{ index: true, ...lazy(() => import('@/features/settlement/SettlementPage')), }],
  },
  {
    path: 'manage/activities/:activityId/time-settlement',
    ...lazy(() => import('@/features/settlement/TimeSettlementPage')),
  },
  {
    path: 'manage/activities/:activityId/time-corrections',
    ...lazy(() => import('@/features/settlement/TimeCorrectionsPage')),
  },
  {
    path: 'manage/activities/:activityId/outcomes',
    ...lazy(() => import('@/features/outcomes/OutcomesPage')),
  },
  { path: 'manage/jobs', ...lazy(() => import('@/features/outcomes/BatchJobsPage')) },
  { path: 'manage/jobs/:jobId', ...lazy(() => import('@/features/outcomes/BatchJobDetailPage')) },
];

const entries: RouteObject[] = [
  {
    path: '/login',
    hydrateFallbackElement: <BootScreen />,
    ...lazy(() => import('@/features/auth/LoginPage')),
  },
  { path: '/phone-change', ...lazy(() => import('@/features/auth/VerifyPhoneChangePage')) },
  { path: '/forgot-password', ...lazy(() => import('@/features/auth/ResetPasswordPage')) },
  { path: '/auth/wecom/callback', ...lazy(() => import('@/features/auth/WecomCallbackPage')) },
  { path: '/auth/bind', ...lazy(() => import('@/features/auth/BindPage')) },
  {
    element: <RequireAuth />,
    // 首屏路由分片加载完成前显示启动画面（否则是一帧空白，并触发 HydrateFallback 警告）。
    hydrateFallbackElement: <BootScreen />,
    children: [{ element: <AppLayout />, children: memberRoutes }],
  },
  { path: '*', element: <NotFoundPage /> },
];

export const routes: RouteObject[] = entries.map(route => ({ ErrorBoundary: RouteFailure, ...route }));

if (import.meta.env.VITE_HASH_ROUTER === 'true') restoreEncodedScanHash(import.meta.env.BASE_URL);
captureWecomReturn();
export const router = import.meta.env.VITE_HASH_ROUTER === 'true'
  ? createHashRouter(routes)
  : createBrowserRouter(routes, { basename: import.meta.env.BASE_URL });
