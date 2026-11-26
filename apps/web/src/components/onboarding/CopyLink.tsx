import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';

/** A button that copies an invitation link and briefly confirms that it did. */
export function CopyLink({ id, email }: { id: string; email: string }) {
  const { t } = useTranslation('team');
  const [copied, setCopied] = useState(false);
  const link = `${location.origin}/invitations/${id}`;

  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={t('invite.copyLinkFor', { email })}
      title={link}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(link);
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        } catch {
          // Browsers only allow copying on HTTPS or localhost. On a plain
          // HTTP address, show the link so it can be copied by hand.
          prompt(t('invite.copyPrompt'), link);
        }
      }}
    >
      {copied ? <Check /> : <Copy />}
      {copied ? t('invite.copied') : t('invite.copyLink')}
    </Button>
  );
}
