import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenAiTokenUsageStore } from '../src/main/openAiTokenUsageStore';

const temporaryPaths: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryPaths.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('OpenAiTokenUsageStore', () => {
  it('accumulates actual API usage and never reports a negative remainder', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-token-'));
    temporaryPaths.push(root);
    const store = new OpenAiTokenUsageStore(root, () => new Date('2026-09-07T12:00:00.000Z'));
    await store.record({ inputTokens: 70, outputTokens: 40, totalTokens: 110 }, { dailyLimit: 100, safetyReserve: 10 });
    const snapshot = await store.getSnapshot({ dailyLimit: 100, safetyReserve: 10 });
    expect(snapshot).toMatchObject({ source: 'local', utcDate: '2026-09-07', totalTokens: 110, remainingTokens: 0, percentageUsed: 100 });
  });

  it('resets the displayed day at 00:00 UTC while retaining history on disk', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'anivox-token-reset-'));
    temporaryPaths.push(root);
    let now = new Date('2026-09-07T23:59:59.000Z');
    const store = new OpenAiTokenUsageStore(root, () => now);
    await store.record({ inputTokens: 80, outputTokens: 20, totalTokens: 100 }, { dailyLimit: 2_500_000, safetyReserve: 100_000 });
    expect((await store.getSnapshot({ dailyLimit: 2_500_000, safetyReserve: 100_000 })).totalTokens).toBe(100);
    now = new Date('2026-09-08T00:00:00.000Z');
    const nextDay = await store.getSnapshot({ dailyLimit: 2_500_000, safetyReserve: 100_000 });
    expect(nextDay.totalTokens).toBe(0);
    expect(nextDay.utcDate).toBe('2026-09-08');
  });
});
