import { domain } from '../wailsjs/go/models';

export type Environment = 'dev' | 'staging' | 'prod';

export const environmentOptions: { value: Environment; label: string }[] = [
  { value: 'dev', label: 'Dev' },
  { value: 'staging', label: 'Staging' },
  { value: 'prod', label: 'Prod' },
];

/** The profile's environment; unset or unknown values count as dev (as on the Go side). */
export function profileEnvironment(profile: domain.ConnProfile | null | undefined): Environment {
  const value = profile?.environment;
  return value === 'staging' || value === 'prod' ? value : 'dev';
}

export function environmentLabel(environment: Environment) {
  return environmentOptions.find((option) => option.value === environment)?.label ?? 'Dev';
}

/** Prod tabs are read-only unless the user turned on "Allow writes" for that tab. */
export function isReadOnlyRun(environment: Environment, allowWrites: boolean | undefined) {
  return environment === 'prod' && !allowWrites;
}

/** Badge for staging and prod; dev, the default, gets none to keep the UI quiet. */
export function EnvironmentBadge({ environment, compact = false }: { environment: Environment; compact?: boolean }) {
  if (environment === 'dev') {
    return null;
  }
  return (
    <span className={`env-badge ${environment}${compact ? ' compact' : ''}`} title={`${environmentLabel(environment)} connection`}>
      {compact ? environmentLabel(environment).slice(0, 1) : environmentLabel(environment)}
    </span>
  );
}
