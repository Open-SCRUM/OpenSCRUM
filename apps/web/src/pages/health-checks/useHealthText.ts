import {
  DEFAULT_HEALTH_AREAS,
  HEALTH_RATINGS,
  type HealthAreaResult,
  type HealthRating,
  type HealthTrend,
} from '@openscrum/shared';
import { useTranslation } from 'react-i18next';

/**
 * The built-in areas, by the name they are stored with, and the key their
 * translations have in the message files. Areas are kept as the text they had
 * when the health check was made, so the English name is what identifies a
 * built-in one.
 */
const AREA_KEYS: Record<string, string> = {
  'Delivering value': 'deliveringValue',
  'Easy to release': 'easyToRelease',
  Fun: 'fun',
  'Health of codebase': 'codebase',
  Learning: 'learning',
  Mission: 'mission',
  'Pawns or players': 'pawnsOrPlayers',
  Speed: 'speed',
  'Suitable process': 'suitableProcess',
  Support: 'support',
  Teamwork: 'teamwork',
};

/** The words of the health check pages that more than one of them use. */
export function useHealthText() {
  const { t, i18n } = useTranslation('health-checks');

  return {
    /**
     * An area in the person's language. A built-in area, and what green and red
     * look like for it, are translated as long as they still read as they were
     * made; anything a team typed stays as typed.
     */
    area: <Area extends { name: string; green?: string; red?: string }>(area: Area): Area => {
      const key = AREA_KEYS[area.name];
      const original = DEFAULT_HEALTH_AREAS.find((entry) => entry.name === area.name);
      if (!key || !original) return area;
      return {
        ...area,
        name: t(`areas.${key}.name`),
        ...(area.green !== undefined && {
          green: area.green === original.green ? t(`areas.${key}.green`) : area.green,
        }),
        ...(area.red !== undefined && {
          red: area.red === original.red ? t(`areas.${key}.red`) : area.red,
        }),
      };
    },
    /** "Green", "Amber" or "Red". */
    rating: (rating: HealthRating) => t(`ratings.${rating}`),
    /** "Getting better", "The same" or "Getting worse". */
    trend: (trend: HealthTrend) => t(`trends.${trend}`),
    /** The same, for the middle of a sentence. */
    trendInline: (trend: HealthTrend) => t(`trends.${trend}`).toLocaleLowerCase(i18n.language),
    /** An area's result as one line: "2 green, 1 amber, 3 red". */
    resultLine: (result: HealthAreaResult) =>
      HEALTH_RATINGS.map((rating) => t(`resultLine.${rating}`, { votes: result.ratings[rating] })).join(', '),
  };
}
