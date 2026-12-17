import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import * as stringsModule from '../src/strings.ts';
import { STRINGS, strings } from '../src/strings.ts';

describe('strings', () => {
  test('both tables have the same keys and no empty value', () => {
    assert.deepEqual(Object.keys(STRINGS.uk).sort(), Object.keys(STRINGS.en).sort());
    for (const [lang, table] of Object.entries(STRINGS)) {
      for (const [key, value] of Object.entries(table)) {
        assert.ok(typeof value === 'string' && value.trim() !== '', `${lang}.${key} is empty`);
      }
    }
  });

  test('the uk table is the approved one', () => {
    assert.deepEqual(STRINGS.uk, {
      title: 'Bitwarden Bridge',
      session: 'Сесія',
      sessionId: 'ID сесії',
      agent: 'Агент',
      startDir: 'Стартова тека',
      rowAccount: 'Обліковий запис',
      rowVault: 'Сховище',
      rowFolder: 'Тека',
      rowCollections: 'Колекції',
      rowItem: 'Запис',
      rowReprompt: 'Повторний запит головного пароля',
      repromptOn: 'увімкнено',
      rowField: 'Поле',
      type: 'Тип',
      ticket: 'Квиток',
      command: 'Команда',
      commandLiteral: 'Команда з цим квитком',
      expand: 'Показати повністю',
      approve: 'Погодити',
      deny: 'Відхилити',
      notePlain: 'не секрет, видається відкрито',
      noteShort: 'секрет коротший за 8 символів, НЕ маскується',
      noteMasked: 'секрет, буде замасковано у виводі Bash',
    });
  });

  test('the en table', () => {
    assert.deepEqual(STRINGS.en, {
      title: 'Bitwarden Bridge',
      session: 'Session',
      sessionId: 'Session ID',
      agent: 'Agent',
      startDir: 'Started in',
      rowAccount: 'Account',
      rowVault: 'Vault',
      rowFolder: 'Folder',
      rowCollections: 'Collections',
      rowItem: 'Item',
      rowReprompt: 'Master password re-prompt',
      repromptOn: 'on',
      rowField: 'Field',
      type: 'Type',
      ticket: 'Ticket',
      command: 'Command',
      commandLiteral: 'Command naming this ticket',
      expand: 'Show all',
      approve: 'Approve',
      deny: 'Deny',
      notePlain: 'not a secret, returned in plain text',
      noteShort: 'secret shorter than 8 characters, NOT masked',
      noteMasked: 'secret, masked in Bash output',
    });
  });

  test('a known language picks its table, anything else falls back to en', () => {
    assert.equal(strings('uk'), STRINGS.uk);
    assert.equal(strings('en'), STRINGS.en);
    for (const lang of [undefined, '', 'fr', 'ru', 'english']) {
      assert.equal(strings(lang), STRINGS.en, String(lang));
    }
  });

  test('no desktop app setting label of the copied backend is left', () => {
    assert.deepEqual(Object.keys(stringsModule).sort(), ['STRINGS', 'strings']);
  });
});
