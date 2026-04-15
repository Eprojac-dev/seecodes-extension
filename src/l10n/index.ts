import { en } from './en';
import { es } from './es';
import { zh } from './zh';
import { ar } from './ar';
import { fr } from './fr';
import { ru } from './ru';
import { de } from './de';
import { pt } from './pt';
import { hi } from './hi';

export function getTranslations(lang: string): Record<string, string> {
    const lower = String(lang || 'en').toLowerCase();
    if (lower.startsWith('es')) return es;
    if (lower.startsWith('zh')) return zh;
    if (lower.startsWith('ar')) return ar;
    if (lower.startsWith('fr')) return fr;
    if (lower.startsWith('ru')) return ru;
    if (lower.startsWith('de')) return de;
    if (lower.startsWith('pt')) return pt;
    if (lower.startsWith('hi')) return hi;
    return en;
}
