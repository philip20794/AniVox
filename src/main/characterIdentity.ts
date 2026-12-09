import { createHash } from 'node:crypto';
import type {
  AnalyzeEpisodeRequest, CharacterAliasEvidence, CharacterAnalysis, CharacterIdentity, CharacterRegistry
} from '../shared/models/episodePreparation';

export function characterNameKey(name: string | null): string {
  return (name ?? '').normalize('NFKC').toLowerCase().trim().replace(/[-‐‑\s]+/gu, ' ');
}

export function isRoleName(name: string | null): boolean {
  const key = characterNameKey(name);
  return !key || / \d+$/u.test(key)
    || /^(?:purple clothes |old |young )?(?:man|woman|boy|girl|child|father|mother|son|daughter|warrior|guard|soldier|clerk|stranger|monster|narrator|unknown|mann|frau|vater|mutter|sohn|tochter|krieger|wache|soldat|erzähler|unbekannt|homme|femme|père|mère|hombre|mujer|padre|madre|type|cartel|sign|system)(?: [\p{L}])?$/u.test(key);
}

export function identityFor(character: CharacterAnalysis, source: 'analysis' | 'legacy', episodeId?: string): CharacterIdentity {
  return character.identity ?? {
    kind: isRoleName(character.canonicalName) ? 'provisional' : 'named',
    ...(isRoleName(character.canonicalName) && episodeId ? { episodeId } : {}),
    speaking: 'unverified',
    aliases: character.aliases.map((name): CharacterAliasEvidence => ({
      name, kind: isRoleName(name) ? 'role' : 'name', source, status: 'proposed',
      ...(episodeId ? { episodeId } : {})
    }))
  };
}

function isInScope(character: CharacterAnalysis, episodeId: string): boolean {
  return character.identity?.kind !== 'provisional' || character.identity.episodeId === episodeId;
}

function usableAliases(identity: CharacterIdentity | undefined): CharacterAliasEvidence[] {
  const aliases = identity?.aliases ?? [];
  const rejected = new Set(aliases.filter((alias) => alias.status === 'rejected').map((alias) => characterNameKey(alias.name)));
  return aliases.filter((alias) => !rejected.has(characterNameKey(alias.name)));
}

export function promptCharacters(characters: CharacterAnalysis[], episodeId: string): CharacterAnalysis[] {
  return characters
    .filter((character) => isInScope(character, episodeId) && character.identity?.speaking !== 'non-speaking')
    .map(({ identity, ...character }) => ({
      ...character,
      aliases: [...new Set(usableAliases(identity)
        .filter((alias) => alias.kind !== 'role' && (alias.status === 'confirmed' || alias.episodeId === episodeId))
        .map((alias) => alias.name))]
    }));
}

export function characterIdentityKeys(character: CharacterAnalysis): string[] {
  if (character.identity?.kind === 'provisional') return [];
  return [character.canonicalName, ...usableAliases(character.identity)
    .filter((alias) => alias.status === 'confirmed' && alias.kind !== 'role')
    .map((alias) => alias.name)]
    .filter((name) => !isRoleName(name))
    .map(characterNameKey);
}

function withEvidence(character: CharacterAnalysis, incoming: CharacterIdentity): CharacterAnalysis {
  const identity = identityFor(character, 'legacy');
  const aliases = [...new Map([...identity.aliases, ...incoming.aliases]
    .map((alias) => [JSON.stringify(alias), alias])).values()];
  const next = { ...identity, aliases };
  return { ...character, aliases: [...new Set(usableAliases(next).map((alias) => alias.name))], identity: next };
}

export function mergeRegistry(current: CharacterRegistry, incoming: CharacterAnalysis[], request: AnalyzeEpisodeRequest) {
  const { episodeId, seriesName } = request.context;
  const byId = new Map(current.characters.map((character) => [character.characterId, character]));
  const aliases = new Map<string, string>();
  const proposals = [...(current.mergeProposals ?? [])];
  const nameCounts = new Map<string, number>();
  const subtitleEvidence = new Map<string, Map<string, CharacterAliasEvidence>>();
  for (const hint of request.subtitleEvidence?.speakerNameHints ?? []) {
    for (const { name, language } of hint.names) {
      const key = characterNameKey(name);
      const names = subtitleEvidence.get(key) ?? new Map<string, CharacterAliasEvidence>();
      const existing = names.get(language);
      if (existing?.lineIds) existing.lineIds.push(...hint.lineIds);
      else names.set(language, {
        name, language, kind: isRoleName(name) ? 'role' : 'localized', source: 'subtitle',
        status: 'proposed', episodeId, lineIds: [...hint.lineIds]
      });
      subtitleEvidence.set(key, names);
    }
  }
  for (const raw of incoming) {
    const key = characterNameKey(raw.canonicalName);
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  for (const raw of incoming) {
    const identity = identityFor(raw, 'analysis', episodeId);
    const keys = characterIdentityKeys({ ...raw, identity });
    const nameKey = characterNameKey(raw.canonicalName);
    const observedNames = new Set([raw.canonicalName, ...raw.aliases].map(characterNameKey));
    if ([...observedNames].every((name) => !name || /^(unknown|unbekannt|speaker|sprecher)$/u.test(name))) continue;
    const observedAliases = [...observedNames].flatMap((name) =>
      [...(subtitleEvidence.get(name)?.values() ?? [])].map((alias) => ({
        ...alias, lineIds: [...new Set(alias.lineIds)]
      })));
    identity.aliases = [...identity.aliases, ...observedAliases];
    const byName = [...byId.values()].filter((entry) => characterIdentityKeys(entry).some((key) => keys.includes(key)));
    const byNumberedRole = identity.kind === 'provisional' && / \d+$/u.test(nameKey)
      ? [...byId.values()].filter((entry) =>
        entry.identity?.episodeId === episodeId && characterNameKey(entry.canonicalName) === nameKey)
      : [];
    const generatedId = 'char_' + createHash('sha256')
      .update(JSON.stringify([current.seriesId, identity.episodeId, raw.characterId, nameKey]))
      .digest('hex').slice(0, 24);
    const prior = byId.get(raw.characterId);
    const redirected = current.identityChanges?.find((change) => change.kind === 'merge' && (
      change.fromId === generatedId
      || (change.fromId === raw.characterId && characterIdentityKeys(change.source).some((key) => keys.includes(key)))
    ));
    let targetId = redirected?.toId;
    for (const change of current.identityChanges ?? []) {
      if (change.kind === 'merge' && change.fromId === targetId) targetId = change.toId;
    }
    // A provider ID is only a hint. In particular, role IDs can recur in every episode.
    const stable = (targetId ? byId.get(targetId) : undefined)
      ?? (prior && keys.length > 0 && characterNameKey(prior.canonicalName) === nameKey
        ? prior : undefined)
      ?? (byName.length === 1 && nameCounts.get(nameKey) === 1 ? byName[0] : undefined)
      ?? (byNumberedRole.length === 1 && nameCounts.get(nameKey) === 1 ? byNumberedRole[0] : undefined)
      ?? byId.get(generatedId);
    const characterId = stable?.characterId ?? (prior || identity.kind === 'provisional' || redirected
      ? generatedId : raw.characterId);
    const character = withEvidence(stable ?? { ...raw, characterId, identity }, identity);
    byId.set(characterId, character);
    aliases.set(raw.characterId, characterId);
    if (!stable && identity.kind === 'named') {
      for (const target of byId.values()) {
        if (target.characterId === characterId || target.identity?.kind !== 'named') continue;
        const name = identity.aliases.find((alias) => alias.kind !== 'role'
          && characterIdentityKeys(target).includes(characterNameKey(alias.name)))?.name
          ?? usableAliases(target.identity).find((alias) => alias.kind !== 'role' && keys.includes(characterNameKey(alias.name)))?.name;
        if (name && !proposals.some((entry) => entry.fromId === characterId && entry.toId === target.characterId)) {
          proposals.push({ fromId: characterId, toId: target.characterId, name });
        }
      }
    }
  }
  const registry = { ...current, seriesName, characters: [...byId.values()], mergeProposals: proposals };
  return { registry: JSON.stringify(registry) === JSON.stringify(current) ? current
    : { ...registry, updatedAt: new Date().toISOString() }, aliases };
}
