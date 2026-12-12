const LEGACY_PREFIX = "T3CODE_";
const PREFIX = "LDE_";

/** The `LDE_` name for an environment variable that older installs set as `T3CODE_`. */
const currentEnvironmentName = (name: string) =>
  name.startsWith(LEGACY_PREFIX) ? `${PREFIX}${name.slice(LEGACY_PREFIX.length)}` : name;

/**
 * Environment files and service units written before the rename still say `T3CODE_`. A name that
 * is already set under its `LDE_` spelling wins, so a user's newer choice is never overwritten.
 */
export function adoptLegacyEnvironment<T extends string | undefined>(env: Record<string, T>): void {
  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(LEGACY_PREFIX) || value === undefined) continue;
    const current = currentEnvironmentName(name);
    if (env[current] === undefined) env[current] = value;
  }
}

/** A copy of `entries` with legacy names renamed; an entry already under the new name wins. */
export function withCurrentEnvironmentNames<T>(entries: Record<string, T>): Record<string, T> {
  const result: Record<string, T> = {};
  for (const [name, value] of Object.entries(entries)) {
    if (!name.startsWith(LEGACY_PREFIX)) result[name] = value;
  }
  for (const [name, value] of Object.entries(entries)) {
    if (name.startsWith(LEGACY_PREFIX)) {
      const current = currentEnvironmentName(name);
      if (!(current in result)) result[current] = value;
    }
  }
  return result;
}
