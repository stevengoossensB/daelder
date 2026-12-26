import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AppSidebar, MobileHeader } from '@/components/app-sidebar';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { getSession, requireSessionCtx } from '@/lib/session';
import { getAdministration, needsOnboarding } from '@/services/administration';
import { getWorkCounts } from '@/services/reports';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireSessionCtx();
  // A new owner goes through the first setup before seeing the app.
  if (await needsOnboarding(ctx)) redirect('/start');
  const [administration, session, counts, cookieStore] = await Promise.all([getAdministration(ctx), getSession(), getWorkCounts(ctx), cookies()]);
  return (
    // The menu remembers whether it was collapsed (cookie set by SidebarProvider).
    <SidebarProvider defaultOpen={cookieStore.get('sidebar_state')?.value !== 'false'}>
      <AppSidebar administrationName={administration.name} country={administration.bookkeepingCountry} vatPeriod={administration.vatPeriod} userName={session?.user.name ?? ''} counts={{ bank: counts.unprocessedCount, purchases: counts.purchaseDraftCount }} />
      <SidebarInset>
        <MobileHeader />
        <div className="@container/main flex-1 px-4 pt-5 pb-10 md:px-8">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  );
}
