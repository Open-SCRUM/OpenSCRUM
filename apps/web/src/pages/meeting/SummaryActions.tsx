import { Check, Copy, Download } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

/**
 * The two ways to take a meeting's summary away: copy it as plain text, or
 * download it as a file from `csvPath`. The file is a CSV unless
 * `downloadLabel` says otherwise, as it does for a Markdown one.
 */
export function SummaryActions({
  text,
  csvPath,
  downloadLabel,
}: {
  text: string;
  csvPath: string;
  downloadLabel?: string;
}) {
  const { t } = useTranslation('meeting');
  const [copied, setCopied] = useState(false);

  return (
    <div className="flex flex-wrap gap-2">
      <Button
        variant="outline"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          } catch {
            // Browsers only allow copying on HTTPS or localhost. On a plain
            // HTTP address, show the text so it can be copied by hand.
            prompt(t('summary.copyPrompt'), text);
          }
        }}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? t('summary.copied') : t('summary.copy')}
      </Button>
      <Button asChild variant="outline">
        <a href={csvPath} download>
          <Download />
          {downloadLabel ?? t('summary.downloadCsv')}
        </a>
      </Button>
    </div>
  );
}
