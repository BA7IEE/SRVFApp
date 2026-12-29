import { useLocation, useNavigate } from 'react-router-dom';

export function useManagementReturn(id: string) {
  const { state } = useLocation();
  const navigate = useNavigate();
  return id && state?.managementListId === id ? () => navigate(-1) : undefined;
}
