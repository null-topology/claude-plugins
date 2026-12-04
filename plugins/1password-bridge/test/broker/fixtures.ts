/**
 * Synthetic 1Password data for the broker tests. Ids are made up; values are
 * marked `synthetic` so a test can assert none of them leaks.
 */

import { accountClient, type AccountClient, type ItemInfo, type SdkClient, type VaultInfo } from '../../src/broker/onepassword.ts';

/** What the fake `getItem` throws for an id its vault does not hold: no wording any code may key on. */
export const UNRECOGNISED_SDK_ERROR = 'synthetic SDK failure 0x2a';

export const VAULT = { id: 'qwertyuiopasdfghjklzxcvbnm', title: 'Deploy' };
export const OTHER_VAULT = { id: 'mnbvcxzlkjhgfdsapoiuytrewq', title: 'Private' };

export const ITEM_ID = 'abcdefghijklmnopqrstuvwxyz';
export const TOKEN_ID = 'bbbbbbbbbbbbbbbbbbbbbbbbbb';
export const TOTP_ID = 'TOTP_cccccccccccccccccccccccccc';
export const TOKEN_VALUE = 'synthetic-api-token-value';
export const PASSWORD_VALUE = 'synthetic-password-1';
export const NOTES_VALUE = 'synthetic notes of the item';

/**
 * A Login as the 1Password app creates it: username, password, a one-time
 * password, and a token in the untitled default section `add more`.
 */
export function loginItem(code = '123456'): ItemInfo {
  return {
    id: ITEM_ID,
    title: 'Deploy server',
    category: 'Login',
    notes: NOTES_VALUE,
    sections: [{ id: 'add more', title: '' }],
    fields: [
      { id: 'username', title: 'username', fieldType: 'Text', value: 'synthetic-user' },
      { id: 'password', title: 'password', fieldType: 'Concealed', value: PASSWORD_VALUE },
      {
        id: TOTP_ID,
        title: 'one-time password',
        fieldType: 'Totp',
        value: 'otpauth://totp/synthetic?secret=SYNTHETICSEED',
        details: { type: 'Otp', content: { code } },
      },
      { id: TOKEN_ID, title: 'api token', sectionId: 'add more', fieldType: 'Concealed', value: TOKEN_VALUE },
    ],
  };
}

/** Two fields titled `token` in two titled sections, and a short secret. */
export function servicesItem(): ItemInfo {
  return {
    id: 'dddddddddddddddddddddddddd',
    title: 'Services',
    category: 'ApiCredentials',
    notes: '',
    sections: [
      { id: 'sec1', title: 'Staging' },
      { id: 'sec2', title: 'Production' },
    ],
    fields: [
      { id: 'f1', title: 'token', sectionId: 'sec1', fieldType: 'Concealed', value: 'synthetic-staging-token' },
      { id: 'f2', title: 'token', sectionId: 'sec2', fieldType: 'Concealed', value: 'synthetic-production-token' },
      { id: 'f3', title: 'pin', fieldType: 'Concealed', value: 'syn' },
      { id: 'f4', title: 'Region', fieldType: 'Text', value: 'synthetic-region' },
      { id: 'f5', title: 'region', fieldType: 'Text', value: 'synthetic-region-lower' },
    ],
  };
}

export function sshItem(): ItemInfo {
  return {
    id: 'eeeeeeeeeeeeeeeeeeeeeeeeee',
    title: 'Deploy key',
    category: 'SshKey',
    notes: '',
    sections: [],
    fields: [
      {
        id: 'private_key',
        title: 'private key',
        fieldType: 'SshKey',
        value: 'synthetic-private-key-material',
        details: { type: 'SshKey', content: { publicKey: 'ssh-ed25519 SYNTHETICPUBLIC', fingerprint: 'SHA256:synthetic', keyType: 'Ed25519' } },
      },
    ],
  };
}

export function noteItem(): ItemInfo {
  return { id: 'ffffffffffffffffffffffffff', title: 'Recovery', category: 'SecureNote', notes: NOTES_VALUE, sections: [], fields: [] };
}

/** Two items share the title `Dup`. */
export function duplicateItems(): ItemInfo[] {
  return [
    { id: 'gggggggggggggggggggggggggg', title: 'Dup', category: 'Password', notes: '', sections: [], fields: [] },
    { id: 'hhhhhhhhhhhhhhhhhhhhhhhhhh', title: 'Dup', category: 'Password', notes: '', sections: [], fields: [] },
  ];
}

export interface FakeAccount extends AccountClient {
  /** Every call, as `listVaults`, `listItems <vault>`, `getItem <vault> <item>` or `getOutlines <vault> <item,…>`. */
  calls: string[];
  /** The items of each vault by vault id; tests may replace them between calls. */
  items: Map<string, ItemInfo[]>;
}

export function fakeAccount(
  vaults: VaultInfo[] = [VAULT, OTHER_VAULT],
  items: Record<string, ItemInfo[]> = {
    [VAULT.id]: [loginItem(), servicesItem(), sshItem(), noteItem(), ...duplicateItems()],
    [OTHER_VAULT.id]: [],
  },
): FakeAccount {
  const calls: string[] = [];
  const map = new Map(Object.entries(items));
  return {
    calls,
    items: map,
    async listVaults() {
      calls.push('listVaults');
      return vaults.map((v) => ({ ...v }));
    },
    async listItems(vaultId) {
      calls.push(`listItems ${vaultId}`);
      return (map.get(vaultId) ?? []).map((i) => ({ id: i.id, title: i.title, category: i.category }));
    },
    async getItem(vaultId, itemId) {
      calls.push(`getItem ${vaultId} ${itemId}`);
      const item = (map.get(vaultId) ?? []).find((i) => i.id === itemId);
      // As the SDK does for an id the vault does not hold: an error `mapError` does not recognise.
      if (item === undefined) throw new Error(UNRECOGNISED_SDK_ERROR);
      return structuredClone(item);
    },
    async getOutlines(vaultId, itemIds) {
      calls.push(`getOutlines ${vaultId} ${itemIds.join(',')}`);
      // Full items, values included, go through the real adapter: a search test sees what the SDK would hand it.
      return accountClient(fullItemsSdk(map.get(vaultId) ?? [])).getOutlines(vaultId, itemIds);
    },
  };
}

/** An SDK client whose `getAll` answers with whole items, values and notes included, and `itemNotFound` for the rest. */
export function fullItemsSdk(held: readonly ItemInfo[]): SdkClient {
  return {
    vaults: { list: async () => [] },
    items: {
      list: async () => [],
      get: async () => {
        throw new Error(UNRECOGNISED_SDK_ERROR);
      },
      getAll: async (_vaultId, itemIds) => ({
        individualResponses: itemIds.map((id) => {
          const item = held.find((i) => i.id === id);
          return item === undefined ? { error: { type: 'itemNotFound' } } : { content: structuredClone(item), error: null };
        }),
      }),
    },
  };
}

/** Every secret string the fixture items carry: field values, notes, and string leaves of field details' content (not its type tag). */
export function fixtureSecrets(items: readonly ItemInfo[]): string[] {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') out.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === 'object' && v !== null) Object.values(v).forEach(walk);
  };
  for (const item of items) {
    if (item.notes !== '') out.add(item.notes);
    for (const f of item.fields) {
      out.add(f.value);
      walk((f.details as { content?: unknown } | undefined)?.content);
    }
  }
  return [...out];
}
