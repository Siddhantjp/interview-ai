import { useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { useSession } from '../context/SessionContext';
import { getActiveResume } from '../api/resumeApi';
import { listJobDescriptions } from '../api/jobDescriptionApi';
import { getOnboarding } from '../api/onboardingApi';

/**
 * Working state (which resume, which role) lives in this browser, so a returning user on a new device
 * used to look brand new ("add a job description first"). Once signed in, fill in whatever is missing
 * from the server. It only ever fills gaps: a choice the user made here is never overwritten.
 */
export default function SessionHydrator() {
  const { status, user } = useAuth();
  const { session, setSession } = useSession();
  const need = status === 'authenticated' && (!session?.resumeId || !session?.jdId || !session?.onboarded);

  useEffect(() => {
    if (!need) return undefined;
    let cancelled = false;
    Promise.allSettled([getActiveResume(), listJobDescriptions(), getOnboarding()]).then(([r, j, o]) => {
      if (cancelled) return;
      const resumeId = r.status === 'fulfilled' ? r.value?.data?.data?.id : null;
      const jd = j.status === 'fulfilled' ? (j.value || []).find((x) => x.status === 'ready') : null;
      const onboarded = o.status === 'fulfilled' && (o.value?.status === 'completed' || o.value?.profile?.onboarding_status === 'completed');
      setSession((prev) => ({
        ...(prev || {}),
        resumeId: prev?.resumeId || resumeId || undefined,
        jdId: prev?.jdId || jd?.id || undefined,
        onboarded: prev?.onboarded || onboarded || undefined,
      }));
    });
    return () => {
      cancelled = true;
    };
    // Once per sign-in: re-running on every session change would refetch after each step.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, user?.id]);

  return null;
}
