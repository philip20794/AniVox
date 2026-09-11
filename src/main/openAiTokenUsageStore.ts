import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { OpenAiTokenPolicy, OpenAiTokenUsage, OpenAiUsage } from '../shared/models/episodePreparation';

interface DailyUsageRecord extends OpenAiUsage {
  utcDate: string;
}

interface UsageFile {
  schemaVersion: 1;
  days: DailyUsageRecord[];
}

export class OpenAiTokenUsageStore {
  private readonly filePath: string;
  private readonly now: () => Date;
  private mutation = Promise.resolve();

  constructor(userDataPath: string, now: () => Date = () => new Date()) {
    this.filePath = path.join(userDataPath, 'data', 'openai-token-usage.json');
    this.now = now;
  }

  async getSnapshot(policy: OpenAiTokenPolicy, lastEpisodeTokens: number | null = null): Promise<OpenAiTokenUsage> {
    await this.mutation;
    const today = utcDate(this.now());
    const file = await this.read();
    const record = file.days.find((entry) => entry.utcDate === today) ?? emptyRecord(today);
    return createSnapshot(record, policy, this.now(), lastEpisodeTokens);
  }

  async record(usage: OpenAiUsage, policy: OpenAiTokenPolicy): Promise<OpenAiTokenUsage> {
    let snapshot: OpenAiTokenUsage | undefined;
    this.mutation = this.mutation.catch(() => undefined).then(async () => {
      const now = this.now();
      const today = utcDate(now);
      const file = await this.read();
      const current = file.days.find((entry) => entry.utcDate === today) ?? emptyRecord(today);
      const next: DailyUsageRecord = {
        utcDate: today,
        inputTokens: current.inputTokens + safeTokenCount(usage.inputTokens),
        outputTokens: current.outputTokens + safeTokenCount(usage.outputTokens),
        totalTokens: current.totalTokens + safeTokenCount(usage.totalTokens)
      };
      const days = [...file.days.filter((entry) => entry.utcDate !== today), next]
        .sort((a, b) => a.utcDate.localeCompare(b.utcDate))
        .slice(-31);
      await atomicWriteJson(this.filePath, { schemaVersion: 1, days } satisfies UsageFile);
      snapshot = createSnapshot(next, policy, now, safeTokenCount(usage.totalTokens));
    });
    await this.mutation;
    if (!snapshot) throw new Error('OpenAI-Tokenverbrauch konnte nicht gespeichert werden.');
    return snapshot;
  }

  private async read(): Promise<UsageFile> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, 'utf8')) as Partial<UsageFile>;
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.days)) return { schemaVersion: 1, days: [] };
      return {
        schemaVersion: 1,
        days: parsed.days.filter(isDailyUsageRecord).map((entry) => ({
          utcDate: entry.utcDate,
          inputTokens: safeTokenCount(entry.inputTokens),
          outputTokens: safeTokenCount(entry.outputTokens),
          totalTokens: safeTokenCount(entry.totalTokens)
        }))
      };
    } catch {
      return { schemaVersion: 1, days: [] };
    }
  }
}

function createSnapshot(
  record: DailyUsageRecord,
  policy: OpenAiTokenPolicy,
  now: Date,
  lastEpisodeTokens: number | null
): OpenAiTokenUsage {
  const dailyLimit = Math.max(0, Math.floor(policy.dailyLimit));
  const safetyReserve = Math.max(0, Math.floor(policy.safetyReserve));
  const remainingTokens = Math.max(0, dailyLimit - record.totalTokens);
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return {
    source: 'local',
    utcDate: record.utcDate,
    inputTokens: record.inputTokens,
    outputTokens: record.outputTokens,
    totalTokens: record.totalTokens,
    dailyLimit,
    safetyReserve,
    remainingTokens,
    percentageUsed: dailyLimit > 0 ? Math.min(100, record.totalTokens / dailyLimit * 100) : 100,
    resetAtUtc: reset.toISOString(),
    resetAtLocal: reset.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }),
    lastEpisodeTokens
  };
}

function emptyRecord(date: string): DailyUsageRecord {
  return { utcDate: date, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
}

function utcDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function safeTokenCount(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function isDailyUsageRecord(value: unknown): value is DailyUsageRecord {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<DailyUsageRecord>;
  return typeof entry.utcDate === 'string'
    && typeof entry.inputTokens === 'number'
    && typeof entry.outputTokens === 'number'
    && typeof entry.totalTokens === 'number';
}

async function atomicWriteJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(value, null, 2), 'utf8');
  await rename(temporaryPath, filePath);
}
