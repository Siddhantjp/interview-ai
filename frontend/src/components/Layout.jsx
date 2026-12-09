import { useLocation } from 'react-router-dom';
import { MotionConfig } from 'motion/react';
import Navbar from './Navbar';
import CommandPalette from './CommandPalette';
import SessionHydrator from './SessionHydrator';
import { useAuth } from '../context/AuthContext';
import { Ambient, RouteCurtain, usePointerFill } from '../ui/fx';

/** Screens that own the whole viewport (the sign-in family is a full-bleed composition). */
const FULL_BLEED = ['/login', '/register', '/forgot-password', '/reset-password', '/verify-email'];

/**
 * The shell: no sidebar. The page owns the full width of a 12-column grid (its guides are faintly
 * visible), a slim header says where you are, and the journey lives in a dock at the bottom. Between
 * screens a shutter curtain sweeps up. Motion follows the OS "reduce motion" setting throughout.
 */
export default function Layout({ children }) {
  const { status } = useAuth();
  const { pathname } = useLocation();
  const signedIn = status === 'authenticated';
  const bleed = FULL_BLEED.includes(pathname);
  const section = pathname.split('/')[1] || 'home';
  usePointerFill();

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative min-h-screen bg-ink-950 text-ink-200">
        <Ambient grid={!bleed} />
        <Navbar />
        <CommandPalette />
        <SessionHydrator />
        <RouteCurtain routeKey={section} />
        <main className={bleed ? 'relative' : `relative mx-auto max-w-[1440px] px-[var(--gutter)] ${signedIn ? 'pb-36 pt-20' : 'py-10'}`}>{children}</main>
      </div>
    </MotionConfig>
  );
}
