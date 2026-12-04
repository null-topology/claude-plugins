import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { describeItem } from '../../src/broker/lookup.ts';
import { accountClient, connectDesktop, INTEGRATION_NAME, type SdkClient, type SdkModule } from '../../src/broker/onepassword.ts';
import { encodeLine, parseResponse, type Response } from '../../src/protocol.ts';
import { parseItemRef } from '../../src/ref.ts';
import * as stub from '../../src/sdk-core-stub.ts';
import { VERSION } from '../../src/version.ts';

function fakeSdkClient(calls: unknown[][]): SdkClient {
  return {
    vaults: {
      async list() {
        calls.push(['vaults.list']);
        return [{ id: 'v1', title: 'Vault', description: 'ignored' } as { id: string; title: string }];
      },
    },
    items: {
      async list(vaultId, ...filters) {
        calls.push(['items.list', vaultId, ...filters]);
        return [{ id: 'i1', title: 'Item', category: 'Login', vaultId, websites: [] } as { id: string; title: string; category: string }];
      },
      async get(vaultId, itemId) {
        calls.push(['items.get', vaultId, itemId]);
        return {
          id: itemId,
          title: 'Item',
          category: 'Login',
          vaultId,
          notes: 'synthetic notes',
          tags: ['ignored'],
          sections: [{ id: 's1', title: 'Section' }],
          fields: [
            { id: 'f1', title: 'token', sectionId: 's1', fieldType: 'Concealed', value: 'synthetic-value' },
            { id: 'f2', title: 'otp', fieldType: 'Totp', value: 'otpauth://synthetic', details: { type: 'Otp', content: { code: '000000' } } },
          ],
        };
      },
      async getAll(vaultId, itemIds) {
        calls.push(['items.getAll', vaultId, itemIds]);
        return { individualResponses: [] };
      },
    },
  };
}

describe('accountClient', () => {
  test('lists vaults as id and title', async () => {
    const calls: unknown[][] = [];
    assert.deepEqual(await accountClient(fakeSdkClient(calls)).listVaults(), [{ id: 'v1', title: 'Vault' }]);
    assert.deepEqual(calls, [['vaults.list']]);
  });

  test('carries the vault type when the SDK reports one, and drops a null one', async () => {
    const sdk = fakeSdkClient([]);
    sdk.vaults.list = async () => [
      { id: 'v1', title: 'Private', vaultType: 'personal' },
      { id: 'v2', title: 'Shared', vaultType: null },
      { id: 'v3', title: 'Old' },
    ];
    assert.deepEqual(await accountClient(sdk).listVaults(), [
      { id: 'v1', title: 'Private', vaultType: 'personal' },
      { id: 'v2', title: 'Shared' },
      { id: 'v3', title: 'Old' },
    ]);
  });

  test('lists only active items, as id, title and category', async () => {
    const calls: unknown[][] = [];
    assert.deepEqual(await accountClient(fakeSdkClient(calls)).listItems('v1'), [{ id: 'i1', title: 'Item', category: 'Login' }]);
    assert.deepEqual(calls, [['items.list', 'v1', { type: 'ByState', content: { active: true, archived: false } }]]);
  });

  test('gets an item with its notes, sections and fields', async () => {
    const calls: unknown[][] = [];
    const item = await accountClient(fakeSdkClient(calls)).getItem('v1', 'i1');
    assert.deepEqual(item, {
      id: 'i1',
      title: 'Item',
      category: 'Login',
      notes: 'synthetic notes',
      sections: [{ id: 's1', title: 'Section' }],
      fields: [
        { id: 'f1', title: 'token', sectionId: 's1', fieldType: 'Concealed', value: 'synthetic-value' },
        { id: 'f2', title: 'otp', fieldType: 'Totp', value: 'otpauth://synthetic', details: { type: 'Otp', content: { code: '000000' } } },
      ],
    });
    assert.deepEqual(calls, [['items.get', 'v1', 'i1']]);
  });
});

const LOGIN_ID = 'kkkkkkkkkkkkkkkkkkkkkkkkkk';

/** An SDK client whose one item comes back with nulls where its JSON leaves an optional field unset. */
function nullishSdkClient(): SdkClient {
  return {
    vaults: {
      async list() {
        return [{ id: 'v1', title: 'Vault' }];
      },
    },
    items: {
      async list() {
        return [{ id: LOGIN_ID, title: 'Login', category: 'Login' }];
      },
      async get(_vaultId, itemId) {
        return {
          id: itemId,
          title: 'Login',
          category: 'Login',
          notes: null,
          sections: [
            { id: 's1', title: 'Extra' },
            { id: 's2', title: null },
          ],
          fields: [
            { id: 'username', title: 'username', sectionId: null, fieldType: 'Text', value: 'synthetic-user', details: null },
            { id: 'password', title: 'password', sectionId: null, fieldType: 'Concealed', value: 'synthetic-password' },
            { id: 'f3', title: 'token', sectionId: 's1', fieldType: 'Concealed', value: 'synthetic-token-value' },
          ],
        };
      },
      async getAll(vaultId, itemIds) {
        // The SDK's JSON leaves the unset half of each entry as null; an error carries text that must not travel.
        return {
          individualResponses: await Promise.all(
            itemIds.map(async (id) =>
              id === LOGIN_ID
                ? { content: await nullishSdkClient().items.get(vaultId, id), error: null }
                : id === 'missing'
                  ? { content: null, error: { type: 'itemNotFound' } }
                  : id === 'broken'
                    ? { error: { type: 'internal', message: 'synthetic SDK detail synthetic-token-value' } }
                    : { content: null, error: null },
            ),
          ),
        };
      },
    },
  };
}

describe('getOutlines', () => {
  test('reads several items in one getAll call and keeps no value, note or detail', async () => {
    const calls: unknown[][] = [];
    const sdk = fakeSdkClient(calls);
    const full = await sdk.items.get('v1', 'i1');
    sdk.items.getAll = async (vaultId, itemIds) => {
      calls.push(['items.getAll', vaultId, itemIds]);
      return { individualResponses: itemIds.map(() => ({ content: structuredClone(full) })) };
    };
    calls.length = 0;
    const outlines = await accountClient(sdk).getOutlines('v1', ['i1', 'i2']);
    assert.deepEqual(calls, [['items.getAll', 'v1', ['i1', 'i2']]]);
    assert.equal(outlines.skipped, 0);
    assert.deepEqual(outlines.items[0], {
      id: 'i1',
      title: 'Item',
      category: 'Login',
      sections: [{ id: 's1', title: 'Section' }],
      fields: [
        { id: 'f1', title: 'token', sectionId: 's1', fieldType: 'Concealed' },
        { id: 'f2', title: 'otp', fieldType: 'Totp' },
      ],
    });
    const text = JSON.stringify(outlines);
    for (const secret of ['synthetic-value', 'otpauth://synthetic', '000000', 'synthetic notes', 'ignored', 'vaultId']) {
      assert.equal(text.includes(secret), false, secret);
    }
  });

  test('an entry with an error counts as skipped even when it also carries an item; neither is copied', async () => {
    const calls: unknown[][] = [];
    const sdk = fakeSdkClient(calls);
    const full = await sdk.items.get('v1', 'i1');
    sdk.items.getAll = async (_vaultId, itemIds) => ({
      individualResponses: itemIds.map((id) =>
        id === 'i2'
          ? { content: { ...structuredClone(full), id: 'i2', title: 'Half read' }, error: { type: 'internal', message: 'synthetic-error-text' } }
          : { content: structuredClone(full), error: null },
      ),
    });
    const outlines = await accountClient(sdk).getOutlines('v1', ['i1', 'i2']);
    assert.equal(outlines.skipped, 1);
    assert.deepEqual(outlines.items.map((i) => i.id), ['i1']);
    const text = JSON.stringify(outlines);
    for (const absent of ['synthetic-error-text', 'Half read', 'internal']) assert.equal(text.includes(absent), false, absent);
  });

  test('an entry with null error and an item counts as read; an error or an empty entry counts as skipped, its text dropped', async () => {
    const outlines = await accountClient(nullishSdkClient()).getOutlines('v1', [LOGIN_ID, 'missing', 'broken', 'empty']);
    assert.equal(outlines.skipped, 3);
    assert.deepEqual(outlines.items, [
      {
        id: LOGIN_ID,
        title: 'Login',
        category: 'Login',
        sections: [
          { id: 's1', title: 'Extra' },
          { id: 's2', title: '' },
        ],
        fields: [
          { id: 'username', title: 'username', fieldType: 'Text' },
          { id: 'password', title: 'password', fieldType: 'Concealed' },
          { id: 'f3', title: 'token', sectionId: 's1', fieldType: 'Concealed' },
        ],
      },
    ]);
    const text = JSON.stringify(outlines);
    for (const secret of ['synthetic', 'itemNotFound', 'internal']) assert.equal(text.includes(secret), false, secret);
  });
});

describe('SDK nulls', () => {
  test('a field outside any section, sent with sectionId null, lists without sectionId and the answer parses', async () => {
    const description = await describeItem(accountClient(nullishSdkClient()), parseItemRef('op://Vault/Login'));
    const [username, password, token] = description.fields;
    assert.equal(username !== undefined && 'sectionId' in username, false);
    assert.equal(password !== undefined && 'sectionId' in password, false);
    assert.equal(token?.sectionId, 's1');
    assert.equal(token?.section, 'Extra');
    const answer: Response = { ok: true, op: 'fields', ...description };
    assert.deepEqual(parseResponse(encodeLine(answer).trimEnd(), 'fields'), answer);
  });

  test('getItem drops null section ids and details, and reads null notes and section titles as empty', async () => {
    const item = await accountClient(nullishSdkClient()).getItem('v1', LOGIN_ID);
    assert.deepEqual(item, {
      id: LOGIN_ID,
      title: 'Login',
      category: 'Login',
      notes: '',
      sections: [
        { id: 's1', title: 'Extra' },
        { id: 's2', title: '' },
      ],
      fields: [
        { id: 'username', title: 'username', fieldType: 'Text', value: 'synthetic-user' },
        { id: 'password', title: 'password', fieldType: 'Concealed', value: 'synthetic-password' },
        { id: 'f3', title: 'token', sectionId: 's1', fieldType: 'Concealed', value: 'synthetic-token-value' },
      ],
    });
  });
});

describe('connectDesktop', () => {
  test('creates a desktop-authenticated client for the account under the plugin name and version', async () => {
    const configs: unknown[] = [];
    class FakeDesktopAuth {
      accountName: string;
      constructor(accountName: string) {
        this.accountName = accountName;
      }
    }
    const sdk: SdkModule = {
      DesktopAuth: FakeDesktopAuth,
      async createClient(config) {
        configs.push(config);
        return fakeSdkClient([]);
      },
    };
    const client = await connectDesktop('ACCOUNTUUID', async () => sdk);
    assert.equal(configs.length, 1);
    const config = configs[0] as { auth: unknown; integrationName: string; integrationVersion: string };
    assert.ok(config.auth instanceof FakeDesktopAuth);
    assert.equal((config.auth as FakeDesktopAuth).accountName, 'ACCOUNTUUID');
    assert.equal(config.integrationName, INTEGRATION_NAME);
    assert.equal(INTEGRATION_NAME, '1Password Bridge');
    assert.equal(config.integrationVersion, VERSION);
    assert.deepEqual(await client.listVaults(), [{ id: 'v1', title: 'Vault' }]);
  });

  test('a failed connect rejects with the SDK error', async () => {
    const sdk: SdkModule = {
      DesktopAuth: class {
        accountName: string;
        constructor(accountName: string) {
          this.accountName = accountName;
        }
      },
      async createClient() {
        throw new Error('IPC operation failed: -3');
      },
    };
    await assert.rejects(connectDesktop('ACCOUNTUUID', async () => sdk), /IPC operation failed: -3/);
  });
});

describe('sdk-core stub', () => {
  test('every wasm core entry point refuses', async () => {
    const message = /1password-bridge ships desktop authentication only/;
    await assert.rejects(async () => stub.init_client('{}'), message);
    await assert.rejects(async () => stub.init_client_oidc('{}', async () => ''), message);
    await assert.rejects(async () => stub.invoke('{}'), message);
    assert.throws(() => stub.invoke_sync('{}'), message);
    assert.throws(() => stub.release_client('id'), message);
  });
});
