/**
 * Every user-facing string of the plugin, in each supported language. The
 * `uk` table is the approved wording; `en` is the default for any other
 * language setting.
 */

export type Language = 'en' | 'uk';

export interface Strings {
  /** The window title. */
  title: string;
  session: string;
  sessionId: string;
  rowAccount: string;
  rowVault: string;
  rowFolder: string;
  rowCollections: string;
  rowItem: string;
  rowReprompt: string;
  /** The value of the re-prompt row, shown only when the item has it on. */
  repromptOn: string;
  rowField: string;
  type: string;
  agent: string;
  startDir: string;
  ticket: string;
  command: string;
  /** The heading of a command that names the ticket id. */
  commandLiteral: string;
  expand: string;
  approve: string;
  deny: string;
  /** The type note of a field returned in plain text. */
  notePlain: string;
  /** The type note of a secret too short to mask. */
  noteShort: string;
  /** The type note of a secret masked in Bash output. */
  noteMasked: string;
}

export const STRINGS: Readonly<Record<Language, Readonly<Strings>>> = {
  en: {
    title: 'Bitwarden Bridge',
    session: 'Session',
    sessionId: 'Session ID',
    rowAccount: 'Account',
    rowVault: 'Vault',
    rowFolder: 'Folder',
    rowCollections: 'Collections',
    rowItem: 'Item',
    rowReprompt: 'Master password re-prompt',
    repromptOn: 'on',
    rowField: 'Field',
    type: 'Type',
    agent: 'Agent',
    startDir: 'Started in',
    ticket: 'Ticket',
    command: 'Command',
    commandLiteral: 'Command naming this ticket',
    expand: 'Show all',
    approve: 'Approve',
    deny: 'Deny',
    notePlain: 'not a secret, returned in plain text',
    noteShort: 'secret shorter than 8 characters, NOT masked',
    noteMasked: 'secret, masked in Bash output',
  },
  uk: {
    title: 'Bitwarden Bridge',
    session: 'Сесія',
    sessionId: 'ID сесії',
    rowAccount: 'Обліковий запис',
    rowVault: 'Сховище',
    rowFolder: 'Тека',
    rowCollections: 'Колекції',
    rowItem: 'Запис',
    rowReprompt: 'Повторний запит головного пароля',
    repromptOn: 'увімкнено',
    rowField: 'Поле',
    type: 'Тип',
    agent: 'Агент',
    startDir: 'Стартова тека',
    ticket: 'Квиток',
    command: 'Команда',
    commandLiteral: 'Команда з цим квитком',
    expand: 'Показати повністю',
    approve: 'Погодити',
    deny: 'Відхилити',
    notePlain: 'не секрет, видається відкрито',
    noteShort: 'секрет коротший за 8 символів, НЕ маскується',
    noteMasked: 'секрет, буде замасковано у виводі Bash',
  },
};

/** The table for `lang`; an unknown or missing language gets `en`. */
export function strings(lang: string | undefined): Readonly<Strings> {
  return lang === 'uk' ? STRINGS.uk : STRINGS.en;
}
