/**
 * Unit tests for WCLService (src/services/wcl.ts) and WCLExplorer copy
 * (src/agents/wcl-explorer.ts) — specifically covering the wow:forever WCL lane
 * (issue #63):
 *   - `forever` instance host routing (https://forever.warcraftlogs.com/api/v2/client)
 *   - HTTP 401 typed NOT_AUTHENTICATED error with forever opt-in hint
 *   - Database-point rate-limit tracking (databasePointsSpentThisHour / databaseLimitPerHour)
 *   - Forever cooldown spell table loading (forever_skills.json + options override)
 *   - REPORT_PROBE_QUERY phase & HP fields
 *   - WCLExplorer active instance host/description prompt text
 *
 * All HTTP calls are mocked via the injected `fetch` option; no real WCL
 * credentials or network access are used.
 */
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import WCLService, {
  FOREVER_OPT_IN_URL,
  INSTANCE_HOSTS,
  WCLServiceError,
  describeWCLInstance,
} from '../../src/services/wcl.ts';
import { buildWCLExplorerCopy } from '../../src/agents/wcl-explorer.ts';

function makeTempCache(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wcl-unit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface RecordedCall {
  url: string;
  query?: string;
  variables?: Record<string, unknown>;
}

/** Build a mock fetch that handles OAuth token minting and delegates GraphQL calls. */
function makeMockFetch(
  onGraphQL: (req: { url: string; query: string; variables: Record<string, unknown> }) => Response | Promise<Response>,
): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      calls.push({ url });
      return jsonResponse({ access_token: 'mock-token', token_type: 'Bearer', expires_in: 3600 });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    const query = String(body.query ?? '');
    const variables = (body.variables ?? {}) as Record<string, unknown>;
    calls.push({ url, query, variables });
    return onGraphQL({ url, query, variables });
  };
  return { fetchImpl, calls };
}

test('WCLService: forever instance routes GraphQL calls to forever.warcraftlogs.com', async (t) => {
  const cacheDir = makeTempCache(t);
  const { fetchImpl, calls } = makeMockFetch(() =>
    jsonResponse({
      data: {
        worldData: { expansions: [{ id: 3000, name: 'WoW: Forever' }] },
        rateLimitData: {
          pointsSpentThisHour: 1,
          limitPerHour: 3600,
          pointsResetIn: 3500,
          databasePointsSpentThisHour: 0,
          databaseLimitPerHour: 250,
        },
      },
    }),
  );

  const svc = new WCLService('test-id', 'test-secret', {
    instance: 'forever',
    cacheDir,
    fetch: fetchImpl,
  });

  assert.equal(svc.getInstance(), 'forever');
  assert.equal(svc.getHost(), INSTANCE_HOSTS.forever);
  assert.equal(svc.getEndpoint(), 'https://forever.warcraftlogs.com/api/v2/client');

  const data = await svc.executeQuery('query { worldData { expansions { id name } } }', {}, { useCache: false });
  assert.deepStrictEqual(data.worldData.expansions, [{ id: 3000, name: 'WoW: Forever' }]);

  const tokenCall = calls.find(c => c.url.endsWith('/oauth/token'));
  const gqlCall = calls.find(c => c.url.endsWith('/api/v2/client'));
  assert.equal(tokenCall?.url, 'https://www.warcraftlogs.com/oauth/token');
  assert.equal(gqlCall?.url, 'https://forever.warcraftlogs.com/api/v2/client');
});

test('WCLService: rejects unknown instance with BAD_INPUT listing forever', (t) => {
  const cacheDir = makeTempCache(t);
  assert.throws(
    () => new WCLService('id', 'secret', { instance: 'bogus', cacheDir }),
    (err: unknown) => err instanceof WCLServiceError
      && err.code === 'BAD_INPUT'
      && /forever/.test(String(err.hint ?? '')),
  );
});

test('WCLService: HTTP 401 from forever.warcraftlogs.com throws NOT_AUTHENTICATED with opt-in URL hint', async (t) => {
  const cacheDir = makeTempCache(t);
  const wcl401Error = 'To use the WoW Forever API, the API key must be opted into the new API rate limits. See https://forever.warcraftlogs.com/profile for opt-in.';
  const { fetchImpl } = makeMockFetch(() =>
    jsonResponse({ status: 401, error: wcl401Error }, 401),
  );

  const svc = new WCLService('test-id', 'test-secret', {
    instance: 'forever',
    cacheDir,
    fetch: fetchImpl,
  });

  await assert.rejects(
    () => svc.executeQuery('query { rateLimitData { limitPerHour } }', {}, { useCache: false }),
    (err: unknown) => err instanceof WCLServiceError
      && err.code === 'NOT_AUTHENTICATED'
      && err.message === wcl401Error
      && String(err.hint ?? '').includes(FOREVER_OPT_IN_URL),
  );
});

test('WCLService: tracks databasePointsSpentThisHour / databaseLimitPerHour and refuses when DB quota >= 95%', async (t) => {
  const cacheDir = makeTempCache(t);
  let dbSpent = 50;
  const { fetchImpl, calls } = makeMockFetch(() =>
    jsonResponse({
      data: {
        worldData: {
          expansions: [{ id: 3000, name: 'WoW: Forever', zones: [{ id: 3001, name: "Onyxia's Lair", encounters: [{ id: 251084, name: 'Onyxia' }] }] }],
        },
        rateLimitData: {
          pointsSpentThisHour: 12,
          limitPerHour: 3600,
          pointsResetIn: 1800,
          databasePointsSpentThisHour: dbSpent,
          databaseLimitPerHour: 250,
        },
      },
    }),
  );

  const svc = new WCLService('test-id', 'test-secret', {
    instance: 'forever',
    cacheDir,
    fetch: fetchImpl,
  });

  // First call: healthy DB quota (50/250 = 20%), verifies query selects DB rate-limit fields.
  const encounterId = await svc._resolveEncounterId('Onyxia');
  assert.equal(encounterId, 251084);

  const lookupCall = calls.find(c => c.query?.includes('EncounterLookup'));
  assert.ok(lookupCall?.query?.includes('databasePointsSpentThisHour'), 'query must request databasePointsSpentThisHour');
  assert.ok(lookupCall?.query?.includes('databaseLimitPerHour'), 'query must request databaseLimitPerHour');

  const rl = svc.getRateLimit();
  assert.ok(rl, 'rateLimit should be populated from payload.data.rateLimitData');
  assert.equal(rl.pointsSpent, 12);
  assert.equal(rl.limit, 3600);
  assert.equal(rl.databasePointsSpent, 50);
  assert.equal(rl.databaseLimit, 250);
  assert.equal(rl.databaseRatio, 0.2);

  // Second call: DB quota hits 96% (240/250) while app quota stays tiny (12/3600) -> QUOTA_LOW.
  dbSpent = 240;
  await assert.rejects(
    () => svc.executeQuery('query { worldData { expansions { id } } }', {}, { useCache: false }),
    (err: unknown) => err instanceof WCLServiceError
      && err.code === 'QUOTA_LOW'
      && /database rate limit/i.test(err.message)
      && /240\/250/.test(err.message),
  );

  // { force: true } bypasses quota refusal.
  const forced = await svc.executeQuery('query { worldData { expansions { id } } }', {}, { useCache: false, force: true });
  assert.ok(forced.worldData);
});

test('WCLService: REPORT_PROBE_QUERY requests bossPercentage, fightPercentage, lastPhase, phaseTransitions, and phases', async (t) => {
  const cacheDir = makeTempCache(t);
  const { fetchImpl, calls } = makeMockFetch(({ query, variables }) => {
    if (query.includes('ReportProbe')) {
      return jsonResponse({
        data: {
          reportData: {
            report: {
              fights: [{
                id: 1,
                name: 'Onyxia',
                startTime: 1000,
                endTime: 61000,
                encounterID: 251084,
                kill: true,
                difficulty: 3,
                bossPercentage: 0,
                fightPercentage: 0,
                lastPhase: 3,
                phaseTransitions: [
                  { id: 1, startTime: 1000 },
                  { id: 2, startTime: 25000 },
                  { id: 3, startTime: 45000 },
                ],
              }],
              phases: [{
                encounterID: 251084,
                separatesWipes: true,
                phases: [
                  { id: 1, name: 'Phase 1', isIntermission: false },
                  { id: 2, name: 'Air Phase', isIntermission: true },
                  { id: 3, name: 'Phase 3', isIntermission: false },
                ],
              }],
              masterData: {
                actors: [{ id: 10, name: 'Onyxia', type: 'NPC', subType: 'Boss', petOwner: null }],
                abilities: [{ gameID: 18435, name: 'Flame Breath' }],
              },
            },
          },
          rateLimitData: {
            pointsSpentThisHour: 2,
            limitPerHour: 3600,
            pointsResetIn: 3500,
            databasePointsSpentThisHour: 0,
            databaseLimitPerHour: 250,
          },
        },
      });
    }
    if (query.includes('Events') && variables.dataType === 'Casts') {
      return jsonResponse({
        data: {
          reportData: {
            report: {
              events: {
                data: [{ type: 'cast', timestamp: 12000, abilityGameID: 18435, sourceID: 10 }],
                nextPageTimestamp: null,
              },
            },
          },
        },
      });
    }
    if (query.includes('Events') && variables.dataType === 'DamageTaken') {
      return jsonResponse({
        data: {
          reportData: {
            report: {
              events: {
                data: [{ type: 'damage', timestamp: 12500, abilityGameID: 18435, amount: 4200 }],
                nextPageTimestamp: null,
              },
            },
          },
        },
      });
    }
    throw new Error(`unexpected query: ${query}`);
  });

  const svc = new WCLService('test-id', 'test-secret', {
    instance: 'forever',
    cacheDir,
    fetch: fetchImpl,
  });

  const timeline = await svc.getEncounterEvents('MOCKREPORT1', 1);
  assert.equal(timeline.length, 2);
  assert.equal(timeline[0].type, 'encounter_start');
  assert.equal(timeline[1].name, 'Flame Breath');
  assert.equal(timeline[1].damage, 4200);

  const probeCall = calls.find(c => c.query?.includes('ReportProbe'));
  assert.ok(probeCall?.query, 'expected ReportProbe query');
  for (const field of [
    'bossPercentage',
    'fightPercentage',
    'lastPhase',
    'phaseTransitions { id startTime }',
    'phases { encounterID separatesWipes phases { id name isIntermission } }',
  ]) {
    assert.ok(probeCall.query.includes(field), `ReportProbe query missing "${field}"`);
  }
});

test('WCLService: defaults to forever_skills.json and filters Forever community pulls without non-Forever IDs', async (t) => {
  const cacheDir = makeTempCache(t);
  const defaultSvc = new WCLService('id', 'secret', { cacheDir });
  const foreverSvc = new WCLService('id', 'secret', { instance: 'forever', cacheDir });

  // Default instance is forever and loads forever_skills.json (no legacy 108280; has level-60 Shield Wall 871 & Tranquility 740).
  assert.equal(defaultSvc.getInstance(), 'forever');
  assert.equal(defaultSvc.getCooldownSpells()[108280], undefined);
  assert.equal(foreverSvc.getCooldownSpells()[108280], undefined);
  assert.equal(foreverSvc.getCooldownSpells()[871], 'Shield Wall');
  assert.equal(foreverSvc.getCooldownSpells()[740], 'Tranquility');

  // Verify getCommunityPulls on `forever` captures Forever cooldowns (871) and ignores unknown spell IDs (108280).
  const { fetchImpl } = makeMockFetch(({ query, variables }) => {
    if (query.includes('Search')) {
      return jsonResponse({
        data: {
          worldData: {
            encounter: {
              name: 'Onyxia',
              characterRankings: {
                rankings: [{
                  guild: { name: 'BFFS' },
                  amount: 950,
                  report: { code: 'FOREVERLOG1', fightID: 2 },
                }],
              },
            },
          },
        },
      });
    }
    if (query.includes('ReportProbe')) {
      return jsonResponse({
        data: {
          reportData: {
            report: {
              fights: [{ id: 2, name: 'Onyxia', startTime: 0, endTime: 60000, encounterID: 251084, kill: true, difficulty: 3 }],
              phases: [],
              masterData: {
                actors: [],
                abilities: [
                  { gameID: 18435, name: 'Flame Breath' },
                  { gameID: 871, name: 'Shield Wall' },
                  { gameID: 108280, name: 'Healing Tide Totem' },
                ],
              },
            },
          },
        },
      });
    }
    if (query.includes('Events') && variables.hostility === 'Enemies') {
      return jsonResponse({
        data: {
          reportData: {
            report: {
              events: {
                data: [{ type: 'cast', timestamp: 10000, abilityGameID: 18435, sourceID: 1 }],
                nextPageTimestamp: null,
              },
            },
          },
        },
      });
    }
    if (query.includes('Events') && variables.hostility === 'Friendlies') {
      return jsonResponse({
        data: {
          reportData: {
            report: {
              events: {
                data: [
                  { type: 'cast', timestamp: 9500, abilityGameID: 871, sourceID: 2 },
                  { type: 'cast', timestamp: 9600, abilityGameID: 108280, sourceID: 3 },
                ],
                nextPageTimestamp: null,
              },
            },
          },
        },
      });
    }
    throw new Error(`unexpected query: ${query}`);
  });

  const foreverMockSvc = new WCLService('id', 'secret', {
    instance: 'forever',
    cacheDir,
    fetch: fetchImpl,
  });
  const pulls = await foreverMockSvc.getCommunityPulls(251084);
  assert.equal(pulls.length, 1);
  assert.equal(pulls[0].guild, 'BFFS');
  assert.deepStrictEqual(pulls[0].events, [{
    timestamp: 9500,
    type: 'cast',
    abilityName: 'Shield Wall',
    context: 'Flame Breath',
  }]);

  // Explicit cooldownSpells override in options takes precedence.
  const customSvc = new WCLService('id', 'secret', {
    instance: 'forever',
    cacheDir,
    cooldownSpells: { 999999: 'Custom Forever CD' },
  });
  assert.deepStrictEqual(customSvc.getCooldownSpells(), { 999999: 'Custom Forever CD' });
});

test('WCLExplorer copy defaults to WoW Forever and reflects active WCL instance', () => {
  const defaultDesc = describeWCLInstance();
  assert.equal(defaultDesc.instance, 'forever');
  assert.equal(defaultDesc.host, 'forever.warcraftlogs.com');
  assert.equal(defaultDesc.description, 'World of Warcraft: Forever');

  const foreverCopy = buildWCLExplorerCopy();
  assert.match(foreverCopy.toolDescription, /forever\.warcraftlogs\.com — World of Warcraft: Forever/);
  assert.match(foreverCopy.systemPrompt, /forever\.warcraftlogs\.com — World of Warcraft: Forever/);
  assert.doesNotMatch(foreverCopy.toolDescription, /classic\.warcraftlogs\.com|Mists of Pandaria/);
  assert.doesNotMatch(foreverCopy.systemPrompt, /classic\.warcraftlogs\.com|Mists of Pandaria/);

  const classicCopy = buildWCLExplorerCopy('classic');
  assert.match(classicCopy.toolDescription, /classic\.warcraftlogs\.com — WoW Classic/);
  assert.match(classicCopy.systemPrompt, /classic\.warcraftlogs\.com — WoW Classic/);
});

test('T12: WCLService invalidates stale disk-cached token on 401, re-mints fresh token, and succeeds on retry', async (t) => {
  const cacheDir = makeTempCache(t);
  const authHeaders: string[] = [];
  let tokenMints = 0;

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      tokenMints += 1;
      return jsonResponse({ access_token: `fresh-token-${tokenMints}`, token_type: 'Bearer', expires_in: 3600 });
    }
    const headers = init?.headers as Record<string, string> | undefined;
    const auth = headers?.authorization ?? '';
    authHeaders.push(auth);
    if (auth === 'Bearer stale-disk-token') {
      return jsonResponse({ message: 'Unauthenticated.' }, 401);
    }
    return jsonResponse({
      data: {
        worldData: { expansions: [{ id: 3000, name: 'WoW: Forever' }] },
        rateLimitData: {
          pointsSpentThisHour: 1,
          limitPerHour: 1000,
          pointsResetIn: 3500,
          databasePointsSpentThisHour: 0,
          databaseLimitPerHour: 250,
        },
      },
    });
  };

  const svc = new WCLService('client-abc', 'secret-xyz', {
    instance: 'forever',
    cacheDir,
    fetch: fetchImpl,
  });

  // Seed a non-expired stale token directly into the instance+client token cache file.
  const tokenPath = svc.getTokenCachePath();
  fs.writeFileSync(tokenPath, JSON.stringify({
    access_token: 'stale-disk-token',
    token_type: 'Bearer',
    expires_at: Date.now() + 3_600_000,
  }));

  const data = await svc.executeQuery('query { worldData { expansions { id name } } }', {}, { useCache: false });
  assert.deepStrictEqual(data.worldData.expansions, [{ id: 3000, name: 'WoW: Forever' }]);

  // First GraphQL call used the stale cached token, got 401, re-minted once, and succeeded on retry.
  assert.equal(tokenMints, 1);
  assert.deepStrictEqual(authHeaders, ['Bearer stale-disk-token', 'Bearer fresh-token-1']);

  // Token file on disk was refreshed with the new token.
  const saved = JSON.parse(fs.readFileSync(tokenPath, 'utf8'));
  assert.equal(saved.access_token, 'fresh-token-1');
});

test('T12: WCLService throws NOT_AUTHENTICATED with opt-in hint on persistent 401 after single retry and clears token cache', async (t) => {
  const cacheDir = makeTempCache(t);
  let tokenMints = 0;
  let gqlCalls = 0;

  const fetchImpl: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.endsWith('/oauth/token')) {
      tokenMints += 1;
      return jsonResponse({ access_token: `fresh-token-${tokenMints}`, token_type: 'Bearer', expires_in: 3600 });
    }
    gqlCalls += 1;
    return jsonResponse({ message: 'Unauthenticated.' }, 401);
  };

  const svc = new WCLService('client-abc', 'secret-xyz', {
    instance: 'forever',
    cacheDir,
    fetch: fetchImpl,
  });

  // Seed a stale cached token on disk so the retry path triggers once, then fails persistently.
  const tokenPath = svc.getTokenCachePath();
  fs.writeFileSync(tokenPath, JSON.stringify({
    access_token: 'stale-disk-token',
    token_type: 'Bearer',
    expires_at: Date.now() + 3_600_000,
  }));

  await assert.rejects(
    () => svc.executeQuery('query { rateLimitData { limitPerHour } }', {}, { useCache: false }),
    (err: unknown) => err instanceof WCLServiceError
      && err.code === 'NOT_AUTHENTICATED'
      && err.message === 'Unauthenticated.'
      && String(err.hint ?? '').includes(FOREVER_OPT_IN_URL),
  );

  // Retried exactly once (2 GraphQL calls, 1 fresh token mint) and did not leave rejected token on disk.
  assert.equal(tokenMints, 1);
  assert.equal(gqlCalls, 2);
  assert.equal(fs.existsSync(tokenPath), false);
});

test('T12: WCLService keys token cache path by instance and clientId', (t) => {
  const cacheDir = makeTempCache(t);
  const s1 = new WCLService('client-1', 'secret', { instance: 'forever', cacheDir });
  const s2 = new WCLService('client-2', 'secret', { instance: 'forever', cacheDir });
  const s3 = new WCLService('client-1', 'secret', { instance: 'classic', cacheDir });

  assert.notEqual(s1.getTokenCachePath(), s2.getTokenCachePath());
  assert.notEqual(s1.getTokenCachePath(), s3.getTokenCachePath());
  assert.match(path.basename(s1.getTokenCachePath()), /^token-forever-[0-9a-f]{8}\.json$/);
  assert.match(path.basename(s3.getTokenCachePath()), /^token-classic-[0-9a-f]{8}\.json$/);
});
