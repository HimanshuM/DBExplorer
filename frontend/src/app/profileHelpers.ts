import { domain } from '../../wailsjs/go/models';
import { type ProfileFormState } from '../types';
import { profileEnvironment } from '../environment';

export function preferredDatabase(current: string, profileDatabase: string, databases: string[]) {
  if (current && (databases.length === 0 || databases.includes(current))) {
    return current;
  }
  if (profileDatabase && (databases.length === 0 || databases.includes(profileDatabase))) {
    return profileDatabase;
  }
  return databases[0] ?? profileDatabase ?? current;
}

export function profileToForm(profile: domain.ConnProfile): ProfileFormState {
  return {
    id: profile.id,
    name: profile.name,
    folder: profile.folder ?? '',
    host: profile.host,
    port: String(profile.port || ''),
    user: profile.user,
    password: profile.options?.password ?? '',
    clearPassword: false,
    database: profile.database,
    sslMode: profile.sslMode || 'disable',
    environment: profileEnvironment(profile),
    sslRootCert: profile.ssl?.rootCert ?? '',
    sslCert: profile.ssl?.cert ?? '',
    sslKey: profile.ssl?.key ?? '',
    sshEnabled: Boolean(profile.ssh?.enabled),
    sshHost: profile.ssh?.host ?? '',
    sshPort: String(profile.ssh?.port || 22),
    sshUser: profile.ssh?.user ?? '',
    sshAuth: (profile.ssh?.auth as ProfileFormState['sshAuth']) || 'password',
    sshKeyPath: profile.ssh?.keyPath ?? '',
    sshHostKey: profile.ssh?.hostKey ?? '',
    sshSecret: '',
    clearSshSecret: false,
  };
}
