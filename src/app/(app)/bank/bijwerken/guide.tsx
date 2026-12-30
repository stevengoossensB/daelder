import type { BankGuide } from '@/core/bank-guides';

/** How to download the file at one bank. A bank without a readable format gets a message instead of steps. */
export function GuideSteps({ guide }: { guide: BankGuide }) {
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="bank-guide">
      {guide.readable ? (
        <ol className="flex list-decimal flex-col gap-1 pl-5">
          {guide.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      ) : (
        guide.steps.map((s) => <p key={s}>{s}</p>)
      )}
      {guide.note && <p className="text-muted-foreground">{guide.note}</p>}
      {guide.url && (
        <p>
          <a className="inline-flex min-h-10 items-center underline underline-offset-4 hover:decoration-2" href={guide.url} target="_blank" rel="noopener">
            Uitleg van {guide.name}
          </a>
        </p>
      )}
    </div>
  );
}
