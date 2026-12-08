export const isCaseInsensitivePlatform = (platform: NodeJS.Platform = process.platform): boolean =>
  platform === 'win32';

const isWindowsDriveRoot = (path: string): boolean => /^[A-Za-z]:\/$/.test(path);

export const normalizePathSeparators = (rawPath: string): string => {
  const withSlashes = rawPath.replace(/\\/g, '/');
  const uncPrefix = withSlashes.startsWith('//') ? '//' : '';
  const body = uncPrefix.length > 0 ? withSlashes.slice(2) : withSlashes;
  const collapsed = body.replace(/\/+/g, '/');
  const combined = `${uncPrefix}${collapsed}`;

  if (combined === '/' || isWindowsDriveRoot(combined)) {
    return combined;
  }
  if (/^[A-Za-z]:$/.test(combined)) {
    return `${combined}/`;
  }
  const trimmed = combined.replace(/\/+$/, '');
  if (trimmed.length === 0 && combined.startsWith('/')) {
    return '/';
  }

  return trimmed;
};

export const repositoryIdentityKey = (
  root: string,
  caseInsensitive: boolean = isCaseInsensitivePlatform(),
): string => {
  const normalized = normalizePathSeparators(root);

  return caseInsensitive ? normalized.toLowerCase() : normalized;
};

export const sameRepositoryRoot = (
  left: string,
  right: string,
  caseInsensitive: boolean = isCaseInsensitivePlatform(),
): boolean =>
  repositoryIdentityKey(left, caseInsensitive) === repositoryIdentityKey(right, caseInsensitive);

export const isPathInsideOrEqual = (
  ancestor: string,
  target: string,
  caseInsensitive: boolean = isCaseInsensitivePlatform(),
): boolean => {
  const ancestorKey = repositoryIdentityKey(ancestor, caseInsensitive);
  const targetKey = repositoryIdentityKey(target, caseInsensitive);
  if (ancestorKey === targetKey) {
    return true;
  }
  if (ancestorKey === '/' || isWindowsDriveRoot(ancestorKey)) {
    return targetKey.startsWith(ancestorKey);
  }

  return targetKey.startsWith(`${ancestorKey}/`);
};

export const pathBasename = (rawPath: string): string => {
  const normalized = normalizePathSeparators(rawPath);
  if (normalized === '/' || isWindowsDriveRoot(normalized)) {
    return normalized;
  }
  const index = normalized.lastIndexOf('/');

  return index === -1 ? normalized : normalized.slice(index + 1);
};

type RootSegments = {
  readonly normalized: string;
  readonly segments: readonly string[];
};

const pathSegments = (normalized: string): string[] => {
  const withoutUnc = normalized.startsWith('//') ? normalized.slice(2) : normalized;
  const segments = withoutUnc.split('/').filter((segment) => segment.length > 0);

  return segments.length > 0 ? segments : [ normalized ];
};

const collectUniqueRoots = (
  roots: readonly string[],
  caseInsensitive: boolean,
): Map<string, RootSegments> => {
  const unique = new Map<string, RootSegments>();
  for (const root of roots) {
    const key = repositoryIdentityKey(root, caseInsensitive);
    if (!unique.has(key)) {
      const normalized = normalizePathSeparators(root);
      unique.set(key, { normalized, segments: pathSegments(normalized) });
    }
  }

  return unique;
};

const groupByCandidateLabel = (
  unique: ReadonlyMap<string, RootSegments>,
  depths: ReadonlyMap<string, number>,
  caseInsensitive: boolean,
): Map<string, string[]> => {
  const byLabel = new Map<string, string[]>();
  for (const [ key, info ] of unique) {
    const label = info.segments.slice(-(depths.get(key) ?? 1)).join('/');
    const labelKey = caseInsensitive ? label.toLowerCase() : label;
    const group = byLabel.get(labelKey);
    if (group === undefined) {
      byLabel.set(labelKey, [ key ]);
    } else {
      group.push(key);
    }
  }

  return byLabel;
};

const expandCollidingDepths = (
  unique: ReadonlyMap<string, RootSegments>,
  depths: Map<string, number>,
  groups: ReadonlyMap<string, readonly string[]>,
): boolean => {
  let changed = false;
  for (const group of groups.values()) {
    if (group.length <= 1) {
      continue;
    }
    for (const key of group) {
      const info = unique.get(key);
      const depth = depths.get(key) ?? 1;
      if (info !== undefined && depth < info.segments.length) {
        depths.set(key, depth + 1);
        changed = true;
      }
    }
  }

  return changed;
};

export const repositoryDisplayNames = (
  roots: readonly string[],
  caseInsensitive: boolean = isCaseInsensitivePlatform(),
): Map<string, string> => {
  const unique = collectUniqueRoots(roots, caseInsensitive);
  const depths = new Map<string, number>([ ...unique.keys() ].map((key) => [ key, 1 ]));

  while (
    expandCollidingDepths(
      unique,
      depths,
      groupByCandidateLabel(unique, depths, caseInsensitive),
    )
  ) {
    // Expand colliding basenames until unique or all path segments are exhausted.
  }

  const finalGroups = groupByCandidateLabel(unique, depths, caseInsensitive);
  const result = new Map<string, string>();
  for (const [ key, info ] of unique) {
    const label = info.segments.slice(-(depths.get(key) ?? 1)).join('/');
    const labelKey = caseInsensitive ? label.toLowerCase() : label;
    const colliding = (finalGroups.get(labelKey)?.length ?? 0) > 1;
    result.set(key, colliding ? info.normalized : label);
  }

  return result;
};
