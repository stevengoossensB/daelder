import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { AccessProvider } from '@/components/access-provider';
import { AppSidebar, MobileHeader } from '@/components/app-sidebar';
import { SidebarInset, SidebarProvider } from '@/components/ui/sidebar';
import { getSession, getSessionRole, requireSessionCtx } from '@/lib/session';
import { shownAdministration } from '@/lib/shown-administration';
import { getAdministration, needsOnboarding } from '@/services/administration';
import { getLegalFormProfile } from '@/services/legal-form';
import { getWorkCounts } from '@/services/reports';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireSessionCtx();
  // A new owner goes through the first setup before seeing the app.
  if (await needsOnboarding(ctx)) redirect('/start');
  const [administration, session, counts, cookieStore, role, profile] = await Promise.all([getAdministration(ctx), getSession(), getWorkCounts(ctx), cookies(), getSessionRole(), getLegalFormProfile(ctx)]);
  return (
    // The menu remembers whether it was collapsed (cookie set by SidebarProvider).
    <SidebarProvider defaultOpen={cookieStore.get('sidebar_state')?.value !== 'false'}>
      <AppSidebar administrationName={administration.name} country={administration.bookkeepingCountry} vatPeriod={administration.vatPeriod} hasPartners={profile.hasPartners} result={profile.words.result} userName={session?.user.name ?? ''} role={role} counts={{ bank: counts.unprocessedCount, purchases: counts.purchaseDraftCount }} />
      <SidebarInset>
        <MobileHeader />
        <div className="@container/main flex-1 px-4 pt-5 pb-10 md:px-8" {...shownAdministration(ctx.administrationId)}>
          <AccessProvider role={role}>{children}</AccessProvider>
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
