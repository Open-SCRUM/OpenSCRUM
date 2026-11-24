import { RETRO_TEMPLATES, type RetroColumn, type RetroPhase } from '@openscrum/shared';
import { useTranslation } from 'react-i18next';

/** The built-in columns, by the key their cards refer to. */
const BUILT_IN_COLUMNS = new Map<string, RetroColumn>(
  RETRO_TEMPLATES.flatMap((template) => template.columns as readonly RetroColumn[]).map((column) => [
    column.key,
    column,
  ]),
);

/** The words of the retrospective pages that more than one of them use. */
export function useRetroText() {
  const { t } = useTranslation('retrospectives');

  return {
    /** "Write", "Group", "Vote" or "Discuss". */
    phase: (phase: RetroPhase) => t(`phases.${phase}`),
    /** The name of a built-in template, such as "Start / Stop / Continue". */
    template: (id: string) => t(`templates.${id}`),
    /**
     * A column in the person's language. A built-in column, and its prompt, are
     * translated as long as they still read as they were made; columns a team
     * typed stay as typed. Cards refer to a column by its key, which never changes.
     */
    column: (column: RetroColumn): RetroColumn => {
      const original = BUILT_IN_COLUMNS.get(column.key);
      if (!original || original.name !== column.name) return column;
      return {
        ...column,
        name: t(`columns.${column.key}.name`),
        ...(column.prompt !== undefined &&
          column.prompt === original.prompt && { prompt: t(`columns.${column.key}.prompt`) }),
      };
    },
  };
}
