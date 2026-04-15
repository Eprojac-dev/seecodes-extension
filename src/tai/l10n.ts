import { getTranslations } from '../l10n';

export function getTaiL10n(language: string): Record<string, string> {
  return getTranslations(language);
}
