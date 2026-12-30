import { HeronMark } from '@/components/icons';
import { LanguageLinks } from '@/components/language-choice';
import { ThemeToggle } from '@/components/theme-toggle';

/** Layout for the screens before the app itself: the form on the left, a large heron in the corner. */
export function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="relative isolate min-h-svh overflow-hidden px-6 pt-8 pb-72 md:px-16 md:pt-10 md:pb-16">
      <HeronMark large className="pointer-events-none absolute -right-[3%] -bottom-8 -z-10 h-auto w-[62vw] max-w-[min(50rem,85svh)] min-w-60 max-md:w-60" />
      <div className="flex h-11 items-center justify-between">
        <span className="text-lg font-bold">Daelder</span>
        <div className="flex items-center gap-4"><LanguageLinks /><ThemeToggle /></div>
      </div>
      <div className="mt-8 max-w-md md:mt-[min(16vh,8rem)]">{children}</div>
    </main>
  );
}
