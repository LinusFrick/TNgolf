'use client';
import dynamic from 'next/dynamic';
import Header from './components/Header';
import { useTheme } from './components/useTheme';

// Bollen läser själv scroll-positionen i sin render-loop, så layouten behöver
// aldrig renderas om när man scrollar.
const GolfBall = dynamic(() => import('./components/GolfBall'), { ssr: false });

export default function ClientLayout({ children }) {
  const theme = useTheme();

  return (
    <>
      <div className="fixed inset-0 z-[1] pointer-events-none" aria-hidden="true">
        <GolfBall theme={theme} />
      </div>

      <div className="relative z-50">
        <Header />
        {children}
      </div>
    </>
  );
}
